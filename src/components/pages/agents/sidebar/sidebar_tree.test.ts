import { describe, expect, it } from 'vitest';
import {
  buildSidebarTree,
  matchesStatus,
  reviewFont,
  statusCounts,
  type SidebarCategory,
  type SidebarGesture
} from './sidebar_tree';

const g = (over: Partial<SidebarGesture> & { id: number }): SidebarGesture => ({
  text: `g${over.id}`,
  text_key: `k${over.id}`,
  script_id: 1,
  revision: 1,
  updated_at: '2026-10-01T00:00:00Z',
  strokes: 3,
  current_font: 'Noto_Sans_Devanagari',
  is_draft: false,
  variant_count: 1,
  category_id: null,
  lesson_order: null,
  chats: 1,
  latest_activity: '2026-10-01T00:00:00Z',
  streaming: false,
  has_pending_chat_proposal: false,
  batches: [],
  ...over
});

const categories: SidebarCategory[] = [
  { id: 10, name: 'Svara', order: 1 },
  { id: 20, name: 'Vyanjana', order: 2 }
];
const name = (id: number) => `S${id}`;
const ids = (entries: { gesture: { id: number } }[]) => entries.map((e) => e.gesture.id);

const batch = (batch_id: number, status: SidebarGesture['batches'][number]['status']) => ({
  batch_id,
  font_family: 'Noto_Sans_Devanagari' as const,
  status,
  chat_id: null,
  batch_title: '',
  batch_created_at: '2026-10-01T00:00:00Z'
});

describe('buildSidebarTree', () => {
  const gestures = [
    g({ id: 1, category_id: 20, lesson_order: 2 }),
    g({ id: 2, category_id: 10, lesson_order: 5 }),
    g({ id: 3, category_id: 10, lesson_order: 1 }),
    g({ id: 4 }),
    g({ id: 5, script_id: 2, category_id: 10, lesson_order: 1 })
  ];

  it('groups one script by category in lesson order, uncategorized last', () => {
    const tree = buildSidebarTree(
      gestures,
      categories,
      { mode: 'category', script: 1, statuses: [] },
      name
    );
    expect(tree.map((t) => t.label)).toEqual(['Svara', 'Vyanjana', 'Uncategorized']);
    expect(ids(tree[0]!.entries)).toEqual([3, 2]);
  });

  it('nests script → category when every script is shown', () => {
    const tree = buildSidebarTree(
      gestures,
      categories,
      { mode: 'category', script: 'all', statuses: [] },
      name
    );
    expect(tree.map((t) => t.label)).toEqual(['S1', 'S2']);
    expect(tree[1]!.children!.map((c) => c.label)).toEqual(['Svara']);
    expect(tree[0]!.entries).toHaveLength(4);
  });

  it('groups by batch, newest first, with the item status and a loose group', () => {
    const tree = buildSidebarTree(
      [
        g({ id: 1, batches: [batch(2, 'proposed'), batch(1, 'applied')] }),
        g({ id: 2, batches: [batch(1, 'failed')] }),
        g({ id: 3 })
      ],
      categories,
      { mode: 'batch', script: 'all', statuses: [] },
      name
    );
    expect(tree.map((t) => t.key)).toEqual(['batch:2', 'batch:1', 'batch:none']);
    expect(tree[0]!.toReview).toBe(1);
    // what needs attention stays listed; applied rows fold away
    expect(tree[1]!.entries.map((e) => e.batchStatus)).toEqual(['failed']);
    expect(tree[1]!.settled!.map((e) => e.batchStatus)).toEqual(['applied']);
    // gesture 1 waits for review in batch 2 only
    expect(tree[1]!.toReview).toBe(0);
  });

  it('works as an inbox: attention first, progress over the whole batch, newest batch owns chat proposals', () => {
    const gestures = [
      g({ id: 1, batches: [batch(5, 'applied')] }),
      g({ id: 2, batches: [batch(5, 'failed')] }),
      g({ id: 3, batches: [batch(5, 'running')] }),
      g({ id: 4, batches: [{ ...batch(5, 'proposed'), proposed_strokes: 6 }] }),
      // applied here, then steered: the chat's newer proposal waits (this is the newest batch)
      g({
        id: 5,
        has_pending_chat_proposal: true,
        batches: [batch(5, 'applied'), batch(4, 'applied')]
      })
    ];
    const [inbox, older] = buildSidebarTree(
      gestures,
      categories,
      { mode: 'batch', script: 'all', statuses: [] },
      name
    );
    expect(inbox!.entries.map((e) => [e.gesture.id, e.state])).toEqual([
      [4, 'to_review'],
      [5, 'to_review'],
      [3, 'working'],
      [2, 'failed']
    ]);
    expect(inbox!.entries[0]!.proposedStrokes).toBe(6);
    expect(inbox!.settled!.map((e) => e.gesture.id)).toEqual([1]);
    expect(inbox!.progress).toEqual({
      to_review: 2,
      working: 1,
      failed: 1,
      rejected: 0,
      applied: 1
    });
    expect(inbox!.toReview).toBe(2);
    expect(older!.settled!.map((e) => e.gesture.id)).toEqual([5]);

    // chips filter the rows, never the progress
    const [filtered] = buildSidebarTree(
      gestures,
      categories,
      { mode: 'batch', script: 'all', statuses: ['running'] },
      name
    );
    expect(ids(filtered!.entries)).toEqual([3]);
    expect(filtered!.progress).toEqual(inbox!.progress);
  });

  it('lists a gesture under "To review" only in the batch whose proposal waits', () => {
    const gestures = [
      g({ id: 1, strokes: 0, batches: [batch(2, 'proposed'), batch(1, 'applied')] }),
      g({ id: 2, strokes: 3, batches: [batch(1, 'superseded')] })
    ];
    const toReview = buildSidebarTree(
      gestures,
      categories,
      { mode: 'batch', script: 'all', statuses: ['to_review'] },
      name
    );
    expect(toReview.map((t) => [t.key, ids(t.entries)])).toEqual([['batch:2', [1]]]);
    const either = buildSidebarTree(
      gestures,
      categories,
      { mode: 'batch', script: 'all', statuses: ['to_review', 'saved'] },
      name
    );
    expect(either.map((t) => [t.key, ids(t.entries)])).toEqual([
      ['batch:2', [1]],
      ['batch:1', [2]]
    ]);
  });

  it('orders recent by activity and filters by status and search', () => {
    const tree = buildSidebarTree(
      [
        g({ id: 1, latest_activity: '2026-10-02T00:00:00Z' }),
        g({ id: 2, latest_activity: '2026-10-03T00:00:00Z' }),
        g({ id: 3, strokes: 0 })
      ],
      categories,
      { mode: 'recent', script: 'all', statuses: ['saved'] },
      name
    );
    expect(ids(tree[0]!.entries)).toEqual([2, 1]);
    const searched = buildSidebarTree(
      [g({ id: 1, text: 'अ' }), g({ id: 2, text: 'क' })],
      categories,
      { mode: 'recent', script: 'all', statuses: [], needle: 'क' },
      name
    );
    expect(ids(searched[0]!.entries)).toEqual([2]);
  });
});

describe('status chips', () => {
  it('distinguishes to_review (batch or chat), saved, and empty', () => {
    expect(matchesStatus(g({ id: 1, strokes: 0 }), 'saved')).toBe(false);
    expect(matchesStatus(g({ id: 1, strokes: 0 }), 'empty')).toBe(true);
    expect(matchesStatus(g({ id: 1, batches: [batch(1, 'proposed')] }), 'to_review')).toBe(true);
    expect(matchesStatus(g({ id: 1, has_pending_chat_proposal: true }), 'to_review')).toBe(true);
    expect(
      statusCounts(
        [
          g({ id: 1, strokes: 3 }),
          g({ id: 2, strokes: 0, has_pending_chat_proposal: true }),
          g({ id: 3, script_id: 2, strokes: 3 })
        ],
        1
      )
    ).toEqual({ to_review: 1, running: 0, saved: 1, empty: 1 });
  });

  it('shows gestures an agent works on now under running (batch run or a replying chat)', () => {
    expect(matchesStatus(g({ id: 1, streaming: true }), 'running')).toBe(true);
    expect(matchesStatus(g({ id: 1, batches: [batch(1, 'queued')] }), 'running')).toBe(true);
    expect(matchesStatus(g({ id: 1, batches: [batch(1, 'running')] }), 'running')).toBe(true);
    expect(matchesStatus(g({ id: 1, batches: [batch(1, 'proposed')] }), 'running')).toBe(false);
    expect(matchesStatus(g({ id: 1 }), 'running')).toBe(false);
  });
});

describe('reviewFont', () => {
  const adobe = { ...batch(2, 'proposed'), font_family: 'Adobe_Devanagari' as const };
  const chats = [{ focus_font_family: 'Nirmala_UI' as const }, { focus_font_family: null }];

  it('opens a batch row in the font of that batch', () => {
    const gesture = g({ id: 1, batches: [adobe, batch(1, 'applied')] });
    expect(reviewFont(gesture, chats, 1)).toBe('Noto_Sans_Devanagari');
    expect(reviewFont(gesture, chats, 2)).toBe('Adobe_Devanagari');
  });

  it('opens elsewhere in the font a proposal waits in, so it is not missed', () => {
    expect(reviewFont(g({ id: 1, batches: [adobe] }), chats)).toBe('Adobe_Devanagari');
    expect(
      reviewFont(
        g({
          id: 1,
          has_pending_chat_proposal: true,
          pending_chat_proposal_font: 'Noto_Serif_Devanagari'
        }),
        chats
      )
    ).toBe('Noto_Serif_Devanagari');
    expect(reviewFont(g({ id: 1, has_pending_chat_proposal: true }), chats)).toBe('Nirmala_UI');
  });

  it('leaves a gesture with nothing waiting to its current font', () => {
    expect(reviewFont(g({ id: 1, batches: [batch(1, 'applied')] }), chats)).toBeUndefined();
    expect(reviewFont(g({ id: 1, has_pending_chat_proposal: true }), [])).toBeUndefined();
  });
});

it('batch rows count saved strokes only in the font the batch drew', () => {
  const other = { ...batch(9, 'proposed'), font_family: 'Adobe_Devanagari' as const };
  const [adobe, noto] = buildSidebarTree(
    [g({ id: 1, strokes: 5, batches: [other, batch(8, 'proposed')] })],
    categories,
    { mode: 'batch', script: 'all', statuses: [] },
    name
  );
  expect(adobe!.entries[0]!.savedStrokes).toBeNull();
  expect(noto!.entries[0]!.savedStrokes).toBe(5);
});
