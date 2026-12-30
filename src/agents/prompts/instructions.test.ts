import { describe, expect, it } from 'vitest';
import type { FocusContext, FocusGesture } from '~/agents/focus';
import type { FocusLessonContext } from '~/agents/lesson_focus';
import {
  agentContext,
  agentInstructionSections,
  systemStyleGuideScripts,
  toSystemMessages
} from './instructions';
import { styleGuideBlock, styleGuideMarkdown } from './style_guides';

const gesture = (over: Partial<FocusGesture>): FocusGesture => ({
  id: 8046,
  text: 'का',
  script_id: 1,
  agent_notes: '',
  font_family: 'Nirmala_UI',
  is_draft: true,
  variants: [],
  ...over
});

const focusOn = (script: string, script_id: number, notes = ''): FocusContext => ({
  gesture: gesture({ script_id, agent_notes: notes }),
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
  it('gives interactive Gesture Creator chats the database and languages, never the site', () => {
    expect(agentInstructionSections('gesture_creator').map((section) => section.id)).toEqual([
      'system_prompt',
      'database_schema',
      'languages'
    ]);
    expect(agentInstructionSections('gesture_creator')[1]).toEqual(
      agentInstructionSections('general')[1]
    );
  });

  it('omits database and languages from Gesture Creator batch runs', () => {
    expect(
      agentInstructionSections('gesture_creator', focusOn('Devanagari', 1), { batch: true }).map(
        (section) => section.id
      )
    ).toEqual(['system_prompt', 'style_guide', 'focus']);
  });

  it('gives the general agent every section', () => {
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
    expect(marked(toSystemMessages(agentInstructionSections('gesture_creator')))).toEqual([
      false,
      false,
      false
    ]);
  });

  it('marks the shared prefix before a focused chat’s own section for Anthropic', () => {
    const messages = toSystemMessages(
      agentInstructionSections('gesture_creator', focusOn('Devanagari', 1))
    );
    expect(marked(messages)).toEqual([false, false, false, true, false]);
    expect(messages[3]!.providerOptions).toEqual({
      anthropic: { cacheControl: { type: 'ephemeral' } }
    });
  });

  it('puts a focused chat’s style guide in the shared prefix, before its own section', () => {
    const sections = agentInstructionSections('gesture_creator', focusOn('Devanagari', 1));
    expect(sections.map((section) => section.id)).toEqual([
      'system_prompt',
      'database_schema',
      'languages',
      'style_guide',
      'focus'
    ]);
    expect(sections[3]!.content).toBe(styleGuideBlock('Devanagari'));
    expect(sections[3]!.content).toContain('<stroke_style_guide script="Devanagari">');
  });

  it('gives chats on the same script the same prefix up to the focus', () => {
    const a = toSystemMessages(agentInstructionSections('gesture_creator', focusOn('Telugu', 2)));
    const b = toSystemMessages(
      agentInstructionSections('gesture_creator', {
        ...focusOn('Telugu', 2, 'Start with the loop.'),
        gesture: gesture({
          id: 8496,
          text: 'కి',
          script_id: 2,
          agent_notes: 'Start with the loop.',
          font_family: 'Noto_Serif_Telugu'
        })
      })
    );
    expect(b.slice(0, 4)).toEqual(a.slice(0, 4));
    expect(b[4]).not.toEqual(a[4]);
  });

  it('falls back to the no-guide text for a script without a guide', () => {
    const sections = agentInstructionSections('gesture_creator', focusOn('Sinhala', 9));
    expect(sections[3]!.content).toContain('No style guide for this script yet.');
  });

  it('knows which scripts the instructions guide', () => {
    expect([...systemStyleGuideScripts('gesture_creator', focusOn('Devanagari', 1))]).toEqual([1]);
    expect([...systemStyleGuideScripts('gesture_creator', null)]).toEqual([]);
    expect([...systemStyleGuideScripts('general', focusOn('Devanagari', 1))]).toEqual([]);
  });
});

describe('Word Creator', () => {
  const lesson = (over: Partial<FocusLessonContext> = {}): FocusLessonContext => ({
    id: 234,
    text: 'क',
    lang_id: 2,
    base_word_script_id: 1,
    category_name: 'Vyañjana',
    revision: 1,
    existing_words: [],
    ...over
  });
  const ids = (sections: ReturnType<typeof agentInstructionSections>) =>
    sections.map((section) => section.id);

  it('has the database and languages in chats, and only its prompt in batch runs', () => {
    expect(ids(agentInstructionSections('word_creator'))).toEqual([
      'system_prompt',
      'database_schema',
      'languages'
    ]);
    const focusLesson = lesson();
    expect(ids(agentInstructionSections('word_creator', null, { focusLesson }))).toEqual([
      'system_prompt',
      'database_schema',
      'languages',
      'focus'
    ]);
    expect(
      ids(agentInstructionSections('word_creator', null, { focusLesson, batch: true }))
    ).toEqual(['system_prompt', 'focus']);
  });

  it('shares everything up to the lesson between lessons, with the breakpoint right before it', () => {
    const messagesOf = (focusLesson: FocusLessonContext, batch: boolean) =>
      toSystemMessages(agentInstructionSections('word_creator', null, { focusLesson, batch }));
    for (const batch of [false, true]) {
      const a = messagesOf(lesson(), batch);
      const b = messagesOf(lesson({ id: 235, text: 'ख' }), batch);
      expect(b.slice(0, -1)).toEqual(a.slice(0, -1));
      expect(b.at(-1)).not.toEqual(a.at(-1));
      expect(a.map((message) => message.providerOptions !== undefined)).toEqual(
        a.map((_, index) => index === a.length - 2)
      );
    }
  });

  it('shows the lesson in the context dialog, never the dictionary’s raw answer', () => {
    const { sections, style_guides } = agentContext(
      'word_creator',
      null,
      lesson({
        prefetched_candidates_text: 'कथा\tकथा f',
        prefetched_candidates: {
          query: 'क',
          slp1: 'raw-slp1',
          effective_mode: 'prefix',
          tier_used: 'tier1',
          total_candidates: 0,
          words: []
        }
      })
    );
    expect(style_guides).toEqual([]);
    expect(sections.at(-1)?.title).toBe('Focused lesson');
    expect(sections.at(-1)?.content).toContain('कथा\tकथा f');
    expect(JSON.stringify(sections)).not.toContain('raw-slp1');
  });

  it('leaves the other agents’ sections alone', () => {
    const focusLesson = lesson();
    for (const kind of ['general', 'gesture_creator'] as const) {
      expect(agentInstructionSections(kind, null, { focusLesson })).toEqual(
        agentInstructionSections(kind)
      );
    }
  });
});
