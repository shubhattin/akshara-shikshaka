import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { cn } from '~/lib/utils';
import { highlightAksharaClusters } from '~/util/akshara_matcher';
import type { AudioStatus } from './audio_studio_state';

/** The varṇa, or the word with the varṇa its lesson teaches marked. */
export function ItemText({ item }: { item: AudioStudioItem }) {
  if (item.kind === 'lesson') return item.text;
  return highlightAksharaClusters(item.text, item.lesson_text).map((part, index) => (
    <span key={index} className={cn(part.highlighted && 'text-primary')}>
      {part.text}
    </span>
  ));
}

const pill =
  'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium';

export function KindPill({ item }: { item: AudioStudioItem }) {
  return (
    <span className={cn(pill, 'border-border text-muted-foreground')}>
      {item.kind === 'lesson' ? 'Varṇa' : 'Word'}
    </span>
  );
}

export const STATUS_LABELS = {
  recorded: 'Recorded',
  ai: 'AI TTS',
  missing: 'Missing'
} as const satisfies Record<AudioStatus, string>;

const STATUS_TONES = {
  recorded: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
  ai: 'border-amber-500/40 text-amber-700 dark:text-amber-300',
  missing: 'border-border text-muted-foreground'
} as const satisfies Record<AudioStatus, string>;

export function StatusPill({ status }: { status: AudioStatus }) {
  return <span className={cn(pill, STATUS_TONES[status])}>{STATUS_LABELS[status]}</span>;
}
