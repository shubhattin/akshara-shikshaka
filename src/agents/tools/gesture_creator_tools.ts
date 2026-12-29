import { tool } from 'ai';
import { z } from 'zod';
import { createGestureHarness, findTraceInMessages } from '~/agents/gesture_creator/harness';
import type { ImageView } from '~/agents/gesture_creator/render_images';
import { serverCanvasEnv } from '~/agents/gesture_creator/server_canvas.server';
import { findBaseGesture, getGestureForAgent } from '~/agents/server/gestures';
import type { FocusTarget } from '~/agents/focus';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { FontFamily } from '~/state/font_families';
import { parseFontFamily } from '~/state/font_scripts';
import { appRuntime } from '~/effect/runtime';
import {
  imageParts,
  inspectGlyphContent,
  isSavedNote
} from '~/agents/gesture_creator/model_output';
import {
  inspect_glyph_input_schema,
  propose_gesture_input_schema,
  suggest_gesture_note_input_schema,
  trace_strokes_input_schema,
  type InspectGlyphInput,
  type InspectGlyphOutput,
  type ProposeGestureInput,
  type ProposeGestureOutput,
  type SuggestGestureNoteInput,
  type SuggestGestureNoteOutput,
  type TraceStrokesInput,
  type TraceStrokesOutput
} from '~/agents/gesture_creator/schemas';

/**
 * The Gesture Creator tools, run on the server against the glyph rendered like the editor.
 * `toModelOutput` turns the stored images into image parts and drops stroke points.
 */

const inspectGlyphTool = tool<InspectGlyphInput, InspectGlyphOutput>({
  description:
    "Render a gesture's glyph exactly as learners see it and return its skeleton graph: nodes (pen ends, junctions), edges (centreline runs with ids), dots, knots (K…: round blobs of ink — filled-in loops, starting curls, ball ends), straight_through (edge ends that run straight into each other at junctions and crossings, \"E5@N4\" = edge E5 where it meets N4), plus images of the glyph on a grid and the labelled skeleton. For an akṣara built on another (का on क) it also returns `base`: the base's saved strokes moved onto this glyph, each with how well it fits. Call this first for a mentioned gesture; in a focused chat the server has already run it (<glyph_inspection> in the admin's message), so call it again only if the glyph changes.",
  inputSchema: inspect_glyph_input_schema,
  // produced by our own harness; stored as-is
  outputSchema: z.custom<InspectGlyphOutput>(),
  toModelOutput: ({ output }) => ({ type: 'content', value: inspectGlyphContent(output) })
});

const traceStrokesTool = tool<TraceStrokesInput, TraceStrokesOutput>({
  description:
    'Draw a draft of the gesture: strokes in writing order, each a walk over the skeleton graph (path, optionally with knot loops "K1"), freehand waypoints, a dot, or a stroke of the base akṣara ({"base": n}). Returns self-checks (coverage of the glyph, ink, retracing, dots, loops that fight the flow, strokes that go in and back out of a filled curl) and images of the draft, its order and close-ups of knots and crossings (a draft built on base strokes: no order strip, and close-ups only where its new strokes go). Look at the images, fix and call again until it is right.',
  inputSchema: trace_strokes_input_schema,
  outputSchema: z.custom<TraceStrokesOutput>(),
  toModelOutput: ({ toolCallId, output }) => {
    const { images, images_omitted, strokes, ...data } = output;
    const summary = {
      trace_id: toolCallId,
      ...data,
      // numbered from 1, as in the images and the admin's draft editor
      issues: data.issues.filter((issue) => !isSavedNote(issue)),
      strokes: strokes.map((traced) => {
        // SAFETY: older stored outputs may still carry `reference` (scores against saved strokes).
        const {
          points,
          index,
          reference: _reference,
          ...stroke
        } = traced as typeof traced & {
          reference?: unknown;
        };
        return { stroke: index + 1, ...stroke, points: points.length };
      })
    };
    return {
      type: 'content',
      value: [
        { type: 'text', text: JSON.stringify(summary) },
        ...imageParts(images, images_omitted)
      ]
    };
  }
});

const proposeGestureTool = tool<ProposeGestureInput, ProposeGestureOutput>({
  description:
    'Propose a finished trace to the admin with its animation pace and easing. It appears as a card with an Apply button (preview, practice, replace confirmation); nothing is saved until the admin applies it.',
  inputSchema: propose_gesture_input_schema,
  outputSchema: z.custom<ProposeGestureOutput>(),
  toModelOutput: ({ output }) => ({
    type: 'text',
    value: output.ok
      ? `Proposed ${output.proposal.gestures.length} strokes for ${output.proposal.text} (#${output.proposal.gesture_id}). The admin can now preview, practise and apply it.`
      : `Proposal failed: ${output.error}`
  })
});

/** A focused chat's tools work on its gesture only. */
function assertFocus(focus: FocusTarget | null, id: number) {
  if (focus && id !== focus.id) {
    throw new Error(
      `This chat is focused on gesture #${focus.id}; it cannot work on #${id}. Ask the admin to start a free chat for that gesture.`
    );
  }
}

/**
 * The font a tool call names, if any ("Noto Serif Telugu" is read as its key). Throws, for the
 * model to read, on an unknown font and in a focused chat on any but its own.
 */
export function requestedFont(
  focus: FocusTarget | null,
  requested: string | undefined
): FontFamily | undefined {
  const name = requested?.trim().replaceAll(' ', '_');
  if (!name) return focus?.font_family;
  const font = parseFontFamily(name);
  if (!font) {
    throw new Error(
      `There is no font "${requested}". Use a name from the gesture's \`fonts\` line, or leave font_family out.`
    );
  }
  if (focus && font !== focus.font_family) {
    throw new Error(
      `This chat draws gesture #${focus.id} in ${focus.font_family}; it cannot work in ${font}. Ask the admin to start a chat for that font.`
    );
  }
  return font;
}

/** The font a chat last inspected a gesture in: the skeleton ids of a later trace are that glyph's. */
export function lastInspectedFont(
  messages: readonly AgentUIMessage[],
  gestureId: number
): FontFamily | undefined {
  for (const message of [...messages].reverse()) {
    for (const part of [...message.parts].reverse()) {
      if (
        part.type === 'tool-inspect_glyph' &&
        part.state === 'output-available' &&
        part.output.gesture_id === gestureId
      ) {
        return parseFontFamily(part.output.font_family);
      }
    }
  }
  return undefined;
}

/**
 * The harness on the server, reading gestures from the database: in a focused chat always in its
 * font, else in the one asked for (or the one the gesture is shown in).
 */
export const createServerGestureHarness = (
  findTrace: (traceId: string) => TraceStrokesOutput | undefined,
  focus: FocusTarget | null = null,
  imageView: ImageView = 'crop',
  reuseBase = true
) =>
  createGestureHarness({
    env: serverCanvasEnv,
    loadGesture: async (id, fontFamily) => {
      assertFocus(focus, id);
      const font = focus?.font_family ?? (fontFamily ? parseFontFamily(fontFamily) : undefined);
      return appRuntime.runPromise(getGestureForAgent(id, font));
    },
    loadBase: reuseBase ? (gesture) => appRuntime.runPromise(findBaseGesture(gesture)) : undefined,
    findTrace,
    imageView
  });

const suggestGestureNoteTool = tool<SuggestGestureNoteInput, SuggestGestureNoteOutput>({
  description:
    'Suggest a short lasting note for a gesture (how to draw it: an order, a direction, a part that is easy to miss). It appears as a card the admin can save to the gesture; later chats focused on it read the saved notes. Nothing is saved until the admin accepts.',
  inputSchema: suggest_gesture_note_input_schema,
  outputSchema: z.custom<SuggestGestureNoteOutput>(),
  toModelOutput: ({ output }) => ({
    type: 'text',
    value: output.ok
      ? `Suggested the note for ${output.text} (#${output.gesture_id}); the admin decides whether to save it.`
      : `Note not suggested: ${output.error}`
  })
});

/**
 * The tools for one request. `history` returns the conversation so far: a proposal refers to its
 * trace by id, which may come from this request, an earlier one, or an admin's draft edit in the
 * new message.
 */
export function createGestureCreatorTools(
  history: () => readonly AgentUIMessage[],
  /** A focused chat's gesture and font (null in free chats) */
  focus: FocusTarget | null = null,
  /** How the images frame the glyph for the chat's model */
  imageView: ImageView = 'crop',
  /** Whether inspect_glyph offers same-font base strokes for reuse (का on क) */
  reuseBase = true
) {
  const traces = new Map<string, TraceStrokesOutput>();
  /** Fonts inspected in this request, by gesture (`history` holds the earlier ones) */
  const inspectedFonts = new Map<number, FontFamily | undefined>();
  const harness = createServerGestureHarness(
    (traceId) => traces.get(traceId) ?? findTraceInMessages(history(), traceId),
    focus,
    imageView,
    reuseBase
  );
  const signalOf = (signal: AbortSignal | undefined) => signal ?? new AbortController().signal;
  return {
    inspect_glyph: tool<InspectGlyphInput, InspectGlyphOutput>({
      ...inspectGlyphTool,
      execute: async (input, { abortSignal }) => {
        const font_family = requestedFont(focus, input.font_family);
        const output = await harness.inspect({ ...input, font_family }, signalOf(abortSignal));
        inspectedFonts.set(output.gesture_id, parseFontFamily(output.font_family));
        return output;
      }
    }),
    trace_strokes: tool<TraceStrokesInput, TraceStrokesOutput>({
      ...traceStrokesTool,
      execute: async (input, { toolCallId, abortSignal }) => {
        const font_family =
          requestedFont(focus, input.font_family) ??
          inspectedFonts.get(input.gesture_id) ??
          lastInspectedFont(history(), input.gesture_id);
        const output = await harness.trace({ ...input, font_family }, signalOf(abortSignal));
        traces.set(toolCallId, output);
        return output;
      }
    }),
    propose_gesture: tool<ProposeGestureInput, ProposeGestureOutput>({
      ...proposeGestureTool,
      execute: (input, { abortSignal }) => harness.propose(input, signalOf(abortSignal))
    }),
    suggest_gesture_note: tool<SuggestGestureNoteInput, SuggestGestureNoteOutput>({
      ...suggestGestureNoteTool,
      execute: async (input): Promise<SuggestGestureNoteOutput> => {
        if (focus && input.gesture_id !== focus.id) {
          return { ok: false, error: `This chat is focused on gesture #${focus.id}.` };
        }
        const gesture = await appRuntime
          .runPromise(getGestureForAgent(input.gesture_id))
          .catch(() => null);
        if (!gesture) return { ok: false, error: `No gesture #${input.gesture_id}.` };
        return {
          ok: true,
          gesture_id: gesture.id,
          text: gesture.text,
          script_id: gesture.script_id,
          note: input.note.trim()
        };
      }
    })
  };
}
