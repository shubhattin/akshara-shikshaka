import { describe, expect, it } from 'vitest';
import { activeToolsForAgent, proposedGesture, type AgentTools } from './create_agent';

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

  it('hides sql_query in interactive Gesture Creator chats', () => {
    expect(activeToolsForAgent(allTools, 'gesture_creator', false)).toEqual([
      'web_search',
      'inspect_glyph',
      'trace_strokes',
      'propose_gesture',
      'suggest_gesture_note'
    ]);
  });

  it('also hides suggest_gesture_note in batch runs', () => {
    expect(activeToolsForAgent(allTools, 'gesture_creator', true)).toEqual([
      'web_search',
      'inspect_glyph',
      'trace_strokes',
      'propose_gesture'
    ]);
  });
});
