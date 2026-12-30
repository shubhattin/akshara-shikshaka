import { TRPCClientError } from '@trpc/client';
import { describe, expect, it, vi } from 'vitest';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { audioStudioQuery, parseAudioStudioSearch } from './audio_studio_search';
import {
  NO_FILTERS,
  NO_UPLOADS,
  advanceKey,
  categoryOptions,
  coverageOf,
  deliverTake,
  hasUnsavedWork,
  isServerAnswer,
  matchesFilters,
  matchesSearch,
  resolveStudioKey,
  settledKeys,
  startableTakes,
  stepKey,
  studioQueue,
  takeWarnings,
  uploadFailureMessage,
  uploadReducer,
  withSavedTake,
  type StudioKeyInput,
  type UploadAction,
  type UploadState,
  type UploadTake
} from './audio_studio_state';

const AUDIO = {
  recorded: { audio_id: 1, audio_s3_key: 'a.wav', audio_type: 'recorded' },
  ai_generated: { audio_id: 2, audio_s3_key: 'b.opus', audio_type: 'ai_generated' }
} as const;

type AudioKind = keyof typeof AUDIO | null;

const lesson = (id: number, text: string, key: string, audio: AudioKind = null) =>
  ({
    key: `lesson:${id}`,
    kind: 'lesson',
    lesson_id: id,
    lesson_text: text,
    lesson_text_key: key,
    lesson_revision: 1,
    lang_id: 2,
    base_word_script_id: 1,
    category_id: 10,
    category_name: 'Vyañjana',
    word_id: null,
    text,
    text_en: null,
    image_s3_key: null,
    audio_id: null,
    audio_s3_key: null,
    audio_type: null,
    audio_description: null,
    audio_updated_at: null,
    ...(audio ? AUDIO[audio] : undefined)
  }) satisfies AudioStudioItem;

const word = (
  of: AudioStudioItem,
  id: number,
  text: string,
  text_en: string,
  audio: AudioKind = null
): AudioStudioItem => ({
  ...of,
  key: `word:${id}`,
  kind: 'word',
  word_id: id,
  text,
  text_en,
  audio_id: null,
  audio_s3_key: null,
  audio_type: null,
  ...(audio ? AUDIO[audio] : undefined)
});

const ka = lesson(1, 'क', 'ka', 'recorded');
const kamala = word(ka, 11, 'कमलम्', 'lotus');
const eka = word(ka, 12, 'एकः', 'one', 'ai_generated');
const ma: AudioStudioItem = { ...lesson(2, 'म', 'ma'), category_id: null, category_name: null };
const kamalaAgain = word(ma, 21, 'कमलम्', 'lotus');
const matsya = word(ma, 22, 'मत्स्यः', 'fish');
const items = [ka, kamala, eka, ma, kamalaAgain, matsya];
const keysOf = (list: readonly AudioStudioItem[]) => list.map(({ key }) => key);

const takeOf = (item: AudioStudioItem, id = `take-${item.key}`, reuse = true): UploadTake => ({
  id,
  item,
  clip: { blob: new Blob(['x']), format: 'wav' },
  url: `blob:${id}`,
  reuse,
  status: 'waiting',
  error: null,
  uploadedS3Key: null
});
const enqueue = (take: UploadTake): UploadAction => ({ type: 'enqueue', take });
const run = (actions: readonly UploadAction[], from: UploadState = NO_UPLOADS) =>
  actions.reduce(uploadReducer, from);

describe('search params', () => {
  it('reads what it writes, and drops what is invalid', () => {
    const search = { tab: 'studio', lang: 2, item: 'word:12' } as const;
    expect(audioStudioQuery(search)).toBe('?lang=2&item=word%3A12');
    expect(parseAudioStudioSearch({ lang: '2', item: 'word:12' })).toEqual({
      tab: undefined,
      lang: 2,
      item: 'word:12'
    });
    expect(audioStudioQuery({ tab: 'review', item: 'word:12' })).toBe('?tab=review');
    expect(audioStudioQuery({})).toBe('');
    expect(parseAudioStudioSearch({ tab: 'x', lang: 0, item: 'word:0' })).toEqual({});
  });
});

describe('filters', () => {
  const listed = (filters: Parameters<typeof matchesFilters>[1]) =>
    keysOf(items.filter((item) => matchesFilters(item, filters)));

  it('narrows by category, also to lessons without one', () => {
    expect(listed({ category: 10, kind: 'all' })).toEqual(['lesson:1', 'word:11', 'word:12']);
    expect(listed({ category: 'none', kind: 'all' })).toEqual(['lesson:2', 'word:21', 'word:22']);
  });

  it('narrows by kind', () => {
    expect(listed({ category: 'all', kind: 'lesson' })).toEqual(['lesson:1', 'lesson:2']);
    expect(listed({ category: 10, kind: 'word' })).toEqual(['word:11', 'word:12']);
  });

  it('narrows by audio status', () => {
    const queue = (status: Parameters<typeof studioQueue>[1]['status']) =>
      keysOf(studioQueue(items, { filters: NO_FILTERS, status, before: new Map() }));
    expect(queue('missing')).toEqual(['word:11', 'lesson:2', 'word:21', 'word:22']);
    expect(queue('ai')).toEqual(['word:12']);
    expect(queue('recorded')).toEqual(['lesson:1']);
    expect(queue('all')).toHaveLength(6);
  });

  it('counts the coverage', () => {
    expect(coverageOf(items)).toEqual({ total: 6, recorded: 1, ai: 1, missing: 4 });
    expect(coverageOf([])).toEqual({ total: 0, recorded: 0, ai: 0, missing: 0 });
    expect(categoryOptions(items)).toEqual([
      { value: 'all', label: 'All categories', missing: 4 },
      { value: 10, label: 'Vyañjana', missing: 1 },
      { value: 'none', label: 'Uncategorized', missing: 3 }
    ]);
  });
});

describe('matchesSearch', () => {
  const roman = new Map([
    ['कमलम्', 'kamalam'],
    ['एकः', 'ekah'],
    ['मत्स्यः', 'matsyah']
  ]);
  const find = (...tokens: { raw: string; keys?: string[] }[]) =>
    keysOf(
      items.filter((item) =>
        matchesSearch(
          item,
          tokens.map(({ raw, keys = [] }) => ({ raw, keys })),
          roman
        )
      )
    );

  it('finds everything without a search', () => {
    expect(find()).toHaveLength(6);
  });
  it('finds native text, and all of the lesson it is', () => {
    expect(find({ raw: 'मत्' })).toEqual(['word:22']);
    expect(find({ raw: 'म' })).toEqual(['word:11', 'lesson:2', 'word:21', 'word:22']);
  });
  it('finds words by their meaning, whatever its case', () => {
    expect(find({ raw: 'Lotus' })).toEqual(['word:11', 'word:21']);
  });
  it('finds words typed in Latin letters', () => {
    expect(find({ raw: 'kamala', keys: ['kamala'] })).toEqual(['word:11', 'word:21']);
  });
  it('finds a varṇa by its key only', () => {
    expect(find({ raw: 'maa', keys: ['mA'] })).not.toContain('lesson:2');
    expect(find({ raw: 'ma', keys: ['ma'] })).toContain('lesson:2');
  });
  it('needs every word of the search', () => {
    expect(find({ raw: 'lotus' }, { raw: 'म' })).toEqual(['word:11', 'word:21']);
    expect(find({ raw: 'lotus' }, { raw: 'fish' })).toEqual([]);
  });
});

describe('resolveStudioKey', () => {
  const ready: StudioKeyInput = {
    key: ' ',
    repeat: false,
    taken: false,
    hasModifier: false,
    isTyping: false,
    inPopup: false,
    onControl: false,
    ownsArrows: false,
    can: { record: true, stop: false, play: true, redo: true, save: true, next: true, prev: true }
  };
  const press = (key: string, input: Partial<StudioKeyInput> = {}) =>
    resolveStudioKey({ ...ready, key, ...input });
  const KEYS = [' ', 'p', 'r', 'Enter', 'j', 'k', 'ArrowRight', 'ArrowLeft'];

  it('resolves every shortcut, in either case', () => {
    expect(KEYS.map((key) => press(key))).toEqual([
      'record',
      'play',
      'redo',
      'save',
      'next',
      'prev',
      'next',
      'prev'
    ]);
    expect(press('J')).toBe('next');
    expect(press('x')).toBeNull();
  });

  it('stops with Space while recording', () => {
    expect(press(' ', { can: { ...ready.can, record: false, stop: true } })).toBe('stop');
  });

  it.each([
    ['typing', { isTyping: true }],
    ['a modifier is held', { hasModifier: true }],
    ['the key repeats', { repeat: true }],
    ['something else handled it', { taken: true }],
    ['a dialog is open', { inPopup: true }]
  ])('ignores every key when %s', (_, input) => {
    expect(KEYS.map((key) => press(key, input))).toEqual(KEYS.map(() => null));
  });

  it('leaves Space and Enter to a focused button, and the arrows to tabs', () => {
    expect(press(' ', { onControl: true })).toBeNull();
    expect(press('Enter', { onControl: true })).toBeNull();
    expect(press('j', { onControl: true })).toBe('next');
    expect(press('ArrowRight', { ownsArrows: true })).toBeNull();
    expect(press('j', { ownsArrows: true })).toBe('next');
  });

  it('does nothing that is not available', () => {
    const can = {
      record: false,
      stop: false,
      play: false,
      redo: false,
      save: false,
      next: false,
      prev: false
    };
    expect(KEYS.map((key) => press(key, { can }))).toEqual(KEYS.map(() => null));
  });
});

describe('uploads', () => {
  const failed = (take: UploadTake): UploadAction[] => [
    enqueue(take),
    { type: 'start', id: take.id },
    { type: 'fail', id: take.id, error: 'No connection.' }
  ];

  it('sends two takes at a time, oldest first', () => {
    const [a, b, c] = [takeOf(kamala), takeOf(ma), takeOf(matsya)];
    let state = run([enqueue(a), enqueue(b), enqueue(c)]);
    expect(startableTakes(state.takes).map(({ id }) => id)).toEqual([a.id, b.id]);
    state = run(
      [
        { type: 'start', id: a.id },
        { type: 'start', id: b.id }
      ],
      state
    );
    expect(startableTakes(state.takes)).toEqual([]);
    state = run([{ type: 'confirm', id: a.id }], state);
    expect(startableTakes(state.takes).map(({ id }) => id)).toEqual([c.id]);
  });

  it('keeps a failed take until it is retried and confirmed', () => {
    const take = takeOf(kamala);
    let state = run(failed(take));
    expect(state.takes).toMatchObject([{ status: 'failed', error: 'No connection.' }]);
    expect(state.takes[0]?.clip.blob).toBe(take.clip.blob);
    expect(startableTakes(state.takes)).toEqual([]);

    state = run([{ type: 'retry', id: take.id }], state);
    expect(state.takes).toMatchObject([{ status: 'waiting', error: null }]);
    state = run(
      [
        { type: 'start', id: take.id },
        { type: 'confirm', id: take.id }
      ],
      state
    );
    expect(state).toMatchObject({ takes: [], savedCount: 1 });
    expect(state.saved.has(kamala.key)).toBe(true);
  });

  it('retries all that failed, and only those', () => {
    const uploading = takeOf(eka);
    const state = run([
      ...failed(takeOf(kamala)),
      ...failed(takeOf(ma)),
      enqueue(uploading),
      { type: 'start', id: uploading.id },
      { type: 'retry_all' }
    ]);
    expect(state.takes.map(({ status }) => status)).toEqual(['waiting', 'waiting', 'uploading']);
  });

  it('forgets a discarded take, so that its item is to be recorded again', () => {
    const take = takeOf(kamala);
    const state = run([...failed(take), { type: 'discard', id: take.id }]);
    expect(state).toEqual(NO_UPLOADS);
    expect(settledKeys(items, state).size).toBe(0);
  });

  it('lets a newer take of the item replace one that is not being sent', () => {
    const newer = takeOf(kamala, 'newer');
    expect(run([...failed(takeOf(kamala)), enqueue(newer)]).takes).toEqual([newer]);
  });

  it('sends a newer take only after the one under way, and drops that if it fails', () => {
    const [older, newer] = [takeOf(kamala, 'older'), takeOf(kamala, 'newer')];
    const state = run([enqueue(older), { type: 'start', id: older.id }, enqueue(newer)]);
    expect(startableTakes(state.takes)).toEqual([]);
    const after = run([{ type: 'fail', id: older.id, error: 'x' }], state);
    expect(after.takes).toEqual([newer]);
    expect(after.before.get(kamala.key)).toBe('missing');
    expect(startableTakes(after.takes)).toEqual([newer]);
  });

  it('knows when there is a recording only the page has', () => {
    expect(hasUnsavedWork([], 'idle')).toBe(false);
    expect(hasUnsavedWork([], 'starting')).toBe(false);
    expect(hasUnsavedWork([], 'recording')).toBe(true);
    expect(hasUnsavedWork([], 'processing')).toBe(true);
    expect(hasUnsavedWork([], 'ready')).toBe(true);
    expect(hasUnsavedWork(run(failed(takeOf(kamala))).takes, 'idle')).toBe(true);
    expect(hasUnsavedWork([takeOf(kamala)], 'idle')).toBe(true);
  });

  it('shows a saved take on its item, and on the same word where it had none', () => {
    const audio = { audio_id: 9, s3_key: 'new.wav', description: 'कमलम् (kamalam)' };
    const recorded = (reuse: boolean) =>
      keysOf(
        withSavedTake(items, takeOf(kamala, 'take', reuse), audio, new Date()).filter(
          ({ audio_id }) => audio_id === 9
        )
      );
    expect(recorded(true)).toEqual(['word:11', 'word:21']);
    expect(recorded(false)).toEqual(['word:11']);
  });
});

/** What the client throws when the server answered with this error. */
const answered = (code: string, message = code) =>
  TRPCClientError.from({ error: { message, code: -32603, data: { code } } });
/** What it throws when there was no answer. */
const unanswered = (cause: Error) => TRPCClientError.from(cause);

describe('retrying an upload', () => {
  const stepsOf = (attach: () => Promise<string>) => ({
    upload: vi.fn(async () => 'new.wav'),
    onUploaded: vi.fn(),
    attach: vi.fn(attach)
  });
  const uploaded = (error: Error) => {
    const take = takeOf(kamala);
    return run([
      enqueue(take),
      { type: 'start', id: take.id },
      { type: 'uploaded', id: take.id, s3_key: 'new.wav' },
      { type: 'fail', id: take.id, error: 'x', fileGone: isServerAnswer(error) },
      { type: 'retry', id: take.id }
    ]).takes[0];
  };

  it('uploads a take once, and notes its file before putting it on the item', async () => {
    const steps = stepsOf(async () => 'saved');
    await expect(deliverTake(takeOf(kamala), steps)).resolves.toBe('saved');
    expect(steps.upload).toHaveBeenCalledOnce();
    expect(steps.attach).toHaveBeenCalledWith('new.wav');
    expect(steps.onUploaded.mock.invocationCallOrder[0]).toBeLessThan(
      steps.attach.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('sends the same file again when there was no answer', async () => {
    const take = uploaded(unanswered(new TypeError('Failed to fetch')));
    expect(take).toMatchObject({ status: 'waiting', error: null, uploadedS3Key: 'new.wav' });
    const steps = stepsOf(async () => 'saved');
    await deliverTake(take!, steps);
    expect(steps.upload).not.toHaveBeenCalled();
    expect(steps.attach).toHaveBeenCalledExactlyOnceWith('new.wav');
  });

  it('uploads again when the server refused the take, as it deleted the file', () => {
    expect(uploaded(answered('INTERNAL_SERVER_ERROR'))?.uploadedS3Key).toBeNull();
    expect(uploaded(answered('NOT_FOUND'))?.uploadedS3Key).toBeNull();
  });

  it('takes a file that is saved already for a success', async () => {
    const steps = stepsOf(async () => {
      throw answered('CONFLICT', 'This recording is saved already');
    });
    const take = { ...takeOf(kamala), uploadedS3Key: 'new.wav' };
    await expect(deliverTake(take, steps)).resolves.toBeNull();
    const state = run([enqueue(take), { type: 'confirm', id: take.id }]);
    expect(state).toMatchObject({ takes: [], savedCount: 1 });
  });

  it('passes every other failure on', async () => {
    const errors = [answered('NOT_FOUND'), unanswered(new TypeError('Failed to fetch'))];
    for (const error of errors) {
      const steps = stepsOf(async () => {
        throw error;
      });
      await expect(deliverTake(takeOf(kamala), steps)).rejects.toBe(error);
    }
  });
});

describe('uploadFailureMessage', () => {
  it.each([
    ['Chrome', new TypeError('Failed to fetch')],
    ['Firefox', new TypeError('NetworkError when attempting to fetch resource.')],
    ['Safari', new TypeError('Load failed')]
  ])('says when there is no connection, in %s', (_, cause) => {
    expect(uploadFailureMessage(cause, true)).toBe('No connection.');
    expect(uploadFailureMessage(unanswered(cause), true)).toBe('No connection.');
    expect(uploadFailureMessage(new Error('could not reach storage', { cause }), true)).toBe(
      'No connection.'
    );
  });

  it('does not blame the connection for a bug or an answer', () => {
    const bug = new TypeError('x is not a function');
    expect(uploadFailureMessage(bug, true)).toBe('x is not a function');
    expect(uploadFailureMessage(bug, false)).toBe('No connection.');
    expect(uploadFailureMessage(answered('NOT_FOUND', 'Word not found'), false)).toBe(
      'Word not found'
    );
  });

  it('tells a timeout', () => {
    const cause = new DOMException('signal timed out', 'TimeoutError');
    expect(uploadFailureMessage(new Error('failed', { cause }), true)).toBe('It took too long.');
  });
});

describe('takeWarnings', () => {
  it('warns of silent and of very short takes', () => {
    const warnings = (isNearSilent: boolean, durationSec: number | null) =>
      takeWarnings({ isNearSilent, durationSec }).map((warning) => warning.split(' —')[0]);
    expect(warnings(false, 1.2)).toEqual([]);
    expect(warnings(false, 0.15)).toEqual([]);
    expect(warnings(false, null)).toEqual([]);
    expect(warnings(true, 1.2)).toEqual(['Recording sounds silent']);
    expect(warnings(false, 0.14)).toEqual(['Very short recording (< 0.15s)']);
  });
});

describe('queue', () => {
  const missing = (list: readonly AudioStudioItem[], state: UploadState) =>
    studioQueue(list, { filters: NO_FILTERS, status: 'missing', before: state.before });
  const queue = missing(items, NO_UPLOADS);

  it('steps through the queue, from an item outside of it too', () => {
    const step = (from: string | null, direction: 'next' | 'prev') =>
      stepKey({ items, queue, from }, direction);
    expect(step('word:11', 'next')).toBe('lesson:2');
    expect(step('word:11', 'prev')).toBeNull();
    expect(step('word:22', 'next')).toBeNull();
    // word:12 has audio
    expect(step('word:12', 'next')).toBe('lesson:2');
    expect(step('word:12', 'prev')).toBe('word:11');
    expect(step(null, 'next')).toBe('word:11');
    expect(step(null, 'prev')).toBe('word:22');
  });

  it('advances past items with a take, and the same word it will be reused for', () => {
    const state = run([enqueue(takeOf(ma)), enqueue(takeOf(kamala))]);
    const settled = settledKeys(items, state);
    expect([...settled].sort()).toEqual(['lesson:2', 'word:11', 'word:21']);
    expect(advanceKey({ items, queue, from: 'word:11' }, settled)).toBe('word:22');
  });

  it('does not count on reuse when it is off', () => {
    const settled = settledKeys(items, run([enqueue(takeOf(kamala, 'take', false))]));
    expect(advanceKey({ items, queue, from: 'word:11' }, settled)).toBe('lesson:2');
    expect(settled.has('word:21')).toBe(false);
  });

  it('comes back for what was skipped, then is done', () => {
    const settled = settledKeys(items, run([enqueue(takeOf(matsya))]));
    expect(advanceKey({ items, queue, from: 'word:22' }, settled)).toBe('word:11');
    expect(advanceKey({ items, queue, from: 'word:22' }, new Set(keysOf(queue)))).toBeNull();
  });

  it('keeps the place of an item once it is saved, until its audio is removed', () => {
    const take = takeOf(ma);
    const state = run([enqueue(take), { type: 'confirm', id: take.id }]);
    const audio = { audio_id: 9, s3_key: 'new.wav', description: 'म (ma)' };
    const saved = withSavedTake(items, take, audio, new Date());
    expect(keysOf(missing(saved, state))).toEqual(keysOf(queue));
    expect(settledKeys(saved, state)).toEqual(new Set(['lesson:2']));
    // removed in the review: to be recorded again
    expect(settledKeys(items, state).size).toBe(0);
    expect(keysOf(missing(items, state))).toContain('lesson:2');
  });
});
