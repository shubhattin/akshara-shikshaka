import type { FontFamily } from '~/state/font_families';
import { fontForScript, fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import { mentionToken } from './gesture_refs';
import type { AgentUIMessage, GestureRefData } from './ui_message';

/**
 * Focused chats: a Gesture Creator chat bound to one gesture of one script, in one font. The server
 * keeps it there — its mention rides with the first message, other gestures cannot be mentioned,
 * and the tools refuse any other gesture or font.
 */

export type FocusGesture = {
  id: number;
  text: string;
  script_id: number;
  agent_notes: string;
  /** The font the chat draws it in */
  font_family: FontFamily;
  /** Learners do not see it in any font yet */
  is_draft: boolean;
  /** The fonts it has now (the chat's may not be one of them yet) */
  variants: { font_family: FontFamily; is_current: boolean; strokes: number }[];
};

/** Its gesture and font, which a focused chat's tools never leave. */
export type FocusTarget = Pick<FocusGesture, 'id' | 'font_family'>;

/** A focused chat's gesture for titles, e.g. "क (Devanagari)", with a font other than the default. */
export function focusTitle(gesture: Pick<FocusGesture, 'text' | 'script_id' | 'font_family'>) {
  const script = get_script_from_id(gesture.script_id) ?? String(gesture.script_id);
  return gesture.font_family === fontForScript(gesture.script_id)
    ? `${gesture.text} (${script})`
    : `${gesture.text} (${script} · ${fontLabel(gesture.font_family)})`;
}

export type FocusSibling = {
  id: number;
  text: string;
  script_id: number;
  strokes: number;
};

export type FocusContext = {
  gesture: FocusGesture;
  /** Its script's name, e.g. "Devanagari" */
  script: string;
  siblings: (FocusSibling & { script: string })[];
};

export const FOCUS_TAG = 'focused_gesture';

const drawn = (strokes: number) => (strokes > 0 ? `${strokes} saved strokes` : 'no strokes yet');

/** The chat's font, and what its gesture has in the others, in one line. */
function fontLine({ font_family, is_draft, variants }: FocusGesture): string {
  const others = variants
    .filter((variant) => variant.font_family !== font_family)
    .map(
      (variant) =>
        `${fontLabel(variant.font_family)} (${variant.is_current ? 'shown to learners, ' : ''}${drawn(variant.strokes)})`
    );
  return [
    `Font: ${fontLabel(font_family)}. Every font has its own strokes; trace this one's glyph.`,
    others.length > 0 ? ` It also has: ${others.join(', ')}.` : '',
    is_draft ? ' The gesture is a draft: learners do not see it yet.' : ''
  ].join('');
}

/** The instruction section of a focused chat (its gesture, font, notes and sibling scripts). */
export function focusInstructions({ gesture, script, siblings }: FocusContext): string {
  const lines = [
    `<${FOCUS_TAG} id="${gesture.id}" mention="${mentionToken(gesture)}">`,
    `This chat is focused on one gesture: ${gesture.text} in ${script} (#${gesture.id}). Work on it alone: inspect, trace and propose only this gesture. The admin cannot mention other gestures here, and the tools refuse them.`,
    fontLine(gesture)
  ];
  const notes = gesture.agent_notes.trim();
  lines.push(
    notes
      ? `<gesture_notes>\n${notes}\n</gesture_notes>`
      : 'No notes are kept for this gesture yet.'
  );
  if (siblings.length > 0) {
    lines.push(
      'The same akṣara in other scripts (the admin can show you how one is written):',
      ...siblings.map((s) => `- ${s.text} in ${s.script} (#${s.id}): ${drawn(s.strokes)}`)
    );
  }
  lines.push(`</${FOCUS_TAG}>`);
  return lines.join('\n');
}

const hasRefTo = (messages: readonly AgentUIMessage[], id: number) =>
  messages.some((message) =>
    message.parts.some((part) => part.type === 'data-gesture_ref' && part.data.id === id)
  );

/**
 * The mentions a new message of a focused chat carries: the focus gesture's (added to the
 * chat's first message), never another one.
 */
export function focusedRefs(
  refs: GestureRefData[],
  earlier: readonly AgentUIMessage[],
  focus: Pick<FocusGesture, 'id' | 'text' | 'script_id'>
): { ok: true; refs: GestureRefData[] } | { ok: false; error: string } {
  const other = refs.find((ref) => ref.id !== focus.id);
  if (other) {
    return {
      ok: false,
      error: `This chat works only on ${focus.text} (#${focus.id}); start a free chat to work on ${other.text}.`
    };
  }
  if (refs.length > 0 || hasRefTo(earlier, focus.id)) return { ok: true, refs };
  return { ok: true, refs: [{ id: focus.id, text: focus.text, script_id: focus.script_id }] };
}

/** May a focused chat show the agent this gesture's saved strokes, and for what? */
export function savedViewAllowed(
  view: { gesture_id: number; purpose: 'critique' | 'sibling' },
  focus: { id: number },
  siblings: readonly { id: number }[]
): string | null {
  if (view.purpose === 'critique') {
    return view.gesture_id === focus.id ? null : 'Only the focused gesture can be critiqued here.';
  }
  return siblings.some((s) => s.id === view.gesture_id)
    ? null
    : 'Only the same akṣara in another script can be shown as a sibling.';
}
