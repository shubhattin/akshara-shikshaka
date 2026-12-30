import { describe, expect, it } from 'vitest';
import {
  advanceAfterSettle,
  bulkSummary,
  lessonListLabel,
  neighbourOf,
  nextToReview,
  proposalsOutdated,
  reviewPlan,
  siblingOverlaps,
  waitingVersions,
  type AlsoProposed,
  type BatchProposal
} from './word_review';
import {
  escapeAction,
  isTypingField,
  resolveWordReviewKey,
  type WordReviewKey
} from './word_review_keys';

const word = (text: string, over: Partial<BatchProposal['words'][number]> = {}) => ({
  word: text,
  text_en: `meaning of ${text}`,
  recommended: true,
  syllable_count: 2,
  match_position: 'prefix' as const,
  matched_indices: [0],
  already_in_lesson: false,
  in_dict: true,
  cross_lesson_match: null,
  warnings: [],
  also_proposed_in: [],
  ...over
});
const item = (
  words: BatchProposal['words'],
  existing_words: { word: string; text_en: string }[] = []
) => ({ proposal: { lesson_text: 'क', words }, existing_words });

describe('reviewPlan', () => {
  const words = [word('कमलम्'), word('कपिः'), word('कथा', { recommended: false })];
  const existing = [
    { word: 'कपिः', text_en: 'ape' },
    { word: 'करः', text_en: 'hand' }
  ];

  it('appends the recommended words the lesson lacks', () => {
    const { plan, words: accepted } = reviewPlan(item(words, existing), 'append');
    expect(accepted.map((w) => w.word)).toEqual(['कमलम्']);
    expect(plan).toMatchObject({ count: 1, removed: [] });
  });

  it('keeps a recommended word the lesson has, and its meaning, when replacing', () => {
    const { plan, words: accepted } = reviewPlan(item(words, existing), 'replace');
    expect(accepted).toEqual([
      { word: 'कमलम्', text_en: 'meaning of कमलम्' },
      { word: 'कपिः', text_en: 'ape' }
    ]);
    expect(plan.removed).toEqual(['करः']);
  });

  it('lets the admin untick a word that replacing would keep', () => {
    const { plan } = reviewPlan(item(words, existing), 'replace', { 1: { picked: false } });
    expect(plan.removed).toEqual(['कपिः', 'करः']);
  });

  it('appends to an empty lesson whatever the batch says', () => {
    expect(reviewPlan(item(words), 'replace').mode).toBe('append');
  });

  it('marks a letter plaque, unless it was edited into a word', () => {
    const plaque = item([word('कॣ-कारः', { is_letter_plaque: true })]);
    expect(reviewPlan(plaque, 'append').words[0]).toMatchObject({ is_letter_plaque: true });
    expect(reviewPlan(plaque, 'append', { 0: { word: 'ॡ-कारः' } }).words[0]).toMatchObject({
      is_letter_plaque: true
    });
    expect(reviewPlan(plaque, 'append', { 0: { word: 'कमलम्' } }).words[0]).not.toHaveProperty(
      'is_letter_plaque'
    );
  });

  it('adds up what a bulk accept does', () => {
    const plans = [
      reviewPlan(item(words, existing), 'replace').plan,
      reviewPlan(item(words), 'replace').plan
    ];
    expect(bulkSummary(plans)).toEqual({
      lessons: 2,
      words: 4,
      losingLessons: 1,
      removedWords: 1
    });
  });
});

describe('sibling collisions', () => {
  const also = (item_id: number, lesson_text: string): AlsoProposed => ({
    item_id,
    lesson_id: item_id,
    lesson_text,
    recommended: true
  });
  const words = [
    word('कमलम्', { also_proposed_in: [also(2, 'म'), also(3, 'ल')] }),
    word('कथा', { recommended: false, also_proposed_in: [also(2, 'म')] })
  ];

  it('reports the recommended words only', () => {
    expect(siblingOverlaps(words, () => true)).toEqual([{ word: 'कमलम्', lessons: ['म', 'ल'] }]);
  });

  it('forgets lessons settled since', () => {
    expect(siblingOverlaps(words, (id) => id === 3)).toEqual([{ word: 'कमलम्', lessons: ['ल'] }]);
    expect(siblingOverlaps(words, () => false)).toEqual([]);
  });

  it('shortens a long list', () => {
    expect(lessonListLabel(['म', 'ग'])).toBe('म, ग');
    expect(lessonListLabel(['म', 'ग', 'च', 'ज', 'ट'])).toBe('म, ग, च +2');
  });
});

describe('fresh proposals', () => {
  const version = (id: number, over = {}) => ({
    id,
    status: 'proposed',
    tool_call_id: 'call-1',
    based_on_revision: 1,
    current_revision: 1,
    ...over
  });
  const loaded = [version(1), version(2)];

  it('downloads again for a new, steered or edited lesson, not when one is settled', () => {
    expect(proposalsOutdated(loaded, loaded)).toBe(false);
    expect(proposalsOutdated([version(1), version(2, { status: 'applied' })], loaded)).toBe(false);
    expect(proposalsOutdated([...loaded, version(3)], loaded)).toBe(true);
    expect(proposalsOutdated([version(1, { tool_call_id: 'call-2' })], loaded)).toBe(true);
    expect(proposalsOutdated([version(1, { current_revision: 2 })], loaded)).toBe(true);
  });

  it('tells waiting proposals apart by their version', () => {
    expect(waitingVersions(loaded)).not.toBe(waitingVersions([version(1)]));
    expect(waitingVersions([version(1, { status: 'running' })])).toBe('');
  });
});

describe('stepping', () => {
  const session = { itemIds: [1, 2, 3, 4], itemId: 2 };

  it('steps one place, and nowhere past the ends', () => {
    expect(neighbourOf(session, 1)).toBe(3);
    expect(neighbourOf(session, -1)).toBe(1);
    expect(neighbourOf({ ...session, itemId: 4 }, 1)).toBeNull();
    expect(neighbourOf({ ...session, itemId: 1 }, -1)).toBeNull();
  });

  it('goes on to the next lesson still to review, wrapping round to skipped ones', () => {
    expect(nextToReview(session, (id) => id !== 3)).toBe(4);
    expect(nextToReview(session, (id) => id === 1)).toBe(1);
    expect(nextToReview(session, (id) => id === 2)).toBeNull();
  });

  it('stays when the admin stepped on while the save was going, or nothing is left', () => {
    expect(advanceAfterSettle(session, 2, () => true)?.itemId).toBe(3);
    expect(advanceAfterSettle(session, 1, () => true)).toBe(session);
    expect(advanceAfterSettle(session, 2, () => false)).toBe(session);
    expect(advanceAfterSettle(null, 2, () => true)).toBeNull();
  });
});

describe('word review keys', () => {
  const press = (key: string, over: Partial<WordReviewKey> = {}) =>
    resolveWordReviewKey({
      key,
      defaultPrevented: false,
      repeat: false,
      hasModifier: false,
      insideDialog: true,
      isTyping: false,
      ownsArrows: false,
      hasNext: true,
      hasPrev: true,
      canAccept: true,
      canReject: true,
      canSteer: true,
      ...over
    });

  it('maps the review keys', () => {
    expect(['j', 'ArrowRight', 'k', 'ArrowLeft', 'a', 'R', 'f'].map((key) => press(key))).toEqual([
      'next',
      'next',
      'prev',
      'prev',
      'accept',
      'reject',
      'steer'
    ]);
    expect(press('p')).toBeNull();
  });

  it('never acts on typing, on a held key, or on keys of a menu over the dialog', () => {
    for (const key of ['a', 'r', 'j', 'k', 'f', 'ArrowRight']) {
      expect(press(key, { isTyping: true })).toBeNull();
      expect(press(key, { repeat: true })).toBeNull();
      expect(press(key, { hasModifier: true })).toBeNull();
      expect(press(key, { insideDialog: false })).toBeNull();
    }
  });

  it('leaves the arrows to a radio group, and the letters working there', () => {
    expect(press('ArrowRight', { ownsArrows: true })).toBeNull();
    expect(press('a', { ownsArrows: true })).toBe('accept');
  });

  it('does nothing for an action that is not available', () => {
    expect(press('a', { canAccept: false })).toBeNull();
    expect(press('r', { canReject: false })).toBeNull();
    expect(press('f', { canSteer: false })).toBeNull();
    expect(press('j', { hasNext: false })).toBeNull();
  });

  it('knows a field from a button', () => {
    const plain = { isContentEditable: false };
    expect(isTypingField({ tagName: 'INPUT', ...plain })).toBe(true);
    expect(isTypingField({ tagName: 'TEXTAREA', ...plain })).toBe(true);
    expect(isTypingField({ tagName: 'BUTTON', ...plain })).toBe(false);
    expect(isTypingField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });

  it('closes on Escape only outside a field and with nothing to take back', () => {
    const base = { isTyping: false, handled: false, confirming: false };
    expect(escapeAction(base)).toBe('close');
    expect(escapeAction({ ...base, isTyping: true })).toBe('leave_field');
    expect(escapeAction({ ...base, isTyping: true, handled: true })).toBe('ignore');
    expect(escapeAction({ ...base, confirming: true })).toBe('disarm');
  });
});
