import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRightIcon, ArrowUpRight, Undo2Icon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { FontDot } from './font_parts';
import type { FontGroup, FontSection } from './font_sections';
import {
  bulkMessage,
  fontChoiceLabel,
  type BulkPlan,
  type FontChoice,
  type FontItem,
  type StagedFonts
} from './font_staging';

/** The buttons the tiles and the comparison table have in common. */

/** What the tiles and the comparison table are given; the callbacks are stable. */
export type FontViewProps = {
  sections: FontSection[];
  fonts: readonly FontFamily[];
  staged: StagedFonts;
  drawnOnly: boolean;
  onStage: (item: FontItem, font: FontChoice) => void;
  onBulk: (plan: BulkPlan) => void;
  onRevert: (gestureIds: number[]) => void;
};

/** A group's name: its base, its sign on a dotted circle, or what is left over. */
export const groupLabel = (group: FontGroup) =>
  group.kind === 'standalone' ? 'Standalone' : group.label;

/** Sets many gestures to one font; off when none would change, its title says why. */
export function BulkButton({
  plan,
  scope,
  onBulk,
  variant = 'outline',
  children
}: {
  plan: BulkPlan;
  /** What it changes, for the title and screen readers: `क`, `the visible gestures` */
  scope: string;
  onBulk: (plan: BulkPlan) => void;
  variant?: 'outline' | 'ghost';
  children: ReactNode;
}) {
  const count = plan.items.length;
  const name = plan.font ? fontLabel(plan.font) : 'Draft';
  const title = count > 0 ? `Set ${count} of ${scope} to ${name}` : bulkMessage(plan);
  return (
    // the title sits on a wrapper: a disabled button takes no pointer events
    <span title={title}>
      <Button
        size="xs"
        variant={variant}
        disabled={count === 0}
        aria-label={title}
        onClick={() => onBulk(plan)}
        className="tabular-nums"
      >
        {children}
      </Button>
    </span>
  );
}

/** What a font's bulk button says: its color, name and how many gestures it changes. */
export function BulkLabel({ plan, fonts }: { plan: BulkPlan; fonts: readonly FontFamily[] }) {
  return (
    <>
      <FontDot font={plan.font} fonts={fonts} />
      <span className="font-normal">{fontChoiceLabel(plan.font)}</span>
      <span className="font-normal text-muted-foreground">{plan.items.length}</span>
    </>
  );
}

/** `↺ 3`: takes the staged changes of a group back. Nothing while it has none. */
export function ResetButton({
  ids,
  scope,
  onRevert
}: {
  ids: number[];
  scope: string;
  onRevert: (gestureIds: number[]) => void;
}) {
  if (ids.length === 0) return null;
  const title = `Take back ${ids.length} staged change${ids.length === 1 ? '' : 's'} of ${scope}`;
  return (
    <Button
      size="xs"
      variant="ghost"
      title={title}
      aria-label={title}
      onClick={() => onRevert(ids)}
      className="text-amber-700 dark:text-amber-400"
    >
      <Undo2Icon />
      <span className="tabular-nums">{ids.length}</span>
    </Button>
  );
}

export function OrderBadge({ order }: { order: number | null }) {
  if (order === null) return null;
  return (
    <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md bg-muted px-1 text-[11px] font-semibold text-muted-foreground tabular-nums">
      {order}
    </span>
  );
}

/** Opens the editor in a new tab, so nothing staged is lost. */
export function EditLink({ item, font }: { item: FontItem; font: FontFamily | undefined }) {
  return (
    <Link
      to="/gestures/edit/$id"
      params={{ id: String(item.id) }}
      search={font ? { font } : {}}
      target="_blank"
      rel="noopener noreferrer"
      title="Open in the editor (new tab)"
      aria-label={`Open ${item.text} in the editor, in a new tab`}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <ArrowUpRight className="size-3.5" />
    </Link>
  );
}

export function RevertButton({
  item,
  onRevert
}: {
  item: FontItem;
  onRevert: (gestureIds: number[]) => void;
}) {
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      title="Take back this change"
      aria-label={`Take back the change of ${item.text}`}
      onClick={() => onRevert([item.id])}
      className="text-amber-700 dark:text-amber-400"
    >
      <Undo2Icon />
    </Button>
  );
}

/** `Noto Sans → Adobe`, the old font muted. */
export function FontDiff({ from, to }: { from: FontChoice; to: FontChoice }) {
  return (
    <span className="flex max-w-full flex-wrap items-center gap-x-1">
      <span className="text-muted-foreground">{fontChoiceLabel(from)}</span>
      <span className="flex items-center gap-1 text-amber-800 dark:text-amber-300">
        <ArrowRightIcon className="size-3 shrink-0" aria-label="to" />
        {fontChoiceLabel(to)}
      </span>
    </span>
  );
}
