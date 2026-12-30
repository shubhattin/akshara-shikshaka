import { memo } from 'react';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { pickDisplayVariant } from '~/state/font_scripts';
import {
  BulkButton,
  BulkLabel,
  EditLink,
  FontDiff,
  groupLabel,
  OrderBadge,
  ResetButton,
  RevertButton,
  type FontViewProps
} from './font_controls';
import {
  ChoiceButton,
  ChoiceStar,
  CopiedDot,
  EmptyBadge,
  FontMix,
  GlyphBox,
  StrokeTag
} from './font_parts';
import type { FontGroup, FontSection } from './font_sections';
import {
  choiceState,
  effectiveVariant,
  fontChoiceLabel,
  fontMix,
  hasFont,
  isEmptyTarget,
  planBulk,
  stagedIds,
  type FontChoice,
  type FontItem,
  type StagedChange
} from './font_staging';

/** The series board: a tile per gesture with its fonts as pills. */
export function FontTiles({ sections, ...rest }: FontViewProps) {
  return (
    <div className="flex flex-col gap-6">
      {sections.map((section) => (
        <section key={section.key} className="flex flex-col gap-5">
          {section.title ? <SectionTitle section={section} /> : null}
          {section.groups.map((group) => (
            <TileGroup
              key={group.key}
              group={group}
              // a lone standalone group is the flat view: nothing to name
              named={group.kind !== 'standalone' || section.groups.length > 1}
              {...rest}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function SectionTitle({ section }: { section: FontSection }) {
  return (
    <h3
      className={cn(
        'flex items-center gap-2 text-base font-semibold',
        section.key === 'unordered' && 'text-muted-foreground'
      )}
    >
      {section.title}
      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
        {section.groups.reduce((sum, group) => sum + group.items.length, 0)}
      </span>
    </h3>
  );
}

function TileGroup({
  group,
  named,
  fonts,
  staged,
  drawnOnly,
  onStage,
  onBulk,
  onRevert
}: Omit<FontViewProps, 'sections'> & { group: FontGroup; named: boolean }) {
  return (
    <div className="flex flex-col gap-2.5">
      {named ? (
        <GroupHeader
          group={group}
          fonts={fonts}
          staged={staged}
          drawnOnly={drawnOnly}
          onBulk={onBulk}
          onRevert={onRevert}
        />
      ) : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(14.5rem,1fr))] gap-3">
        {group.items.map((item) => (
          <FontTile
            key={item.id}
            item={item}
            change={staged.get(item.id)}
            fonts={fonts}
            onStage={onStage}
            onRevert={onRevert}
          />
        ))}
      </ul>
    </div>
  );
}

function GroupHeader({
  group,
  fonts,
  staged,
  drawnOnly,
  onBulk,
  onRevert
}: Omit<FontViewProps, 'sections' | 'onStage'> & { group: FontGroup }) {
  const label = groupLabel(group);
  const changed = stagedIds(group.items, staged);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b pb-2">
      <h4 className="flex items-baseline gap-2">
        <span
          className={cn(
            'leading-none font-semibold',
            group.kind === 'standalone' ? 'text-sm' : 'text-xl'
          )}
        >
          {label}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{group.items.length}</span>
      </h4>
      <FontMix mix={fontMix(group.items, staged, fonts)} fonts={fonts} />
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {fonts
          .filter((font) => hasFont(group.items, font))
          .map((font) => {
            const plan = planBulk(group.items, font, staged, drawnOnly);
            return (
              <BulkButton key={font} plan={plan} scope={label} onBulk={onBulk}>
                <BulkLabel plan={plan} fonts={fonts} />
              </BulkButton>
            );
          })}
        <ResetButton ids={changed} scope={label} onRevert={onRevert} />
      </div>
    </div>
  );
}

const FontTile = memo(function FontTile({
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
  const effective = effectiveVariant(item, change);
  const shown = effective ?? pickDisplayVariant(item.variants, item.script_id);
  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-2.5 shadow-xs transition-colors',
        change && 'border-amber-500/60 ring-1 ring-amber-500/40'
      )}
    >
      <div className="flex min-w-0 gap-2.5">
        <GlyphBox
          text={item.text}
          font={shown?.font_family ?? null}
          draft={!effective}
          className="size-16 text-3xl"
        />
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-1">
          <div className="flex h-6 items-center">
            <OrderBadge order={item.lesson_order} />
            <span className="ml-auto flex items-center">
              {change ? <RevertButton item={item} onRevert={onRevert} /> : null}
              <EditLink item={item} font={shown?.font_family} />
            </span>
          </div>
          <div className="flex min-w-0 flex-col items-start gap-1 text-xs leading-tight font-medium">
            {change ? (
              <FontDiff from={change.fromFont} to={change.toFont} />
            ) : !effective ? (
              <span className="text-muted-foreground">Draft · hidden</span>
            ) : null}
            {change && isEmptyTarget(change) ? <EmptyBadge /> : null}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1" role="group" aria-label={`Fonts of ${item.text}`}>
        {[...fonts, null].map((font) => {
          const state = choiceState(item, change, font);
          return (
            <ChoiceButton
              key={font ?? 'draft'}
              text={item.text}
              font={font}
              state={state}
              onChoose={() => onStage(item, font)}
              className="flex h-6 items-center gap-0.5 px-1.5 text-[11px] leading-none last:odd:w-fit last:odd:px-2.5"
            >
              {state.copied ? <CopiedDot className="absolute -top-0.5 -right-0.5" /> : null}
              <ChoiceStar status={state.status} />
              <span className="mr-auto truncate">{fontChoiceLabel(font)}</span>
              <StrokeTag state={state} />
            </ChoiceButton>
          );
        })}
      </div>
    </li>
  );
});
