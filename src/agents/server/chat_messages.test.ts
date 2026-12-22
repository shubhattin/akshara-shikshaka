import {
  convertToModelMessages,
  readUIMessageStream,
  tool,
  validateUIMessages,
  type ModelMessage,
  type UIMessageChunk
} from 'ai';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import type { InspectGlyphOutput } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import {
  closeDanglingToolCalls,
  liftServerInspections,
  needsInspection,
  pruneHarnessImages,
  serverInspectPart,
  SERVER_INSPECT_PREFIX,
  withHistoryCacheBreakpoint,
  withLeadingToolPart
} from './chat_messages';

type Part = AgentUIMessage['parts'][number];

const assistant = (parts: Part[], id = 'a1'): AgentUIMessage => ({ id, role: 'assistant', parts });

const inspect = (
  toolCallId: string,
  gestureId: number,
  state: 'input-available' | 'output-available' = 'output-available'
): Part =>
  state === 'input-available'
    ? {
        type: 'tool-inspect_glyph',
        toolCallId,
        state: 'input-available',
        input: { gesture_id: gestureId }
      }
    : {
        type: 'tool-inspect_glyph',
        toolCallId,
        state: 'output-available',
        input: { gesture_id: gestureId },
        output: {
          gesture_id: gestureId,
          text: 'a',
          script: 'Latn',
          font_family: 'sans',
          font_size: 16,
          text_center_offset: [0, 0],
          glyph_box: [0, 0, 10, 10],
          stroke_width: 2,
          nodes: [],
          edges: [],
          dots: [],
          images: { glyph: 'data:image/png;base64,AA' }
        }
      };

const trace = (toolCallId: string): Part => ({
  type: 'tool-trace_strokes',
  toolCallId,
  state: 'output-available',
  input: { gesture_id: 1, strokes: [] },
  output: {
    gesture_id: 1,
    glyph: { font_family: 'sans', font_size: 16, text_center_offset: [0, 0] },
    ok: true,
    strokes: [],
    coverage: 1,
    uncovered: [],
    retraced: 0,
    missed_dots: [],
    issues: [],
    images: { strokes: 'data:image/png;base64,AA' }
  }
});

describe('closeDanglingToolCalls', () => {
  it('fails calls that never ran and drops half-streamed ones', () => {
    const [closed] = closeDanglingToolCalls([
      assistant([
        inspect('c1', 1, 'input-available'),
        { type: 'tool-trace_strokes', toolCallId: 'c2', state: 'input-streaming' }
      ])
    ]);
    expect(closed!.parts).toHaveLength(1);
    expect(closed!.parts[0]).toMatchObject({ state: 'output-error' });
  });

  it('drops replies cancelled before any content', () => {
    const user: AgentUIMessage = {
      id: 'u1',
      role: 'user',
      parts: [{ type: 'text', text: 'hi' }]
    };
    expect(closeDanglingToolCalls([user, assistant([{ type: 'step-start' }])])).toEqual([user]);
  });
});

describe('pruneHarnessImages', () => {
  const imagesOf = (pruned: AgentUIMessage[], id: string) => {
    const found = pruned
      .flatMap((m) => m.parts)
      .find((p) => 'toolCallId' in p && p.toolCallId === id);
    if (found?.type === 'tool-inspect_glyph' && found.state === 'output-available')
      return Object.keys(found.output.images).length;
    if (found?.type === 'tool-trace_strokes' && found.state === 'output-available')
      return Object.keys(found.output.images).length;
    throw new Error(`missing images for ${id}`);
  };

  it('keeps images of the latest inspect per gesture and of recent traces', () => {
    const pruned = pruneHarnessImages([
      assistant([inspect('i-old', 1), trace('t1'), trace('t2')], 'a1'),
      assistant([inspect('i-new', 1), trace('t3')], 'a2')
    ]);
    expect(imagesOf(pruned, 'i-old')).toBe(0);
    expect(imagesOf(pruned, 'i-new')).toBe(1);
    // fewer than a batch past the newest two: nothing dropped yet
    expect(imagesOf(pruned, 't1')).toBe(1);
    expect(imagesOf(pruned, 't3')).toBe(1);
  });

  it('drops old trace images in batches, so earlier history stays the same for a while', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i + 1}`);
    const kept = (n: number) => {
      const pruned = pruneHarnessImages([assistant(ids(n).map((id) => trace(id)))]);
      return ids(n).filter((id) => imagesOf(pruned, id) > 0);
    };
    expect(kept(5)).toEqual(ids(5));
    // the 6th trace drops the first four at once…
    expect(kept(6)).toEqual(['t5', 't6']);
    // …and the next three traces leave that cut where it is
    expect(kept(9)).toEqual(['t5', 't6', 't7', 't8', 't9']);
    expect(kept(10)).toEqual(['t9', 't10']);
  });
});

describe('withHistoryCacheBreakpoint', () => {
  const mark = { openrouter: { cacheControl: { type: 'ephemeral' } } };

  it('marks the last message', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' }
    ];
    const marked = withHistoryCacheBreakpoint(messages);
    expect(marked[0]!.providerOptions).toBeUndefined();
    expect(marked[1]!.providerOptions).toEqual(mark);
  });

  it('marks the last part of a user message of images alone', () => {
    const image = { type: 'file' as const, mediaType: 'image/webp', data: new Uint8Array([1]) };
    const [last] = withHistoryCacheBreakpoint([{ role: 'user', content: [image, image] }]);
    expect(last!.providerOptions).toBeUndefined();
    expect(last!.content).toEqual([image, { ...image, providerOptions: mark }]);
  });

  it('marks only the last result of a tool message', () => {
    const result = (id: string) => ({
      type: 'tool-result' as const,
      toolCallId: id,
      toolName: 'trace_strokes',
      output: { type: 'text' as const, value: 'ok' }
    });
    const marked = withHistoryCacheBreakpoint([
      { role: 'tool', content: [result('a'), result('b')] }
    ]);
    const tool = marked[0]!;
    if (tool.role !== 'tool') throw new Error('expected a tool message');
    expect(tool.providerOptions).toBeUndefined();
    expect(tool.content[0]!.type === 'tool-result' && tool.content[0]!.providerOptions).toBe(
      undefined
    );
    expect(tool.content[1]!.type === 'tool-result' && tool.content[1]!.providerOptions).toEqual(
      mark
    );
  });
});

describe('server inspection of a focused glyph', () => {
  const output = (gestureId = 1, fontSize = 16): InspectGlyphOutput => {
    const part = inspect('x', gestureId);
    if (part.type !== 'tool-inspect_glyph' || part.state !== 'output-available') throw new Error();
    return { ...part.output, font_size: fontSize };
  };
  const user = (id = 'u1', text = 'Trace this'): AgentUIMessage => ({
    id,
    role: 'user',
    parts: [{ type: 'text', text }]
  });
  const userTexts = (message: AgentUIMessage) =>
    message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));

  it('inspects unless the chat already has this glyph inspected', () => {
    expect(needsInspection([], output())).toBe(true);
    const inspected = [user(), assistant([inspect('i1', 1)])];
    expect(needsInspection(inspected, output())).toBe(false);
    // another gesture, or the glyph resized since
    expect(needsInspection(inspected, output(2))).toBe(true);
    expect(needsInspection(inspected, output(1, 20))).toBe(true);
    // only the latest inspection of the gesture counts
    const resized = [...inspected, assistant([serverInspectPart('i2', output(1, 20))], 'a2')];
    expect(needsInspection(resized, output(1, 20))).toBe(false);
  });

  it('stores it as an inspect_glyph call the chat UI and tools already know', async () => {
    const part = serverInspectPart('abc', output());
    expect(part).toMatchObject({
      type: 'tool-inspect_glyph',
      toolCallId: `${SERVER_INSPECT_PREFIX}abc`,
      state: 'output-available',
      input: { gesture_id: 1 }
    });
    const inspect_glyph = tool({
      inputSchema: z.object({ gesture_id: z.int() }),
      outputSchema: z.custom<InspectGlyphOutput>()
    });
    await expect(
      validateUIMessages<AgentUIMessage>({
        messages: [user(), assistant([part, { type: 'step-start' }, { type: 'text', text: 'ok' }])],
        tools: { inspect_glyph }
      })
    ).resolves.toHaveLength(2);
  });

  it('moves into the admin’s message for the model, with its images', () => {
    const reply = assistant([
      serverInspectPart('abc', output()),
      { type: 'step-start' },
      { type: 'text', text: 'Tracing' }
    ]);
    const [message, answer] = liftServerInspections([user(), reply]);
    expect(message!.role).toBe('user');
    const texts = userTexts(message!);
    expect(texts[0]).toBe('Trace this');
    expect(texts[1]).toMatch(/^<glyph_inspection gesture_id="1">/);
    expect(JSON.parse(texts[2]!)).toMatchObject({ gesture_id: 1, font_size: 16 });
    expect(JSON.parse(texts[2]!)).not.toHaveProperty('images');
    expect(message!.parts.at(-1)).toEqual({
      type: 'file',
      mediaType: 'image/png',
      url: 'data:image/png;base64,AA'
    });
    expect(answer!.parts.map((part) => part.type)).toEqual(['step-start', 'text']);
  });

  it('drops a reply that is only the inspection, and leaves the model’s own calls alone', () => {
    const own = [user(), assistant([inspect('call-1', 1)])];
    expect(liftServerInspections(own)).toBe(own);
    const lifted = liftServerInspections([user(), assistant([serverInspectPart('abc', output())])]);
    expect(lifted).toHaveLength(1);
    expect(lifted[0]!.role).toBe('user');
  });

  it('reads as an older call once pruned, on later turns', () => {
    const history = [
      user('u1'),
      assistant([serverInspectPart('old', output()), { type: 'step-start' }, trace('t1')], 'a1'),
      user('u2', 'Again'),
      assistant([inspect('i2', 1), { type: 'step-start' }, trace('t2')], 'a2')
    ];
    const [first] = liftServerInspections(pruneHarnessImages(history));
    expect(userTexts(first!)).toContain('(Images of this older call are omitted to save context.)');
    expect(first!.parts.some((part) => part.type === 'file')).toBe(false);
  });

  it('converts to model messages without a tool call of its own', async () => {
    const reply = assistant([
      serverInspectPart('abc', output()),
      { type: 'step-start' },
      trace('t1')
    ]);
    const model = await convertToModelMessages(liftServerInspections([user(), reply]));
    expect(model.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    const calls = model.flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.flatMap((c) => (c.type === 'tool-call' ? [c.toolName] : []))
        : []
    );
    expect(calls).toEqual(['trace_strokes']);
  });

  it('reaches the client and progress saves as the reply’s first part', async () => {
    const part = serverInspectPart('abc', output());
    const chunks: UIMessageChunk[] = [
      { type: 'start', messageId: 'm1' },
      { type: 'start-step' },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'Tracing' },
      { type: 'text-end', id: 't' },
      { type: 'finish-step' },
      { type: 'finish' }
    ];
    const stream = withLeadingToolPart(
      new ReadableStream({
        start(controller) {
          chunks.forEach((chunk) => controller.enqueue(chunk));
          controller.close();
        }
      }),
      part
    );
    let last: AgentUIMessage | undefined;
    for await (const message of readUIMessageStream<AgentUIMessage>({ stream })) last = message;
    expect(last!.id).toBe('m1');
    expect(last!.parts.map((p) => p.type)).toEqual(['tool-inspect_glyph', 'step-start', 'text']);
    expect(last!.parts[0]).toMatchObject({
      state: 'output-available',
      toolCallId: part.toolCallId
    });
  });
});
