import { describe, expect, it } from 'vitest';
import { agentContext, agentInstructionSections, toSystemMessages } from './instructions';
import { styleGuideMarkdown } from './style_guides';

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

describe('system cache breakpoints', () => {
  const marked = (messages: ReturnType<typeof toSystemMessages>) =>
    messages.map((message) => message.providerOptions !== undefined);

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

  it('marks the last section of a free chat', () => {
    expect(marked(toSystemMessages(agentInstructionSections('gesture_creator')))).toEqual([true]);
    expect(marked(toSystemMessages(agentInstructionSections('general')))).toEqual([
      false,
      false,
      false,
      true
    ]);
  });

  it('also marks the shared prefix before a focused chat’s own section', () => {
    const sections = [
      ...agentInstructionSections('gesture_creator'),
      { id: 'focus' as const, title: 'Focused gesture', content: '<focus/>' }
    ];
    expect(marked(toSystemMessages(sections))).toEqual([true, true]);
  });
});
