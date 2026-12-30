import { BookTextIcon, XIcon } from 'lucide-react';
import type { LessonRefData } from '~/agents/ui_message';
import { cn } from '~/lib/utils';

const CHIP =
  'inline-flex h-7 max-w-60 items-center gap-1.5 rounded-lg border border-border/80 bg-muted/50 pl-2 text-xs font-medium text-foreground';

/**
 * Mentioned lessons as compact chips: removable in the composer, links to the lesson editor in a
 * sent message.
 */
export function LessonRefChips({
  refs,
  onRemove,
  className
}: {
  refs: LessonRefData[];
  onRemove?: (ref: LessonRefData) => void;
  className?: string;
}) {
  if (refs.length === 0) return null;
  return (
    <ul aria-label="Mentioned lessons" className={cn('flex flex-wrap gap-1.5', className)}>
      {refs.map((ref) => {
        const category = ref.category_name ?? 'Uncategorised';
        const label = `Lesson ${ref.text} · ${category} · #${ref.id}`;
        const body = (
          <>
            <BookTextIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="shrink-0 text-sm leading-none">{ref.text}</span>
            <span className="truncate text-muted-foreground">
              {category} #{ref.id}
            </span>
          </>
        );
        return (
          <li key={ref.id} className="min-w-0">
            {onRemove ? (
              <span className={cn(CHIP, 'pr-0.5')} title={label}>
                {body}
                <button
                  type="button"
                  aria-label={`Remove the lesson ${ref.text}`}
                  onClick={() => onRemove(ref)}
                  className="ml-0.5 rounded-md p-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            ) : (
              <a
                href={`/lessons/edit/${ref.id}`}
                target="_blank"
                rel="noreferrer"
                title={`${label} — open in the editor`}
                className={cn(CHIP, 'pr-2 transition-colors hover:border-foreground/25')}
              >
                {body}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
