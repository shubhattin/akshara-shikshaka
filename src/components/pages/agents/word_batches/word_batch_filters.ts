import type { BatchItemStatus } from '~/agents/batch';
import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import type { WordBatchConfig } from '~/agents/word_batch';
import { SANKHYA_CATALOG } from '~/agents/word_creator/sankhya_catalog';
import { itemMatches, type SearchToken } from '../batches/batch_search';

/** Picking lessons for a word batch, and finding them again on its pages. */

type SearchableLesson = { id: number; text: string; text_key: string };

export type PickerLesson = SearchableLesson & {
  category_id: number | null;
  category_name: string | null;
  word_count: number;
  /** Queued, running or waiting for review in a batch already */
  active_batch_item: object | null;
};

// ---------------------------------------------------------------- lesson picker

/** Lessons with fewer words than this still want more. */
const FEW_WORDS = 4;

export const COVERAGES = [
  { value: 'empty', label: 'Empty', hint: 'Lessons without any word' },
  { value: 'few', label: 'Few (< 4)', hint: 'Lessons with 1 to 3 words' },
  { value: 'populated', label: 'Populated (redo)', hint: 'Lessons with 4 words or more' },
  { value: 'all', label: 'All', hint: 'Every lesson' }
] as const;

export type Coverage = (typeof COVERAGES)[number]['value'];

export function coverageOf(wordCount: number): Exclude<Coverage, 'all'> {
  if (wordCount === 0) return 'empty';
  return wordCount < FEW_WORDS ? 'few' : 'populated';
}

export type PickerFilters = {
  coverage: Coverage;
  category: CategoryFilter;
  /** Leave out the lessons another batch is working on */
  hideActive: boolean;
  tokens: readonly SearchToken[];
};

/** Any word of the search finds a lesson, so that "ka kha ga" lists all three; `#12` is an id. */
export const lessonMatches = (lesson: SearchableLesson, tokens: readonly SearchToken[]) =>
  tokens.length === 0 ||
  tokens.some((token) => token.raw === `#${lesson.id}` || itemMatches(lesson, token));

const matchesCoverage = (lesson: PickerLesson, coverage: Coverage) =>
  coverage === 'all' || coverageOf(lesson.word_count) === coverage;

export const filterPickerLessons = <T extends PickerLesson>(
  lessons: readonly T[],
  { coverage, category, hideActive, tokens }: PickerFilters
): T[] =>
  lessons.filter(
    (lesson) =>
      matchesCoverage(lesson, coverage) &&
      matchesCategory(lesson.category_id, category) &&
      !(hideActive && lesson.active_batch_item) &&
      lessonMatches(lesson, tokens)
  );

export type CategoryChoice = { value: CategoryFilter; label: string; count: number };

/** `All`, then each category in the order its first lesson comes, with how many lessons it has. */
export function categoryChoices(
  lessons: readonly { category_id: number | null; category_name: string | null }[]
): CategoryChoice[] {
  const byCategory = new Map<number | null, CategoryChoice>();
  for (const { category_id, category_name } of lessons) {
    const choice = byCategory.get(category_id);
    if (choice) choice.count += 1;
    else {
      byCategory.set(category_id, {
        value: category_id ?? 'none',
        label: category_id === null ? 'Uncategorized' : (category_name ?? `#${category_id}`),
        count: 1
      });
    }
  }
  return [{ value: 'all', label: 'All', count: lessons.length }, ...byCategory.values()];
}

/** How many lessons each choice of a filter would list, given the other filters. */
export function pickerCounts(lessons: readonly PickerLesson[], filters: PickerFilters) {
  const anyCoverage = filterPickerLessons(lessons, { ...filters, coverage: 'all' });
  const inCoverage = filterPickerLessons(lessons, { ...filters, category: 'all' });
  // every category stays on show, also one with nothing left under the other filters
  const counts = new Map(categoryChoices(inCoverage).map(({ value, count }) => [value, count]));
  const counted = (coverage: Coverage) =>
    anyCoverage.filter((lesson) => matchesCoverage(lesson, coverage)).length;
  return {
    coverage: {
      empty: counted('empty'),
      few: counted('few'),
      populated: counted('populated'),
      all: anyCoverage.length
    } satisfies Record<Coverage, number>,
    categories: categoryChoices(lessons).map((choice) => ({
      ...choice,
      count: counts.get(choice.value) ?? 0
    })),
    /** Left out only because another batch has them */
    hiddenActive: filterPickerLessons(lessons, { ...filters, hideActive: false }).filter(
      (lesson) => lesson.active_batch_item
    ).length
  };
}

/** Consecutive lessons of a category, to head each run of tiles with its name. */
export function groupByCategory<T extends PickerLesson>(lessons: readonly T[]) {
  const groups = new Map<number | null, { key: string; title: string; lessons: T[] }>();
  for (const lesson of lessons) {
    const group = groups.get(lesson.category_id);
    if (group) group.lessons.push(lesson);
    else {
      groups.set(lesson.category_id, {
        key: String(lesson.category_id),
        title: lesson.category_name ?? 'Uncategorized',
        lessons: [lesson]
      });
    }
  }
  return [...groups.values()];
}

/** "Vyañjana · 40 lessons", "Svara + Vyañjana · 52 lessons", "4 categories · 300 lessons". */
export function autoTitle(lessons: readonly { category_name: string | null }[]): string {
  if (lessons.length === 0) return '';
  const names = [...new Set(lessons.map((lesson) => lesson.category_name ?? 'Uncategorized'))];
  const what = names.length <= 2 ? names.join(' + ') : `${names.length} categories`;
  return `${what} · ${lessons.length} ${lessons.length === 1 ? 'lesson' : 'lessons'}`;
}

/** The digits ०–९ get their number words without an agent. */
export const isSeededLesson = ({ text }: { text: string }) =>
  Object.hasOwn(SANKHYA_CATALOG, text.trim());

/** The budget field: blank is no cap; null when it is not an amount the batch takes. */
export function parseBudget(value: string): { usd: number | null } | null {
  if (value.trim() === '') return { usd: null };
  const usd = Number(value);
  return Number.isFinite(usd) && usd > 0 && usd <= 1000 ? { usd } : null;
}

// ---------------------------------------------------------------- batch list and page

export type WordBatchMatch = {
  matches: boolean;
  /** Items of the batch some word matched */
  matchedIds: ReadonlySet<number>;
};

/** Every word must match the title or a lesson; which lessons did is shown on the card. */
export function matchWordBatch(
  batch: { title: string; items: readonly SearchableLesson[] },
  tokens: readonly SearchToken[]
): WordBatchMatch {
  const title = batch.title.toLowerCase();
  const matchedIds = new Set<number>();
  const hits = tokens.map((token) => {
    const found = batch.items.filter((item) => itemMatches(item, token));
    for (const { id } of found) matchedIds.add(id);
    return found.length > 0 || title.includes(token.raw.toLowerCase());
  });
  return { matches: hits.every(Boolean), matchedIds };
}

export type BoardTab = 'review' | 'runs' | 'done';

/** Which tab of the batch page an item is on. */
export function tabOfStatus(status: BatchItemStatus): BoardTab {
  switch (status) {
    case 'proposed':
      return 'review';
    case 'applied':
    case 'rejected':
    case 'superseded':
      return 'done';
    case 'queued':
    case 'running':
    case 'failed':
    case 'no_proposal':
    case 'cancelled':
      return 'runs';
  }
}

/** The tab shown until the admin picks one: the board as soon as there is something on it. */
export function autoTab(
  counts: Record<'proposed' | 'queued' | 'running' | 'failed' | 'no_proposal', number>,
  /** Proposals were here: stay on the board after the last one is accepted */
  sawProposals: boolean
): BoardTab {
  if (counts.proposed > 0 || sawProposals) return 'review';
  return counts.queued + counts.running + counts.failed + counts.no_proposal > 0 ? 'runs' : 'done';
}

// ---------------------------------------------------------------- polling

type PolledBatch = {
  counts: Record<'queued' | 'running', number>;
  items: readonly { chat_streaming: boolean }[];
  batch: {
    word_config: Pick<WordBatchConfig, 'image_transport'>;
    image_summary: { active: number };
  };
};

/**
 * Milliseconds to the next look at a batch: often while runs go on or a steered chat replies (its
 * next proposal lands on the board), seldom while only images are left and OpenAI makes them.
 */
export function pollInterval({ counts, items, batch }: PolledBatch): number | false {
  if (counts.queued + counts.running > 0 || items.some((item) => item.chat_streaming)) return 4000;
  if (batch.image_summary.active === 0) return false;
  return batch.word_config.image_transport === 'instant' ? 6000 : 30_000;
}
