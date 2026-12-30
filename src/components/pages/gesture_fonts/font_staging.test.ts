import { describe, expect, it } from 'vitest';
import type { FontFamily } from '~/state/font_families';
import { script_list_obj } from '~/state/lang_list';
import {
  applyBulk,
  bulkMessage,
  choiceState,
  choiceTitle,
  drawnInFont,
  dropDraftTargets,
  dropEmptyTargets,
  droppedBySync,
  effectiveVariant,
  EMPTY_HISTORY,
  fontColumns,
  fontMix,
  fontTransitions,
  hasFont,
  isEmptyTarget,
  NO_STAGED_FONTS,
  planBulk,
  stagedByCategory,
  stagedIds,
  stagedUpdates,
  stageFont,
  stagingReducer,
  summarizeStaged,
  syncStaged,
  unstage,
  type FontChoice,
  type FontItem,
  type FontVariant,
  type StagedFonts,
  type StagingHistory
} from './font_staging';

const SANS: FontFamily = 'Noto_Sans_Devanagari';
const ADOBE: FontFamily = 'Adobe_Devanagari';
const SERIF: FontFamily = 'Noto_Serif_Devanagari';
const NIRMALA: FontFamily = 'Nirmala_UI';
const DEVANAGARI = script_list_obj.Devanagari;

const SVARA = { id: 1, name: 'Svara' };
const GUNITA = { id: 2, name: 'Guṇitākṣara' };

type Fonts = Partial<Record<FontFamily, number | { strokes: number; copied: boolean }>>;

/** A gesture with these fonts and stroke counts; variant ids are `id * 10 + position`. */
function item(id: number, fonts: Fonts, current: FontChoice, order: number | null = id): FontItem {
  const variants = [SANS, ADOBE, SERIF, NIRMALA].flatMap((font, i): FontVariant[] => {
    const value = fonts[font];
    if (value === undefined) return [];
    const { strokes, copied } = Object.assign(
      { strokes: 0, copied: false },
      Number.isInteger(value) ? { strokes: value } : value
    );
    return [
      {
        id: id * 10 + i,
        font_family: font,
        stroke_count: strokes,
        is_current: font === current,
        is_copied: copied
      }
    ];
  });
  return {
    id,
    uuid: `uuid-${id}`,
    text: `t${id}`,
    text_key: `k${id}`,
    script_id: DEVANAGARI,
    lesson_order: order,
    variants
  };
}

const both = item(1, { [SANS]: 5, [ADOBE]: 6 }, SANS);
const emptyAdobe = item(2, { [SANS]: 4, [ADOBE]: 0 }, SANS);
const onlySans = item(3, { [SANS]: 3 }, SANS);
const draft = item(4, { [SANS]: 7, [ADOBE]: { strokes: 7, copied: true } }, null);
const adobeNow = item(5, { [SANS]: 2, [ADOBE]: 2 }, ADOBE);
const ITEMS = [both, emptyAdobe, onlySans, draft, adobeNow];

const stage = (...choices: [FontItem, FontChoice][]): StagedFonts =>
  choices.reduce((all, [it, font]) => stageFont(all, it, font, SVARA), NO_STAGED_FONTS);

describe('stageFont', () => {
  it('keeps what the overview shows of the old and new font', () => {
    expect(stage([both, ADOBE]).get(1)).toEqual({
      gestureId: 1,
      uuid: 'uuid-1',
      text: 't1',
      order: 1,
      categoryId: 1,
      categoryName: 'Svara',
      fromFont: SANS,
      fromVariantId: 10,
      fromStrokes: 5,
      toFont: ADOBE,
      toVariantId: 11,
      toStrokes: 6,
      toIsCopied: false
    });
    expect(stage([both, null]).get(1)).toMatchObject({ toFont: null, toVariantId: null });
    expect(stage([draft, ADOBE]).get(4)).toMatchObject({
      fromFont: null,
      fromVariantId: null,
      fromStrokes: 0,
      toIsCopied: true
    });
  });

  it('drops the change when the saved font (or draft) is chosen again', () => {
    expect(stage([both, ADOBE], [both, SANS]).size).toBe(0);
    expect(stage([draft, ADOBE], [draft, null]).size).toBe(0);
  });

  it('does nothing for a font the gesture does not have', () => {
    expect(stage([onlySans, ADOBE]).size).toBe(0);
    // nor does it take back another change
    expect(stage([onlySans, null], [onlySans, ADOBE]).get(3)?.toFont).toBeNull();
  });

  it('never changes the map it is given', () => {
    const before = stage([both, ADOBE]);
    stageFont(before, draft, SANS, SVARA);
    unstage(before, [1]);
    expect([...before.keys()]).toEqual([1]);
  });
});

describe('unstage', () => {
  it('takes back only the given gestures', () => {
    const staged = stage([both, ADOBE], [draft, SANS]);
    expect([...unstage(staged, [1, 99]).keys()]).toEqual([4]);
    expect(unstage(staged, [99])).toBe(staged);
  });

  it('drops the changes to an empty font, but not the moves to draft', () => {
    const staged = stage([both, null], [emptyAdobe, ADOBE], [draft, ADOBE]);
    expect([...staged.values()].filter(isEmptyTarget).map((c) => c.gestureId)).toEqual([2]);
    expect([...dropEmptyTargets(staged).keys()]).toEqual([1, 4]);
    expect([...dropDraftTargets(staged).keys()]).toEqual([2, 4]);
  });
});

describe('bulk changes', () => {
  it('skips gestures without the font, and without strokes in it', () => {
    const plan = planBulk(ITEMS, ADOBE, NO_STAGED_FONTS, true);
    expect(plan.items.map((it) => it.id)).toEqual([1, 4]);
    expect(plan).toMatchObject({ missing: 1, empty: 1 });
    expect(bulkMessage(plan)).toBe('Staged 2 → Adobe · skipped 1 without Adobe, 1 empty');

    const staged = applyBulk(NO_STAGED_FONTS, plan, SVARA);
    expect([...staged.values()].map((c) => [c.gestureId, c.toFont])).toEqual([
      [1, ADOBE],
      [4, ADOBE]
    ]);
  });

  it('takes empty fonts too without "Drawn only", but never missing ones', () => {
    const plan = planBulk(ITEMS, ADOBE, NO_STAGED_FONTS, false);
    expect(plan.items.map((it) => it.id)).toEqual([1, 2, 4]);
    expect(plan).toMatchObject({ missing: 1, empty: 0 });
    expect(bulkMessage(plan)).toBe('Staged 3 → Adobe · skipped 1 without Adobe');
  });

  it('moves everything that is not a draft to draft', () => {
    const plan = planBulk(ITEMS, null, NO_STAGED_FONTS, true);
    expect(plan.items.map((it) => it.id)).toEqual([1, 2, 3, 5]);
    expect(bulkMessage(plan)).toBe('Staged 4 → Draft');
  });

  it('counts from the staged fonts, and going back to the saved font takes the change back', () => {
    const staged = stage([both, ADOBE], [adobeNow, SANS]);
    const plan = planBulk(ITEMS, ADOBE, staged, true);
    expect(plan.items.map((it) => it.id)).toEqual([4, 5]);
    expect([...applyBulk(staged, plan, SVARA).keys()]).toEqual([1, 4]);
  });

  it('says so when there is nothing to change', () => {
    const plan = planBulk([onlySans, emptyAdobe], ADOBE, NO_STAGED_FONTS, true);
    expect(plan.items).toEqual([]);
    expect(bulkMessage(plan)).toBe('Nothing to set to Adobe · skipped 1 without Adobe, 1 empty');
  });
});

describe('choiceState', () => {
  const status = (it: FontItem, staged: StagedFonts, font: FontChoice) =>
    choiceState(it, staged.get(it.id), font).status;

  it('tells the saved font from the staged one', () => {
    const staged = stage([both, ADOBE]);
    expect(status(both, NO_STAGED_FONTS, SANS)).toBe('current');
    expect(status(both, staged, SANS)).toBe('was');
    expect(status(both, staged, ADOBE)).toBe('staged');
    expect(status(both, staged, null)).toBe('available');
    expect(status(both, staged, SERIF)).toBe('missing');
    expect(status(draft, NO_STAGED_FONTS, null)).toBe('current');
    expect(status(draft, stage([draft, SANS]), null)).toBe('was');
  });

  it('marks empty fonts and unverified copies', () => {
    expect(choiceState(emptyAdobe, undefined, ADOBE)).toMatchObject({ empty: true, copied: false });
    expect(choiceState(draft, undefined, ADOBE)).toMatchObject({ empty: false, copied: true });
    expect(choiceState(draft, undefined, null)).toMatchObject({ empty: false, copied: false });
  });

  it('explains itself on hover', () => {
    const title = (it: FontItem, font: FontChoice) =>
      choiceTitle(font, choiceState(it, undefined, font));
    expect(title(both, SANS)).toBe('Noto Sans Devanagari · 5 strokes · current');
    expect(title(emptyAdobe, ADOBE)).toBe('Adobe Devanagari · 0 strokes (empty)');
    expect(title(draft, ADOBE)).toContain('copied from another font');
    expect(title(both, SERIF)).toBe('No Noto Serif Devanagari variant. Add it in the editor.');
    expect(title(both, null)).toBe('Draft: hidden from learners');
  });
});

describe('undo and redo', () => {
  const edit = (history: StagingHistory, it: FontItem, font: FontChoice) =>
    stagingReducer(history, {
      type: 'edit',
      edit: (staged) => stageFont(staged, it, font, SVARA)
    });
  const undo = (history: StagingHistory) => stagingReducer(history, { type: 'undo' });
  const redo = (history: StagingHistory) => stagingReducer(history, { type: 'redo' });
  const fonts = ({ present }: StagingHistory) =>
    [...present.values()].map((c) => [c.gestureId, c.toFont]);

  const two = edit(edit(EMPTY_HISTORY, both, ADOBE), draft, SANS);

  it('goes back and forth a step at a time', () => {
    const back = undo(two);
    expect(fonts(back)).toEqual([[1, ADOBE]]);
    expect(fonts(undo(back))).toEqual([]);
    expect(undo(undo(back))).toEqual(undo(back));
    expect(fonts(redo(back))).toEqual(fonts(two));
    expect(redo(two)).toBe(two);
  });

  it('undoes a bulk change as one step', () => {
    const bulk = stagingReducer(EMPTY_HISTORY, {
      type: 'edit',
      edit: (staged) => applyBulk(staged, planBulk(ITEMS, null, staged, true), SVARA)
    });
    expect(bulk.present.size).toBe(4);
    expect(undo(bulk).present.size).toBe(0);
  });

  it('forgets the redo steps on a new change, but not on one that changes nothing', () => {
    const back = undo(two);
    expect(edit(back, both, ADOBE)).toBe(back);
    expect(edit(back, both, null).future).toEqual([]);
  });

  it('keeps a limited number of steps', () => {
    let history = EMPTY_HISTORY;
    for (let i = 0; i < 130; i++) history = edit(history, both, i % 2 ? null : ADOBE);
    expect(history.past).toHaveLength(100);
  });

  it('can undo a discard, but not a reset', () => {
    const discarded = stagingReducer(two, { type: 'edit', edit: () => NO_STAGED_FONTS });
    expect(fonts(undo(discarded))).toEqual(fonts(two));
    expect(stagingReducer(two, { type: 'reset' })).toBe(EMPTY_HISTORY);
  });

  it('brings every step up to date, leaving out the ones that became the same', () => {
    // both was given Adobe elsewhere meanwhile
    const bothNow = item(1, { [SANS]: 5, [ADOBE]: 6 }, ADOBE);
    const synced = stagingReducer(two, {
      type: 'sync',
      items: [bothNow, emptyAdobe, onlySans, draft, adobeNow],
      category: SVARA
    });
    expect(fonts(synced)).toEqual([[4, SANS]]);
    expect(synced.past).toHaveLength(1);
    expect(fonts(undo(synced))).toEqual([]);

    const same = stagingReducer(two, { type: 'sync', items: ITEMS, category: SVARA });
    expect(same).toBe(two);
  });

  it('drops redo steps that a sync made pointless', () => {
    const back = undo(edit(EMPTY_HISTORY, both, ADOBE));
    expect(back.future).toHaveLength(1);
    const synced = stagingReducer(back, {
      type: 'sync',
      items: [item(1, { [SANS]: 5, [ADOBE]: 6 }, ADOBE)],
      category: SVARA
    });
    expect(synced.future).toEqual([]);
  });
});

describe('syncStaged', () => {
  it('refreshes strokes and the font it comes from', () => {
    const staged = stage([both, ADOBE]);
    const now = item(1, { [SANS]: 5, [ADOBE]: 9, [SERIF]: 3 }, SERIF);
    expect(syncStaged(staged, [now], SVARA).get(1)).toMatchObject({
      fromFont: SERIF,
      fromStrokes: 3,
      toFont: ADOBE,
      toStrokes: 9
    });
  });

  it('drops gestures and fonts that are gone, of this category only', () => {
    const staged = stageFont(stage([both, ADOBE], [draft, SANS]), adobeNow, SANS, GUNITA);
    const refreshed = [item(1, { [SANS]: 5 }, SANS)];
    const synced = syncStaged(staged, refreshed, SVARA);
    expect([...synced.keys()]).toEqual([5]);
    expect(droppedBySync(staged, refreshed, SVARA).map((c) => c.gestureId)).toEqual([1, 4]);
  });

  it('returns the same map when nothing changed', () => {
    const staged = stage([both, ADOBE], [draft, null]);
    expect(syncStaged(staged, ITEMS, SVARA)).toBe(staged);
  });
});

describe('the overview', () => {
  const staged = stageFont(
    stage([draft, ADOBE], [emptyAdobe, ADOBE], [both, ADOBE], [onlySans, null]),
    adobeNow,
    SANS,
    GUNITA
  );
  const changes = [...staged.values()];

  it('counts swaps, publications, drafts and what to look out for', () => {
    expect(summarizeStaged(changes)).toEqual({
      total: 5,
      swaps: 3,
      published: 1,
      drafted: 1,
      empty: 1,
      copied: 1
    });
    expect(summarizeStaged([])).toMatchObject({ total: 0, swaps: 0 });
  });

  it('counts the transitions, the most common first', () => {
    expect(fontTransitions(changes)[0]).toEqual({ from: SANS, to: ADOBE, count: 2 });
    expect(fontTransitions(changes)).toHaveLength(4);
    expect(fontTransitions(changes)).toContainEqual({ from: SANS, to: null, count: 1 });
  });

  it('lists the changes by category in lesson order', () => {
    const byCategory = stagedByCategory(changes);
    expect(byCategory.map((c) => [c.name, c.changes.map((change) => change.gestureId)])).toEqual([
      ['Svara', [1, 2, 3, 4]],
      ['Guṇitākṣara', [5]]
    ]);
  });

  it('puts unordered gestures last', () => {
    const unordered = item(6, { [SANS]: 1 }, SANS, null);
    const list = stagedByCategory(stage([unordered, null], [both, null]).values());
    expect(list[0]?.changes.map((change) => change.gestureId)).toEqual([1, 6]);
  });

  it('is what gets sent', () => {
    expect(stagedUpdates(stage([both, ADOBE], [onlySans, null]).values())).toEqual([
      { gestureId: 1, uuid: 'uuid-1', variantId: 11, expectedCurrentVariantId: 10 },
      { gestureId: 3, uuid: 'uuid-3', variantId: null, expectedCurrentVariantId: 30 }
    ]);
  });
});

describe('fonts of many gestures', () => {
  it('lists the script’s fonts, then the others still in use', () => {
    const telugu: FontItem = {
      ...onlySans,
      variants: [{ ...onlySans.variants[0]!, font_family: 'Noto_Sans_Telugu' }]
    };
    expect(fontColumns(DEVANAGARI, ITEMS)).toEqual([SANS, ADOBE, SERIF, NIRMALA]);
    expect(fontColumns(DEVANAGARI, [telugu]).at(-1)).toBe('Noto_Sans_Telugu');
  });

  it('counts each font as it will be saved, drafts last', () => {
    const fonts = fontColumns(DEVANAGARI, ITEMS);
    expect(fontMix(ITEMS, NO_STAGED_FONTS, fonts)).toEqual([
      { font: SANS, count: 3 },
      { font: ADOBE, count: 1 },
      { font: null, count: 1 }
    ]);
    expect(fontMix(ITEMS, stage([both, ADOBE], [draft, SANS]), fonts)).toEqual([
      { font: SANS, count: 3 },
      { font: ADOBE, count: 2 }
    ]);
  });

  it('counts coverage and staged gestures', () => {
    expect(drawnInFont(ITEMS, ADOBE)).toBe(3);
    expect(hasFont([emptyAdobe], ADOBE)).toBe(true);
    expect(hasFont(ITEMS, SERIF)).toBe(false);
    expect(stagedIds(ITEMS, stage([draft, SANS], [both, null]))).toEqual([1, 4]);
    expect(effectiveVariant(both, stage([both, ADOBE]).get(1))?.font_family).toBe(ADOBE);
  });
});
