import type { WordBatchAcceptWord } from '~/agents/word_batch';
import type {
  ProposeLessonWordsOutput,
  ValidatedWordProposalItem
} from '~/agents/word_creator/schemas';
import {
  planApply,
  proposalRows,
  type ApplyMode,
  type ApplyPlan,
  type ProposalRow,
  type WordEdits
} from '../word/proposal_words';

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
  existing_words: readonly { word: string; text_en: string }[];
};

const PLAQUE_ENDING = '-कारः';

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

/** The picked words as the batch saves them; a letter plaque keeps its mark, so it gets a picture. */
export function acceptWords(rows: readonly ProposalRow[], plan: ApplyPlan): WordBatchAcceptWord[] {
  const picked = rows.filter((row) => row.picked);
  return plan.words.map((word, index) => {
    const row = picked[index];
    const isPlaque =
      row?.item.is_letter_plaque === true &&
      (!row.wordEdited || word.word.endsWith(PLAQUE_ENDING.normalize('NFC')));
    return isPlaque ? { ...word, is_letter_plaque: true } : word;
  });
}

/** What accepting an item saves, with the admin's edits (none: the recommended words). */
export function reviewPlan(item: ReviewableItem, chosenMode: ApplyMode, edits: WordEdits = {}) {
  const { proposal, existing_words } = item;
  // an empty lesson has nothing to replace
  const mode = existing_words.length > 0 ? chosenMode : 'append';
  const rows = proposalRows(
    proposal,
    withModeDefaults(proposal.words, edits, mode),
    existing_words
  );
  const plan = planApply(rows, mode, existing_words);
  return { mode, rows, plan, words: acceptWords(rows, plan) };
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

const versionOf = (item: ProposalVersion) =>
  [item.id, item.tool_call_id, item.based_on_revision, item.current_revision].join(':');

/** Changes whenever the proposals waiting for review do. */
export const waitingVersions = (items: readonly ProposalVersion[]) =>
  items
    .filter(({ status }) => status === 'proposed')
    .map(versionOf)
    .join('|');

/**
 * The proposals on show lack one that waits, or show an older version of it. Items that were
 * settled only leave the board, which needs no new download.
 */
export function proposalsOutdated(
  items: readonly ProposalVersion[],
  loaded: readonly ProposalVersion[]
): boolean {
  const have = new Set(loaded.map(versionOf));
  return items.some((item) => item.status === 'proposed' && !have.has(versionOf(item)));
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
