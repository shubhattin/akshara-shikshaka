import {
  ACTIVE_IMAGE_JOB_STATUSES,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import type { WordBatchAcceptWord, WordBatchConfig } from '~/agents/word_batch';
import type { ApplyMode, ProposalRow } from '../word/proposal_words';

/**
 * The pictures made for a proposal's words: which one belongs to a word, and what accepting the word
 * does with it. By default that is what the server does by itself (`pickReadyImages` and
 * `linkPendingJobs`), but for a picture made for another meaning than the word has now: it is left
 * out, and the accepted word says so.
 */

/** A picture asked for one of an item's words (`word_batch_proposals[].coupled_images`). */
export type CoupledImage = {
  id: number;
  word_id: number | null;
  word_snapshot: string;
  text_en_snapshot: string;
  prompt_snapshot: string;
  status: WordImageJobStatus;
  transport: ImageTransport;
  image_asset_id: number | null;
  image_s3_key: string | null;
  error: string | null;
  proposal_tool_call_id: string | null;
};

/** What the admin decided about one picture; what is missing is as by default. */
export type ImageDecision = {
  /** Of a finished picture */
  imageChoice?: 'use' | 'skip';
  /** Of one still being made: give it to its word once it is done */
  attachPending?: boolean;
};
/** By image job: a word edited into another one has another picture, and another decision */
export type ImageDecisions = Readonly<Record<number, ImageDecision>>;

/** The part of an accepted word that says what to do with its pictures. */
type ImagePick = Pick<WordBatchAcceptWord, 'image_asset_id' | 'attach_pending_image'>;

/** A picture that can be shown and saved. */
export type ReadyImage = CoupledImage & { image_asset_id: number; image_s3_key: string };

export type ImageSlot =
  | {
      kind: 'ready';
      image: ReadyImage;
      included: boolean;
      /** Why it is not for the admin to include or skip, if so */
      note: string | null;
      /** Its word was given another meaning since */
      staleMeaning: boolean;
      pick: ImagePick;
    }
  | {
      kind: 'active';
      image: CoupledImage;
      included: boolean;
      note: string | null;
      staleMeaning: boolean;
      pick: ImagePick;
    }
  | { kind: 'failed'; image: CoupledImage }
  /** The word gets a picture without one being made */
  | { kind: 'plaque' }
  | { kind: 'reuse'; lessonText: string }
  /** The lesson's word keeps the picture it has */
  | { kind: 'kept' }
  /** One can be made */
  | { kind: 'none' }
  /** Nothing to say: the word is not saved, or never gets a generated picture */
  | { kind: 'hidden' };

const nfc = (word: string) => word.trim().normalize('NFC');
const meaningKey = (text_en: string) => text_en.trim().toLowerCase();

const PLAQUE_ENDING = '-कारः'.normalize('NFC');

/** The word is saved as a letter plaque; one edited into another word is not. */
export const isPlaqueRow = (row: Pick<ProposalRow, 'item' | 'word' | 'wordEdited'>) =>
  row.item.is_letter_plaque === true && (!row.wordEdited || nfc(row.word).endsWith(PLAQUE_ENDING));

const isActive = (status: WordImageJobStatus) =>
  ACTIVE_IMAGE_JOB_STATUSES.some((active) => active === status);

const isReady = (image: CoupledImage): image is ReadyImage =>
  (image.status === 'ready_for_review' || image.status === 'applied') &&
  image.image_asset_id !== null &&
  image.image_s3_key !== null;

type Word = { word: string; text_en: string };

const sameMeaning = (image: CoupledImage, { text_en }: Word) =>
  meaningKey(image.text_en_snapshot) === meaningKey(text_en);

/**
 * The picture of a word: the newest one made for the proposal on show, else for an earlier one, best
 * with the same meaning. One turned down or cancelled is gone, and a failed one only counts when
 * there is no other.
 */
export function coupledImageOf(
  images: readonly CoupledImage[],
  word: Word,
  toolCallId: string | null
): CoupledImage | null {
  const key = nfc(word.word);
  const own = images
    .filter(
      (image) =>
        image.word_snapshot === key &&
        (isReady(image) || isActive(image.status) || image.status === 'failed')
    )
    .sort((a, b) => b.id - a.id);
  const usable = own.filter(({ status }) => status !== 'failed');
  for (const candidates of [usable, own]) {
    const found =
      candidates.find((image) => image.proposal_tool_call_id === toolCallId) ??
      candidates.find((image) => sameMeaning(image, word)) ??
      candidates[0];
    if (found) return found;
  }
  return null;
}

const SKIP: ImagePick = { image_asset_id: null, attach_pending_image: false };

type SlotContext = {
  images: readonly CoupledImage[];
  toolCallId: string | null;
  mode: ApplyMode;
  /** Media of other lessons is reused */
  reuse: boolean;
  /** The lesson's words that have a picture now (NFC) */
  illustrated: ReadonlySet<string>;
  decisions: ImageDecisions;
};

function readySlot(image: ReadyImage, row: ProposalRow, context: SlotContext): ImageSlot {
  const { decisions, mode, illustrated } = context;
  const { imageChoice, attachPending } = decisions[image.id] ?? {};
  const staleMeaning = !sameMeaning(image, row);
  const base = { kind: 'ready' as const, image, staleMeaning };
  if (row.in_lesson && mode === 'append') {
    return { ...base, included: false, note: 'Not saved: the lesson has this word', pick: {} };
  }
  const saved = image.status === 'applied';
  if (saved && illustrated.has(nfc(row.word))) {
    return { ...base, included: true, note: 'Saved with the word', pick: {} };
  }
  // what the server attaches when it is not told
  const automatic = !saved && !illustrated.has(nfc(row.word)) && !staleMeaning;
  // a picture not to be attached once done is not wanted when it is done either
  const decided = imageChoice === undefined ? attachPending : imageChoice === 'use';
  // one saved before is offered again when its word is gone from the lesson
  const again = saved && !row.in_lesson && !staleMeaning;
  const included = decided ?? (automatic || again);
  const chosen = imageChoice !== undefined || !automatic;
  const use: ImagePick = chosen ? { image_asset_id: image.image_asset_id } : {};
  return { ...base, included, note: null, pick: included ? use : SKIP };
}

/** Why a picture still being made cannot follow its word: the word has one by then. */
function pendingNote(row: ProposalRow, { mode, reuse, illustrated }: SlotContext): string | null {
  if (row.in_lesson && mode === 'append') return 'Not saved: the lesson has this word';
  if (illustrated.has(nfc(row.word))) return 'The word keeps the image it has';
  return reuse && row.reusable?.image
    ? `Not needed: reuses the image of ${row.item.cross_lesson_match?.lesson_text ?? 'another lesson'}`
    : null;
}

function activeSlot(image: CoupledImage, row: ProposalRow, context: SlotContext): ImageSlot {
  const staleMeaning = !sameMeaning(image, row);
  const base = { kind: 'active' as const, image, staleMeaning };
  const note = pendingNote(row, context);
  if (note) return { ...base, included: false, note, pick: {} };
  const automatic = !staleMeaning;
  const included = context.decisions[image.id]?.attachPending ?? automatic;
  const follow: ImagePick = automatic ? {} : { attach_pending_image: true };
  // it may be done by the time the words are saved: then it must not be attached either
  return { ...base, included, note: null, pick: included ? follow : SKIP };
}

/** What the word's picture is, and what accepting the word does with it. */
export function imageSlotOf(row: ProposalRow, context: SlotContext): ImageSlot {
  const image = coupledImageOf(context.images, row, context.toolCallId);
  if (image && isReady(image)) return readySlot(image, row, context);
  if (image && isActive(image.status)) return activeSlot(image, row, context);
  if (row.in_lesson && context.mode === 'append') return { kind: 'hidden' };
  if (context.illustrated.has(nfc(row.word))) return { kind: 'kept' };
  if (isPlaqueRow(row)) return { kind: 'plaque' };
  if (context.reuse && row.reusable?.image) {
    return {
      kind: 'reuse',
      lessonText: row.item.cross_lesson_match?.lesson_text ?? 'another lesson'
    };
  }
  if (image) return { kind: 'failed', image };
  // a letter's name is never drawn by the image model
  return nfc(row.word).endsWith(PLAQUE_ENDING) ? { kind: 'hidden' } : { kind: 'none' };
}

/** The part of the accepted word a slot stands for. */
export const imagePick = (slot: ImageSlot | undefined): ImagePick =>
  slot?.kind === 'ready' || slot?.kind === 'active' ? slot.pick : {};

/** The prompt to make the picture again with: about the meaning the word has now. */
export const promptForMeaning = (image: CoupledImage, text_en: string) =>
  sameMeaning(image, { word: image.word_snapshot, text_en }) || text_en.trim() === ''
    ? image.prompt_snapshot
    : image.prompt_snapshot.replace(
        `meaning "${image.text_en_snapshot}"`,
        () => `meaning "${text_en.trim()}"`
      );

// ---------------------------------------------------------------- counts

/** `image_summary` of an item or a batch. */
export type ImageSummary = {
  total: number;
  ready: number;
  active: number;
  applied: number;
  failed: number;
};

/** An item's `image_summary` as its downloaded pictures have it. */
export const summarizeImages = (
  images: readonly { status: WordImageJobStatus }[]
): ImageSummary => ({
  total: images.length,
  ready: images.filter(({ status }) => status === 'ready_for_review').length,
  active: images.filter(({ status }) => isActive(status)).length,
  applied: images.filter(({ status }) => status === 'applied').length,
  failed: images.filter(({ status }) => status === 'failed').length
});

/** The batch makes pictures, or an admin had some made. */
export const hasCoupledImages = (batch: {
  word_config: Pick<WordBatchConfig, 'image_mode'>;
  image_summary: Pick<ImageSummary, 'total'>;
}) => batch.word_config.image_mode === 'on_proposal' || batch.image_summary.total > 0;

/** "On (OpenAI Batch)", for the details of a batch. */
export function imageModeLabel({
  image_mode,
  image_transport
}: Pick<WordBatchConfig, 'image_mode' | 'image_transport'>) {
  if (image_mode === 'none') return 'Off';
  return image_transport === 'instant' ? 'On (Instant)' : 'On (OpenAI Batch)';
}

export type SummaryPart = {
  kind: 'ready' | 'active' | 'applied' | 'failed' | 'idle';
  text: string;
};

/** "18 ready", "6 in batch", "2 failed"; "24/24 applied" once nothing is left to do. */
export function imageSummaryParts(
  { total, ready, active, applied, failed }: ImageSummary,
  transport: ImageTransport
): SummaryPart[] {
  if (total === 0) return [{ kind: 'idle', text: 'none yet' }];
  const settled = ready + active + failed === 0;
  const parts: (SummaryPart & { count: number })[] = [
    { kind: 'ready', count: ready, text: `${ready} ready` },
    {
      kind: 'active',
      count: active,
      text: `${active} ${transport === 'instant' ? 'generating' : 'in batch'}`
    },
    {
      kind: 'applied',
      count: settled ? 1 : applied,
      text: settled ? `${applied}/${total} applied` : `${applied} applied`
    },
    { kind: 'failed', count: failed, text: `${failed} failed` }
  ];
  return parts.flatMap(({ count, ...part }) => (count > 0 ? [part] : []));
}
