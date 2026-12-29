import { describe, expect, it } from 'vitest';
import { createGestureHarness } from '~/agents/gesture_creator/harness';
import type { TraceStrokesOutput } from '~/agents/gesture_creator/schemas';
import { serverCanvasEnv } from '~/agents/gesture_creator/server_canvas.server';
import type { AgentUIMessage } from '~/agents/ui_message';
import { lastInspectedFont, requestedFont } from './gesture_creator_tools';

const focus = { id: 12, font_family: 'Noto_Serif_Devanagari' as const };

describe('requestedFont', () => {
  it('is the chat’s font in a focused chat, and refuses any other', () => {
    expect(requestedFont(focus, undefined)).toBe('Noto_Serif_Devanagari');
    expect(requestedFont(focus, 'Noto_Serif_Devanagari')).toBe('Noto_Serif_Devanagari');
    expect(() => requestedFont(focus, 'Nirmala_UI')).toThrow(/in Noto_Serif_Devanagari/);
  });

  it('is what the model names in a free chat, by key or display name', () => {
    expect(requestedFont(null, undefined)).toBeUndefined();
    expect(requestedFont(null, '')).toBeUndefined();
    expect(requestedFont(null, 'Nirmala_UI')).toBe('Nirmala_UI');
    expect(requestedFont(null, 'Noto Sans Telugu')).toBe('Noto_Sans_Telugu');
    expect(() => requestedFont(null, 'Comic Sans')).toThrow(/no font "Comic Sans"/);
  });
});

const inspected = (
  toolCallId: string,
  gesture_id: number,
  font_family: string
): AgentUIMessage => ({
  id: toolCallId,
  role: 'assistant',
  parts: [
    {
      type: 'tool-inspect_glyph',
      toolCallId,
      state: 'output-available',
      input: { gesture_id },
      output: {
        gesture_id,
        text: 'क',
        script: 'Devanagari',
        font_family,
        font_size: 12,
        text_center_offset: [0, 0],
        glyph_box: [0, 0, 10, 10],
        stroke_width: 2,
        nodes: [],
        edges: [],
        dots: [],
        images: {}
      }
    }
  ]
});

describe('lastInspectedFont', () => {
  it('is the font of the gesture’s newest inspection', () => {
    const messages = [
      inspected('a', 1, 'Noto_Sans_Devanagari'),
      inspected('b', 1, 'Adobe_Devanagari'),
      inspected('c', 2, 'Nirmala_UI')
    ];
    expect(lastInspectedFont(messages, 1)).toBe('Adobe_Devanagari');
    expect(lastInspectedFont(messages, 3)).toBeUndefined();
  });
});

describe('the harness in another font', () => {
  const signal = new AbortController().signal;
  const asked: (string | undefined)[] = [];
  let traced: TraceStrokesOutput | undefined;
  const harness = createGestureHarness({
    env: serverCanvasEnv,
    loadGesture: async (id, fontFamily) => {
      asked.push(fontFamily);
      return {
        id,
        uuid: '11111111-1111-4111-8111-111111111111',
        text: 'क',
        script_id: 1,
        font_family: fontFamily ?? 'Noto_Sans_Devanagari',
        font_size: 14,
        text_center_offset: [0, 0],
        gestures: []
      };
    },
    findTrace: () => traced
  });
  const font_family = 'Adobe_Devanagari';

  it('inspects, traces and proposes in the font asked for', async () => {
    const glyph = await harness.inspect({ gesture_id: 1, font_family }, signal);
    expect(glyph.font_family).toBe(font_family);
    const strokes = glyph.edges
      .filter((edge) => !edge.closed)
      .map((edge) => ({ path: [edge.from, edge.id, edge.to] }));
    traced = await harness.trace({ gesture_id: 1, font_family, strokes }, signal);
    expect(traced.glyph.font_family).toBe(font_family);
    // the call names only the trace: its font comes from it
    const proposed = await harness.propose(
      { trace_id: 't', pace_ms: 600, anim_fn: 'linear', summary: 's' },
      signal
    );
    expect(proposed.ok && proposed.proposal.font_family).toBe(font_family);
    expect(asked).toEqual([font_family, font_family, font_family]);
  });

  it('traces an admin’s edit in the font of the draft edited', async () => {
    asked.length = 0;
    const dot: [number, number] = [200, 200];
    const result = await harness.traceEdit(
      { gesture_id: 1, base: traced!, strokes: [{ dot }], marks: [] },
      signal
    );
    expect(result.ok && result.trace.glyph.font_family).toBe(font_family);
    expect(new Set(asked)).toEqual(new Set([font_family]));
  });
});
