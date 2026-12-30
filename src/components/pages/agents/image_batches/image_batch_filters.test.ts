import { describe, expect, it } from 'vitest';
import type { ImageTransport, WordImageJobStatus } from '~/agents/image_batch';
import { MAX_IMAGE_BATCH_WORDS } from '~/agents/image_batch';
import { batchTabOf, parseBatchTab } from '../batches/batch_kind';
import {
  asBatchState,
  autoTab,
  autoTitle,
  canBulkApprove,
  canRegenerate,
  canRetry,
  canRetryUncertain,
  comparisonOf,
  estimateLabel,
  filterPickerWords,
  formatImageCost,
  imageBatchGroup,
  imageToLoad,
  isReused,
  isUncertainSubmission,
  jobOfWord,
  listPollInterval,
  matchImageBatch,
  nextCheckLabel,
  pickerCounts,
  planSelection,
  pollInterval,
  queueBlocked,
  skippedSummary,
  startBlocked,
  suggestsFlush,
  wasReplacedSince,
  type ImageJobCounts,
  type PickableWord,
  type PickerFilters
} from './image_batch_filters';

let ids = 0;
const word = (over: Partial<PickableWord> = {}): PickableWord => ({
  word_id: ++ids,
  lesson_text: 'ग',
  lesson_text_key: 'ga-key',
  category_id: 1,
  category_name: 'Vyañjana',
  word: 'गजः',
  text_en: 'Elephant',
  image_id: null,
  stale_image: false,
  is_plaque: false,
  active_job: null,
  ...over
});
const token = (raw: string, keys: string[] = []) => ({ raw, keys });
const filters = (over: Partial<PickerFilters> = {}): PickerFilters => ({
  coverage: 'all',
  category: 'all',
  hideActive: false,
  tokens: [],
  ...over
});
const counts = (over: Partial<ImageJobCounts> = {}): ImageJobCounts => ({
  staged: 0,
  queued: 0,
  submitted: 0,
  processing: 0,
  ready_for_review: 0,
  applied: 0,
  rejected: 0,
  failed: 0,
  cancelled: 0,
  ...over
});

describe('batch kind', () => {
  it('knows the Images tab', () => {
    expect(parseBatchTab('images')).toBe('images');
    expect(batchTabOf(undefined, 'images')).toBe('images');
  });
});

describe('word picker', () => {
  const missing = word();
  const stale = word({ word: 'गृहम्', text_en: 'House', image_id: 5, stale_image: true });
  const fine = word({ word: 'गौः', text_en: 'Cow', image_id: 6, category_id: null });
  const busy = word({ word: 'गिरिः', text_en: 'Hill', active_job: { status: 'staged' } });
  const all = [missing, stale, fine, busy];

  it('narrows by image, category and running jobs', () => {
    expect(filterPickerWords(all, filters({ coverage: 'missing' }))).toEqual([missing, busy]);
    expect(filterPickerWords(all, filters({ coverage: 'missing', hideActive: true }))).toEqual([
      missing
    ]);
    expect(filterPickerWords(all, filters({ coverage: 'stale' }))).toEqual([stale]);
    expect(filterPickerWords(all, filters({ category: 'none' }))).toEqual([fine]);
  });

  it('searches the word, its meaning and its lesson, every part of the search', () => {
    const found = (...tokens: ReturnType<typeof token>[]) =>
      filterPickerWords(all, filters({ tokens }));
    expect(found(token('गज'))).toEqual([missing]);
    expect(found(token('ELEPH'))).toEqual([missing]);
    expect(found(token('ga', ['ga-key']))).toHaveLength(4);
    expect(found(token('ga', ['ga-key']), token('hill'))).toEqual([busy]);
    expect(found(token('nothing'))).toEqual([]);
  });

  it('finds a word typed in another Unicode form', () => {
    const composed = word({ word: 'ऩ'.normalize('NFC') });
    expect(
      filterPickerWords([composed], filters({ tokens: [token('ऩ'.normalize('NFD'))] }))
    ).toEqual([composed]);
  });

  it('counts each choice under the other filters', () => {
    const result = pickerCounts(all, filters({ coverage: 'missing', hideActive: true }));
    expect(result.coverage).toEqual({ missing: 1, stale: 1, all: 3 });
    expect(result.hiddenActive).toBe(1);
    expect(result.categories.map(({ value, count }) => [value, count])).toEqual([
      ['all', 1],
      [1, 1],
      // still offered, though it has nothing missing
      ['none', 0]
    ]);
  });
});

describe('what a selection makes', () => {
  const picked = [
    word(),
    word({ is_plaque: true }),
    word({ text_en: '  ' }),
    word({ active_job: { status: 'submitted' } }),
    // waiting for review is no obstacle to another image
    word({ active_job: { status: 'ready_for_review' } })
  ];

  it('leaves out what the server leaves out', () => {
    const plan = planSelection(picked, { skip_plaques: true });
    expect(plan).toEqual({ images: 2, plaques: 1, blankMeaning: 1, active: 1 });
    expect(skippedSummary(plan)).toBe(
      '1 plaque skipped · 1 without a meaning · 1 already on the way'
    );
    expect(planSelection(picked, { skip_plaques: false }).images).toBe(3);
  });

  it('says why it cannot start', () => {
    const plan = planSelection([word({ is_plaque: true })], { skip_plaques: true });
    expect(startBlocked(0, planSelection([], { skip_plaques: true }))).toContain('Select');
    expect(startBlocked(1, plan)).toBe('No image to make: 1 plaque skipped.');
    expect(startBlocked(MAX_IMAGE_BATCH_WORDS + 1, { ...plan, images: 501 })).toContain('at most');
    expect(startBlocked(5, planSelection(picked, { skip_plaques: true }))).toBeNull();
  });

  it('sends small batches together with others', () => {
    expect(suggestsFlush(9)).toBe(false);
    expect(suggestsFlush(10)).toBe(true);
  });

  it('names the batch after language and categories, within the title limit', () => {
    expect(autoTitle('Hindi', [], 0)).toBe('');
    expect(autoTitle('Hindi', [word()], 1)).toBe('Hindi · Vyañjana · 1 image');
    const many = ['a', 'b', null].map((category_name) => word({ category_name }));
    expect(autoTitle('Hindi', many, 3)).toBe('Hindi · 3 categories · 3 images');
    const long = autoTitle('Hindi', [word({ category_name: 'x'.repeat(200) })], 12);
    expect(long).toHaveLength(120);
    expect(long.endsWith(' · 12 images')).toBe(true);
  });
});

describe('cost', () => {
  it('shows fractions of a cent only for small sums', () => {
    expect(formatImageCost(0)).toBe('$0.00');
    expect(formatImageCost(0.0082)).toBe('$0.008');
    expect(formatImageCost(0.328)).toBe('$0.33');
    expect(formatImageCost(0.0999)).toBe('$0.10');
  });

  it('estimates instant at twice the batch price', () => {
    expect(estimateLabel(100, 'openai_batch')).toBe('~$0.82');
    expect(estimateLabel(100, 'instant')).toBe('~$1.64');
  });
});

describe('batches', () => {
  it('is open while images are made, wait for review or failed', () => {
    const open = (over: Partial<ImageJobCounts>, cancelled_at: Date | null = null) =>
      imageBatchGroup({ ...counts(over), cancelled_at });
    expect(open({ staged: 1 })).toBe('open');
    expect(open({ ready_for_review: 1 })).toBe('open');
    expect(open({ failed: 1 })).toBe('open');
    expect(open({ failed: 1 }, new Date())).toBe('completed');
    expect(open({ applied: 3 })).toBe('completed');
    expect(
      asBatchState({
        ...counts({ staged: 1, queued: 2, submitted: 3, processing: 4 }),
        cancelled_at: null
      })
    ).toMatchObject({ queued: 3, running: 7 });
  });

  it('runs again once images of a cancelled batch are made again', () => {
    const cancelled_at = new Date();
    const restarted = { ...counts({ staged: 1, cancelled: 4 }), cancelled_at };
    expect(asBatchState(restarted)).toMatchObject({ cancelled_at: null, queued: 1 });
    expect(imageBatchGroup(restarted)).toBe('open');
    const settled = { ...counts({ applied: 1, cancelled: 4 }), cancelled_at };
    expect(asBatchState(settled).cancelled_at).toBe(cancelled_at);
    expect(imageBatchGroup(settled)).toBe('completed');
  });

  it('matches a word past the ones on the card, ringing only those on it', () => {
    const batch = {
      title: 'Sanskrit',
      previews: [{ job_id: 7, word: 'गजः' }],
      words: ['गजः', 'ऩरः'.normalize('NFC')]
    };
    expect(matchImageBatch(batch, [token('ऩर'.normalize('NFD'))])).toEqual({
      matches: true,
      matchedIds: new Set()
    });
    expect(matchImageBatch(batch, [token('गज'), token('ऩर')])).toEqual({
      matches: true,
      matchedIds: new Set([7])
    });
    expect(matchImageBatch(batch, [token('गज'), token('कपि')]).matches).toBe(false);
  });

  it('matches the title or a word on the card', () => {
    const batch = { title: 'Sanskrit · Svara', previews: [{ job_id: 7, word: 'गजः' }] };
    expect(matchImageBatch(batch, [token('svara'), token('गज')])).toEqual({
      matches: true,
      matchedIds: new Set([7])
    });
    expect(matchImageBatch(batch, [token('svara'), token('नर')]).matches).toBe(false);
  });

  it('polls less often while everything is at OpenAI', () => {
    expect(pollInterval(counts({ applied: 2 }))).toBe(false);
    expect(pollInterval(counts({ submitted: 2 }))).toBe(30_000);
    expect(pollInterval(counts({ staged: 1, submitted: 2 }))).toBe(30_000);
    expect(pollInterval(counts({ submitted: 2, processing: 1 }))).toBe(5000);
    expect(pollInterval(counts({ staged: 2, queued: 1 }))).toBe(5000);
  });

  it('polls a list as often as its busiest batch needs', () => {
    const done = counts({ applied: 2 });
    const atOpenAi = counts({ submitted: 2 });
    expect(listPollInterval([])).toBe(false);
    expect(listPollInterval([done])).toBe(false);
    expect(listPollInterval([done, atOpenAi])).toBe(30_000);
    expect(listPollInterval([atOpenAi, counts({ queued: 1 }), done])).toBe(5000);
  });

  it('opens on what needs a look', () => {
    expect(autoTab(counts({ ready_for_review: 1, staged: 4 }), false, false)).toBe('review');
    expect(autoTab(counts({ applied: 1 }), false, true)).toBe('review');
    expect(autoTab(counts({ applied: 1, submitted: 1 }), true, false)).toBe('queue');
    expect(autoTab(counts({ applied: 1, failed: 1 }), true, false)).toBe('done');
    expect(autoTab(counts({ failed: 1 }), true, false)).toBe('queue');
    expect(autoTab(counts({ applied: 1 }), true, false)).toBe('done');
  });
});

describe('jobs', () => {
  const job = (
    status: WordImageJobStatus,
    over: Partial<{
      transport: ImageTransport;
      stuck: boolean;
      word_id: number | null;
      error_code: string | null;
    }> = {}
  ) => ({
    status,
    transport: 'openai_batch' as const,
    stuck: false,
    word_id: 1,
    error_code: null,
    ...over
  });

  it('keeps those OpenAI may have already out of a plain retry', () => {
    for (const error_code of ['submission_failed', 'submission_lost']) {
      const uncertain = job('failed', { error_code });
      expect(isUncertainSubmission(uncertain)).toBe(true);
      expect(canRetry(uncertain)).toBe(false);
      expect(canRetryUncertain(uncertain)).toBe(true);
      expect(canRetryUncertain({ ...uncertain, word_id: null })).toBe(false);
      expect(canRetryUncertain({ ...uncertain, status: 'staged' })).toBe(false);
      // one by one it can be made again, after a warning
      expect(canRegenerate(uncertain)).toBe(true);
    }
    const refused = job('failed', { error_code: 'moderation_blocked' });
    expect(isUncertainSubmission(refused)).toBe(false);
    expect(canRetry(refused)).toBe(true);
    expect(canRetryUncertain(refused)).toBe(false);
  });

  it('can be retried once failed, cancelled, or stuck outside OpenAI', () => {
    expect(canRetry(job('failed'))).toBe(true);
    expect(canRetry(job('cancelled'))).toBe(true);
    expect(canRetry(job('processing', { stuck: true, transport: 'instant' }))).toBe(true);
    expect(canRetry(job('processing', { stuck: true }))).toBe(false);
    expect(canRetry(job('failed', { word_id: null }))).toBe(false);
  });

  it('can be regenerated unless an image is on its way or the word is gone', () => {
    expect(canRegenerate(job('applied'))).toBe(true);
    expect(canRegenerate(job('rejected'))).toBe(true);
    expect(canRegenerate(job('submitted'))).toBe(false);
    expect(canRegenerate(job('processing', { stuck: true }))).toBe(true);
    expect(canRegenerate(job('applied', { word_id: null }))).toBe(false);
  });

  it('leaves images with a note out of a bulk approval', () => {
    const ready = { status: 'ready_for_review' as const, word_id: 1, error: null };
    expect(canBulkApprove(ready)).toBe(true);
    expect(canBulkApprove({ ...ready, error: 'The word changed' })).toBe(false);
    expect(canBulkApprove({ ...ready, word_id: null })).toBe(false);
    expect(canBulkApprove({ ...ready, status: 'applied' })).toBe(false);
  });

  it('tells copied images from generated ones', () => {
    expect(isReused({ image_s3_key: 'a.webp', cost: 0 })).toBe(true);
    expect(isReused({ image_s3_key: 'a.webp', cost: 0.0082 })).toBe(false);
    expect(isReused({ image_s3_key: null, cost: 0 })).toBe(false);
  });

  it('compares a new image with the one on the word, an applied one with the one before', () => {
    const ready = {
      status: 'ready_for_review' as const,
      image_asset_id: 2,
      current_image_id: 1,
      current_image_s3_key: 'old',
      replaced_image_s3_key: null
    };
    expect(comparisonOf(ready)).toEqual({ s3_key: 'old', label: 'Current', ownLabel: 'New' });
    expect(comparisonOf({ ...ready, current_image_id: 2 })).toBeNull();
    expect(comparisonOf({ ...ready, current_image_s3_key: null })).toBeNull();
    const applied = {
      ...ready,
      status: 'applied' as const,
      current_image_id: 2,
      replaced_image_s3_key: 'before'
    };
    expect(comparisonOf(applied)).toMatchObject({ s3_key: 'before', label: 'Before' });
    expect(wasReplacedSince(applied)).toBe(false);
    expect(wasReplacedSince({ ...applied, current_image_id: 9 })).toBe(true);
  });

  it('says when OpenAI is asked next', () => {
    const now = Date.parse('2026-12-30T10:00:00Z');
    const after = (seconds: number) => new Date(now + seconds * 1000);
    expect(nextCheckLabel(null, now)).toBeNull();
    expect(nextCheckLabel(after(-60), now)).toBe('any moment now');
    expect(nextCheckLabel(after(61), now)).toBe('in 1 minute');
    expect(nextCheckLabel(after(1800), now)).toBe('in 30 minutes');
  });
});

describe('the lesson editor', () => {
  const saved = [{ id: 1, word: 'गजः', text_en: 'Elephant' }];

  it('queues a word only as it is saved', () => {
    expect(queueBlocked({ word: 'गजः', text_en: 'Elephant' }, saved)).toContain('Save the lesson');
    expect(queueBlocked({ id: 1, word: 'गजः', text_en: ' ' }, saved)).toContain('meaning');
    expect(queueBlocked({ id: 1, word: 'गजः', text_en: 'Tusker' }, saved)).toContain('Save your');
    expect(queueBlocked({ id: 2, word: 'गजः', text_en: 'Elephant' }, saved)).toContain('Save your');
    expect(queueBlocked({ id: 1, word: 'गजः ', text_en: 'Elephant' }, saved)).toBeNull();
    expect(queueBlocked({ id: 1, word: 'गजः', text_en: 'Elephant' }, null)).toBeNull();
  });

  it('puts an applied image into the editor only when nothing else changed', () => {
    const job = { status: 'applied' as const, image_asset_id: 9, image_s3_key: 'a.webp' };
    const base = { lessonRevision: 6, editorRevision: 5, baseImageId: null };
    const image = { image_asset_id: 9, image_s3_key: 'a.webp' };
    expect(imageToLoad(job, base)).toEqual(image);
    expect(imageToLoad(job, { ...base, baseImageId: 4 })).toEqual(image);
    expect(imageToLoad(job, { ...base, lessonRevision: 7 })).toBeNull();
    // had it before: the lesson was changed in another way since
    expect(imageToLoad(job, { ...base, baseImageId: 9 })).toBeNull();
    expect(imageToLoad({ ...job, image_s3_key: null }, base)).toBeNull();
    expect(imageToLoad({ ...job, status: 'ready_for_review' }, base)).toBeNull();
  });

  it('follows the image on its way before a newer finished one', () => {
    const jobs = [
      { id: 3, word_id: 2, status: 'staged' as const },
      { id: 2, word_id: 1, status: 'failed' as const },
      { id: 1, word_id: 1, status: 'submitted' as const }
    ];
    expect(jobOfWord(jobs, 1)?.id).toBe(1);
    expect(jobOfWord(jobs.slice(0, 2), 1)?.id).toBe(2);
    expect(jobOfWord(jobs, undefined)).toBeNull();
  });
});
