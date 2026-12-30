import type { ReactNode } from 'react';
import { StarIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import {
  choiceTitle,
  fontChoiceLabel,
  type ChoiceState,
  type FontChoice,
  type FontCount
} from './font_staging';

/** Small pieces shared by the tiles, the comparison table and the save overview. */

/** Not the usual corner at the bottom: there a toast covers the dock's buttons. */
export const FONT_TOAST_POSITION = 'top-center';

/** What was just staged or discarded: one toast at a time, gone once the overview opens. */
export const STAGING_TOAST_ID = 'font_staging';

/** The akṣara in one of its fonts, on paper white in both themes; dashed and faint for a draft. */
export function GlyphBox({
  text,
  font,
  draft = false,
  className
}: {
  text: string;
  font: FontFamily | null;
  /** The gesture is a draft: `font` is only what it is drawn in */
  draft?: boolean;
  /** Its size and the glyph's */
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg border px-1 leading-[1.2]',
        draft
          ? 'border-dashed bg-muted/50 text-muted-foreground/60'
          : 'border-border/70 bg-white text-slate-950 dark:bg-white/95',
        className
      )}
      style={font ? { fontFamily: `'${font}', sans-serif` } : undefined}
    >
      {text}
    </span>
  );
}

const FONT_DOTS = ['bg-sky-500', 'bg-violet-500', 'bg-teal-500', 'bg-pink-500'];

/** A font's color wherever fonts are counted, by its place in the script's list. */
export function FontDot({ font, fonts }: { font: FontChoice; fonts: readonly FontFamily[] }) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 shrink-0 rounded-full',
        font
          ? (FONT_DOTS[fonts.indexOf(font)] ?? 'bg-muted-foreground')
          : 'border border-dashed border-muted-foreground'
      )}
    />
  );
}

/** How many gestures have each font: `● Noto Sans 16  ● Adobe 5  ◌ Draft 1`. */
export function FontMix({
  mix,
  fonts,
  className
}: {
  mix: readonly FontCount[];
  fonts: readonly FontFamily[];
  className?: string;
}) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-xs', className)}>
      {mix.map(({ font, count }) => (
        <li key={font ?? 'draft'} className="flex items-center gap-1.5 whitespace-nowrap">
          <FontDot font={font} fonts={fonts} />
          <span className="text-muted-foreground">{fontChoiceLabel(font)}</span>
          <span className="font-semibold tabular-nums">{count}</span>
        </li>
      ))}
    </ul>
  );
}

/** A row of exclusive choices, like the list's own filters. */
export function Segmented<V extends string>({
  label,
  options,
  value,
  onChange
}: {
  /** What is chosen, for screen readers */
  label: string;
  options: readonly { value: V; label: string; count?: number; hint?: string }[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-center rounded-lg border bg-background p-0.5"
    >
      {options.map((option) => (
        <Button
          key={option.value}
          size="xs"
          variant={value === option.value ? 'secondary' : 'ghost'}
          aria-pressed={value === option.value}
          title={option.hint}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count === undefined ? null : (
            <span className="font-normal text-muted-foreground tabular-nums">{option.count}</span>
          )}
        </Button>
      ))}
    </div>
  );
}

/** Colors of a font by how it stands for a gesture. */
const CHOICE_TONES = {
  current:
    'border-emerald-500/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 cursor-default',
  staged: 'border-amber-500/70 bg-amber-500/15 text-amber-800 dark:text-amber-300 cursor-default',
  was: 'border-border text-foreground/80 hover:bg-accent',
  available: 'border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground',
  missing: 'border-dashed border-border/45 bg-muted/20 text-muted-foreground/45 cursor-not-allowed'
} satisfies Record<ChoiceState['status'], string>;

/** One font (or Draft) of a gesture as a button that stages it. */
export function ChoiceButton({
  text,
  font,
  state,
  onChoose,
  className,
  children
}: {
  /** The akṣara, for screen readers */
  text: string;
  font: FontChoice;
  state: ChoiceState;
  onChoose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const title = choiceTitle(font, state);
  return (
    // not `Button`: a disabled one takes no pointer events, and so would not explain itself
    <button
      type="button"
      title={title}
      aria-label={`${text}: ${title}`}
      aria-pressed={state.status === 'current' || state.status === 'staged'}
      disabled={state.status === 'missing'}
      onClick={onChoose}
      className={cn(
        'relative min-w-0 rounded-md border transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50',
        CHOICE_TONES[state.status],
        state.empty && 'border-dashed',
        state.empty &&
          state.status === 'available' &&
          'border-amber-500/50 text-amber-700 hover:text-amber-800 dark:text-amber-400/90',
        className
      )}
    >
      {children}
    </button>
  );
}

/** ★ for the font a gesture will have, ☆ for the saved one it is leaving. */
export function ChoiceStar({ status }: { status: ChoiceState['status'] }) {
  if (status !== 'current' && status !== 'staged' && status !== 'was') return null;
  return (
    <StarIcon
      aria-hidden
      className={cn('size-2.5 shrink-0', status === 'was' ? 'opacity-60' : 'fill-current')}
    />
  );
}

/** Marks strokes copied from another font and never adjusted. */
export function CopiedDot({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full bg-sky-500', className)} />
  );
}

/** `5 str` */
export function StrokeTag({ state }: { state: ChoiceState }) {
  if (!state.variant) return null;
  return <span className="shrink-0 tabular-nums opacity-80">{state.variant.stroke_count} str</span>;
}

export function EmptyBadge({ className }: { className?: string }) {
  return (
    <span
      title="Learners would get this gesture without strokes"
      className={cn(
        'inline-flex items-center gap-1 rounded-md bg-destructive/10 px-1.5 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap text-destructive',
        className
      )}
    >
      <TriangleAlertIcon className="size-2.5" aria-hidden />0 strokes (empty)
    </span>
  );
}
