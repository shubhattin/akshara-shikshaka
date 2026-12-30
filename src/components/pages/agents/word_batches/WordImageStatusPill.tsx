import type { ImageTransport } from '~/agents/image_batch';
import { cn } from '~/lib/utils';
import { imageSummaryParts, type ImageSummary, type SummaryPart } from './coupled_image';

const PART_TONE = {
  ready: 'font-medium text-amber-700 dark:text-amber-300',
  active: 'text-blue-700 dark:text-blue-400',
  applied: 'text-emerald-700 dark:text-emerald-400',
  failed: 'font-medium text-destructive',
  idle: 'text-muted-foreground'
} as const satisfies Record<SummaryPart['kind'], string>;

/** "18 ready · 6 in batch", with a pulse while pictures are being made. */
export function ImageSummaryText({
  summary,
  transport
}: {
  summary: ImageSummary;
  transport: ImageTransport;
}) {
  return (
    <>
      {summary.active > 0 ? (
        <span
          aria-hidden
          className="mr-1.5 mb-px inline-block size-1.5 rounded-full bg-blue-500 motion-safe:animate-pulse"
        />
      ) : null}
      {imageSummaryParts(summary, transport).map(({ kind, text }, index) => (
        <span key={kind}>
          {index > 0 ? ' · ' : ''}
          <span className={PART_TONE[kind]}>{text}</span>
        </span>
      ))}
    </>
  );
}

/** How the pictures of a word batch's words are doing. */
export function WordImageStatusPill({
  summary,
  transport
}: {
  summary: ImageSummary;
  transport: ImageTransport;
}) {
  return (
    <span
      title="Images made for the words of this batch"
      className={cn(
        'rounded-md border px-1.5 py-px text-muted-foreground tabular-nums',
        summary.ready > 0 ? 'border-amber-500/40' : 'border-border/70'
      )}
    >
      Images: <ImageSummaryText summary={summary} transport={transport} />
    </span>
  );
}
