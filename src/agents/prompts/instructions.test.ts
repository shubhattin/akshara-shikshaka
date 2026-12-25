import { describe, expect, it } from 'vitest';
import type { FocusContext } from '~/agents/focus';
import {
  agentContext,
  agentInstructionSections,
  systemStyleGuideScripts,
  toSystemMessages
} from './instructions';
import { styleGuideBlock, styleGuideMarkdown } from './style_guides';

const focusOn = (script: string, script_id: number, notes = ''): FocusContext => ({
  gesture: { id: 8046, text: 'का', script_id, agent_notes: notes },
  script,
  siblings: []
});

describe('context dialog', () => {
  it('lists the Gesture Creator style guides apart from the system sections', () => {
    const { sections, style_guides } = agentContext('gesture_creator');
    expect(sections).toEqual(agentInstructionSections('gesture_creator'));
    expect(style_guides.map((guide) => guide.scripts.join(' / '))).toEqual([
      'Devanagari',
      'Telugu / Kannada',
      'Malayalam',
      'Odia',
      'Bengali',
      'Gujarati',
      'Tamil'
    ]);
    expect(style_guides[0]!.markdown.startsWith('### Order\n- Write the akṣara')).toBe(true);
  });

  it('has no style guides for the general agent', () => {
    expect(agentContext('general').style_guides).toEqual([]);
  });

  it('turns section lines into headings and leaves bullets alone', () => {
    expect(styleGuideMarkdown('\nOrder\n- one\n  more\n\nStrokes\n- two\n')).toBe(
      '### Order\n- one\n  more\n\n### Strokes\n- two'
    );
  });
});

describe('system messages', () => {
  it('omits database, languages, and site sections for the Gesture Creator', () => {
    expect(agentInstructionSections('gesture_creator').map((section) => section.id)).toEqual([
      'system_prompt'
    ]);
    expect(agentInstructionSections('general').map((section) => section.id)).toEqual([
      'system_prompt',
      'database_schema',
      'languages',
      'site'
    ]);
  });

  const marked = (messages: ReturnType<typeof toSystemMessages>) =>
    messages.map((message) => message.providerOptions !== undefined);

  it('leaves a free chat’s sections unmarked (the gateway caches up to the end itself)', () => {
    const sections = agentInstructionSections('general');
    expect(toSystemMessages(sections)).toEqual(
      sections.map((section) => ({ role: 'system', content: section.content }))
    );
    expect(marked(toSystemMessages(agentInstructionSections('gesture_creator')))).toEqual([false]);
  });

  it('marks the shared prefix before a focused chat’s own section for Anthropic', () => {
    const messages = toSystemMessages(
      agentInstructionSections('gesture_creator', focusOn('Devanagari', 1))
    );
    expect(marked(messages)).toEqual([false, true, false]);
    expect(messages[1]!.providerOptions).toEqual({
      anthropic: { cacheControl: { type: 'ephemeral' } }
    });
  });

  it('puts a focused chat’s style guide in the shared prefix, before its own section', () => {
    const sections = agentInstructionSections('gesture_creator', focusOn('Devanagari', 1));
    expect(sections.map((section) => section.id)).toEqual([
      'system_prompt',
      'style_guide',
      'focus'
    ]);
    expect(sections[1]!.content).toBe(styleGuideBlock('Devanagari'));
    expect(sections[1]!.content).toContain('<stroke_style_guide script="Devanagari">');
  });

  it('gives chats on the same script the same prefix up to the focus', () => {
    const a = toSystemMessages(agentInstructionSections('gesture_creator', focusOn('Telugu', 2)));
    const b = toSystemMessages(
      agentInstructionSections('gesture_creator', {
        ...focusOn('Telugu', 2, 'Start with the loop.'),
        gesture: { id: 8496, text: 'కి', script_id: 2, agent_notes: 'Start with the loop.' }
      })
    );
    expect(b.slice(0, 2)).toEqual(a.slice(0, 2));
    expect(b[2]).not.toEqual(a[2]);
  });

  it('falls back to the no-guide text for a script without a guide', () => {
    const sections = agentInstructionSections('gesture_creator', focusOn('Sinhala', 9));
    expect(sections[1]!.content).toContain('No style guide for this script yet.');
  });

  it('knows which scripts the instructions guide', () => {
    expect([...systemStyleGuideScripts('gesture_creator', focusOn('Devanagari', 1))]).toEqual([1]);
    expect([...systemStyleGuideScripts('gesture_creator', null)]).toEqual([]);
    expect([...systemStyleGuideScripts('general', focusOn('Devanagari', 1))]).toEqual([]);
  });
});
