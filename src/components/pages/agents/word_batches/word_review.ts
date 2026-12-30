import type { WordBatchAcceptWord } from '~/agents/word_batch';
import type {
  ProposeLessonWordsOutput,
  ValidatedWordProposalItem
} from '~/agents/word_creator/schemas';
import {
  appliedSummary,
  planApply,
  proposalRows,
  type ApplyMode,
  type ApplyPlan,
  type ProposalRow,
  type WordEdits
} from '../word/proposal_words';
import {
  imagePick,
  imageSlotOf,
  isPlaqueRow,
  summarizeImages,
  type CoupledImage,
  type ImageDecisions,
  type ImageSlot,
  type ImageSummary
} from './coupled_image';

/** Reviewing the proposals of a word batch: what accepting saves, and stepping through lessons. */

/** Another lesson of the batch, still to review, proposing the same word. */
export type AlsoProposed = {
  item_id: number;
  lesson_id: number;
  lesson_text: string;
  recommended: boolean;
};

export type BatchProposal = Pick<ProposeLessonWordsOutput, 'lesson_text'> & {
  words: (ValidatedWordProposalItem & { also_proposed_in: AlsoProposed[] })[];
};

export type ReviewableItem = {
  proposal: BatchProposal;
  existing_words: readonly { word: string; text_en: string; image_id?: number | null }[];
  tool_call_id?: string | null;
  /** Pictures made for the words */
  coupled_images?: readonly CoupledImage[];
};

/**
 * In a replace, what stays must be picked: the recommended words the lesson has already are ticked
 * too, where an append leaves them out.
 */
export const withModeDefaults = (
  words: readonly Pick<ValidatedWordProposalItem, 'recommended'>[],
  edits: WordEdits,
  mode: ApplyMode
): WordEdits =>
  mode === 'append'
    ? edits
    : Object.fromEntries(
        words.map(({ recommended }, index) => [
          index,
          { ...edits[index], picked: edits[index]?.picked ?? recommended }
        ])
      );

/**
 * The picked words as the batch saves them: a letter plaque keeps its mark, so it gets a picture, and
 * each word says what to do with the one made for it, where that is not what happens by itself.
 */
export function acceptWords(
  rows: readonly ProposalRow[],
  plan: ApplyPlan,
  slots: readonly ImageSlot[] = []
): WordBatchAcceptWord[] {
  const picked = rows.filter((row) => row.picked);
  return plan.words.map((word, index) => {
    const row = picked[index];
    if (!row) return word;
    const accepted = { ...word, ...imagePick(slots[row.index]) };
    return isPlaqueRow(row) ? { ...accepted, is_letter_plaque: true } : accepted;
  });
}

const nfc = (word: string) => word.trim().normalize('NFC');

/** What accepting an item saves, with the admin's edits (none: the recommended words). */
export function reviewPlan(
  item: ReviewableItem,
  chosenMode: ApplyMode,
  edits: WordEdits = {},
  images: { reuse?: boolean; decisions?: ImageDecisions } = {}
) {
  const { proposal, existing_words } = item;
  // an empty lesson has nothing to replace
  const mode = existing_words.length > 0 ? chosenMode : 'append';
  const rows = proposalRows(
    proposal,
    withModeDefaults(proposal.words, edits, mode),
    existing_words
  );
  const plan = planApply(rows, mode, existing_words);
  const context = {
    images: item.coupled_images ?? [],
    toolCallId: item.tool_call_id ?? null,
    mode,
    reuse: images.reuse ?? true,
    illustrated: new Set(
      existing_words.flatMap(({ word, image_id }) => (image_id == null ? [] : [nfc(word)]))
    ),
    decisions: images.decisions ?? {}
  };
  /** By place in the proposal, as `rows` */
  const slots = rows.map((row) => imageSlotOf(row, context));
  return { mode, rows, slots, plan, words: acceptWords(rows, plan, slots) };
}

export type ReviewPlan = ReturnType<typeof reviewPlan>;

/** What accepting several items at once does, to say so before it is done. */
export function bulkSummary(plans: readonly ApplyPlan[]) {
  const losing = plans.filter((plan) => plan.removed.length > 0);
  return {
    lessons: plans.length,
    words: plans.reduce((sum, plan) => sum + plan.count, 0),
    losingLessons: losing.length,
    removedWords: losing.reduce((sum, plan) => sum + plan.removed.length, 0)
  };
}

const imageCount = (count: number) => `${count} ${count === 1 ? 'image' : 'images'}`;

/** "2 images · 1 image to come": what the picked words are saved with, null for no picture. */
export function plannedImages({ rows, slots }: Pick<ReviewPlan, 'rows' | 'slots'>): string | null {
  const included = rows.flatMap(({ picked, index }) => {
    const slot = slots[index];
    return picked && (slot?.kind === 'ready' || slot?.kind === 'active') && slot.included
      ? [slot.kind]
      : [];
  });
  const ready = included.filter((kind) => kind === 'ready').length;
  const pending = included.length - ready;
  const parts = [
    ready > 0 && `with ${imageCount(ready)}`,
    pending > 0 && `${imageCount(pending)} to come`
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "+4 added · 3 images attached · 1 image pending" */
export const savedSummary = (
  result: Parameters<typeof appliedSummary>[0] & {
    attached_images: number;
    pending_images: number;
  }
): string =>
  [
    appliedSummary(result),
    result.attached_images > 0 && `${imageCount(result.attached_images)} attached`,
    result.pending_images > 0 && `${imageCount(result.pending_images)} pending`
  ]
    .filter(Boolean)
    .join(' · ');

// ---------------------------------------------------------------- collisions in the batch

/** Lessons that still wait with the same word; those settled since no longer count. */
export const stillProposedIn = (
  word: { also_proposed_in: readonly AlsoProposed[] },
  isWaiting: (itemId: number) => boolean
): string[] => [
  ...new Set(
    word.also_proposed_in.flatMap(({ item_id, lesson_text }) =>
      isWaiting(item_id) ? [lesson_text] : []
    )
  )
];

/** "म, ग" or "म, ग, च +4" */
export function lessonListLabel(lessons: readonly string[], shown = 3): string {
  const rest = lessons.length - shown;
  return `${lessons.slice(0, shown).join(', ')}${rest > 0 ? ` +${rest}` : ''}`;
}

/** The recommended words other lessons of the batch propose too. */
export const siblingOverlaps = (
  words: BatchProposal['words'],
  isWaiting: (itemId: number) => boolean
): { word: string; lessons: string[] }[] =>
  words.flatMap((word) => {
    const lessons = word.recommended ? stillProposedIn(word, isWaiting) : [];
    return lessons.length > 0 ? [{ word: word.word, lessons }] : [];
  });

// ---------------------------------------------------------------- keeping proposals fresh

type ProposalVersion = {
  id: number;
  status: string;
  tool_call_id: string | null;
  based_on_revision: number | null;
  /** The lesson's revision */
  current_revision: number;
};

/** As the batch has it, polled */
type ItemVersion = ProposalVersion & { image_summary: ImageSummary };
/** As it was downloaded */
type LoadedVersion = ProposalVersion & {
  coupled_images: readonly Pick<CoupledImage, 'status'>[];
};

const versionOf = (item: ProposalVersion, images: ImageSummary) =>
  [
    item.id,
    item.tool_call_id,
    item.based_on_revision,
    item.current_revision,
    images.total,
    images.ready,
    images.active,
    images.applied,
    images.failed
  ].join(':');

/** Changes whenever the proposals waiting for review do, or the pictures made for them. */
export const waitingVersions = (items: readonly ItemVersion[]) =>
  items
    .filter(({ status }) => status === 'proposed')
    .map((item) => versionOf(item, item.image_summary))
    .join('|');

/**
 * The proposals on show lack one that waits, or show an older version of it or of its pictures.
 * Items that were settled only leave the board, which needs no new download.
 */
export function proposalsOutdated(
  items: readonly ItemVersion[],
  loaded: readonly LoadedVersion[]
): boolean {
  const have = new Set(loaded.map((row) => versionOf(row, summarizeImages(row.coupled_images))));
  return items.some(
    (item) => item.status === 'proposed' && !have.has(versionOf(item, item.image_summary))
  );
}

// ---------------------------------------------------------------- stepping

export type WordReviewSession = {
  /** The lessons stepped through, as listed when the dialog was opened */
  itemIds: readonly number[];
  itemId: number;
};

/** The lesson `offset` places away, or null at the ends. */
export const neighbourOf = ({ itemIds, itemId }: WordReviewSession, offset: 1 | -1) =>
  itemIds[itemIds.indexOf(itemId) + offset] ?? null;

/** The next lesson still to review, from the start again after the last; null when none is left. */
export function nextToReview(
  { itemIds, itemId }: WordReviewSession,
  isWaiting: (itemId: number) => boolean
): number | null {
  const at = itemIds.indexOf(itemId);
  const ahead = [...itemIds.slice(at + 1), ...itemIds.slice(0, Math.max(at, 0))];
  return ahead.find(isWaiting) ?? null;
}

/**
 * After `settledId` was accepted or rejected: go on to the next lesson to review, unless the admin
 * stepped to another one meanwhile.
 */
export function advanceAfterSettle(
  session: WordReviewSession | null,
  settledId: number,
  isWaiting: (itemId: number) => boolean
): WordReviewSession | null {
  if (session?.itemId !== settledId) return session;
  const next = nextToReview(session, isWaiting);
  return next === null ? session : { ...session, itemId: next };
}
