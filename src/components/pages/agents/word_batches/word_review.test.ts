import { describe, expect, it } from 'vitest';
import {
  advanceAfterSettle,
  bulkSummary,
  lessonListLabel,
  neighbourOf,
  nextToReview,
  plannedImages,
  proposalsOutdated,
  reviewPlan,
  savedSummary,
  siblingOverlaps,
  waitingVersions,
  type AlsoProposed,
  type BatchProposal
} from './word_review';
import {
  coupledImageOf,
  imageSummaryParts,
  promptForMeaning,
  summarizeImages,
  type CoupledImage
} from './coupled_image';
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

const image = (id: number, over: Partial<CoupledImage> = {}): CoupledImage => ({
  id,
  word_id: null,
  word_snapshot: 'कमलम्',
  text_en_snapshot: 'meaning of कमलम्',
  prompt_snapshot: 'Draw कमलम्, meaning "meaning of कमलम्".',
  status: 'ready_for_review',
  transport: 'openai_batch',
  image_asset_id: id * 10,
  image_s3_key: `images/${id}.webp`,
  error: null,
  proposal_tool_call_id: 'call-2',
  ...over
});
const pending = (id: number, over: Partial<CoupledImage> = {}) =>
  image(id, { status: 'submitted', image_asset_id: null, image_s3_key: null, ...over });

describe('coupledImageOf', () => {
  const lotus = { word: 'कमलम्', text_en: 'meaning of कमलम्' };
  const idOf = (images: CoupledImage[], word = lotus) => coupledImageOf(images, word, 'call-2')?.id;
  const old = { proposal_tool_call_id: 'call-1' };

  it('takes the newest picture of the proposal on show', () => {
    expect(idOf([image(3), image(2), image(4, old)])).toBe(3);
    expect(idOf([image(2), image(3)])).toBe(3);
    expect(idOf([image(1, { word_snapshot: 'कपिः' })])).toBeUndefined();
  });

  it('falls back to an earlier proposal, the same meaning first', () => {
    const other = { ...old, text_en_snapshot: 'water' };
    expect(idOf([image(5, other), image(4, old), image(3, old)])).toBe(4);
    expect(idOf([image(5, other), image(3, other)])).toBe(5);
  });

  it('forgets pictures turned down, cancelled or deleted, and prefers any to a failed one', () => {
    const gone = [
      image(9, { status: 'rejected', image_asset_id: null, image_s3_key: null }),
      image(8, { status: 'cancelled', image_asset_id: null, image_s3_key: null }),
      image(7, { image_asset_id: null, image_s3_key: null })
    ];
    expect(idOf(gone)).toBeUndefined();
    expect(idOf([...gone, image(2)])).toBe(2);
    expect(idOf([pending(6, { status: 'failed' }), image(2)])).toBe(2);
    expect(idOf([pending(6, { status: 'failed' })])).toBe(6);
  });

  it('matches a word however it was typed', () => {
    const decomposed = 'क\u093C';
    const images = [image(1, { word_snapshot: decomposed.normalize('NFC') })];
    expect(idOf(images, { word: ` ${'\u0958'} `, text_en: 'x' })).toBe(1);
  });
});

describe('pictures of accepted words', () => {
  const words = [word('कमलम्'), word('कथा', { recommended: false })];
  type Options = NonNullable<Parameters<typeof reviewPlan>[3]>;
  const plan = (
    images: CoupledImage[],
    decisions: Options['decisions'] = {},
    {
      edits = {},
      existing = [],
      mode = 'append',
      reuse = true,
      proposed = words
    }: {
      edits?: Parameters<typeof reviewPlan>[2];
      existing?: { word: string; text_en: string; image_id: number | null }[];
      mode?: 'append' | 'replace';
      reuse?: boolean;
      proposed?: BatchProposal['words'];
    } = {}
  ) =>
    reviewPlan(
      {
        proposal: { lesson_text: 'क', words: proposed },
        existing_words: existing,
        tool_call_id: 'call-2',
        coupled_images: images
      },
      mode,
      edits,
      { decisions, reuse }
    );
  const lotus = { word: 'कमलम्', text_en: 'meaning of कमलम्' };

  it('leaves a ready picture to the server, which attaches the same one', () => {
    const review = plan([image(1)]);
    expect(review.slots[0]).toMatchObject({ kind: 'ready', included: true });
    expect(Object.keys(review.words[0]!)).toEqual(['word', 'text_en']);
    expect(plannedImages(review)).toBe('with 1 image');
  });

  it('skips a picture, or takes the very one that was chosen', () => {
    const skipped = plan([image(1)], { 1: { imageChoice: 'skip' } });
    expect(skipped.words).toEqual([
      { ...lotus, image_asset_id: null, attach_pending_image: false }
    ]);
    expect(plannedImages(skipped)).toBeNull();
    expect(plan([image(1)], { 1: { imageChoice: 'use' } }).words).toEqual([
      { ...lotus, image_asset_id: 10 }
    ]);
  });

  it('lets a pending picture follow its word, unless told not to', () => {
    const review = plan([pending(1)]);
    expect(review.words).toEqual([lotus]);
    expect(plannedImages(review)).toBe('1 image to come');
    // also when it is finished by the time the words are saved
    expect(plan([pending(1)], { 1: { attachPending: false } }).words).toEqual([
      { ...lotus, image_asset_id: null, attach_pending_image: false }
    ]);
  });

  it('remembers that a picture was not wanted once it is done', () => {
    const decisions = { 1: { attachPending: false } };
    expect(plan([image(1)], decisions).words[0]).toMatchObject({ image_asset_id: null });
  });

  it('does not take a picture of an earlier meaning by itself', () => {
    const old = { proposal_tool_call_id: 'call-1', text_en_snapshot: 'water' };
    expect(plan([image(1, old)]).slots[0]).toMatchObject({ included: false, staleMeaning: true });
    expect(plan([image(1, old)]).words[0]).toMatchObject({ image_asset_id: null });
    expect(plan([image(1, old)], { 1: { imageChoice: 'use' } }).words[0]).toMatchObject({
      image_asset_id: 10
    });
    expect(plan([pending(1, old)], { 1: { attachPending: true } }).words[0]).toMatchObject({
      attach_pending_image: true
    });
  });

  it('leaves out a picture of this proposal once its word means something else', () => {
    const edits = { 0: { text_en: 'water' } };
    const water = { word: 'कमलम्', text_en: 'water' };
    const ready = plan([image(1)], {}, { edits });
    expect(ready.slots[0]).toMatchObject({ kind: 'ready', included: false, staleMeaning: true });
    // said outright: the server would attach it
    expect(ready.words).toEqual([{ ...water, image_asset_id: null, attach_pending_image: false }]);
    expect(plannedImages(ready)).toBeNull();
    const active = plan([pending(1)], {}, { edits });
    expect(active.slots[0]).toMatchObject({ kind: 'active', included: false, staleMeaning: true });
    expect(active.words).toEqual([{ ...water, image_asset_id: null, attach_pending_image: false }]);

    expect(plan([image(1)], { 1: { imageChoice: 'use' } }, { edits }).words).toEqual([
      { ...water, image_asset_id: 10 }
    ]);
    expect(plan([pending(1)], { 1: { attachPending: true } }, { edits }).words).toEqual([
      { ...water, attach_pending_image: true }
    ]);
  });

  it('does not offer a saved picture again for another meaning', () => {
    const saved = image(1, { status: 'applied' });
    expect(plan([saved]).slots[0]).toMatchObject({ included: true });
    expect(plan([saved], {}, { edits: { 0: { text_en: 'water' } } }).slots[0]).toMatchObject({
      included: false
    });
  });

  it('keeps the picture the lesson has, unless another is chosen', () => {
    const existing = [{ ...lotus, image_id: 5 }];
    const keep = plan([image(1)], {}, { existing, mode: 'replace' });
    expect(keep.slots[0]).toMatchObject({ included: false });
    const chosen = plan([image(1)], { 1: { imageChoice: 'use' } }, { existing, mode: 'replace' });
    expect(chosen.words[0]).toMatchObject({ image_asset_id: 10 });
    expect(plan([], {}, { existing, mode: 'replace' }).slots[0]).toEqual({ kind: 'kept' });
  });

  it('has nothing to make for a plaque or a reused picture', () => {
    const match = {
      word_id: 70,
      lesson_id: 7,
      lesson_text: 'म',
      text_en: 'lotus',
      image_id: 3,
      audio_id: null
    };
    const proposed = [
      word('कॣ-कारः', { is_letter_plaque: true }),
      word('कपिः', { cross_lesson_match: match })
    ];
    const slots = plan([], {}, { proposed }).slots;
    expect(slots).toEqual([{ kind: 'plaque' }, { kind: 'reuse', lessonText: 'म' }]);
    expect(plan([], {}, { proposed, reuse: false }).slots[1]).toEqual({ kind: 'none' });
  });

  it('offers one for an extra word, and looks for it anew once the word is edited', () => {
    const extra = plan([image(1)], {}, { edits: { 1: { picked: true } } });
    expect(extra.slots[1]).toEqual({ kind: 'none' });
    const edited = plan([image(1)], {}, { edits: { 0: { word: 'कपिः' } } });
    expect(edited.slots[0]).toEqual({ kind: 'none' });
  });

  it('gives each word its own decision when an earlier one is unticked', () => {
    const other = image(2, { word_snapshot: 'कथा', text_en_snapshot: 'meaning of कथा' });
    const review = plan(
      [other, image(1)],
      { 2: { imageChoice: 'use' } },
      { edits: { 0: { picked: false }, 1: { picked: true } } }
    );
    expect(review.words).toEqual([{ word: 'कथा', text_en: 'meaning of कथा', image_asset_id: 20 }]);
  });

  it('asks for the new meaning when a picture is made again', () => {
    expect(promptForMeaning(image(1), 'lotus')).toBe('Draw कमलम्, meaning "lotus".');
    expect(promptForMeaning(image(1), 'meaning of कमलम्')).toBe(image(1).prompt_snapshot);
  });
});

describe('image counts', () => {
  const counts = { total: 24, ready: 0, active: 0, applied: 0, failed: 0 };
  const text = (over: Partial<typeof counts>) =>
    imageSummaryParts({ ...counts, ...over }, 'openai_batch')
      .map((part) => part.text)
      .join(' · ');

  it('says what is left to do, or that all is done', () => {
    expect(text({ ready: 18, active: 6 })).toBe('18 ready · 6 in batch');
    expect(text({ applied: 20, failed: 4 })).toBe('20 applied · 4 failed');
    expect(text({ applied: 24 })).toBe('24/24 applied');
    expect(text({ total: 0 })).toBe('none yet');
  });

  it('adds pictures to what was saved', () => {
    const saved = { added_count: 4, removed_count: 0, skipped_words: [], reused_media_count: 0 };
    expect(savedSummary({ ...saved, attached_images: 3, pending_images: 1 })).toBe(
      '+4 added · 3 images attached · 1 image pending'
    );
    expect(savedSummary({ ...saved, attached_images: 0, pending_images: 0 })).toBe('+4 added');
  });
});

describe('fresh proposals', () => {
  const base = (id: number) => ({
    id,
    status: 'proposed',
    tool_call_id: 'call-1',
    based_on_revision: 1,
    current_revision: 1
  });
  const row = (id: number, images: CoupledImage[] = []) => ({
    ...base(id),
    coupled_images: images
  });
  const version = (id: number, over = {}, images: CoupledImage[] = []) => ({
    ...base(id),
    image_summary: summarizeImages(images),
    ...over
  });
  const loaded = [row(1), row(2)];
  const items = [version(1), version(2)];

  it('downloads again for a new, steered or edited lesson, not when one is settled', () => {
    expect(proposalsOutdated(items, loaded)).toBe(false);
    expect(proposalsOutdated([version(1), version(2, { status: 'applied' })], loaded)).toBe(false);
    expect(proposalsOutdated([...items, version(3)], loaded)).toBe(true);
    expect(proposalsOutdated([version(1, { tool_call_id: 'call-2' })], loaded)).toBe(true);
    expect(proposalsOutdated([version(1, { current_revision: 2 })], loaded)).toBe(true);
  });

  it('downloads again when a picture is asked for, finished or saved', () => {
    const making = [row(1, [pending(1)])];
    expect(proposalsOutdated([version(1, {}, [pending(1)])], making)).toBe(false);
    expect(proposalsOutdated([version(1, {}, [image(1)])], making)).toBe(true);
    expect(proposalsOutdated([version(1, {}, [pending(2), pending(1)])], making)).toBe(true);
    expect(waitingVersions([version(1, {}, [pending(1)])])).not.toBe(
      waitingVersions([version(1, {}, [image(1)])])
    );
  });

  it('tells waiting proposals apart by their version', () => {
    expect(waitingVersions(items)).not.toBe(waitingVersions([version(1)]));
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
