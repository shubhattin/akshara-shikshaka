import { describe, expect, it } from 'vitest';
import {
  focusInstructions,
  focusTitle,
  focusedRefs,
  savedViewAllowed,
  type FocusGesture
} from './focus';
import type { AgentUIMessage } from './ui_message';

const focus: FocusGesture = {
  id: 12,
  text: 'क',
  script_id: 1,
  agent_notes: '',
  font_family: 'Noto_Sans_Devanagari',
  is_draft: false,
  variants: [{ font_family: 'Noto_Sans_Devanagari', is_current: true, strokes: 3 }]
};

const userWithRef = (id: number): AgentUIMessage => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'data-gesture_ref', data: { id, text: 'क', script_id: 1 } }]
});

describe('focusedRefs', () => {
  it('adds the focus gesture to the first message', () => {
    expect(focusedRefs([], [], focus)).toEqual({
      ok: true,
      refs: [{ id: 12, text: 'क', script_id: 1 }]
    });
  });

  it('does not repeat it once the chat carries it', () => {
    expect(focusedRefs([], [userWithRef(12)], focus)).toEqual({ ok: true, refs: [] });
  });

  it('refuses other gestures', () => {
    const result = focusedRefs([{ id: 13, text: 'ख', script_id: 1 }], [], focus);
    expect(result.ok).toBe(false);
  });
});

describe('savedViewAllowed', () => {
  const siblings = [{ id: 40 }];
  it('critiques only the focus gesture', () => {
    expect(savedViewAllowed({ gesture_id: 12, purpose: 'critique' }, focus, siblings)).toBeNull();
    expect(
      savedViewAllowed({ gesture_id: 40, purpose: 'critique' }, focus, siblings)
    ).not.toBeNull();
  });
  it('shows only siblings as siblings', () => {
    expect(savedViewAllowed({ gesture_id: 40, purpose: 'sibling' }, focus, siblings)).toBeNull();
    expect(
      savedViewAllowed({ gesture_id: 12, purpose: 'sibling' }, focus, siblings)
    ).not.toBeNull();
  });
});

describe('focusInstructions', () => {
  it('carries the notes and the sibling scripts', () => {
    const text = focusInstructions({
      gesture: { ...focus, agent_notes: 'Headline last.' },
      script: 'Devanagari',
      siblings: [{ id: 40, text: 'ক', script_id: 2, strokes: 0, script: 'Bengali' }]
    });
    expect(text).toContain('Headline last.');
    expect(text).toContain('ক in Bengali (#40): no strokes yet');
  });

  const instructions = (gesture: Partial<FocusGesture>) =>
    focusInstructions({ gesture: { ...focus, ...gesture }, script: 'Devanagari', siblings: [] });

  it('names the font, and nothing more when it is the only one', () => {
    const text = instructions({});
    expect(text).toContain('Font: Noto Sans Devanagari.');
    expect(text).not.toContain('It also has');
    expect(text).not.toContain('draft');
  });

  it('tells what the other fonts have when the chat adds a new one', () => {
    const text = instructions({ font_family: 'Adobe_Devanagari' });
    expect(text).toContain('Font: Adobe Devanagari.');
    expect(text).toContain(
      'It also has: Noto Sans Devanagari (shown to learners, 3 saved strokes).'
    );
  });

  it('says when learners do not see the gesture yet', () => {
    expect(instructions({ is_draft: true })).toContain('The gesture is a draft');
  });
});

describe('focusTitle', () => {
  it('names the font only when it is not the script’s default', () => {
    expect(focusTitle(focus)).toBe('क (Devanagari)');
    expect(focusTitle({ ...focus, font_family: 'Noto_Serif_Devanagari' })).toBe(
      'क (Devanagari · Noto Serif Devanagari)'
    );
  });
});
