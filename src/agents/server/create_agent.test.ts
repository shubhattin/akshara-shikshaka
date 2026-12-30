import { describe, expect, it } from 'vitest';
import {
  activeToolsForAgent,
  proposedGesture,
  proposedWords,
  type AgentTools
} from './create_agent';

const steps = (...results: { toolName: string; output: unknown }[][]) =>
  results.map((toolResults) => ({ toolResults }));

describe('proposedGesture', () => {
  it('stops after a successful proposal', () => {
    expect(
      proposedGesture({
        steps: steps(
          [{ toolName: 'trace_strokes', output: { ok: true } }],
          [{ toolName: 'propose_gesture', output: { ok: true, proposal: {} } }]
        )
      })
    ).toBe(true);
  });

  it('keeps going after a refused proposal, so the agent can fix it', () => {
    expect(
      proposedGesture({
        steps: steps([{ toolName: 'propose_gesture', output: { ok: false, error: 'stale' } }])
      })
    ).toBe(false);
  });

  it('only looks at the latest step', () => {
    expect(
      proposedGesture({
        steps: steps(
          [{ toolName: 'propose_gesture', output: { ok: true, proposal: {} } }],
          [{ toolName: 'trace_strokes', output: { ok: true } }]
        )
      })
    ).toBe(false);
    expect(proposedGesture({ steps: steps() })).toBe(false);
  });
});

describe('proposedWords', () => {
  const proposal = (ok: boolean) => ({ toolName: 'propose_lesson_words', output: { ok } });

  it('stops once a list is accepted, not when it is refused', () => {
    expect(proposedWords({ steps: steps([proposal(true)]) })).toBe(true);
    expect(proposedWords({ steps: steps([proposal(false)]) })).toBe(false);
    expect(proposedWords({ steps: steps([proposal(false)], [proposal(true)]) })).toBe(true);
  });

  it('looks at its own tool in the latest step only', () => {
    expect(proposedWords({ steps: steps() })).toBe(false);
    expect(
      proposedWords({ steps: steps([{ toolName: 'propose_gesture', output: { ok: true } }]) })
    ).toBe(false);
    expect(
      proposedWords({
        steps: steps([proposal(true)], [{ toolName: 'lookup_dict_word', output: { errors: [] } }])
      })
    ).toBe(false);
  });
});

describe('activeToolsForAgent', () => {
  const allTools: AgentTools = {
    sql_query: undefined,
    web_search: undefined,
    inspect_glyph: undefined,
    trace_strokes: undefined,
    propose_gesture: undefined,
    suggest_gesture_note: undefined
  };

  it('leaves every tool active for the general agent', () => {
    expect(activeToolsForAgent(allTools, 'general', false)).toBeUndefined();
  });

  it('leaves every tool active in interactive Gesture Creator chats', () => {
    expect(activeToolsForAgent(allTools, 'gesture_creator', false)).toBeUndefined();
  });

  it('hides sql_query and suggest_gesture_note in batch runs', () => {
    expect(activeToolsForAgent(allTools, 'gesture_creator', true)).toEqual([
      'web_search',
      'inspect_glyph',
      'trace_strokes',
      'propose_gesture'
    ]);
  });

  const wordTools: AgentTools = {
    sql_query: undefined,
    web_search: undefined,
    find_dict_words: undefined,
    lookup_dict_word: undefined,
    propose_lesson_words: undefined
  };

  it('leaves every tool active in interactive Word Creator chats', () => {
    expect(activeToolsForAgent(wordTools, 'word_creator', false)).toBeUndefined();
  });

  it('keeps only the dictionary and the proposal in Word Creator batch runs', () => {
    expect(activeToolsForAgent(wordTools, 'word_creator', true)).toEqual([
      'find_dict_words',
      'lookup_dict_word',
      'propose_lesson_words'
    ]);
  });
});
