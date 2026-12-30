import { BATCH_ITEM_STATUSES, BATCH_ITEM_STATUS_META, type BatchItemStatus } from '~/agents/batch';
import { cn } from '~/lib/utils';
import { STATUS_BAR_FILL, type ItemStatusMeta } from './BatchStatusBadge';

export type BatchCounts = Record<BatchItemStatus, number> & { total: number };

/** Stacked bar of every item state, with a per-state count row below it. */
export function BatchProgress({
  counts,
  compact = false,
  meta = BATCH_ITEM_STATUS_META
}: {
  counts: BatchCounts;
  /** Only the bar (thinner), no count row */
  compact?: boolean;
  meta?: ItemStatusMeta;
}) {
  const total = Math.max(1, counts.total);
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className={cn('flex overflow-hidden rounded-full bg-muted', compact ? 'h-1.5' : 'h-2')}
        role="img"
        aria-label={`${counts.total} items: ${BATCH_ITEM_STATUSES.map((status) => `${counts[status]} ${meta[status].label}`).join(', ')}`}
      >
        {BATCH_ITEM_STATUSES.map((status) =>
          counts[status] > 0 ? (
            <span
              key={status}
              title={`${meta[status].label}: ${counts[status]}`}
              style={{ width: `${(counts[status] / total) * 100}%` }}
              className={cn('h-full', STATUS_BAR_FILL[status])}
            />
          ) : null
        )}
      </div>
      <p
        className={cn(
          'flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground',
          compact && 'hidden'
        )}
      >
        {BATCH_ITEM_STATUSES.map((status) =>
          counts[status] > 0 ? (
            <span key={status} title={meta[status].hint}>
              <span className="font-medium text-foreground">{counts[status]}</span>{' '}
              {meta[status].label.toLowerCase()}
            </span>
          ) : null
        )}
      </p>
    </div>
  );
}
