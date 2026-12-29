import { describe, expect, it } from 'vitest';
import type { AgentUIMessage } from '~/agents/ui_message';
import type { Gesture } from '~/tools/stroke_data/types';
import {
  guidedBefore,
  guidedScripts,
  renderReferencedGesture,
  withoutSavedStrokes,
  withoutStyleGuides
} from './gesture_refs';

const stroke: Gesture = {
  index: 0,
  width: 12,
  color: 'ink',
  duration: 600,
  anim_fn: 'linear',
  simulate_pressure: false,
  points: [
    [100, 100],
    [200, 100]
  ]
};

const KSHA: Parameters<typeof renderReferencedGesture>[0] = {
  id: 71,
  text: 'क्ष',
  script_id: 1,
  font_family: 'Noto_Sans_Devanagari',
  font_size: 15,
  text_center_offset: [0, 0],
  category: null,
  gestures: [stroke],
  is_draft: false,
  variants: [
    { font_family: 'Noto_Sans_Devanagari', is_current: true },
    { font_family: 'Nirmala_UI', is_current: false }
  ]
};

const mention = (context: string, script_id = 1): AgentUIMessage => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'data-gesture_ref', data: { id: 71, text: 'क्ष', script_id, context } }]
});

describe('mentions in the Gesture Creator', () => {
  it('leaves out the saved strokes and adds the script style guide', () => {
    const text = renderReferencedGesture(KSHA, { savedStrokes: false, styleGuide: true });
    expect(text).not.toMatch(/saved strokes/);
    expect(text).toContain('<stroke_style_guide script="Devanagari">');
    expect(text).toContain('क्ष: the body in one stroke');
  });

  it('keeps the saved-stroke summary for the general agent', () => {
    const text = renderReferencedGesture(KSHA, { savedStrokes: true, styleGuide: false });
    expect(text).toContain('saved strokes (1)');
    expect(text).not.toContain('stroke_style_guide');
  });

  it('lists the fonts the gesture has and could get, and says when it is a draft', () => {
    const text = renderReferencedGesture(KSHA, { savedStrokes: false, styleGuide: false });
    expect(text).toContain(
      'fonts: Noto_Sans_Devanagari (shown to learners), Nirmala_UI; not added: Adobe_Devanagari, Noto_Serif_Devanagari'
    );
    expect(text).not.toContain('draft');
    const draft = renderReferencedGesture(
      { ...KSHA, is_draft: true, variants: [{ font_family: 'Nirmala_UI', is_current: false }] },
      { savedStrokes: false, styleGuide: false }
    );
    expect(draft).toContain('draft: learners do not see this gesture yet');
  });

  it('knows which scripts already had their guide', () => {
    const guided = renderReferencedGesture(KSHA, { savedStrokes: false, styleGuide: true });
    const plain = renderReferencedGesture(KSHA, { savedStrokes: false, styleGuide: false });
    expect([...guidedScripts([mention(guided)])]).toEqual([1]);
    expect([...guidedScripts([mention(plain, 2)])]).toEqual([]);
  });

  it('hides saved strokes in mentions stored before', () => {
    const old = renderReferencedGesture(KSHA, { savedStrokes: true, styleGuide: false });
    const [message] = withoutSavedStrokes([mention(old)]);
    const part = message!.parts[0]!;
    const context = part.type === 'data-gesture_ref' ? part.data.context! : '';
    expect(context).not.toMatch(/saved strokes|100,100/);
    expect(context).toContain('glyph: font Noto_Sans_Devanagari');
    expect(context.trim().endsWith('</referenced_gesture>')).toBe(true);
  });
});

describe('style guides', () => {
  // script_id → a phrase only that script's guide has
  const GUIDES: [number, string, string][] = [
    [1, 'Devanagari', 'shirorekha'],
    [2, 'Telugu', 'talakaṭṭu'],
    [5, 'Bengali', 'mātrā'],
    [6, 'Kannada', 'talakaṭṭu'],
    [7, 'Gujarati', 'no headline'],
    [8, 'Malayalam', 'Chandrakkala'],
    [9, 'Odia', 'the hood'],
    [3, 'Tamil', 'Puḷḷi'],
    [4, 'Tamil-Extended', 'Puḷḷi']
  ];

  it.each(GUIDES)(
    'sends the guide of script %i (%s) with its first mention',
    (script_id, name, phrase) => {
      const text = renderReferencedGesture(
        { ...KSHA, script_id },
        { savedStrokes: false, styleGuide: true }
      );
      expect(text).toContain(`<stroke_style_guide script="${name}">`);
      expect(text).toContain(phrase);
      expect(text).not.toContain('No style guide for this script yet');
    }
  );

  it('falls back to a note for scripts without a guide', () => {
    const text = renderReferencedGesture(
      { ...KSHA, script_id: 10 },
      { savedStrokes: false, styleGuide: true }
    );
    expect(text).toContain(
      '<stroke_style_guide script="Sinhala">\nNo style guide for this script yet'
    );
    expect(text).toContain('Vowel signs by default');
  });
});

describe('style guides a focused chat’s instructions carry', () => {
  const guided = renderReferencedGesture(KSHA, { savedStrokes: false, styleGuide: true });

  it('never sends the instructions’ script guide with a mention', () => {
    expect([...guidedBefore([], new Set([1]))]).toEqual([1]);
    expect([...guidedBefore([mention(guided, 2)], new Set([1]))].sort()).toEqual([1, 2]);
    expect([...guidedBefore([], new Set())]).toEqual([]);
  });

  it('drops the guide stored with an older first mention, for that script only', () => {
    const [devanagari] = withoutStyleGuides([mention(guided, 1)], new Set([1]));
    const context =
      devanagari!.parts[0]!.type === 'data-gesture_ref' && devanagari!.parts[0]!.data.context;
    expect(context).not.toContain('stroke_style_guide');
    expect(context).toMatch(/<\/referenced_gesture>$/);
    const [telugu] = withoutStyleGuides([mention(guided, 2)], new Set([1]));
    expect(telugu!.parts[0]!.type === 'data-gesture_ref' && telugu!.parts[0]!.data.context).toBe(
      guided
    );
  });

  it('leaves the messages alone when the instructions carry no guide', () => {
    const messages = [mention(guided, 1)];
    expect(withoutStyleGuides(messages, new Set())).toBe(messages);
  });
});
