import { isToolUIPart, type ModelMessage, type UIMessageChunk } from 'ai';
import { MAX_GESTURE_REFS, messageGestureRefs } from '~/agents/gesture_refs';
import { inspectGlyphContent } from '~/agents/gesture_creator/model_output';
import type { InspectGlyphOutput } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage, GestureRefData } from '~/agents/ui_message';

/**
 * Message plumbing for the chat route: closing tool calls that never ran, and keeping old harness
 * images out of the model's context.
 */

type Part = AgentUIMessage['parts'][number];

const NOT_RUN = 'Not run: the reply was stopped before this tool finished.';

/**
 * A stopped turn can leave tool calls without a result (or no content at all),
 * which the model API rejects. Mark them as failed, drop half-streamed calls and empty replies
 * before replaying history.
 */
export function closeDanglingToolCalls(messages: AgentUIMessage[]): AgentUIMessage[] {
  return messages.flatMap((message): AgentUIMessage[] => {
    if (message.role !== 'assistant') return [message];
    let changed = false;
    const parts = message.parts.flatMap((part): Part[] => {
      if (!isToolUIPart(part)) return [part];
      if (part.state === 'input-streaming') {
        changed = true;
        return [];
      }
      if (part.state === 'input-available') {
        changed = true;
        // SAFETY: same part with a terminal state; input and ids are kept.
        return [{ ...part, state: 'output-error', errorText: NOT_RUN } as Part];
      }
      return [part];
    });
    // A reply cancelled before it said anything is stored empty: leave it out of the history.
    if (!parts.some((part) => part.type !== 'step-start')) return [];
    return changed ? [{ ...message, parts }] : [message];
  });
}

/** Traces whose images the model always sees: the newest ones. */
const KEEP_TRACE_IMAGES = 2;
/**
 * Older trace images are dropped this many at a time, so the history the model reads only
 * changes every few traces: each change re-bills everything after it as uncached input.
 */
const PRUNE_BATCH = 4;

/** Ids of the image-bearing traces (the agent's traces and the admin's draft edits), in order. */
function traceImageIds(messages: AgentUIMessage[]): string[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      if (part.type === 'tool-trace_strokes' && part.state === 'output-available') {
        return [part.toolCallId];
      }
      return part.type === 'data-draft_image' ? [part.data.edit_id] : [];
    })
  );
}

/**
 * Harness images are large: the model sees them only for the latest inspect_glyph per gesture
 * and the newest traces — at least the last 2, and older ones until a batch of 4 can go at once,
 * so the cached history stays the same for several turns. The stored conversation keeps every
 * image; only the model's copy is trimmed.
 */
export function pruneHarnessImages(messages: AgentUIMessage[]): AgentUIMessage[] {
  const keep = new Set<string>();
  const inspected = new Set<number>();
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m]!.parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p]!;
      if (part.type === 'tool-inspect_glyph' && part.state === 'output-available') {
        if (!inspected.has(part.output.gesture_id)) {
          inspected.add(part.output.gesture_id);
          keep.add(part.toolCallId);
        }
      }
    }
  }
  const traces = traceImageIds(messages);
  const cutoff =
    Math.floor(Math.max(0, traces.length - KEEP_TRACE_IMAGES) / PRUNE_BATCH) * PRUNE_BATCH;
  traces.slice(cutoff).forEach((id) => keep.add(id));
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part): Part => {
      if (
        (part.type === 'tool-inspect_glyph' || part.type === 'tool-trace_strokes') &&
        part.state === 'output-available' &&
        !keep.has(part.toolCallId)
      ) {
        // SAFETY: same output with the images swapped for a marker.
        return { ...part, output: { ...part.output, images: {}, images_omitted: true } } as Part;
      }
      if (part.type === 'data-draft_image' && !keep.has(part.data.edit_id)) {
        return { ...part, data: { ...part.data, url: '' } };
      }
      return part;
    })
  }));
}

// ---------------------------------------------------------------- pre-run inspection

/**
 * A focused chat's glyph is known before the reply starts, so the server runs inspect_glyph itself
 * instead of paying a model step to ask for it. The result is stored like any inspect_glyph call
 * (first part of the reply: the UI, pruning and later turns treat it as one), under a call id
 * with this prefix.
 */
export const SERVER_INSPECT_PREFIX = 'server-inspect-';

export const GLYPH_INSPECTION_TAG = 'glyph_inspection';

type InspectPart = Extract<Part, { type: 'tool-inspect_glyph'; state: 'output-available' }>;

const isServerInspect = (part: Part): part is InspectPart =>
  part.type === 'tool-inspect_glyph' &&
  part.state === 'output-available' &&
  part.toolCallId.startsWith(SERVER_INSPECT_PREFIX);

const glyphOf = (output: InspectGlyphOutput) =>
  `${output.font_family}|${output.font_size}|${output.text_center_offset.join(',')}`;

/**
 * Does the chat need a fresh inspection of this glyph? Yes unless its latest inspection of the
 * gesture is of the same glyph (font, size and position).
 */
export function needsInspection(
  messages: readonly AgentUIMessage[],
  current: InspectGlyphOutput
): boolean {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m]!.parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p]!;
      if (
        part.type === 'tool-inspect_glyph' &&
        part.state === 'output-available' &&
        part.output.gesture_id === current.gesture_id
      ) {
        return glyphOf(part.output) !== glyphOf(current);
      }
    }
  }
  return true;
}

/** The reply's first part: the server's inspection, stored as an inspect_glyph call. */
export function serverInspectPart(id: string, output: InspectGlyphOutput): InspectPart {
  return {
    type: 'tool-inspect_glyph',
    toolCallId: `${SERVER_INSPECT_PREFIX}${id}`,
    state: 'output-available',
    input: { gesture_id: output.gesture_id },
    output
  };
}

/** The inspection as the model reads it: part of the admin's message, not a call of its own. */
function inspectionUserParts(part: InspectPart): Part[] {
  const { gesture_id, text } = part.output;
  const intro: Part = {
    type: 'text',
    text: `<${GLYPH_INSPECTION_TAG} gesture_id="${gesture_id}">
The server already ran inspect_glyph for ${text} (#${gesture_id}) before your reply: its output and images follow. Start from it; call inspect_glyph again only if the glyph changes.
</${GLYPH_INSPECTION_TAG}>`
  };
  return [
    intro,
    ...inspectGlyphContent(part.output).map((content): Part =>
      content.type === 'text'
        ? { type: 'text', text: content.text }
        : {
            type: 'file',
            mediaType: content.mediaType,
            url: `data:${content.mediaType};base64,${content.data}`
          }
    )
  ];
}

/**
 * The model's view of the server's inspections: each moves from the reply into the admin's
 * message before it. A tool call the model never made would be refused by providers that sign
 * their reasoning (Anthropic thinking, Gemini thought signatures); as part of the admin's message
 * it reads the same for every model, on every later turn too. Run after `pruneHarnessImages`.
 */
export function liftServerInspections(messages: AgentUIMessage[]): AgentUIMessage[] {
  if (!messages.some((message) => message.parts.some(isServerInspect))) return messages;
  const out: AgentUIMessage[] = [];
  for (const message of messages) {
    const lifted = message.role === 'assistant' ? message.parts.filter(isServerInspect) : [];
    if (lifted.length === 0) {
      out.push(message);
      continue;
    }
    let userAt = out.length - 1;
    while (userAt >= 0 && out[userAt]!.role !== 'user') userAt--;
    if (userAt === -1) {
      out.push(message);
      continue;
    }
    const user = out[userAt]!;
    out[userAt] = { ...user, parts: [...user.parts, ...lifted.flatMap(inspectionUserParts)] };
    const parts = message.parts.filter((part) => !isServerInspect(part));
    // the reply was the inspection alone (it failed or was stopped before the model answered)
    if (parts.some((part) => part.type !== 'step-start')) out.push({ ...message, parts });
  }
  return out;
}

/** Emit a finished tool call right after the stream's `start` chunk (the reply's first part). */
export function withLeadingToolPart(
  stream: ReadableStream<UIMessageChunk>,
  part: InspectPart
): ReadableStream<UIMessageChunk> {
  let sent = false;
  const emit = (controller: TransformStreamDefaultController<UIMessageChunk>) => {
    sent = true;
    controller.enqueue({
      type: 'tool-input-available',
      toolCallId: part.toolCallId,
      toolName: 'inspect_glyph',
      input: part.input
    });
    controller.enqueue({
      type: 'tool-output-available',
      toolCallId: part.toolCallId,
      output: part.output
    });
  };
  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (!sent && chunk.type !== 'start') emit(controller);
        controller.enqueue(chunk);
        if (!sent && chunk.type === 'start') emit(controller);
      }
    })
  );
}

/** The new message's mentions (capped), placed before its text by the route. */
export const newMessageRefs = (message: AgentUIMessage): GestureRefData[] =>
  messageGestureRefs(message).slice(0, MAX_GESTURE_REFS);

export const withResolvedRefs = (
  message: AgentUIMessage,
  resolved: GestureRefData[]
): AgentUIMessage => ({
  ...message,
  parts: [
    ...resolved.map((data) => ({ type: 'data-gesture_ref' as const, data })),
    ...message.parts.filter((part) => part.type !== 'data-gesture_ref')
  ]
});

const EPHEMERAL = { openrouter: { cacheControl: { type: 'ephemeral' } } } as const;

/**
 * Mark the end of the conversation as a cache breakpoint (the system prompt has the other one).
 * The route marks the history; `prepareStep` marks each later step of the reply, so the tool
 * results it adds are cached too instead of being paid in full on every step. Providers that
 * cache automatically ignore it.
 *
 * A tool message's own mark is copied onto every result in it, and Anthropic takes at most 4
 * marks per request: so only its last result is marked.
 */
export function withHistoryCacheBreakpoint(messages: ModelMessage[]): ModelMessage[] {
  const last = messages.at(-1);
  if (!last) return messages;
  let marked: ModelMessage;
  if (last.role === 'tool') {
    let at = last.content.length - 1;
    while (at >= 0 && last.content[at]!.type !== 'tool-result') at--;
    const final = last.content[at];
    if (!final || final.type !== 'tool-result') return messages;
    const content = [...last.content];
    content[at] = {
      ...final,
      providerOptions: {
        ...final.providerOptions,
        openrouter: { ...final.providerOptions?.openrouter, ...EPHEMERAL.openrouter }
      }
    };
    marked = { ...last, content };
  } else if (
    last.role === 'user' &&
    Array.isArray(last.content) &&
    last.content.length > 0 &&
    !last.content.some((part) => part.type === 'text')
  ) {
    // OpenRouter copies a message-level mark only onto the last text part, so a message of
    // images alone would lose the breakpoint: mark its last part directly.
    const content = [...last.content];
    const final = content.at(-1)!;
    content[content.length - 1] = {
      ...final,
      providerOptions: {
        ...final.providerOptions,
        openrouter: { ...final.providerOptions?.openrouter, ...EPHEMERAL.openrouter }
      }
    };
    marked = { ...last, content };
  } else {
    marked = {
      ...last,
      providerOptions: {
        ...last.providerOptions,
        openrouter: { ...last.providerOptions?.openrouter, ...EPHEMERAL.openrouter }
      }
    };
  }
  return [...messages.slice(0, -1), marked];
}
