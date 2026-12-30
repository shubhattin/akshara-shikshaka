import { cn } from '~/lib/utils';

/** Where a batch stands: running, waiting for review, done or cancelled. */
export function BatchStatePill({
  batch
}: {
  batch: { cancelled_at: Date | string | null; queued: number; running: number; proposed: number };
}) {
  const active = batch.queued + batch.running > 0;
  const [label, style] = batch.cancelled_at
    ? ['Cancelled', 'border-border text-muted-foreground']
    : active
      ? ['Running', 'border-blue-500/40 text-blue-700 dark:text-blue-400']
      : batch.proposed > 0
        ? ['Needs review', 'border-amber-500/40 text-amber-700 dark:text-amber-300']
        : ['Done', 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'];
  return (
    <span
      className={cn(
        'shrink-0 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium',
        style
      )}
    >
      {label}
    </span>
  );
}
