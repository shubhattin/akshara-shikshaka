import { describe, expect, it } from 'vitest';
import { signTransferToolCallId } from '~/agents/batch';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import { lastProposalIn } from './batch_settle';
import {
  extractLatestProposal,
  findProposalDraft,
  pendingChatCandidates,
  pickPendingChatCandidate,
  resolveLatestReviewProposal,
  type ChatProposalCandidate,
  type PendingBatchCandidate
} from './gesture_review';

const makeProposal = (gestureId: number, summary: string): ProposedGesture => ({
  gesture_id: gestureId,
  uuid: '11111111-1111-4111-8111-111111111111',
  text: 'का',
  script_id: 1,
  font_family: 'Noto_Sans_Devanagari',
  font_size: 16,
  text_center_offset: [0, 0],
  gestures: [
    {
      index: 0,
      width: 10,
      color: 'ink',
      duration: 600,
      anim_fn: 'linear',
      simulate_pressure: false,
      points: [
        [100, 100],
        [200, 100]
      ]
    }
  ],
  summary
});

const t = (iso: string) => new Date(iso);

describe('pickPendingChatCandidate & resolveLatestReviewProposal', () => {
  const batchProposal = makeProposal(10, 'batch trace');
  const steeredProposal = makeProposal(10, 'steered trace');

  const batchItem = (over: Partial<PendingBatchCandidate> = {}): PendingBatchCandidate => ({
    id: 50,
    batch_id: 4,
    batch_title: 'Devanagari',
    chat_id: 'chat-batch',
    tool_call_id: 'tc-1',
    proposal: batchProposal,
    based_on_revision: 1,
    cost: 0.02,
    finished_at: t('2026-12-20T10:00:00Z'),
    created_at: t('2026-12-20T09:59:00Z'),
    ...over
  });

  const chat = (over: Partial<ChatProposalCandidate> = {}): ChatProposalCandidate => ({
    id: 'chat-batch',
    title: 'का',
    focused: true,
    last_proposal_at: t('2026-12-20T10:00:00Z'),
    applied_at: null,
    ...over
  });

  it('keeps the batch proposal when the run chat still has the original tool call', () => {
    const item = batchItem();
    const candidate = pickPendingChatCandidate({
      chats: [chat()],
      lastSavedAt: t('2026-12-19T00:00:00Z'),
      batchItem: item
    });
    const resolved = resolveLatestReviewProposal({
      batchItem: item,
      chatCandidate: candidate,
      chatProposal: { proposal: batchProposal, toolCallId: 'tc-1' }
    });
    expect(resolved?.kind).toBe('batch');
    if (resolved?.kind === 'batch') {
      expect(resolved.item_id).toBe(50);
      expect(resolved.is_transfer).toBe(false);
    }
  });

  it('surfaces a steered newer proposal on the batch run chat', () => {
    const item = batchItem();
    const candidate = pickPendingChatCandidate({
      chats: [chat({ last_proposal_at: t('2026-12-20T10:05:00Z') })],
      lastSavedAt: t('2026-12-19T00:00:00Z'),
      batchItem: item
    });
    const resolved = resolveLatestReviewProposal({
      batchItem: item,
      chatCandidate: candidate,
      chatProposal: { proposal: steeredProposal, toolCallId: 'tc-2' }
    });
    expect(resolved?.kind).toBe('chat');
    if (resolved?.kind === 'chat') {
      expect(resolved.tool_call_id).toBe('tc-2');
      expect(resolved.batch_id).toBe(4);
      expect(resolved.batch_item_id).toBe(50);
    }
  });

  it('surfaces a steered focused chat proposal over a zero-LLM transfer batch item (chat_id null)', () => {
    const transfer = batchItem({
      chat_id: null,
      tool_call_id: signTransferToolCallId(7),
      cost: 0
    });
    const steeredChat = chat({
      id: 'chat-steer',
      focused: true,
      last_proposal_at: t('2026-12-20T10:10:00Z')
    });
    const candidate = pickPendingChatCandidate({
      chats: [steeredChat],
      lastSavedAt: t('2026-12-19T00:00:00Z'),
      batchItem: transfer
    });
    expect(candidate?.id).toBe('chat-steer');
    const resolved = resolveLatestReviewProposal({
      batchItem: transfer,
      chatCandidate: candidate,
      chatProposal: { proposal: steeredProposal, toolCallId: 'tc-steer' }
    });
    expect(resolved?.kind).toBe('chat');
    if (resolved?.kind === 'chat') {
      expect(resolved.chat_id).toBe('chat-steer');
      expect(resolved.batch_item_id).toBe(50);
    }
  });

  it('does not let an older or non-focused chat override a zero-LLM transfer batch item', () => {
    const transfer = batchItem({
      chat_id: null,
      tool_call_id: signTransferToolCallId(7),
      cost: 0
    });
    const candidate = pickPendingChatCandidate({
      chats: [
        chat({
          id: 'free-chat',
          focused: false,
          last_proposal_at: t('2026-12-20T10:10:00Z')
        }),
        chat({
          id: 'older-focused',
          focused: true,
          last_proposal_at: t('2026-12-20T09:50:00Z')
        })
      ],
      lastSavedAt: t('2026-12-19T00:00:00Z'),
      batchItem: transfer
    });
    expect(candidate).toBeNull();
    const resolved = resolveLatestReviewProposal({
      batchItem: transfer,
      chatCandidate: candidate,
      chatProposal: null
    });
    expect(resolved?.kind).toBe('batch');
    if (resolved?.kind === 'batch') expect(resolved.is_transfer).toBe(true);
  });

  it('ignores chat proposals that were already applied or predate lastSavedAt (revision timestamp)', () => {
    expect(
      pickPendingChatCandidate({
        chats: [
          chat({
            last_proposal_at: t('2026-12-20T10:00:00Z'),
            applied_at: t('2026-12-20T10:01:00Z')
          })
        ],
        lastSavedAt: t('2026-12-19T00:00:00Z'),
        batchItem: null
      })
    ).toBeNull();

    expect(
      pickPendingChatCandidate({
        chats: [chat({ last_proposal_at: t('2026-12-20T10:00:00Z'), applied_at: null })],
        lastSavedAt: t('2026-12-20T10:05:00Z'),
        batchItem: null
      })
    ).toBeNull();
  });

  it('keeps an unapplied chat proposal visible when lastSavedAt is older (e.g. after notes edit)', () => {
    const candidate = pickPendingChatCandidate({
      chats: [chat({ id: 'chat-1', last_proposal_at: t('2026-12-20T10:05:00Z') })],
      lastSavedAt: t('2026-12-20T09:00:00Z'),
      batchItem: null
    });
    expect(candidate?.id).toBe('chat-1');
  });

  it('lists every chat that may hold the proposal, so one about another font can be skipped', () => {
    const candidates = pendingChatCandidates({
      chats: [
        chat({ id: 'free', focused: false, last_proposal_at: t('2026-12-20T10:20:00Z') }),
        chat({ id: 'applied', applied_at: t('2026-12-20T10:01:00Z') }),
        chat({ id: 'focused', last_proposal_at: t('2026-12-20T10:10:00Z') })
      ],
      lastSavedAt: t('2026-12-20T09:00:00Z'),
      batchItem: null
    });
    expect(candidates.map((c) => c.id)).toEqual(['free', 'focused']);
  });
});

describe('extractLatestProposal', () => {
  it('returns the newest valid proposal matching gestureId and skips failures or other gestures', () => {
    const p1 = makeProposal(10, 'first');
    const p2 = makeProposal(99, 'other gesture');
    const p3 = makeProposal(10, 'second');
    const found = extractLatestProposal(
      [
        {
          parts: [
            {
              type: 'tool-propose_gesture',
              toolCallId: 'tc-1',
              state: 'output-available',
              input: { trace_id: 't1', pace_ms: 600, anim_fn: 'linear', summary: 'first' },
              output: { ok: true, proposal: p1 }
            }
          ]
        },
        {
          parts: [
            {
              type: 'tool-propose_gesture',
              toolCallId: 'tc-2',
              state: 'output-available',
              input: { trace_id: 't2', pace_ms: 600, anim_fn: 'linear', summary: 'second' },
              output: { ok: true, proposal: p3 }
            },
            {
              type: 'tool-propose_gesture',
              toolCallId: 'tc-3',
              state: 'output-available',
              input: { trace_id: 't3', pace_ms: 600, anim_fn: 'linear', summary: 'other' },
              output: { ok: true, proposal: p2 }
            },
            {
              type: 'tool-propose_gesture',
              toolCallId: 'tc-4',
              state: 'output-available',
              input: { trace_id: 't4', pace_ms: 600, anim_fn: 'linear', summary: 'failed' },
              output: { ok: false, error: 'bad trace' }
            }
          ]
        }
      ],
      10
    );
    expect(found?.toolCallId).toBe('tc-2');
    expect(found?.proposal.summary).toBe('second');
  });

  it('does not take a proposal in another font for the asked one', () => {
    const propose = (toolCallId: string, font_family: string) => ({
      parts: [
        {
          type: 'tool-propose_gesture' as const,
          toolCallId,
          state: 'output-available' as const,
          input: { trace_id: 't', pace_ms: 600, anim_fn: 'linear' as const, summary: '' },
          output: { ok: true as const, proposal: { ...makeProposal(10, ''), font_family } }
        }
      ]
    });
    const messages = [
      propose('sans', 'Noto_Sans_Devanagari'),
      propose('adobe', 'Adobe_Devanagari')
    ];
    expect(extractLatestProposal(messages, 10)?.toolCallId).toBe('adobe');
    expect(extractLatestProposal(messages, 10, 'Noto_Sans_Devanagari')?.toolCallId).toBe('sans');
    expect(extractLatestProposal(messages, 10, 'Nirmala_UI')).toBeNull();
  });
});

describe('the draft behind a proposal (review dialog Fix tab) and the newest proposal', () => {
  const trace: AgentUIMessage['parts'][number] = {
    type: 'tool-trace_strokes',
    toolCallId: 'trace-1',
    state: 'output-available',
    input: { gesture_id: 10, strokes: [{ path: ['N1', 'E1', 'N2'], label: 'Bar' }] },
    output: {
      gesture_id: 10,
      glyph: { font_family: 'Noto_Sans_Devanagari', font_size: 16, text_center_offset: [0, 0] },
      ok: true,
      strokes: [
        {
          index: 0,
          label: 'Bar',
          points: [
            [100, 100],
            [200, 100]
          ],
          length: 100,
          start: [100, 100],
          end: [200, 100],
          off_ink: 0
        }
      ],
      coverage: 1,
      uncovered: [],
      retraced: 0,
      missed_dots: [],
      issues: [],
      images: {}
    }
  };
  const propose = (
    id: string,
    traceId: string,
    summary: string
  ): AgentUIMessage['parts'][number] => ({
    type: 'tool-propose_gesture',
    toolCallId: id,
    state: 'output-available',
    input: { trace_id: traceId, summary, pace_ms: 600, anim_fn: 'linear' },
    output: { ok: true, proposal: makeProposal(10, summary) }
  });
  const messages: AgentUIMessage[] = [
    { id: 'a1', role: 'assistant', parts: [trace, propose('p1', 'trace-1', 'first')] },
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'loop the knot' }] },
    { id: 'a2', role: 'assistant', parts: [propose('p2', 'trace-1', 'steered')] }
  ];

  it('finds the trace a proposal was made from, plan and points', () => {
    const draft = findProposalDraft(messages, 'p2');
    expect(draft?.id).toBe('trace-1');
    expect(draft?.strokes[0]?.spec).toEqual({ path: ['N1', 'E1', 'N2'], label: 'Bar' });
    expect(draft?.strokes[0]?.points).toHaveLength(2);
    expect(findProposalDraft(messages, 'missing')).toBeNull();
  });

  it('takes the newest proposal (what the batch item follows after a steer)', () => {
    expect(lastProposalIn(messages)?.toolCallId).toBe('p2');
    expect(lastProposalIn(messages.slice(0, 2))?.proposal.summary).toBe('first');
    expect(lastProposalIn([messages[1]!])).toBeNull();
  });
});
