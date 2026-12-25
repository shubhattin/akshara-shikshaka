import type { SystemModelMessage } from 'ai';
import type { AgentKind } from '~/agents/agent_kinds';
import { focusInstructions, type FocusContext } from '~/agents/focus';
import { describeDatabaseSchema } from '~/agents/db_schema/describe_schema';
import { GENERAL_SYSTEM_PROMPT } from './general';
import { GESTURE_CREATOR_SYSTEM_PROMPT } from './gesture_creator';
import { buildLanguagesContext } from './languages';
import { buildSiteContext } from './site';
import { styleGuideBlock, styleGuideEntries } from './style_guides';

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
  focus: FocusContext | null = null
): InstructionSection[] {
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
  // The Gesture Creator has no database access (see create_agent), so no schema, SQL id tables
  // (<languages>), or public site links (<site>).
  if (kind === 'gesture_creator') {
    return [
      { id: 'system_prompt', title: 'System prompt', content: GESTURE_CREATOR_SYSTEM_PROMPT },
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
  return [
    { id: 'system_prompt', title: 'System prompt', content: GENERAL_SYSTEM_PROMPT },
    {
      id: 'database_schema',
      title: 'Database schema',
      content: `<database_schema>\n${describeDatabaseSchema()}\n</database_schema>`
    },
    languages,
    site
  ];
}

/**
 * What the context dialog shows: the instruction sections, then (Gesture Creator) the script style
 * guides. In a free chat each guide rides with the first mention of its script; a focused chat has
 * its script's guide among the instructions (see `systemStyleGuideScripts`).
 */
export function agentContext(kind: AgentKind = 'general', focus: FocusContext | null = null) {
  return {
    sections: agentInstructionSections(kind, focus),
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

/**
 * One system message per section, in order. Vercel AI Gateway caches the prompt prefix itself
 * (`caching: 'auto'`, Anthropic included), so the sections carry no cache breakpoints; keeping
 * the shared sections first (a focused chat's style guide before its own focus) is what lets
 * chats share a cached prefix.
 */
export function toSystemMessages(sections: InstructionSection[]): SystemModelMessage[] {
  return sections.map((section) => ({ role: 'system', content: section.content }));
}
