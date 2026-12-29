import { describe, expect, it } from 'vitest';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { FontFamily } from '~/state/font_families';
import {
  followNewChatProposal,
  reanchorEmptyVariantBatchItems,
  settleBatchItemsOnSave
} from './batch_settle';
import { recordingTransaction } from './fake_database';

const SERIF: FontFamily = 'Noto_Serif_Devanagari';
const FONT_FILTER = /"agent_batch_items"\."font_family" = \$\d+/;

const save = { gestureId: 10, fontFamily: SERIF, revision: 3, userId: 'admin' };

describe('settling batch items on a save', () => {
  it('only supersedes proposals in the saved font', async () => {
    const { tx, queries } = recordingTransaction();
    await settleBatchItemsOnSave(tx, { ...save, chatId: null });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(FONT_FILTER);
    expect(queries[0]!.params).toEqual(expect.arrayContaining(['superseded', 10, SERIF]));
  });

  it.each([
    { from: 'a chat', input: { chatId: 'chat-1' } },
    { from: 'a zero-LLM item', input: { chatId: null, batchItemId: 7 } }
  ])('only applies the item saved from $from in the saved font', async ({ input }) => {
    const { tx, queries } = recordingTransaction();
    await settleBatchItemsOnSave(tx, { ...save, ...input });
    expect(queries).toHaveLength(2);
    expect(queries[0]!.params).toEqual(expect.arrayContaining(['applied', 3, 10, SERIF]));
    for (const query of queries) {
      expect(query.sql).toMatch(FONT_FILTER);
      expect(query.params).toContain(SERIF);
    }
  });
});

describe('reanchoring waiting proposals when an empty variant is added', () => {
  it('moves matching null-base proposals onto revision 1 and supersedes the rest in that font', async () => {
    const { tx, queries } = recordingTransaction();
    await reanchorEmptyVariantBatchItems(tx, {
      gestureId: 10,
      fontFamily: SERIF,
      revision: 1,
      fontSize: 12,
      textCenterOffset: [2, 17],
      userId: 'admin'
    });
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toMatch(FONT_FILTER);
    expect(queries[0]!.sql).toContain('is null');
    expect(queries[0]!.params).toEqual(expect.arrayContaining([1, 10, SERIF, 12, 2, 17]));
    expect(queries[1]!.sql).toMatch(FONT_FILTER);
    expect(queries[1]!.params).toEqual(expect.arrayContaining(['superseded', 10, SERIF, 1]));
  });
});

describe('a batch chat proposing again', () => {
  const proposal: ProposedGesture = {
    gesture_id: 10,
    uuid: '11111111-1111-4111-8111-111111111111',
    text: 'का',
    script_id: 1,
    font_family: SERIF,
    font_size: 12,
    text_center_offset: [2, 17],
    gestures: [
      {
        index: 0,
        width: 12,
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
    summary: ''
  };
  const reply = (font_family: string): AgentUIMessage => ({
    id: 'a1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-propose_gesture',
        toolCallId: 'p1',
        state: 'output-available',
        input: { trace_id: 't1', pace_ms: 600, anim_fn: 'linear', summary: '' },
        output: { ok: true, proposal: { ...proposal, font_family } }
      }
    ]
  });

  it('moves only the item of the proposal’s font, based on that font’s version', async () => {
    const { tx, queries } = recordingTransaction();
    await followNewChatProposal(tx, { chatId: 'chat-1', newest: reply(SERIF) });
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).toMatch(FONT_FILTER);
    expect(sql).toMatch(/"text_gesture_variants"\."font_family" = \$\d+/);
    expect(params.filter((param) => param === SERIF)).toHaveLength(2);
  });

  it('ignores a font that no longer exists', async () => {
    const { tx, queries } = recordingTransaction();
    await followNewChatProposal(tx, { chatId: 'chat-1', newest: reply('Old_Font') });
    expect(queries).toEqual([]);
  });
});
