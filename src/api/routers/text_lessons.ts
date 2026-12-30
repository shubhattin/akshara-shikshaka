import { Effect } from 'effect';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { lesson_gestures, text_lesson_words, text_lessons } from '~/db/schema';
import { detachJobsOfDeletedWords } from '~/agents/server/image_jobs';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { CACHE, invalidateAndRefreshCache } from '~/util/cache.server/cache_loaders';
import { reorder_text_lesson_in_category, lesson_categories_router } from './lesson_categories';
import { t, protectedAdminProcedure, publicProcedure } from '../trpc_init';
import { runTrpcEffect } from '~/effect/run';
import { TextLessonsSchemaZod, TextLessonWordsSchemaZod } from '~/db/schema_zod';
import { z } from 'zod';
import { isScriptDisplayed } from '~/state/font_scripts';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';

type LessonWordInput = {
  word: string;
  text_en: string;
  order: number;
  image_id: number | null;
  audio_id: number | null;
};

/**
 * The words as they are saved: meanings trimmed and checked, and numbered 1, 2, 3, … by the order
 * they came with (equal orders keep their place in the list), so no two words ever share one.
 */
const prepareLessonWords = Effect.fn('prepareLessonWords')(function* <W extends LessonWordInput>(
  words: readonly W[]
) {
  const trimmed = words.map((word) => ({ ...word, text_en: word.text_en.trim() }));
  for (const { word, text_en } of trimmed) {
    if (text_en.length === 0) {
      return yield* Effect.fail(
        BadRequestError.make({ message: `"${word}" needs an English meaning` })
      );
    }
    if (text_en.length > LESSON_WORD_MEANING_MAX_LENGTH) {
      return yield* Effect.fail(
        BadRequestError.make({
          message: `The English meaning of "${word}" is longer than ${LESSON_WORD_MEANING_MAX_LENGTH} characters`
        })
      );
    }
  }
  return trimmed
    .sort((a, b) => a.order - b.order)
    .map((word, idx) => ({ ...word, order: idx + 1 }));
});

const connect_gestures_to_text_lessons = async (
  textKey: string,
  text_lesson_id: number,
  dbConn: DbTransaction
) => {
  const gestures = await dbConn.query.text_gestures.findMany({
    columns: { id: true },
    where: (tbl, { eq }) => eq(tbl.text_key, textKey)
  });
  if (gestures.length === 0) return;
  await dbConn.insert(lesson_gestures).values(
    gestures.map((gesture) => ({
      text_gesture_id: gesture.id,
      text_lesson_id
    }))
  );
};

export const addTextLesson = Effect.fn('addTextLesson')(function* (input: {
  lesson_info: {
    lang_id: number;
    base_word_script_id: number;
    audio_id: number | null;
    text: string;
  };
  text_key: string;
  words: LessonWordInput[];
}) {
  const { lang_id, base_word_script_id, audio_id, text } = input.lesson_info;
  const text_key = input.text_key.trim();
  const words = yield* prepareLessonWords(input.words);

  const outcome = yield* dbTransaction('add_text_lesson', async (tx) => {
    const existing_lesson = await tx.query.text_lessons.findFirst({
      where: (tbl, { and, eq }) => and(eq(tbl.text, text), eq(tbl.lang_id, lang_id)),
      columns: { id: true }
    });
    if (existing_lesson) {
      return { ok: false as const, reason: 'already_exists' as const };
    }

    // the key's gestures may already sit in a category of this language: the lesson joins it
    // (unordered), as a key's gestures always follow its lesson
    const gesture_category = await tx.query.gesture_text_key_lesson_category_join.findFirst({
      columns: { lesson_category_id: true },
      where: (tbl, { and, eq }) => and(eq(tbl.gesture_text_key, text_key), eq(tbl.lang_id, lang_id))
    });
    const [inserted] = await tx
      .insert(text_lessons)
      .values({
        lang_id,
        base_word_script_id,
        audio_id,
        text,
        text_key,
        category_id: gesture_category?.lesson_category_id ?? null
      })
      .returning();

    const addedWords =
      words.length > 0
        ? await tx
            .insert(text_lesson_words)
            .values(
              words.map((word) => ({
                ...word,
                text_lesson_id: inserted.id
              }))
            )
            .returning()
        : [];

    await connect_gestures_to_text_lessons(text_key, inserted.id, tx);

    return {
      ok: true as const,
      result: inserted,
      added_word_ids: addedWords.map((w) => w.id)
    };
  });

  if (!outcome.ok) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Text lesson already exists' }));
  }

  yield* invalidateAndRefreshCache({
    cache: CACHE.lessons.text_lesson_info,
    params: { lesson_id: outcome.result.id }
  });
  if (outcome.result.category_id) {
    yield* invalidateAndRefreshCache({
      cache: CACHE.lessons.category_lesson_list,
      params: { category_id: outcome.result.category_id }
    });
  }

  return {
    id: outcome.result.id,
    uuid: outcome.result.uuid,
    added_word_ids: outcome.added_word_ids
  };
});

/**
 * Save a lesson's audio and its whole word list: words missing from `words` are deleted. A word
 * whose id is no longer in the lesson (deleted by an earlier save, then brought back) is added again.
 */
export const updateTextLesson = Effect.fn('updateTextLesson')(function* (input: {
  lesson_info: {
    id: number;
    audio_id: number | null;
    uuid: string;
    /** `text_lessons.revision` the words were edited from; the save is refused if it moved on. */
    expected_revision?: number;
  };
  words: (LessonWordInput & { id?: number })[];
}) {
  const { id, audio_id, uuid, expected_revision } = input.lesson_info;
  const submitted_ids = input.words.flatMap((word) => word.id ?? []);
  if (new Set(submitted_ids).size !== submitted_ids.length) {
    return yield* Effect.fail(BadRequestError.make({ message: 'The same word was sent twice' }));
  }
  const words = yield* prepareLessonWords(input.words);

  const outcome = yield* dbTransaction('update_text_lesson', async (tx) => {
    // locked until the save is over, so two saves never interleave
    const [lesson] = await tx
      .select({ revision: text_lessons.revision })
      .from(text_lessons)
      .where(and(eq(text_lessons.id, id), eq(text_lessons.uuid, uuid)))
      .for('update');
    if (!lesson) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    if (expected_revision !== undefined && lesson.revision !== expected_revision) {
      return { ok: false as const, reason: 'conflict' as const };
    }

    const existing_words = await tx
      .select({ id: text_lesson_words.id })
      .from(text_lesson_words)
      .where(eq(text_lesson_words.text_lesson_id, id));
    const existing_word_ids = new Set(existing_words.map((word) => word.id));

    const to_update_words = words.flatMap((word) =>
      word.id !== undefined && existing_word_ids.has(word.id) ? [{ ...word, id: word.id }] : []
    );
    const kept_word_ids = new Set(to_update_words.map((word) => word.id));
    const to_add_words = words.filter(
      (word) => word.id === undefined || !kept_word_ids.has(word.id)
    );
    const to_delete_word_ids = [...existing_word_ids].filter(
      (word_id) => !kept_word_ids.has(word_id)
    );

    if (to_delete_word_ids.length > 0) {
      await detachJobsOfDeletedWords(tx, to_delete_word_ids);
      await tx
        .delete(text_lesson_words)
        .where(
          and(
            inArray(text_lesson_words.id, to_delete_word_ids),
            eq(text_lesson_words.text_lesson_id, id)
          )
        );
    }

    const inserted =
      to_add_words.length > 0
        ? await tx
            .insert(text_lesson_words)
            .values(
              to_add_words.map(({ word, text_en, order, image_id, audio_id: word_audio_id }) => ({
                word,
                text_en,
                order,
                image_id,
                audio_id: word_audio_id,
                text_lesson_id: id
              }))
            )
            .returning({ id: text_lesson_words.id, order: text_lesson_words.order })
        : [];

    if (to_update_words.length > 0) {
      await tx.execute(sql`
        UPDATE ${text_lesson_words} AS t
        SET
          word = v.word,
          text_en = v.text_en,
          "order" = v."order",
          image_id = v.image_id,
          audio_id = v.audio_id,
          updated_at = NOW()
        FROM (VALUES ${sql.join(
          to_update_words.map(
            (word) =>
              sql`(${word.id}::int, ${word.word}::text, ${word.text_en}::text, ${word.order}::smallint, ${word.image_id}::int, ${word.audio_id}::int)`
          ),
          sql`, `
        )}) AS v(id, word, text_en, "order", image_id, audio_id)
        WHERE t.id = v.id
          AND t.text_lesson_id = ${id}
      `);
    }

    // `updated_at` is set by the column's `$onUpdate`
    const [updated_lesson] = await tx
      .update(text_lessons)
      .set({ audio_id, revision: sql`${text_lessons.revision} + 1` })
      .where(eq(text_lessons.id, id))
      .returning({ revision: text_lessons.revision });

    return {
      ok: true as const,
      revision: updated_lesson.revision,
      word_ids: [...to_update_words, ...inserted]
        .sort((a, b) => a.order - b.order)
        .map((word) => word.id)
    };
  });

  if (!outcome.ok) {
    if (outcome.reason === 'conflict') {
      return yield* Effect.fail(
        ConflictError.make({
          message:
            'Lesson was modified elsewhere (e.g. by an agent or another tab). Reload to see the latest words before saving.'
        })
      );
    }
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_lesson', message: 'Text lesson not found' })
    );
  }

  yield* invalidateAndRefreshCache({
    cache: CACHE.lessons.text_lesson_info,
    params: { lesson_id: id }
  });

  return {
    updated: true as const,
    /** Pass as `expected_revision` of the next save. */
    revision: outcome.revision,
    /** Ids of the saved words, first word first. */
    word_ids: outcome.word_ids
  };
});

export const deleteTextLesson = Effect.fn('deleteTextLesson')(function* (input: {
  id: number;
  uuid: string;
}) {
  const { id, uuid } = input;

  const outcome = yield* dbTransaction('delete_text_lesson', async (tx) => {
    const text_lesson_ = await tx.query.text_lessons.findFirst({
      columns: { id: true, category_id: true },
      where: and(eq(text_lessons.id, id), eq(text_lessons.uuid, uuid))
    });
    if (!text_lesson_) {
      return { ok: false as const };
    }

    // its words go with it
    const words = await tx
      .select({ id: text_lesson_words.id })
      .from(text_lesson_words)
      .where(eq(text_lesson_words.text_lesson_id, id));
    await detachJobsOfDeletedWords(
      tx,
      words.map((word) => word.id)
    );
    await tx.delete(text_lessons).where(and(eq(text_lessons.id, id), eq(text_lessons.uuid, uuid)));
    if (text_lesson_.category_id) {
      await reorder_text_lesson_in_category(text_lesson_.category_id, id, tx);
    }
    return { ok: true as const, category_id: text_lesson_.category_id };
  });

  if (!outcome.ok) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_lesson', message: 'Text lesson not found' })
    );
  }

  if (outcome.category_id) {
    yield* invalidateAndRefreshCache({
      cache: CACHE.lessons.category_lesson_list,
      params: { category_id: outcome.category_id }
    });
  }
  yield* CACHE.lessons.text_lesson_info.delete({ lesson_id: id });

  return { deleted: true as const };
});

export const getTextLessonWordMediaData = Effect.fn('getTextLessonWordMediaData')(
  function* (input: { word_id: number; lesson_id: number }) {
    return yield* dbRun('get_text_lesson_word_media_data', async (db) => {
      const word = await db.query.text_lesson_words.findFirst({
        where: (tbl, { eq }) =>
          and(eq(tbl.id, input.word_id), eq(tbl.text_lesson_id, input.lesson_id)),
        columns: { id: true },
        with: {
          image: {
            columns: {
              id: true,
              description: true,
              s3_key: true,
              height: true,
              width: true
            }
          },
          audio: {
            columns: {
              id: true,
              description: true,
              s3_key: true
            }
          }
        }
      });
      return {
        image_asset: word?.image,
        audio_asset: word?.audio
      };
    });
  }
);

export const getTextLessonOptionalAudioData = Effect.fn('getTextLessonOptionalAudioData')(
  function* (input: { lesson_id: number }) {
    return yield* dbRun('get_text_lesson_optional_audio_data', async (db) => {
      const lesson = await db.query.text_lessons.findFirst({
        where: (tbl, { eq }) => eq(tbl.id, input.lesson_id),
        columns: { id: true },
        with: {
          optional_audio: {
            columns: {
              id: true,
              description: true,
              s3_key: true
            }
          }
        }
      });
      return {
        audio_asset: lesson?.optional_audio ?? null
      };
    });
  }
);

export const getTextLessonInfo = Effect.fn('getTextLessonInfo')(function* (input: {
  lesson_id: number;
}) {
  return yield* CACHE.lessons.text_lesson_info.get({ lesson_id: input.lesson_id });
});

/** A lesson with only the gestures of the scripts shown to `user` (admins see every script). */
const getVisibleTextLessonInfo = (
  input: { lesson_id: number },
  user: { role?: string | null } | null | undefined
) =>
  getTextLessonInfo(input).pipe(
    Effect.map((lesson) =>
      lesson
        ? {
            ...lesson,
            gestures: lesson.gestures.filter(({ text_gesture }) =>
              isScriptDisplayed(text_gesture.script_id, user)
            )
          }
        : lesson
    )
  );

const word_text_en_schema = z.string().trim().min(1).max(LESSON_WORD_MEANING_MAX_LENGTH);

const add_text_lesson_route = protectedAdminProcedure
  .input(
    z.object({
      lesson_info: TextLessonsSchemaZod.pick({
        lang_id: true,
        base_word_script_id: true,
        audio_id: true,
        text: true
      }).extend({
        text: z.string().min(1)
      }),
      text_key: z.string().min(1),
      words: TextLessonWordsSchemaZod.omit({
        id: true,
        created_at: true,
        updated_at: true,
        text_lesson_id: true
      })
        .extend({ text_en: word_text_en_schema })
        .array()
    })
  )
  .output(
    z.object({
      id: z.int(),
      uuid: z.uuid(),
      added_word_ids: z.array(z.int())
    })
  )
  .mutation(async ({ input }) => runTrpcEffect(addTextLesson(input)));

const update_text_lesson_route = protectedAdminProcedure
  .input(
    z.object({
      lesson_info: TextLessonsSchemaZod.pick({
        id: true,
        audio_id: true,
        uuid: true
      }).extend({ expected_revision: z.int().positive().optional() }),
      words: TextLessonWordsSchemaZod.omit({
        created_at: true,
        updated_at: true,
        text_lesson_id: true
      })
        .extend({
          id: z.int().optional(),
          text_en: word_text_en_schema
        })
        .array()
    })
  )
  .mutation(async ({ input }) => runTrpcEffect(updateTextLesson(input)));

const delete_text_lesson_route = protectedAdminProcedure
  .input(z.object({ id: z.int(), uuid: z.uuid() }))
  .mutation(async ({ input }) => runTrpcEffect(deleteTextLesson(input)));

const get_text_lesson_word_media_data_route = protectedAdminProcedure
  .input(z.object({ word_id: z.int(), lesson_id: z.int() }))
  .query(async ({ input }) => runTrpcEffect(getTextLessonWordMediaData(input)));

const get_text_lesson_optional_audio_data_route = protectedAdminProcedure
  .input(z.object({ lesson_id: z.int() }))
  .query(async ({ input }) => runTrpcEffect(getTextLessonOptionalAudioData(input)));

const get_text_lesson_info_route = publicProcedure
  .input(z.object({ lesson_id: z.int() }))
  .query(async ({ input, ctx }) => runTrpcEffect(getVisibleTextLessonInfo(input, ctx.user)));

export const text_lessons_router = t.router({
  add_text_lesson: add_text_lesson_route,
  update_text_lesson: update_text_lesson_route,
  delete_text_lesson: delete_text_lesson_route,
  get_text_lesson_word_media_data: get_text_lesson_word_media_data_route,
  get_text_lesson_optional_audio_data: get_text_lesson_optional_audio_data_route,
  categories: lesson_categories_router,
  get_text_lesson_info: get_text_lesson_info_route
});
