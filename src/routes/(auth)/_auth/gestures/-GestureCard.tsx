import { Link } from '@tanstack/react-router';
import { AlertCircleIcon, ArrowUpRight, PenLineIcon } from 'lucide-react';
import { GesturePreview } from '~/components/gesture/GesturePreview';
import { useGlyphBackgroundQuery } from '~/components/pages/agents/gesture/use_glyph_background';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import { useGesturePreviewById, useInViewOnce } from '~/components/gesture/useGesturePreviewById';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { fontForScript, fontLabel } from '~/state/font_scripts';

export type GestureCardItem = {
  id: number;
  text: string;
  order: number | null;
  lesson_id: number | null;
  updated_at: Date | string;
  /** Drawn in the list's selected font, else in the font shown for the gesture */
  stroke_count: number;
  /** False when a font is selected in the list and the gesture does not have it */
  has_selected_font: boolean;
  current_font: FontFamily | null;
  /** No current font: hidden from learners */
  is_draft: boolean;
  variant_count: number;
  variant_fonts: FontFamily[];
};

/** What the cards draw: the glyph (as the editor shows it), the recorded strokes, or both. */
export type CardLayers = { glyph: boolean; strokes: boolean };

/**
 * A gesture in the admin list, loaded once the card scrolls into view: its recorded strokes (with
 * a play button) and/or its glyph, as `layers` asks; an empty box when there is nothing to draw.
 */
export function GestureCard({
  item,
  layers,
  scriptId,
  selectedFont
}: {
  item: GestureCardItem;
  layers: CardLayers;
  scriptId: number;
  /** Show this font variant of the gesture; its current one by default */
  selectedFont?: FontFamily;
}) {
  const hasFont = item.has_selected_font;
  const hasStrokes = item.stroke_count > 0;
  const editSearch = selectedFont && hasFont ? { font: selectedFont } : {};
  const [ref, inView] = useInViewOnce<HTMLDivElement>();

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
        <CardBadges
          item={item}
          // while every card shows its own font: only the ones out of the ordinary say which
          fontNote={
            !selectedFont && item.current_font !== fontForScript(scriptId)
              ? item.current_font
              : null
          }
        />
        {!hasFont && selectedFont ? (
          <TextOnly item={item} search={editSearch} note={`No ${shortFontLabel(selectedFont)}`} />
        ) : (
          <CardPreview
            item={item}
            layers={layers}
            selectedFont={selectedFont}
            search={editSearch}
            inView={inView}
          />
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1 px-2.5 py-2">
        <Link
          to="/gestures/edit/$id"
          params={{ id: String(item.id) }}
          search={editSearch}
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
          <StrokeCount item={item} />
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

/** The strokes and/or glyph of a gesture that has the font asked for, loaded once in view. */
function CardPreview({
  item,
  layers,
  selectedFont,
  search,
  inView
}: {
  item: GestureCardItem;
  layers: CardLayers;
  selectedFont: FontFamily | undefined;
  search: EditSearch;
  inView: boolean;
}) {
  const strokesShown = item.stroke_count > 0 && layers.strokes;
  const preview_q = useGesturePreviewById(
    item.id,
    item.updated_at,
    inView && (strokesShown || layers.glyph),
    selectedFont
  );
  const glyph_q = useGlyphBackgroundQuery(layers.glyph ? (preview_q.data ?? null) : null, 'ink');
  const previewFailed = preview_q.isError || preview_q.data === null;

  if (strokesShown) {
    if (previewFailed) return <LoadFailed />;
    if (!preview_q.data) return <Skeleton className="aspect-square w-full rounded-lg" />;
    return (
      <GesturePreview
        gestures={preview_q.data.gestures}
        backgroundSrc={layers.glyph ? glyph_q.data : undefined}
        showStrokeOrder={false}
        inspect={{ title: `${item.text} — saved strokes`, label: 'Saved' }}
      />
    );
  }
  if (layers.glyph) {
    // the glyph also can't be drawn when its font won't load
    const failed = previewFailed || glyph_q.isError;
    return <GlyphOnly item={item} search={search} glyph={glyph_q.data} failed={failed} />;
  }
  return <TextOnly item={item} search={search} />;
}

function StrokeCount({ item }: { item: GestureCardItem }) {
  const pill = 'ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums';
  if (!item.has_selected_font) {
    return (
      <span
        className={cn(pill, 'bg-muted text-muted-foreground')}
        title="This gesture does not have the selected font"
      >
        no font
      </span>
    );
  }
  const count = item.stroke_count;
  return (
    <span
      className={cn(
        pill,
        count > 0
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
          : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
      )}
      title={`${count} stroke${count === 1 ? '' : 's'}`}
    >
      {count > 0 ? `${count} str` : 'empty'}
    </span>
  );
}

/** Over the preview's corner: hidden from learners, its font if noteworthy, how many it has. */
function CardBadges({
  item,
  fontNote
}: {
  item: GestureCardItem;
  /** The current font, when the card should name it */
  fontNote: FontFamily | null;
}) {
  const fonts = [
    fontNote && shortFontLabel(fontNote),
    item.variant_count > 1 && `${item.variant_count} fonts`
  ]
    .filter(Boolean)
    .join(' · ');
  if (!item.is_draft && !fonts) return null;
  const badge =
    'rounded-md border bg-background/90 px-1.5 py-0.5 text-[10px] leading-none font-medium shadow-xs';
  return (
    <div className="absolute top-3.5 left-3.5 z-10 flex max-w-[calc(100%-1.75rem)] gap-1">
      {item.is_draft ? (
        <span
          className={cn(badge, 'border-amber-500/40 text-amber-700 dark:text-amber-400')}
          title="Not shown to learners until a font is marked Current"
        >
          Draft
        </span>
      ) : null}
      {fonts ? (
        <span
          className={cn(badge, 'truncate text-muted-foreground')}
          title={item.variant_fonts
            .map((font) => `${fontLabel(font)}${font === item.current_font ? ' (current)' : ''}`)
            .join(', ')}
        >
          {fonts}
        </span>
      ) : null}
    </div>
  );
}

type EditSearch = { font?: FontFamily };

/** The glyph alone (strokes hidden or none recorded); a click opens the editor. */
function GlyphOnly({
  item,
  search,
  glyph,
  failed
}: {
  item: GestureCardItem;
  search: EditSearch;
  glyph: string | undefined;
  failed: boolean;
}) {
  const hasStrokes = item.stroke_count > 0;
  return (
    <Link
      to="/gestures/edit/$id"
      params={{ id: String(item.id) }}
      search={search}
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
function TextOnly({
  item,
  search,
  note
}: {
  item: GestureCardItem;
  search: EditSearch;
  /** Why there is nothing to draw, other than strokes not being recorded yet */
  note?: string;
}) {
  const quiet = item.stroke_count > 0 || !!note;
  return (
    <Link
      to="/gestures/edit/$id"
      params={{ id: String(item.id) }}
      search={search}
      className={cn(
        'flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-lg border px-1 text-center transition-colors',
        quiet
          ? 'border-border/70 text-muted-foreground hover:bg-accent'
          : 'border-dashed border-amber-500/40 bg-amber-500/5 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400',
        note && 'border-dashed border-border'
      )}
    >
      <span className="text-4xl leading-none font-semibold opacity-40">{item.text}</span>
      {note ? (
        <span className="mt-2 text-[11px] font-medium">{note}</span>
      ) : !quiet ? (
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
