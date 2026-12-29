import { StarIcon } from 'lucide-react';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import { cn } from '~/lib/utils';
import { fontLabel } from '~/state/font_scripts';

const PILL = 'shrink-0 rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium';

/** A font as a small tag; `short` leaves its script out, where the script is shown already. */
export function FontPill({
  font,
  short = false,
  className
}: {
  font: string;
  short?: boolean;
  className?: string;
}) {
  return (
    <span
      title={`Font: ${fontLabel(font)}`}
      className={cn(PILL, 'border-border bg-muted/40 text-muted-foreground', className)}
    >
      {short ? shortFontLabel(font) : fontLabel(font)}
    </span>
  );
}

/** The gesture has no current font: learners don't see it yet. */
export function DraftPill({ className }: { className?: string }) {
  return (
    <span
      title="No current font yet: learners don’t see this gesture"
      className={cn(PILL, 'border-dashed border-border text-muted-foreground', className)}
    >
      Draft
    </span>
  );
}

/** The font learners practice the gesture in. */
export function CurrentPill({ className }: { className?: string }) {
  return (
    <span
      title="Learners practice this font"
      className={cn(
        PILL,
        'inline-flex items-center gap-1 border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
        className
      )}
    >
      Current
      <StarIcon className="size-2.5 fill-current" aria-hidden />
    </span>
  );
}
