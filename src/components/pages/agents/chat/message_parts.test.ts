import { describe, expect, it } from 'vitest';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { groupParts, type AgentPart } from './message_parts';

const input = { lesson_id: 23, words: [], summary: 'Common words' };

const proposal = (output: Partial<ProposeLessonWordsOutput>): AgentPart => ({
  type: 'tool-propose_lesson_words',
  toolCallId: `call-${output.ok}`,
  state: 'output-available',
  input,
  output: {
    ok: true,
    lesson_id: 23,
    lesson_text: 'क',
    base_word_script_id: 1,
    lang_id: 1,
    summary: 'Common words',
    words: [],
    errors: [],
    warnings: [],
    ...output
  }
});

const search: AgentPart = {
  type: 'tool-find_dict_words',
  toolCallId: 'find',
  state: 'input-available',
  input: { akshara: 'क' }
};
const lookup: AgentPart = {
  type: 'tool-lookup_dict_word',
  toolCallId: 'look',
  state: 'output-error',
  input: { query: 'कमल' },
  errorText: 'No answer'
};

describe('groupParts', () => {
  it('shares one trace between dictionary steps and a refused proposal, then shows the card', () => {
    const groups = groupParts([
      search,
      lookup,
      proposal({ ok: false, errors: ['"कमल" is a bare stem'] }),
      proposal({ ok: true }),
      { type: 'text', text: 'Pick the ones you like.' }
    ]);
    expect(groups.map((group) => group.kind)).toEqual(['steps', 'words', 'text']);
    const [steps, words] = groups;
    expect(steps?.kind === 'steps' && steps.parts.map((part) => part.type)).toEqual([
      'tool-find_dict_words',
      'tool-lookup_dict_word',
      'tool-propose_lesson_words'
    ]);
    expect(words?.kind === 'words' && words.part.output.ok).toBe(true);
  });

  it('keeps a proposal still being written, or one that failed, in the trace', () => {
    const running: AgentPart = {
      type: 'tool-propose_lesson_words',
      toolCallId: 'p1',
      state: 'input-streaming',
      input: undefined
    };
    const failed: AgentPart = {
      type: 'tool-propose_lesson_words',
      toolCallId: 'p2',
      state: 'output-error',
      input,
      errorText: 'Lesson not found'
    };
    expect(groupParts([running, failed]).map((group) => group.kind)).toEqual(['steps']);
  });
});
