import type { AgentUIMessage, AgentUITools } from '~/agents/ui_message';

export type AgentPart = AgentUIMessage['parts'][number];

export type AgentToolPart<N extends keyof AgentUITools> = Extract<AgentPart, { type: `tool-${N}` }>;

/** Parts shown as rows of the step trace (thinking and tool calls). */
export type StepPart =
  | Extract<AgentPart, { type: 'reasoning' }>
  | AgentToolPart<'sql_query'>
  | AgentToolPart<'web_search'>
  | AgentToolPart<'inspect_glyph'>
  | AgentToolPart<'trace_strokes'>
  | AgentToolPart<'find_dict_words'>
  | AgentToolPart<'lookup_dict_word'>
  /** Only while it is not an accepted proposal: those are cards */
  | AgentToolPart<'propose_lesson_words'>;

/** Words the admin can review: a proposal that passed the checks. */
export type AcceptedWordsPart = Extract<
  AgentToolPart<'propose_lesson_words'>,
  { state: 'output-available' }
>;

export type PartGroup =
  | { kind: 'steps'; key: string; parts: StepPart[] }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'proposal'; key: string; part: AgentToolPart<'propose_gesture'> }
  | { kind: 'note'; key: string; part: AgentToolPart<'suggest_gesture_note'> }
  | { kind: 'words'; key: string; part: AcceptedWordsPart };

const STEP_TYPES = new Set<string>([
  'reasoning',
  'tool-sql_query',
  'tool-web_search',
  'tool-inspect_glyph',
  'tool-trace_strokes',
  'tool-find_dict_words',
  'tool-lookup_dict_word',
  'tool-propose_lesson_words'
]);

const isStep = (part: AgentPart): part is StepPart => STEP_TYPES.has(part.type);

const isAcceptedWords = (part: AgentPart): part is AcceptedWordsPart =>
  part.type === 'tool-propose_lesson_words' && part.state === 'output-available' && part.output.ok;

/**
 * Consecutive steps share one trace; text, proposals and note suggestions stand on their own. A word
 * proposal is a step until it passes the checks: a refused one is only the agent's next try coming.
 */
export function groupParts(parts: AgentPart[]): PartGroup[] {
  const groups: PartGroup[] = [];
  parts.forEach((part, index) => {
    if (isAcceptedWords(part)) {
      groups.push({ kind: 'words', key: `words-${index}`, part });
    } else if (isStep(part)) {
      const last = groups.at(-1);
      if (last?.kind === 'steps') last.parts.push(part);
      else groups.push({ kind: 'steps', key: `steps-${index}`, parts: [part] });
    } else if (part.type === 'tool-propose_gesture') {
      groups.push({ kind: 'proposal', key: `proposal-${index}`, part });
    } else if (part.type === 'tool-suggest_gesture_note') {
      groups.push({ kind: 'note', key: `note-${index}`, part });
    } else if (part.type === 'text' && part.text.trim()) {
      groups.push({ kind: 'text', key: `text-${index}`, text: part.text });
    }
  });
  return groups;
}

export function messageText(message: AgentUIMessage) {
  return message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
}
