import { z } from 'zod';
import { Effect } from 'effect';
import { and, asc, count, desc, eq, ilike } from 'drizzle-orm';
import { audio_assets } from '~/db/schema';
import {
  AUDIO_DESCRIPTION_MAX_LENGTH,
  assertValidAudioS3Key,
  attach_existing_audio_schema,
  attach_recorded_audio_schema,
  attachExistingAudio,
  attachRecordedAudio,
  buildAudioDescription,
  buildAudioS3Key,
  buildRecordedAudioS3Key,
  discardRecording,
  getAudioStudioOverview,
  insertRecordedAudio,
  lockAudioKey,
  recordingSavedAlready
} from '~/agents/server/audio_studio';
import { refreshLessonCache } from '~/agents/server/apply_lesson_words';
import { AiProvider, VoiceTypeEnum, type VoiceType } from '~/effect/ai';
import {
  AUDIO_FORMAT_CONTENT_TYPE,
  AUDIO_UPLOAD_FORMATS,
  ObjectStorage,
  type AudioUploadFormat
} from '~/effect/storage';
import { dbRun, dbTransaction } from '~/effect/database';
import { DatabaseError } from '~/effect/errors';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { t, protectedAdminProcedure } from '../trpc_init';
import { runTrpcEffect } from '~/effect/run';
import { dev_delay } from '~/tools/delay';

export const uploadAudioAsset = Effect.fn('uploadAudioAsset')(function* (input: {
  lang_id?: number | null;
  text: string;
  text_key: string;
  voice: VoiceType;
  voice_language: string;
}) {
  const ai = yield* AiProvider;
  const storage = yield* ObjectStorage;

  const start_time = Date.now();
  yield* Effect.logInfo('generating audio');

  const audioBuffer = yield* ai.generateSpeech({
    text: input.text,
    instructions:
      `Speak in a cheerful and friendly tone. Slowly and clearly. The accent of speech should be Indian. ` +
      `The Text is in ${input.voice_language} language. The word is ${input.text} (${input.text_key}).`,
    voice: input.voice
  });
  yield* Effect.logInfo('audio generated');

  const { fileBuffer, fileType } = audioBuffer;
  const s3_key = buildAudioS3Key(input, fileType);

  yield* storage.uploadAssetFile(s3_key, fileBuffer);
  yield* Effect.logInfo('audio uploaded', { s3_key });

  const description = buildAudioDescription(input);

  const result = yield* dbRun('insert_audio_asset', async (db) => {
    const [row] = await db
      .insert(audio_assets)
      .values({
        description,
        lang_id: input.lang_id,
        s3_key,
        type: 'ai_generated'
      })
      .returning();
    return row;
  }).pipe(
    Effect.tapError(() => storage.deleteAssetFile(s3_key).pipe(Effect.catch(() => Effect.void)))
  );

  if (!result) {
    yield* storage.deleteAssetFile(s3_key).pipe(Effect.catch(() => Effect.void));
    return yield* Effect.fail(
      DatabaseError.make({
        operation: 'insert_audio_asset',
        cause: new Error('Insert returned no row')
      })
    );
  }

  return {
    id: result.id,
    description,
    s3_key,
    type: 'ai_generated' as const,
    time_ms: Date.now() - start_time
  };
});

export const deleteAudioAsset = Effect.fn('deleteAudioAsset')(function* (input: { id: number }) {
  const storage = yield* ObjectStorage;

  const result = yield* dbRun('find_audio_asset', async (db) =>
    db.query.audio_assets.findFirst({
      where: (tbl) => eq(tbl.id, input.id),
      columns: {
        s3_key: true,
        id: true
      },
      with: {
        optional_lessons: {
          columns: {
            id: true
          }
        },
        words: {
          columns: {
            id: true
          },
          with: {
            lesson: {
              columns: {
                id: true
              }
            }
          }
        }
      }
    })
  );

  if (!result) {
    return {
      deleted: false as const,
      err_code: 'audio_asset_not_found' as const
    };
  }

  // Database delete is source of truth; S3 delete is best-effort after success.
  yield* dbRun('delete_audio_asset', async (db) => {
    await db.delete(audio_assets).where(eq(audio_assets.id, input.id));
  });

  yield* storage.deleteAssetFile(result.s3_key).pipe(
    Effect.tapError((error) =>
      reportSwallowedEffect(error, 'storage.delete').pipe(
        Effect.flatMap(() =>
          Effect.logWarning('audio S3 delete failed after DB delete', { error, key: result.s3_key })
        )
      )
    ),
    Effect.catch(() => Effect.void)
  );

  const lesson_ids = new Set<number>();
  result.optional_lessons.forEach((lesson) => lesson_ids.add(lesson.id));
  result.words.forEach((word) => lesson_ids.add(word.lesson.id));

  // reports a failing cache instead of failing: the audio is deleted already
  yield* Effect.forEach(lesson_ids, refreshLessonCache, { concurrency: 4, discard: true });

  return { deleted: true as const };
});

/** Where the browser uploads a recording to, and the content type it has to send it with. */
export const getAudioUploadUrl = Effect.fn('getAudioUploadUrl')(function* (input: {
  lang_id?: number | null;
  text_key: string;
  format?: AudioUploadFormat;
}) {
  const storage = yield* ObjectStorage;
  const format = input.format ?? 'webm';
  const content_type = AUDIO_FORMAT_CONTENT_TYPE[format];
  const s3_key = buildRecordedAudioS3Key({ ...input, format });
  const upload_url = yield* storage.getAudioAssetUploadUrl(s3_key, content_type);
  return { upload_url, s3_key, content_type };
});

/** Add an uploaded recording to the library; the file goes if that fails. */
export const completeAudioUpload = Effect.fn('completeAudioUpload')(function* (input: {
  lang_id?: number | null;
  text: string;
  text_key: string;
  s3_key: string;
}) {
  const { lang_id, s3_key } = input;
  yield* assertValidAudioS3Key(s3_key);
  const description = buildAudioDescription(input);
  const audio = yield* dbTransaction('complete_upload_audio_asset', async (tx) => {
    await lockAudioKey(tx, s3_key);
    return insertRecordedAudio(tx, { description, lang_id, s3_key });
  }).pipe(
    Effect.flatMap((row) => (row ? Effect.succeed(row) : Effect.fail(recordingSavedAlready()))),
    Effect.tapError(() => discardRecording(s3_key))
  );
  return {
    completed: true as const,
    id: audio.id,
    s3_key,
    description,
    type: 'recorded' as const
  };
});

const list_audio_assets_route = protectedAdminProcedure
  .input(
    z.object({
      search_text: z.string().optional(),
      sort_by: z.enum(['created_at', 'updated_at']).optional(),
      order_by: z.enum(['asc', 'desc']).optional().prefault('desc'),
      page: z.int().min(1),
      limit: z.int().min(1),
      lang_id: z.int().optional().nullable()
    })
  )
  .query(async ({ input }) => {
    await dev_delay(400);
    return runTrpcEffect(
      Effect.gen(function* () {
        const whereClause = (() => {
          const conds = [];
          const trimmed = input.search_text?.trim();
          if (trimmed && trimmed.length > 0) {
            conds.push(ilike(audio_assets.description, `%${trimmed}%`));
          }
          if (input.lang_id !== null && input.lang_id !== undefined) {
            conds.push(eq(audio_assets.lang_id, input.lang_id));
          }
          return and(...conds);
        })();
        const offset = (input.page - 1) * input.limit;

        const countEffect = dbRun('count_audio_assets', async (db) =>
          db
            .select({ count: count() })
            .from(audio_assets)
            .where(whereClause ?? undefined)
        );
        const listEffect = dbRun('list_audio_assets', async (db) =>
          db
            .select({
              id: audio_assets.id,
              description: audio_assets.description,
              type: audio_assets.type,
              lang_id: audio_assets.lang_id,
              s3_key: audio_assets.s3_key,
              created_at: audio_assets.created_at,
              updated_at: audio_assets.updated_at
            })
            .from(audio_assets)
            .where(whereClause ?? undefined)
            .orderBy(() => [
              (input.order_by === 'asc' ? asc : desc)(
                (input.sort_by ?? 'created_at') === 'updated_at'
                  ? audio_assets.updated_at
                  : audio_assets.created_at
              )
            ])
            .limit(input.limit)
            .offset(offset)
        );

        const [countResult, list] = yield* Effect.all([countEffect, listEffect], {
          concurrency: 2
        });
        const total = Number(countResult[0]?.count ?? 0);
        const pageCount = Math.max(1, Math.ceil(total / input.limit));
        return {
          list,
          total,
          page: input.page,
          pageCount,
          hasPrev: input.page > 1,
          hasNext: input.page < pageCount
        };
      })
    );
  });

const make_upload_audio_asset_route = protectedAdminProcedure
  .input(
    z.object({
      lang_id: z.int().optional().nullable(),
      text: z.string(),
      text_key: z.string(),
      voice: VoiceTypeEnum,
      voice_language: z.string()
    })
  )
  .mutation(async ({ input }) => {
    await dev_delay(400);
    return runTrpcEffect(uploadAudioAsset(input));
  });

const delete_audio_asset_route = protectedAdminProcedure
  .input(z.object({ id: z.int() }))
  .mutation(async ({ input }) => runTrpcEffect(deleteAudioAsset(input)));

const get_upload_audio_asset_url_route = protectedAdminProcedure
  .input(
    z.object({
      lang_id: z.int().optional().nullable(),
      text: z.string(),
      text_key: z.string(),
      format: z.enum(AUDIO_UPLOAD_FORMATS).optional()
    })
  )
  .mutation(async ({ input }) => runTrpcEffect(getAudioUploadUrl(input)));

const complete_upload_audio_asset_route = protectedAdminProcedure
  .input(
    z.object({
      lang_id: z.int().optional().nullable(),
      text: z.string(),
      text_key: z.string(),
      s3_key: z.string()
    })
  )
  .mutation(async ({ input }) => runTrpcEffect(completeAudioUpload(input)));

export const update_audio_asset_schema = z.object({
  id: z.int(),
  description: z.string().trim().max(AUDIO_DESCRIPTION_MAX_LENGTH),
  lang_id: z.int().optional().nullable()
});

const update_audio_asset_route = protectedAdminProcedure
  .input(update_audio_asset_schema)
  .mutation(async ({ input: { id, description, lang_id } }) =>
    runTrpcEffect(
      Effect.gen(function* () {
        yield* dbRun('update_audio_asset', async (db) => {
          await db
            .update(audio_assets)
            .set({ description, lang_id })
            .where(eq(audio_assets.id, id));
        });
        return { updated: true as const };
      })
    )
  );

const audio_studio_overview_route = protectedAdminProcedure
  .input(z.object({ lang_id: z.int().positive().optional() }).optional())
  .query(async ({ input }) => runTrpcEffect(getAudioStudioOverview(input)));

const attach_recorded_audio_route = protectedAdminProcedure
  .input(attach_recorded_audio_schema)
  .mutation(async ({ input }) => runTrpcEffect(attachRecordedAudio(input)));

const attach_existing_audio_route = protectedAdminProcedure
  .input(attach_existing_audio_schema)
  .mutation(async ({ input }) => runTrpcEffect(attachExistingAudio(input)));

export const audio_assets_router = t.router({
  list_audio_assets: list_audio_assets_route,
  upload_audio_asset: make_upload_audio_asset_route,
  delete_audio_asset: delete_audio_asset_route,
  update_audio_asset: update_audio_asset_route,
  get_upload_audio_asset_url: get_upload_audio_asset_url_route,
  complete_upload_audio_asset: complete_upload_audio_asset_route,
  audio_studio_overview: audio_studio_overview_route,
  attach_recorded_audio: attach_recorded_audio_route,
  attach_existing_audio: attach_existing_audio_route
});
