import { memo, useState } from 'react';
import { ChevronRightIcon, TriangleAlertIcon } from 'lucide-react';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import {
  BulkButton,
  EditLink,
  groupLabel,
  OrderBadge,
  ResetButton,
  RevertButton,
  type FontViewProps
} from './font_controls';
import { ChoiceButton, ChoiceStar, CopiedDot, FontDot, GlyphBox, StrokeTag } from './font_parts';
import type { FontGroup } from './font_sections';
import {
  choiceState,
  drawnInFont,
  effectiveVariant,
  fontChoiceLabel,
  planBulk,
  stagedIds,
  type ChoiceState,
  type FontChoice,
  type FontItem,
  type StagedChange
} from './font_staging';

/**
 * Sticky cells need `border-separate`, where rows can't have borders: each cell draws its own.
 * The table scrolls in its own box, so the header stays in sight.
 */
const CELL = 'border-b border-border/70 p-1.5';
const FIRST_CELL = cn(CELL, 'sticky left-0 z-10 min-w-24 border-r bg-card text-left sm:min-w-36');

/** The comparison table: every gesture in all its fonts side by side. */
export function FontCompareTable({
  sections,
  fonts,
  staged,
  drawnOnly,
  onStage,
  onBulk,
  onRevert
}: FontViewProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const items = sections.flatMap((section) => section.groups.flatMap((group) => group.items));
  const choices: FontChoice[] = [...fonts, null];
  const toggle = (key: string) => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    setClosed(next);
  };

  return (
    <div className="max-h-[calc(100dvh-11rem)] min-h-64 overflow-auto overscroll-contain rounded-xl border bg-card shadow-xs">
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead className="sticky top-0 z-20">
          <tr>
            <th
              scope="col"
              className={cn(FIRST_CELL, 'px-2 align-bottom text-xs font-medium sm:px-3')}
            >
              Glyph
            </th>
            {choices.map((font) => (
              <th
                key={font ?? 'draft'}
                scope="col"
                className={cn(CELL, 'min-w-24 bg-card align-bottom font-normal sm:min-w-28')}
              >
                <span className="flex flex-col items-center gap-1">
                  <span className="flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap">
                    <FontDot font={font} fonts={fonts} />
                    {fontChoiceLabel(font)}
                  </span>
                  <span className="text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
                    {font ? `${drawnInFont(items, font)}/${items.length} drawn` : 'hidden'}
                  </span>
                  <BulkButton
                    plan={planBulk(items, font, staged, drawnOnly)}
                    scope="the visible gestures"
                    onBulk={onBulk}
                  >
                    {font ? 'Set visible' : 'Draft all'}
                  </BulkButton>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        {sections.map((section) =>
          section.groups.map((group, i) => {
            const banded = group.kind !== 'standalone' || section.groups.length > 1;
            const open = !banded || !closed.has(group.key);
            return (
              <tbody key={group.key}>
                {section.title && i === 0 ? (
                  <tr>
                    <th
                      scope="colgroup"
                      colSpan={choices.length + 1}
                      className={cn(CELL, 'bg-card px-3 pt-4 text-left text-sm font-semibold')}
                    >
                      {section.title}
                    </th>
                  </tr>
                ) : null}
                {banded ? (
                  <tr>
                    <GroupBandHead
                      group={group}
                      open={open}
                      ids={stagedIds(group.items, staged)}
                      onToggle={() => toggle(group.key)}
                      onRevert={onRevert}
                    />
                    {choices.map((font) => {
                      const plan = planBulk(group.items, font, staged, drawnOnly);
                      return (
                        <td key={font ?? 'draft'} className={cn(CELL, 'bg-muted text-center')}>
                          <BulkButton
                            plan={plan}
                            scope={groupLabel(group)}
                            onBulk={onBulk}
                            variant="ghost"
                          >
                            {plan.items.length > 0 ? `Set ${plan.items.length}` : '—'}
                          </BulkButton>
                        </td>
                      );
                    })}
                  </tr>
                ) : null}
                {open
                  ? group.items.map((item) => (
                      <CompareRow
                        key={item.id}
                        item={item}
                        change={staged.get(item.id)}
                        fonts={fonts}
                        onStage={onStage}
                        onRevert={onRevert}
                      />
                    ))
                  : null}
              </tbody>
            );
          })
        )}
      </table>
    </div>
  );
}

function GroupBandHead({
  group,
  open,
  ids,
  onToggle,
  onRevert
}: {
  group: FontGroup;
  open: boolean;
  /** Gestures of the group with a staged change */
  ids: number[];
  onToggle: () => void;
  onRevert: (gestureIds: number[]) => void;
}) {
  const label = groupLabel(group);
  return (
    <th scope="rowgroup" className={cn(FIRST_CELL, 'bg-muted')}>
      <span className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex items-center gap-1.5 rounded-md px-1 py-0.5 whitespace-nowrap outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
          />
          <span
            className={cn('font-semibold', group.kind === 'standalone' ? 'text-xs' : 'text-base')}
          >
            {label}
          </span>
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            ({group.items.length})
          </span>
        </button>
        <ResetButton ids={ids} scope={label} onRevert={onRevert} />
      </span>
    </th>
  );
}

const CompareRow = memo(function CompareRow({
  item,
  change,
  fonts,
  onStage,
  onRevert
}: {
  item: FontItem;
  change: StagedChange | undefined;
  fonts: readonly FontFamily[];
  onStage: (item: FontItem, font: FontChoice) => void;
  onRevert: (gestureIds: number[]) => void;
}) {
  return (
    <tr>
      <th
        scope="row"
        className={cn(FIRST_CELL, change && 'shadow-[inset_3px_0_0_0_var(--color-amber-500)]')}
      >
        <span className="flex items-center gap-1 pl-1 sm:gap-1.5 sm:pl-1.5">
          <OrderBadge order={item.lesson_order} />
          <span className="min-w-6 text-base leading-tight font-semibold whitespace-nowrap sm:min-w-8 sm:text-lg">
            {item.text}
          </span>
          <span className="ml-auto flex items-center">
            {change ? <RevertButton item={item} onRevert={onRevert} /> : null}
            <EditLink item={item} font={effectiveVariant(item, change)?.font_family} />
          </span>
        </span>
      </th>
      {[...fonts, null].map((font) => {
        const state = choiceState(item, change, font);
        return (
          <td key={font ?? 'draft'} className={CELL}>
            <ChoiceButton
              text={item.text}
              font={font}
              state={state}
              onChoose={() => onStage(item, font)}
              className="mx-auto flex h-20 w-full max-w-36 flex-col items-center justify-center gap-1 rounded-lg p-1 text-[11px] leading-none"
            >
              <CompareCell text={item.text} font={font} state={state} />
            </ChoiceButton>
          </td>
        );
      })}
    </tr>
  );
});

function CompareCell({
  text,
  font,
  state
}: {
  text: string;
  font: FontChoice;
  state: ChoiceState;
}) {
  if (state.variant === undefined) return <span aria-hidden>—</span>;
  const statusLabel = STATUS_TEXT[state.status];
  return (
    <>
      {font ? (
        <GlyphBox text={text} font={font} className="size-12 text-2xl" />
      ) : (
        <span className="font-medium">Draft</span>
      )}
      <span className="flex items-center gap-1 whitespace-nowrap">
        {state.copied ? <CopiedDot /> : null}
        <StrokeTag state={state} />
        {state.empty ? <TriangleAlertIcon className="size-3 shrink-0" aria-hidden /> : null}
        {statusLabel ? (
          <span className="inline-flex items-center gap-0.5">
            <ChoiceStar status={state.status} />
            {statusLabel}
          </span>
        ) : null}
      </span>
    </>
  );
}

const STATUS_TEXT = {
  current: 'current',
  staged: 'staged',
  was: 'was current',
  available: null,
  missing: null
} satisfies Record<ChoiceState['status'], string | null>;
