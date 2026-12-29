import { useMutation } from '@tanstack/react-query';
import { StarIcon } from 'lucide-react';
import { toast } from 'sonner';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { CurrentPill, DraftPill, FontPill } from '../gesture_hub/FontPill';
import { useRefreshGesture } from '../gesture_hub/use_refresh_gesture';

type ReviewGesture = inferRouterOutputs<AppRouter>['agents']['gesture_review']['gesture'];

/** Every font the gesture has, plus the one shown when the gesture does not have it yet. */
function FontTabs({
  gesture,
  onSelect
}: {
  gesture: ReviewGesture;
  onSelect: (font: FontFamily) => void;
}) {
  const tabs = [
    ...gesture.variants.map((variant) => ({
      font: variant.font_family,
      current: variant.is_current,
      detail: variant.strokes > 0 ? `${variant.strokes} strokes, v${variant.revision}` : 'empty'
    })),
    ...(gesture.variants.some((variant) => variant.font_family === gesture.font_family)
      ? []
      : [{ font: gesture.font_family, current: false, detail: 'not added yet' }])
  ];
  if (tabs.length < 2) return <FontPill font={gesture.font_family} short />;
  return (
    <div role="group" aria-label="Font" className="flex flex-wrap gap-1">
      {tabs.map(({ font, current, detail }) => {
        const active = font === gesture.font_family;
        return (
          <button
            key={font}
            type="button"
            aria-pressed={active}
            title={`${fontLabel(font)}: ${detail}${current ? ' (current)' : ''}`}
            onClick={() => !active && onSelect(font)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-px text-[11px] leading-4 transition-colors',
              active
                ? 'border-primary/60 bg-primary/10 font-medium text-foreground'
                : 'border-border/70 text-muted-foreground hover:bg-muted/60'
            )}
          >
            {shortFontLabel(font)}
            {current ? (
              <StarIcon
                className="size-2.5 fill-current text-emerald-600 dark:text-emerald-400"
                aria-hidden
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The font under review: which one, whether learners practice it, and Set as current. Without
 * `onSelectFont` (a batch reviews one font) the font can't be switched.
 */
export function ReviewVariantBar({
  gesture,
  onSelectFont
}: {
  gesture: ReviewGesture;
  onSelectFont?: (font: FontFamily) => void;
}) {
  const trpc = useTRPC();
  const refreshGesture = useRefreshGesture();
  const current_mut = useMutation(trpc.text_gestures.set_current_gesture_variant.mutationOptions());
  const { id, text, uuid, variant_id, font_family } = gesture;
  const drawn = gesture.gestures.some((stroke) => stroke.points.length > 0);

  const setCurrent = () =>
    current_mut.mutate(
      { gestureId: id, uuid, variantId: variant_id },
      {
        onSuccess: () => {
          toast.success(`${shortFontLabel(font_family)} is now current for ${text}`);
          refreshGesture(id);
        },
        onError: (error) => toast.error(error.message)
      }
    );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {onSelectFont ? (
        <FontTabs gesture={gesture} onSelect={onSelectFont} />
      ) : (
        <FontPill font={font_family} short />
      )}
      {gesture.is_current ? <CurrentPill /> : null}
      {gesture.is_draft ? <DraftPill /> : null}
      {variant_id !== null && !gesture.is_current ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={!drawn || current_mut.isPending}
          onClick={setCurrent}
          title={
            drawn
              ? 'Learners practice this font from now on'
              : 'Draw its strokes before publishing it'
          }
          className="h-5 px-1.5 text-[11px] text-primary"
        >
          {current_mut.isPending ? <Spinner className="size-3" /> : <StarIcon className="size-3" />}
          Set as current
        </Button>
      ) : null}
    </div>
  );
}
