import { isTRPCClientError } from '@trpc/client';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import type { AppRouter } from '~/api/trpc_router';
import type { ProcessedRecording } from '~/util/audio_dsp';
import type { AudioUploadFormat } from '~/util/audio_recording';
import type { SearchToken } from '../agents/batches/batch_search';

/** What the audio studio decides without a browser: its queue, its keys and its uploads. */

// ---------------------------------------------------------------- filters

export type AudioStatus = 'missing' | 'recorded' | 'ai';
export type StatusFilter = 'all' | AudioStatus;
export type KindFilter = 'all' | AudioStudioItem['kind'];

export type ItemFilters = { category: CategoryFilter; kind: KindFilter };

export const NO_FILTERS: ItemFilters = { category: 'all', kind: 'all' };

export function statusOf({ audio_type }: Pick<AudioStudioItem, 'audio_type'>): AudioStatus {
  if (audio_type === null) return 'missing';
  return audio_type === 'recorded' ? 'recorded' : 'ai';
}

/** Items by their text in Latin letters, lower case; filled only while it is searched. */
export type RomanTexts = ReadonlyMap<string, string>;

const NO_ROMAN_TEXTS: RomanTexts = new Map();

/** A varṇa is found by itself, a word by any part of it, its meaning or its lesson's varṇa. */
function matchesToken(item: AudioStudioItem, token: SearchToken, roman: string | undefined) {
  const raw = token.raw.toLowerCase();
  const isLessonOf =
    item.lesson_text === token.raw ||
    item.lesson_text_key === token.raw ||
    token.keys.includes(item.lesson_text_key);
  if (isLessonOf || item.text.includes(token.raw)) return true;
  if (item.kind === 'lesson') return false;
  return (
    (item.text_en?.toLowerCase().includes(raw) ?? false) ||
    (roman !== undefined && token.keys.some((key) => roman.includes(key.toLowerCase())))
  );
}

/** Every word of the search has to be found in the item. */
export const matchesSearch = (
  item: AudioStudioItem,
  tokens: readonly SearchToken[],
  romanTexts: RomanTexts = NO_ROMAN_TEXTS
) => tokens.every((token) => matchesToken(item, token, romanTexts.get(item.text)));

export const matchesFilters = (item: AudioStudioItem, { category, kind }: ItemFilters) =>
  matchesCategory(item.category_id, category) && (kind === 'all' || item.kind === kind);

export type Coverage = Record<AudioStatus, number> & { total: number };

export function coverageOf(items: readonly AudioStudioItem[]): Coverage {
  const coverage: Coverage = { total: items.length, recorded: 0, ai: 0, missing: 0 };
  for (const item of items) coverage[statusOf(item)] += 1;
  return coverage;
}

/** `all` and every category of the language, each with how many of its items lack audio. */
export function categoryOptions(items: readonly AudioStudioItem[]) {
  const options = new Map<
    CategoryFilter,
    { value: CategoryFilter; label: string; missing: number }
  >([['all', { value: 'all', label: 'All categories', missing: 0 }]]);
  for (const item of items) {
    const value = item.category_id ?? 'none';
    const option = options.get(value) ?? {
      value,
      label: item.category_name ?? 'Uncategorized',
      missing: 0
    };
    options.set(value, option);
    if (statusOf(item) === 'missing') {
      option.missing += 1;
      const all = options.get('all');
      if (all) all.missing += 1;
    }
  }
  return [...options.values()];
}

// ---------------------------------------------------------------- takes

const SHORT_TAKE_SECONDS = 0.15;

/** What to look into before saving a take. */
export function takeWarnings({
  isNearSilent,
  durationSec
}: Pick<ProcessedRecording, 'isNearSilent' | 'durationSec'>): string[] {
  const warnings: string[] = [];
  if (isNearSilent) {
    warnings.push('Recording sounds silent — check your microphone before saving.');
  }
  if (durationSec !== null && durationSec < SHORT_TAKE_SECONDS) {
    warnings.push(
      `Very short recording (< ${SHORT_TAKE_SECONDS}s) — check playback before saving.`
    );
  }
  return warnings;
}

// ---------------------------------------------------------------- uploads

export type TakeClip = { blob: Blob; format: AudioUploadFormat };

/** A recording that is not saved yet, on its way to the varṇa or word it was made for. */
export type UploadTake = {
  id: string;
  /** As it was when the take was saved */
  item: AudioStudioItem;
  clip: TakeClip;
  /** Object URL of the clip */
  url: string;
  /** Also for the same word in other lessons, where it has no audio */
  reuse: boolean;
  status: 'waiting' | 'uploading' | 'failed';
  error: string | null;
  /** Its file in storage, once there: a retry only has to put it on the item */
  uploadedS3Key: string | null;
};

export type UploadState = {
  takes: readonly UploadTake[];
  /** Items recorded since the page was opened, with the status they had before */
  before: ReadonlyMap<string, AudioStatus>;
  saved: ReadonlySet<string>;
  /** Takes saved since the page was opened */
  savedCount: number;
};

export type UploadAction =
  | { type: 'enqueue'; take: UploadTake }
  | { type: 'start' | 'retry' | 'confirm' | 'discard'; id: string }
  | { type: 'uploaded'; id: string; s3_key: string }
  /** `fileGone`: the server deleted the file, so a retry has to upload it again */
  | { type: 'fail'; id: string; error: string; fileGone?: boolean }
  | { type: 'retry_all' };

export const NO_UPLOADS: UploadState = {
  takes: [],
  before: new Map(),
  saved: new Set(),
  savedCount: 0
};

const withStatus = (
  state: UploadState,
  matches: (take: UploadTake) => boolean,
  change: Partial<Pick<UploadTake, 'status' | 'error' | 'uploadedS3Key'>>
): UploadState => ({
  ...state,
  takes: state.takes.map((take) => (matches(take) ? { ...take, ...change } : take))
});

function withoutTake(state: UploadState, id: string): UploadState {
  const dropped = state.takes.find((take) => take.id === id);
  const takes = state.takes.filter((take) => take.id !== id);
  const key = dropped?.item.key;
  if (key === undefined || state.saved.has(key) || takes.some((take) => take.item.key === key)) {
    return { ...state, takes };
  }
  const before = new Map(state.before);
  before.delete(key);
  return { ...state, takes, before };
}

function failTake(
  state: UploadState,
  { id, error, fileGone = false }: Extract<UploadAction, { type: 'fail' }>
): UploadState {
  const index = state.takes.findIndex((take) => take.id === id);
  const key = state.takes[index]?.item.key;
  // recorded again meanwhile: only the newer take still matters
  if (state.takes.slice(index + 1).some((take) => take.item.key === key)) {
    return withoutTake(state, id);
  }
  const failed = withStatus(state, (take) => take.id === id, { status: 'failed', error });
  return fileGone ? withStatus(failed, (take) => take.id === id, { uploadedS3Key: null }) : failed;
}

export function uploadReducer(state: UploadState, action: UploadAction): UploadState {
  switch (action.type) {
    case 'enqueue': {
      const { take } = action;
      const { key } = take.item;
      return {
        ...state,
        // a newer take replaces those of the item that are not being sent
        takes: [
          ...state.takes.filter(({ item, status }) => item.key !== key || status === 'uploading'),
          take
        ],
        before: state.before.has(key)
          ? state.before
          : new Map(state.before).set(key, statusOf(take.item))
      };
    }
    case 'start':
      return withStatus(state, ({ id }) => id === action.id, { status: 'uploading', error: null });
    case 'fail':
      return failTake(state, action);
    case 'uploaded':
      return withStatus(state, ({ id }) => id === action.id, { uploadedS3Key: action.s3_key });
    case 'retry':
      return withStatus(state, ({ id, status }) => id === action.id && status === 'failed', {
        status: 'waiting',
        error: null
      });
    case 'retry_all':
      return withStatus(state, ({ status }) => status === 'failed', {
        status: 'waiting',
        error: null
      });
    case 'confirm': {
      const take = state.takes.find(({ id }) => id === action.id);
      if (!take) return state;
      return {
        ...state,
        takes: state.takes.filter(({ id }) => id !== action.id),
        saved: new Set(state.saved).add(take.item.key),
        savedCount: state.savedCount + 1
      };
    }
    case 'discard':
      return withoutTake(state, action.id);
  }
}

/** Did the server answer with this error? Otherwise it is unknown what became of the request. */
export const isServerAnswer = (error: Error) =>
  isTRPCClientError<AppRouter>(error) && Boolean(error.data?.code);

/** The server has this file on an audio already: an earlier try got through, its answer did not. */
const isSavedAlready = (error: Error) =>
  isTRPCClientError<AppRouter>(error) && error.data?.code === 'CONFLICT';

/**
 * Uploads a take, unless an earlier try did, and puts it on its item. Null when an earlier try had
 * done that too.
 */
export async function deliverTake<Saved>(
  { uploadedS3Key }: Pick<UploadTake, 'uploadedS3Key'>,
  steps: {
    upload: () => Promise<string>;
    onUploaded: (s3_key: string) => void;
    attach: (s3_key: string) => Promise<Saved>;
  }
): Promise<Saved | null> {
  let s3_key = uploadedS3Key;
  if (s3_key === null) {
    s3_key = await steps.upload();
    steps.onUploaded(s3_key);
  }
  try {
    return await steps.attach(s3_key);
  } catch (error) {
    if (error instanceof Error && isSavedAlready(error)) return null;
    throw error;
  }
}

/** What `fetch` says in Chrome, Firefox and Safari when there is no answer. */
const NETWORK_FAILURE = /failed to fetch|networkerror|load failed|(network|internet) connection/i;

const isNetworkFailure = ({ name, message }: Error) =>
  name === 'TypeError' && NETWORK_FAILURE.test(message);

/** Why a take was not saved, for the speaker. */
export function uploadFailureMessage(error: Error, isOnline: boolean): string {
  const errors = error.cause instanceof Error ? [error, error.cause] : [error];
  if (errors.some(({ name }) => name === 'TimeoutError' || name === 'AbortError')) {
    return 'It took too long.';
  }
  const isOffline = !isOnline && !isServerAnswer(error);
  if (isOffline || errors.some(isNetworkFailure)) return 'No connection.';
  return error.message || 'The upload failed.';
}

export const UPLOAD_CONCURRENCY = 2;

/** Takes to send now, oldest first; two of the same item never at once, so that the newer wins. */
export function startableTakes(takes: readonly UploadTake[]): UploadTake[] {
  const uploading = takes.filter(({ status }) => status === 'uploading');
  const busy = new Set(uploading.map(({ item }) => item.key));
  return takes
    .filter(({ status, item }) => status === 'waiting' && !busy.has(item.key))
    .slice(0, Math.max(0, UPLOAD_CONCURRENCY - uploading.length));
}

export type TakePhase = 'idle' | 'starting' | 'recording' | 'processing' | 'ready';

/** Is there a recording that only this page has? */
export const hasUnsavedWork = (takes: readonly UploadTake[], phase: TakePhase) =>
  takes.length > 0 || phase === 'recording' || phase === 'processing' || phase === 'ready';

/** The server compares words in either normalization. */
const wordKey = ({ lang_id, text }: AudioStudioItem) =>
  `${lang_id}|${text.trim().normalize('NFC')}`;

const getsSameWord = (item: AudioStudioItem, words: ReadonlySet<string>) =>
  item.kind === 'word' && item.audio_type === null && words.has(wordKey(item));

/** Items with nothing left to record: done since the page was opened, or about to get a take. */
export function settledKeys(items: readonly AudioStudioItem[], uploads: UploadState): Set<string> {
  const queued = new Set(uploads.takes.map(({ item }) => item.key));
  const words = new Set(
    uploads.takes
      .filter(({ item, reuse }) => reuse && item.kind === 'word')
      .map(({ item }) => wordKey(item))
  );
  return new Set(
    items
      .filter(
        (item) =>
          queued.has(item.key) ||
          (uploads.saved.has(item.key) && item.audio_type !== null) ||
          getsSameWord(item, words)
      )
      .map(({ key }) => key)
  );
}

type SavedAudio = { audio_id: number; s3_key: string; description: string };

/** The items with a take that was just saved, as the server will list them. */
export function withSavedTake(
  items: readonly AudioStudioItem[],
  { item: target, reuse }: Pick<UploadTake, 'item' | 'reuse'>,
  audio: SavedAudio,
  now: Date
): AudioStudioItem[] {
  const words = new Set(reuse && target.kind === 'word' ? [wordKey(target)] : []);
  return items.map((item) =>
    item.key === target.key || getsSameWord(item, words)
      ? {
          ...item,
          audio_id: audio.audio_id,
          audio_s3_key: audio.s3_key,
          audio_type: 'recorded',
          audio_description: audio.description,
          audio_updated_at: now
        }
      : item
  );
}

// ---------------------------------------------------------------- queue

/**
 * The items to go through. One recorded since the page was opened also keeps the place it had by its
 * status before: the queue does not shift under the speaker as takes are saved, and Previous finds
 * it again.
 */
export const studioQueue = (
  items: readonly AudioStudioItem[],
  {
    filters,
    status,
    before
  }: { filters: ItemFilters; status: StatusFilter } & Pick<UploadState, 'before'>
): AudioStudioItem[] =>
  items.filter(
    (item) =>
      matchesFilters(item, filters) &&
      (status === 'all' || statusOf(item) === status || before.get(item.key) === status)
  );

type QueuePosition = {
  /** Every item of the language, in order */
  items: readonly AudioStudioItem[];
  queue: readonly AudioStudioItem[];
  /** The item on stage, which need not be in the queue */
  from: string | null;
};

const indicesByKey = (items: readonly AudioStudioItem[]) =>
  new Map(items.map(({ key }, index) => [key, index]));

/** The queue's next or previous item, seen from where the one on stage stands in the language. */
export function stepKey(
  { items, queue, from }: QueuePosition,
  direction: 'next' | 'prev'
): string | null {
  const indices = indicesByKey(items);
  const here = from === null ? undefined : indices.get(from);
  if (here === undefined) return queue.at(direction === 'next' ? 0 : -1)?.key ?? null;
  const at = ({ key }: AudioStudioItem) => indices.get(key) ?? -1;
  const step =
    direction === 'next'
      ? queue.find((item) => at(item) > here)
      : queue.filter((item) => at(item) < here).at(-1);
  return step?.key ?? null;
}

/** Where to go after a take: the next item left to record, then those skipped; null when done. */
export function advanceKey(
  { items, queue, from }: QueuePosition,
  settled: ReadonlySet<string>
): string | null {
  const open = queue.filter(({ key }) => key !== from && !settled.has(key));
  return stepKey({ items, queue: open, from }, 'next') ?? open[0]?.key ?? null;
}

// ---------------------------------------------------------------- keyboard

export type StudioKeyAction = 'record' | 'stop' | 'play' | 'redo' | 'save' | 'next' | 'prev';

export type StudioKeyInput = {
  key: string;
  repeat: boolean;
  /** Handled already, or part of composing text */
  taken: boolean;
  hasModifier: boolean;
  isTyping: boolean;
  /** In a dialog, menu or list opened over the page */
  inPopup: boolean;
  /** On a button, link or switch, which Space and Enter press */
  onControl: boolean;
  /** Among tabs, which the arrow keys move through */
  ownsArrows: boolean;
  can: Readonly<Record<StudioKeyAction, boolean>>;
};

const ACTIONS_BY_KEY = new Map<string, readonly StudioKeyAction[]>([
  [' ', ['stop', 'record']],
  ['enter', ['save']],
  ['p', ['play']],
  ['r', ['redo']],
  ['j', ['next']],
  ['k', ['prev']],
  ['arrowright', ['next']],
  ['arrowleft', ['prev']]
]);

export function resolveStudioKey(input: StudioKeyInput): StudioKeyAction | null {
  if (input.repeat || input.taken || input.hasModifier || input.isTyping || input.inPopup) {
    return null;
  }
  const key = input.key.toLowerCase();
  if (input.onControl && (key === ' ' || key === 'enter')) return null;
  if (input.ownsArrows && key.startsWith('arrow')) return null;
  return ACTIONS_BY_KEY.get(key)?.find((action) => input.can[action]) ?? null;
}
