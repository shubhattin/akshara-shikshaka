import { describe, expect, it } from 'vitest';
import { batchTabOf, parseBatchTab } from '../batches/batch_kind';
import {
  autoTab,
  autoTitle,
  categoryChoices,
  coverageOf,
  filterPickerLessons,
  groupByCategory,
  isSeededLesson,
  lessonMatches,
  matchWordBatch,
  parseBudget,
  pickerCounts,
  pollInterval,
  tabOfStatus,
  type PickerFilters,
  type PickerLesson
} from './word_batch_filters';

const lesson = (over: Partial<PickerLesson> & { id: number }): PickerLesson => ({
  text: 'क',
  text_key: 'ka',
  category_id: 2,
  category_name: 'Vyañjana',
  word_count: 0,
  active_batch_item: null,
  ...over
});

const LESSONS = [
  lesson({ id: 1, text: 'अ', text_key: 'a', category_id: 1, category_name: 'Svara' }),
  lesson({ id: 2, word_count: 3 }),
  lesson({ id: 3, text: 'ख', text_key: 'kha', word_count: 4 }),
  lesson({ id: 4, text: 'ग', text_key: 'ga', active_batch_item: { batch_id: 9 } }),
  lesson({ id: 5, text: '५', text_key: '5', category_id: null, category_name: null })
];

const filters = (over: Partial<PickerFilters> = {}): PickerFilters => ({
  coverage: 'empty',
  category: 'all',
  hideActive: true,
  tokens: [],
  ...over
});
const ids = (over?: Partial<PickerFilters>) =>
  filterPickerLessons(LESSONS, filters(over)).map(({ id }) => id);

describe('batch tab', () => {
  it('takes the URL first, then the tab picked last, then gestures', () => {
    expect(batchTabOf('gestures', 'words')).toBe('gestures');
    expect(batchTabOf(undefined, 'words')).toBe('words');
    expect(batchTabOf(undefined, 'nonsense')).toBe('gestures');
    expect(batchTabOf(undefined, null)).toBe('gestures');
    expect(parseBatchTab('images')).toBe('images');
    expect(parseBatchTab('unknown')).toBeUndefined();
  });
});

describe('lesson picker', () => {
  it('splits lessons by how many words they have, without overlaps', () => {
    expect([0, 1, 3, 4, 12].map(coverageOf)).toEqual([
      'empty',
      'few',
      'few',
      'populated',
      'populated'
    ]);
  });

  it('lists empty lessons no batch is working on by default', () => {
    expect(ids()).toEqual([1, 5]);
    expect(ids({ hideActive: false })).toEqual([1, 4, 5]);
    expect(ids({ coverage: 'few' })).toEqual([2]);
    expect(ids({ coverage: 'populated' })).toEqual([3]);
    expect(ids({ coverage: 'all', hideActive: false })).toEqual([1, 2, 3, 4, 5]);
  });

  it('filters by category, uncategorized lessons included', () => {
    expect(ids({ coverage: 'all', category: 2 })).toEqual([2, 3]);
    expect(ids({ coverage: 'all', category: 'none' })).toEqual([5]);
  });

  it('finds every lesson any word of the search names: natively, by key or by id', () => {
    const native = [{ raw: 'क', keys: [] }];
    const roman = [
      { raw: 'kha', keys: ['kha'] },
      { raw: 'ga', keys: ['ga'] }
    ];
    expect(LESSONS.filter((l) => lessonMatches(l, native)).map(({ id }) => id)).toEqual([2]);
    expect(LESSONS.filter((l) => lessonMatches(l, roman)).map(({ id }) => id)).toEqual([3, 4]);
    expect(lessonMatches(LESSONS[0]!, [{ raw: '#1', keys: [] }])).toBe(true);
    expect(lessonMatches(LESSONS[1]!, [{ raw: '#1', keys: [] }])).toBe(false);
  });

  it('counts each filter under the others, keeping categories with nothing left', () => {
    const counts = pickerCounts(LESSONS, filters());
    expect(counts.coverage).toEqual({ empty: 2, few: 1, populated: 1, all: 4 });
    expect(counts.categories).toEqual([
      { value: 'all', label: 'All', count: 2 },
      { value: 1, label: 'Svara', count: 1 },
      { value: 2, label: 'Vyañjana', count: 0 },
      { value: 'none', label: 'Uncategorized', count: 1 }
    ]);
    expect(counts.hiddenActive).toBe(1);
  });

  it('groups lessons under their category in order', () => {
    expect(groupByCategory(LESSONS).map(({ title, lessons }) => [title, lessons.length])).toEqual([
      ['Svara', 1],
      ['Vyañjana', 3],
      ['Uncategorized', 1]
    ]);
  });

  it('offers All alone when there are no lessons', () => {
    expect(categoryChoices([])).toEqual([{ value: 'all', label: 'All', count: 0 }]);
  });
});

describe('batch settings', () => {
  it('titles a batch by its categories', () => {
    const [svara, ka, kha] = LESSONS;
    expect(autoTitle([])).toBe('');
    expect(autoTitle([ka!])).toBe('Vyañjana · 1 lesson');
    expect(autoTitle([ka!, kha!])).toBe('Vyañjana · 2 lessons');
    expect(autoTitle([svara!, ka!])).toBe('Svara + Vyañjana · 2 lessons');
    expect(autoTitle(LESSONS)).toBe('3 categories · 5 lessons');
  });

  it('knows the digits that need no agent', () => {
    expect(isSeededLesson({ text: '५' })).toBe(true);
    expect(isSeededLesson({ text: 'क' })).toBe(false);
    expect(isSeededLesson({ text: 'toString' })).toBe(false);
  });

  it('takes a blank budget as no cap and refuses what is no amount', () => {
    expect(parseBudget(' ')).toEqual({ usd: null });
    expect(parseBudget('2.5')).toEqual({ usd: 2.5 });
    for (const bad of ['0', '-1', 'abc', '1001']) expect(parseBudget(bad)).toBeNull();
  });
});

describe('batch list and page', () => {
  const batch = { title: 'Pilot Vyañjana', items: [LESSONS[1]!, LESSONS[2]!] };

  it('needs every word in the title or a lesson, and names the lessons found', () => {
    expect(matchWordBatch(batch, [])).toEqual({ matches: true, matchedIds: new Set() });
    expect(
      matchWordBatch(batch, [
        { raw: 'pilot', keys: [] },
        { raw: 'kha', keys: ['kha'] }
      ])
    ).toEqual({ matches: true, matchedIds: new Set([3]) });
    expect(matchWordBatch(batch, [{ raw: 'gha', keys: ['gha'] }]).matches).toBe(false);
  });

  it('puts every status on one tab', () => {
    expect(tabOfStatus('proposed')).toBe('review');
    expect(tabOfStatus('no_proposal')).toBe('runs');
    expect(tabOfStatus('superseded')).toBe('done');
  });

  it('opens the board once proposals arrive and stays there', () => {
    const none = { proposed: 0, queued: 0, running: 0, failed: 0, no_proposal: 0 };
    expect(autoTab({ ...none, running: 2 }, false)).toBe('runs');
    expect(autoTab({ ...none, running: 2, proposed: 1 }, false)).toBe('review');
    expect(autoTab({ ...none, running: 2 }, true)).toBe('review');
    expect(autoTab({ ...none, no_proposal: 1 }, false)).toBe('runs');
    expect(autoTab(none, false)).toBe('done');
  });
});

describe('polling', () => {
  const interval = (
    over: Partial<{ running: number; streaming: boolean; active: number; instant: boolean }>
  ) =>
    pollInterval({
      counts: { queued: 0, running: over.running ?? 0 },
      items: [{ chat_streaming: over.streaming ?? false }],
      batch: {
        word_config: { image_transport: over.instant ? 'instant' : 'openai_batch' },
        image_summary: { active: over.active ?? 0 }
      }
    });

  it('looks often at runs and chats, seldom at images OpenAI makes', () => {
    expect(interval({})).toBe(false);
    expect(interval({ running: 1, active: 3 })).toBe(4000);
    expect(interval({ streaming: true, active: 3 })).toBe(4000);
    expect(interval({ active: 3, instant: true })).toBe(6000);
    expect(interval({ active: 3 })).toBe(30_000);
  });
});
