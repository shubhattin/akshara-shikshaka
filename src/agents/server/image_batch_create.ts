import { Effect } from 'effect';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { agent_batches, text_lesson_words, text_lessons, word_image_jobs } from '~/db/schema';
import {
  DEFAULT_IMAGE_BATCH_CONFIG,
  IMAGE_BATCH_INSTANT_PARALLELISM,
  type CreateImageBatchInput,
  type ImageBatchConfig
} from '~/agents/image_batch';
import { dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError } from '~/effect/errors';
import { OPENAI_BATCH_IMAGE_MODEL } from '~/effect/openai_batch';
import { QStashPublisher } from '~/effect/qstash';
import { refreshLessonCache } from './apply_lesson_words';
import { dispatchImageJobs } from './image_dispatch';
import {
  activeImageJobs,
  carryProposalsOver,
  isPlaqueWord,
  newImageJob,
  type NewImageJob
} from './image_jobs';
import { crossLessonMatch, selectCrossLessonWords } from './lessons';

/** Starting an image batch: which of the words picked get a picture, and from where. */

type LessonWord = {
  id: number;
  word: string;
  text_en: string;
  image_id: number | null;
  lesson_id: number;
  lang_id: number;
  script_id: number;
};

/**
 * The words picked, in the order they were picked. Their lessons are locked first, all in one
 * order, so no save of their words interleaves.
 */
async function lockWords(tx: DbTransaction, wordIds: readonly number[]): Promise<LessonWord[]> {
  await tx
    .select({ id: text_lessons.id })
    .from(text_lessons)
    .where(
      inArray(
        text_lessons.id,
        tx
          .select({ id: text_lesson_words.text_lesson_id })
          .from(text_lesson_words)
          .where(inArray(text_lesson_words.id, [...wordIds]))
      )
    )
    .orderBy(asc(text_lessons.id))
    .for('update');
  const rows = await tx
    .select({
      id: text_lesson_words.id,
      word: text_lesson_words.word,
      text_en: text_lesson_words.text_en,
      image_id: text_lesson_words.image_id,
      lesson_id: text_lessons.id,
      lang_id: text_lessons.lang_id,
      script_id: text_lessons.base_word_script_id
    })
    .from(text_lesson_words)
    .innerJoin(text_lessons, eq(text_lessons.id, text_lesson_words.text_lesson_id))
    .where(inArray(text_lesson_words.id, [...wordIds]));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return wordIds.flatMap((id) => byId.get(id) ?? []);
}

/** Words whose picture is being made already, in this batch or anywhere else. */
async function wordsBeingDrawn(tx: DbTransaction, words: readonly LessonWord[]) {
  if (words.length === 0) return new Set<number | null>();
  const rows = await tx
    .select({ word_id: word_image_jobs.word_id })
    .from(word_image_jobs)
    .where(
      and(
        inArray(
          word_image_jobs.word_id,
          words.map(({ id }) => id)
        ),
        activeImageJobs
      )
    );
  return new Set(rows.map(({ word_id }) => word_id));
}

/** The picture the same word has in another lesson, for words without one. */
async function reusableImages(tx: DbTransaction, words: readonly LessonWord[]) {
  const found = new Map<number, number>();
  const lacking = words.filter(({ image_id }) => image_id === null);
  for (const langId of new Set(lacking.map(({ lang_id }) => lang_id))) {
    const ofLang = lacking.filter(({ lang_id }) => lang_id === langId);
    const rows = await selectCrossLessonWords(tx, {
      langId,
      words: ofLang.map(({ word }) => word.trim())
    });
    for (const word of ofLang) {
      const elsewhere = rows.filter(({ lesson_id }) => lesson_id !== word.lesson_id);
      const match = crossLessonMatch(elsewhere, { word: word.word.trim(), text_en: word.text_en });
      if (match?.image_id != null) found.set(word.id, match.image_id);
    }
  }
  return found;
}

/** Sort the words out: which are left out and why, which reuse a picture, which need a new one. */
async function planBatch(tx: DbTransaction, wordIds: readonly number[], config: ImageBatchConfig) {
  const words = await lockWords(tx, wordIds);
  const active = await wordsBeingDrawn(tx, words);
  const plan = { plaques: 0, blankMeaning: 0, active: 0 };
  const wanted: LessonWord[] = [];
  for (const word of words) {
    if (config.skip_plaques && isPlaqueWord(word.word)) plan.plaques++;
    // the meaning decides what is drawn
    else if (word.text_en.trim() === '') plan.blankMeaning++;
    else if (active.has(word.id)) plan.active++;
    else wanted.push(word);
  }
  const reused = config.reuse_cross_lesson_images
    ? await reusableImages(tx, wanted)
    : new Map<number, number>();
  return { ...plan, wanted, reused };
}

/** Give words the pictures of the same words elsewhere, as one save of each lesson. */
async function applyReusedImages(
  tx: DbTransaction,
  words: readonly LessonWord[],
  reused: ReadonlyMap<number, number>
): Promise<number[]> {
  const taking = words.filter(({ id }) => reused.has(id));
  for (const { id } of taking) {
    await tx
      .update(text_lesson_words)
      .set({ image_id: reused.get(id) ?? null })
      .where(eq(text_lesson_words.id, id));
  }
  const lessonIds = [...new Set(taking.map(({ lesson_id }) => lesson_id))];
  if (lessonIds.length > 0) {
    const lessons = await tx
      .update(text_lessons)
      .set({ revision: sql`${text_lessons.revision} + 1` })
      .where(inArray(text_lessons.id, lessonIds))
      .returning({ id: text_lessons.id, revision: text_lessons.revision });
    for (const { id, revision } of lessons) {
      await carryProposalsOver(tx, { lessonId: id, revision });
    }
  }
  return lessonIds;
}

type Skipped = { plaques: number; blankMeaning: number; active: number };

const nothingToMake = ({ plaques, blankMeaning, active }: Skipped) => {
  const reasons = [
    plaques > 0 ? `${plaques} letter plaques` : '',
    blankMeaning > 0 ? `${blankMeaning} without an English meaning` : '',
    active > 0 ? `${active} already being generated` : ''
  ].filter(Boolean);
  return BadRequestError.make({
    message:
      reasons.length === 0
        ? 'None of these words exist'
        : `No image to generate: ${reasons.join(', ')}`
  });
};

/**
 * Start an image batch: one job per word that needs a picture. A word whose picture exists in
 * another lesson takes that one at no cost. Refused, storing nothing, when no word is left.
 */
export const createImageBatch = Effect.fn('image_batches.create')(function* (
  input: CreateImageBatchInput,
  userId: string
) {
  // no public URL to deliver to: refuse before anything is stored
  const qstash = yield* QStashPublisher;
  yield* qstash.ready;
  const config = input.image_config ?? DEFAULT_IMAGE_BATCH_CONFIG;
  const wordIds = [...new Set(input.word_ids)];

  const created = yield* dbTransaction('image_batches.create', async (tx) => {
    const plan = await planBatch(tx, wordIds, config);
    if (plan.wanted.length === 0) return { ok: false as const, skipped: plan };
    const [batch] = await tx
      .insert(agent_batches)
      .values({
        kind: 'image',
        title: input.title,
        user_id: userId,
        model: OPENAI_BATCH_IMAGE_MODEL,
        prompt: '',
        auto_accept: input.auto_apply,
        image_config: config,
        parallelism: IMAGE_BATCH_INSTANT_PARALLELISM
      })
      .returning({ id: agent_batches.id });
    const batchId = batch!.id;
    const jobs = plan.wanted.map((word): NewImageJob => {
      const job = newImageJob({
        word: word.word,
        textEn: word.text_en,
        langId: word.lang_id,
        scriptId: word.script_id,
        transport: config.transport,
        lessonId: word.lesson_id,
        origin: {
          batch_id: batchId,
          word_id: word.id,
          auto_apply: input.auto_apply,
          initial_image_id: word.image_id
        }
      });
      const reusedId = plan.reused.get(word.id);
      if (reusedId === undefined) return job;
      return {
        ...job,
        status: input.auto_apply ? 'applied' : 'ready_for_review',
        image_asset_id: reusedId,
        finished_at: new Date()
      };
    });
    const inserted = await tx
      .insert(word_image_jobs)
      .values(jobs)
      // a job for the word that slipped in since the look above
      .onConflictDoNothing()
      .returning({
        id: word_image_jobs.id,
        batch_id: word_image_jobs.batch_id,
        transport: word_image_jobs.transport,
        status: word_image_jobs.status
      });
    const lessonIds = input.auto_apply ? await applyReusedImages(tx, plan.wanted, plan.reused) : [];
    const waiting = inserted.filter(({ status }) => status === 'staged' || status === 'queued');
    return {
      ok: true as const,
      batchId,
      waiting,
      lessonIds,
      reused: plan.reused.size,
      skipped: { ...plan, active: plan.active + jobs.length - inserted.length }
    };
  });
  if (!created.ok) return yield* Effect.fail(nothingToMake(created.skipped));

  yield* Effect.forEach(created.lessonIds, refreshLessonCache, { concurrency: 8, discard: true });
  // the batch is stored from here on: what cannot be sent now is told on its jobs
  const { submitted_batches } = yield* dispatchImageJobs(created.waiting, {
    drainBatchId: input.flush_immediately ? created.batchId : undefined
  });
  return {
    batch_id: created.batchId,
    queued_count: created.waiting.length,
    reused_count: created.reused,
    skipped_plaques: created.skipped.plaques,
    skipped_blank_meaning: created.skipped.blankMeaning,
    skipped_active: created.skipped.active,
    flushed_batches: submitted_batches
  };
});
