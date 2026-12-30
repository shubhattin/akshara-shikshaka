import { cn } from '~/lib/utils';

const PILL = 'shrink-0 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium';

/** The lesson a chat works on, as a small tag (chat rows). */
export function LessonPill({
  text,
  category,
  className
}: {
  text: string;
  category?: string | null;
  className?: string;
}) {
  return (
    <span
      title={`Focused on the lesson ${text}${category ? ` · ${category}` : ''}`}
      className={cn(
        PILL,
        'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400',
        className
      )}
    >
      {text}
    </span>
  );
}

/** How many words a lesson has; one without any stands out. */
export function WordCountPill({ count, className }: { count: number; className?: string }) {
  return (
    <span
      className={cn(
        PILL,
        'tabular-nums',
        count > 0
          ? 'border-border text-muted-foreground'
          : 'border-amber-500/40 text-amber-700 dark:text-amber-400',
        className
      )}
    >
      {count} {count === 1 ? 'word' : 'words'}
    </span>
  );
}
