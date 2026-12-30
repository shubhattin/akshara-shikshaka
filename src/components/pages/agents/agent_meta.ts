import type { LucideIcon } from 'lucide-react';
import { BookTextIcon, MessageSquareTextIcon, PenToolIcon } from 'lucide-react';
import type { AgentKind } from '~/agents/agent_kinds';
import type { ComposerMentions } from './chat/composer_message';

export const AGENT_ICONS = {
  general: MessageSquareTextIcon,
  gesture_creator: PenToolIcon,
  word_creator: BookTextIcon
} as const satisfies Record<AgentKind, LucideIcon>;

/** What each agent's free chats can mention: the Gesture Creator has no use for lessons. */
export const AGENT_MENTIONS = {
  general: 'all',
  gesture_creator: 'gestures',
  word_creator: 'lessons'
} as const satisfies Record<AgentKind, ComposerMentions>;

/** Starter prompts on an empty chat. */
export const AGENT_SUGGESTIONS = {
  general: [
    'Show the Devanagari vowel gestures',
    'Which akṣaras have the lowest average practice accuracy this month?',
    'Which lessons have no example words or no audio yet?',
    'How many practice attempts per script in the last 7 days?'
  ],
  gesture_creator: [
    'Which gestures have no strokes yet?',
    'How do you trace a gesture? Walk me through it.'
  ],
  word_creator: [
    'Which Sanskrit lessons have no words yet?',
    'How do you choose words for a lesson?'
  ]
} as const satisfies Record<AgentKind, readonly string[]>;

/** Starter prompts of a chat focused on a lesson. */
export const LESSON_SUGGESTIONS = [
  'Find 8–12 common words and recommend the best 4–6',
  'Find concrete, easily illustrable words',
  'Find short words that start with the akṣara'
] as const;
