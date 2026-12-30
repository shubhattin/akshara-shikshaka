import type { SystemModelMessage } from 'ai';
import type { AgentKind } from '~/agents/agent_kinds';
import { focusInstructions, type FocusContext } from '~/agents/focus';
import { focusLessonInstructions, type FocusLessonContext } from '~/agents/lesson_focus';
import { describeDatabaseSchema } from '~/agents/db_schema/describe_schema';
import { GENERAL_SYSTEM_PROMPT } from './general';
import { GESTURE_CREATOR_SYSTEM_PROMPT } from './gesture_creator';
import { buildLanguagesContext } from './languages';
import { buildSiteContext } from './site';
import { styleGuideBlock, styleGuideEntries } from './style_guides';
import { WORD_CREATOR_SYSTEM_PROMPT } from './word_creator';

export type InstructionSection = {
  id: 'system_prompt' | 'database_schema' | 'languages' | 'site' | 'style_guide' | 'focus';
  title: string;
  content: string;
};

/**
 * Everything the agent reads before the conversation, most stable first. The cache breakpoint
 * goes after the last section, so every turn of a chat reuses the whole prefix.
 */
export function agentInstructionSections(
  kind: AgentKind = 'general',
  /**
   * A focused chat's gesture: its script's style guide goes before it (shared by every chat
   * focused on that script), its own section last (it changes when the notes do).
   */
  focus: FocusContext | null = null,
  {
    batch = false,
    focusLesson = null
  }: {
    /**
     * Creator batch runs: no `sql_query` (see `activeToolsForAgent`), so no schema or language ids
     * either.
     */
    batch?: boolean;
    /** A focused Word Creator chat's lesson, with its words and dictionary candidates. */
    focusLesson?: FocusLessonContext | null;
  } = {}
): InstructionSection[] {
  const database: InstructionSection = {
    id: 'database_schema',
    title: 'Database schema',
    content: `<database_schema>\n${describeDatabaseSchema()}\n</database_schema>`
  };
  const languages: InstructionSection = {
    id: 'languages',
    title: 'Languages & scripts',
    content: `<languages>\n${buildLanguagesContext()}\n</languages>`
  };
  const site: InstructionSection = {
    id: 'site',
    title: 'Site links',
    content: `<site>\n${buildSiteContext()}\n</site>`
  };
  // The Gesture Creator never gets public site links (<site>); its batch runs have no database
  // access, so no schema or SQL id tables (<languages>) either. Its shared sections come before
  // the style guide and focus, so the cached prefix stays the same across a script's chats.
  if (kind === 'gesture_creator') {
    return [
      { id: 'system_prompt', title: 'System prompt', content: GESTURE_CREATOR_SYSTEM_PROMPT },
      ...(batch ? [] : [database, languages]),
      ...(focus
        ? [
            {
              id: 'style_guide' as const,
              title: `Style guide (${focus.script})`,
              content: styleGuideBlock(focus.script)
            },
            { id: 'focus' as const, title: 'Focused gesture', content: focusInstructions(focus) }
          ]
        : [])
    ];
  }
  // The lesson goes last: everything before it is the same for every Word Creator chat.
  if (kind === 'word_creator') {
    return [
      { id: 'system_prompt', title: 'System prompt', content: WORD_CREATOR_SYSTEM_PROMPT },
      ...(batch ? [] : [database, languages]),
      ...(focusLesson
        ? [
            {
              id: 'focus' as const,
              title: 'Focused lesson',
              content: focusLessonInstructions(focusLesson)
            }
          ]
        : [])
    ];
  }
  return [
    { id: 'system_prompt', title: 'System prompt', content: GENERAL_SYSTEM_PROMPT },
    database,
    languages,
    site
  ];
}

/**
 * What the context dialog shows: the instruction sections, then (Gesture Creator) the script style
 * guides. In a free chat each guide rides with the first mention of its script; a focused chat has
 * its script's guide among the instructions (see `systemStyleGuideScripts`).
 */
export function agentContext(
  kind: AgentKind = 'general',
  focus: FocusContext | null = null,
  focusLesson: FocusLessonContext | null = null
) {
  return {
    sections: agentInstructionSections(kind, focus, { focusLesson }),
    style_guides: kind === 'gesture_creator' ? styleGuideEntries() : []
  };
}

/** Scripts whose style guide the chat's instructions already carry (a focused chat's script). */
export function systemStyleGuideScripts(
  kind: AgentKind,
  focus: Pick<FocusContext, 'gesture'> | null
): Set<number> {
  return kind === 'gesture_creator' && focus ? new Set([focus.gesture.script_id]) : new Set();
}

const ANTHROPIC_BREAKPOINT = { anthropic: { cacheControl: { type: 'ephemeral' } } } as const;

/**
 * One system message per section, in order. Vercel AI Gateway's `caching: 'auto'` caches up to
 * the end of each request (OpenAI and Google cache prefixes implicitly anyway), but Anthropic only
 * reuses a prefix that ends at a breakpoint. So in a focused chat the section before the focus
 * (its script's style guide; in the Word Creator the last shared section) carries one Anthropic
 * breakpoint: every chat focused on that script (each batch run is a new focused chat) then reads
 * the shared instructions and guide from the cache instead of writing them again.
 */
export function toSystemMessages(sections: InstructionSection[]): SystemModelMessage[] {
  return sections.map((section, index) =>
    sections[index + 1]?.id === 'focus'
      ? { role: 'system', content: section.content, providerOptions: ANTHROPIC_BREAKPOINT }
      : { role: 'system', content: section.content }
  );
}
