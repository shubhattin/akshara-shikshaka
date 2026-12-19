import { Link } from '@tanstack/react-router';
import { AlertCircleIcon, ArrowUpRight, PenLineIcon } from 'lucide-react';
import { GesturePreview } from '~/components/gesture/GesturePreview';
import { useGlyphBackgroundQuery } from '~/components/pages/agents/gesture/use_glyph_background';
import { useGesturePreviewById, useInViewOnce } from '~/components/gesture/useGesturePreviewById';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/utils';

export type GestureCardItem = {
  id: number;
  text: string;
  order: number | null;
  lesson_id: number | null;
  updated_at: Date | string;
  stroke_count: number;
};

/** What the cards draw: the glyph (as the editor shows it), the recorded strokes, or both. */
export type CardLayers = { glyph: boolean; strokes: boolean };

/**
 * A gesture in the admin list, loaded once the card scrolls into view: its recorded strokes (with
 * a play button) and/or its glyph, as `layers` asks; an empty box when there is nothing to draw.
 */
export function GestureCard({ item, layers }: { item: GestureCardItem; layers: CardLayers }) {
  const hasStrokes = item.stroke_count > 0;
  const strokesShown = hasStrokes && layers.strokes;
  const [ref, inView] = useInViewOnce<HTMLDivElement>();
  const preview_q = useGesturePreviewById(
    item.id,
    item.updated_at,
    inView && (strokesShown || layers.glyph)
  );
  const glyph_q = useGlyphBackgroundQuery(layers.glyph ? (preview_q.data ?? null) : null, 'ink');
  const glyph = glyph_q.data;
  /** The glyph can't be drawn: the preview failed or is gone, or its font won't load */
  const glyphFailed = preview_q.isError || preview_q.data === null || glyph_q.isError;

  return (
    <div
      ref={ref}
      className={cn(
        'group/card flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs transition-all',
        'hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md',
        !hasStrokes && 'border-dashed'
      )}
    >
      <div className="relative p-2 pb-0">
        {strokesShown ? (
          preview_q.data ? (
            <GesturePreview
              gestures={preview_q.data.gestures}
              backgroundSrc={layers.glyph ? glyph : undefined}
              showStrokeOrder={false}
              inspect={{ title: `${item.text} — saved strokes`, label: 'Saved' }}
            />
          ) : preview_q.isError || preview_q.data === null ? (
            <LoadFailed />
          ) : (
            <Skeleton className="aspect-square w-full rounded-lg" />
          )
        ) : layers.glyph ? (
          <GlyphOnly item={item} glyph={glyph} failed={glyphFailed} />
        ) : (
          <TextOnly item={item} />
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1 px-2.5 py-2">
        <Link
          to="/gestures/edit/$id"
          params={{ id: String(item.id) }}
          className="flex min-w-0 flex-1 items-center gap-2"
        >
          {item.order !== null ? (
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-muted px-1 text-[11px] font-semibold text-muted-foreground tabular-nums">
              {item.order}
            </span>
          ) : null}
          <span className="truncate text-lg leading-tight font-semibold group-hover/card:text-primary">
            {item.text}
          </span>
          <span
            className={cn(
              'ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
              hasStrokes
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
            )}
            title={`${item.stroke_count} stroke${item.stroke_count === 1 ? '' : 's'}`}
          >
            {hasStrokes ? `${item.stroke_count} str` : 'empty'}
          </span>
        </Link>
        {item.lesson_id !== null ? (
          <Link
            to="/lessons/edit/$id"
            params={{ id: String(item.lesson_id) }}
            target="_blank"
            rel="noopener noreferrer"
            title="Open lesson in a new tab"
            aria-label="Open lesson in a new tab"
            className="flex shrink-0 items-center gap-0.5 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <span className="size-1.5 rounded-full bg-emerald-500" />
            <ArrowUpRight className="size-3.5" />
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/** The glyph alone (strokes hidden or none recorded); a click opens the editor. */
function GlyphOnly({
  item,
  glyph,
  failed
}: {
  item: GestureCardItem;
  glyph: string | undefined;
  failed: boolean;
}) {
  const hasStrokes = item.stroke_count > 0;
  return (
    <Link
      to="/gestures/edit/$id"
      params={{ id: String(item.id) }}
      title={hasStrokes ? 'Edit gesture' : 'Record strokes'}
      className={cn(
        'relative block aspect-square w-full overflow-hidden rounded-lg border bg-white transition-shadow hover:ring-2',
        hasStrokes
          ? 'border-border/70 hover:ring-primary/40'
          : 'border-dashed border-amber-500/60 hover:ring-amber-500/40'
      )}
    >
      {glyph ? (
        <img src={glyph} alt={item.text} className="absolute inset-0 size-full" />
      ) : failed ? (
        <LoadFailed />
      ) : (
        <Skeleton className="absolute inset-0 rounded-none" />
      )}
      {!hasStrokes ? (
        <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-md bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
          <PenLineIcon className="size-3" />
          Record
        </span>
      ) : null}
    </Link>
  );
}

/** Nothing drawn: the akṣara as text; a click opens the editor. */
function TextOnly({ item }: { item: GestureCardItem }) {
  const hasStrokes = item.stroke_count > 0;
  return (
    <Link
      to="/gestures/edit/$id"
      params={{ id: String(item.id) }}
      className={cn(
        'flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-lg border transition-colors',
        hasStrokes
          ? 'border-border/70 text-muted-foreground hover:bg-accent'
          : 'border-dashed border-amber-500/40 bg-amber-500/5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400'
      )}
    >
      <span className="text-4xl leading-none font-semibold opacity-40">{item.text}</span>
      {!hasStrokes ? (
        <span className="mt-2 flex items-center gap-1 text-[11px] font-medium">
          <PenLineIcon className="size-3" />
          Record strokes
        </span>
      ) : null}
    </Link>
  );
}

function LoadFailed() {
  return (
    <div className="flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-lg border border-destructive/40 text-xs text-destructive">
      <AlertCircleIcon className="size-4" />
      Failed to load
    </div>
  );
}

export function GestureCardSkeleton() {
  return (
    <div className="flex flex-col gap-2 rounded-xl border p-2">
      <Skeleton className="aspect-square w-full rounded-lg" />
      <Skeleton className="h-5 w-2/3" />
    </div>
  );
}
