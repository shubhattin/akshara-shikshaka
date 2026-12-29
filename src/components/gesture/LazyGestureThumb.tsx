import { useGlyphBackground } from '~/components/pages/agents/gesture/use_glyph_background';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { GestureInspectorDialog } from './GestureInspectorDialog';
import { GesturePreview } from './GesturePreview';
import {
  useGesturePreviewById,
  useInViewOnce,
  type GesturePreviewRow
} from './useGesturePreviewById';

/** The preview, unless it came in another font than the asked one (which the gesture lacks). */
const inAskedFont = (row: GesturePreviewRow | null | undefined, fontFamily?: FontFamily) =>
  row && (!fontFamily || row.font_family === fontFamily) ? row : null;

/**
 * A gesture's saved strokes as a small thumbnail over its glyph, loaded once it scrolls into
 * view; a click opens the inspector. Gestures without strokes (in `fontFamily`, when given) show
 * their text instead.
 */
export function LazyGestureThumb({
  id,
  text,
  strokes,
  version,
  fontFamily,
  className,
  size = 'thumb',
  playable,
  speed,
  onInspect
}: {
  id: number;
  text: string;
  strokes: number;
  /** The gesture's `updated_at`: a newer one refetches */
  version: Date | string;
  /** The font variant to show; the current one by default */
  fontFamily?: FontFamily;
  className?: string;
  size?: 'thumb' | 'full';
  /** Show the ▶ button (see `GesturePreview`) */
  playable?: boolean;
  speed?: number;
  /** Open the inspector elsewhere (see `GesturePreview`) */
  onInspect?: () => void;
}) {
  const [ref, inView] = useInViewOnce<HTMLDivElement>();
  const preview_q = useGesturePreviewById(id, version, inView && strokes > 0, fontFamily);
  const row = inAskedFont(preview_q.data, fontFamily);
  const background = useGlyphBackground(row);

  return (
    <div ref={ref} className={cn('shrink-0', className)}>
      {strokes === 0 || (preview_q.data && !row) ? (
        <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed text-lg leading-none text-muted-foreground">
          {text}
        </div>
      ) : row ? (
        <GesturePreview
          gestures={row.gestures}
          backgroundSrc={background}
          showStrokeOrder={size === 'full'}
          size={size}
          playable={playable}
          speed={speed}
          inspect={{ title: `${text} — saved strokes`, label: 'Saved' }}
          onInspect={onInspect}
        />
      ) : (
        <Skeleton className="aspect-square w-full rounded-lg" />
      )}
    </div>
  );
}

/** The inspector for a gesture known by id (its saved strokes, loaded or from the cache). */
export function GestureInspectByIdDialog({
  id,
  text,
  version,
  fontFamily,
  onClose
}: {
  id: number;
  text: string;
  version: Date | string;
  /** The font variant to show; the current one by default */
  fontFamily?: FontFamily;
  onClose: () => void;
}) {
  const preview_q = useGesturePreviewById(id, version, true, fontFamily);
  const row = inAskedFont(preview_q.data, fontFamily);
  const background = useGlyphBackground(row);
  return (
    <GestureInspectorDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${text} — saved strokes`}
      panes={[{ label: 'Saved', gestures: row?.gestures ?? [], backgroundSrc: background }]}
    />
  );
}
