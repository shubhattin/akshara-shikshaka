import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { atom, useAtom } from 'jotai';
import { SearchIcon } from 'lucide-react';
import { toast } from 'sonner';
import { REVIEW_VIEWS, type ReviewView } from '~/components/pages/agents/batches/review_groups';
import { Button } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { loadGestureFont, type FontFamily } from '~/state/font_list';
import { FontCompareTable } from './FontCompareTable';
import { BulkButton, BulkLabel, ResetButton } from './font_controls';
import { CopiedDot, FONT_TOAST_POSITION, FontMix, Segmented, STAGING_TOAST_ID } from './font_parts';
import {
  canGroup,
  defaultGrouping,
  filterFontItems,
  fontSections,
  isMultiFont,
  type FontFilter
} from './font_sections';
import {
  applyBulk,
  bulkMessage,
  fontChoiceLabel,
  fontColumns,
  fontMix,
  planBulk,
  stagedIds,
  stageFont,
  unstage,
  type BulkPlan,
  type FontChoice,
  type FontItem,
  type FontVariant
} from './font_staging';
import { FontTiles } from './FontTiles';
import type { FontStaging } from './use_font_staging';

type FontView = 'tiles' | 'compare';

const FONT_VIEWS = [
  { value: 'tiles', label: 'Tiles', hint: 'A tile per gesture, in series' },
  { value: 'compare', label: 'Compare', hint: 'Every font of each gesture side by side' }
] as const satisfies readonly { value: FontView; label: string; hint: string }[];

// kept while going through categories, unlike the filters
const view_atom = atom<FontView>('tiles');
const drawn_only_atom = atom(true);

/** What the workspace needs of a gesture of the list. */
export type ListedGesture = {
  id: number;
  uuid: string;
  text: string;
  text_key: string;
  order: number | null;
  variants: readonly FontVariant[];
};

type Props = {
  gestures: readonly ListedGesture[];
  scriptId: number;
  categoryId: number;
  categoryName: string;
  staging: FontStaging;
};

/** One category in `Manage fonts`: choose each gesture's font, one by one or many at once. */
export function FontWorkspace({ gestures, scriptId, categoryId, categoryName, staging }: Props) {
  const { staged, edit } = staging;
  const [view, setView] = useAtom(view_atom);
  const [drawnOnly, setDrawnOnly] = useAtom(drawn_only_atom);
  const [filter, setFilter] = useState<FontFilter>('all');
  const [search, setSearch] = useState('');
  /** Null until chosen: what suits the category */
  const [chosenGrouping, setGrouping] = useState<ReviewView | null>(null);

  const items = useMemo(
    () =>
      gestures.map(({ id, uuid, text, text_key, order, variants }): FontItem => ({
        id,
        uuid,
        text,
        text_key,
        script_id: scriptId,
        lesson_order: order,
        variants
      })),
    [gestures, scriptId]
  );
  const fonts = useMemo(() => fontColumns(scriptId, items), [scriptId, items]);
  const category = useMemo(
    () => ({ id: categoryId, name: categoryName }),
    [categoryId, categoryName]
  );

  const grouping = chosenGrouping ?? defaultGrouping(items);
  const visible = filterFontItems(items, { filter, search, staged });
  const stagedHere = stagedIds(items, staged);

  const onStage = useCallback(
    (item: FontItem, font: FontChoice) => edit((all) => stageFont(all, item, font, category)),
    [edit, category]
  );
  const onRevert = useCallback((ids: number[]) => edit((all) => unstage(all, ids)), [edit]);
  const onBulk = useCallback(
    (plan: BulkPlan) => {
      edit((all) => applyBulk(all, plan, category));
      toast.success(bulkMessage(plan), { id: STAGING_TOAST_ID, position: FONT_TOAST_POSITION });
    },
    [edit, category]
  );

  const View = view === 'tiles' ? FontTiles : FontCompareTable;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 rounded-xl border bg-card/50 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <FontMix
            mix={fontMix(items, staged, fonts)}
            fonts={fonts}
            className="min-w-48 flex-1 text-sm"
          />
          <Segmented label="View" options={FONT_VIEWS} value={view} onChange={setView} />
          {canGroup(items) ? (
            <Segmented
              label="Grouping"
              options={REVIEW_VIEWS}
              value={grouping}
              onChange={setGrouping}
            />
          ) : null}
          <Segmented
            label="Filter"
            options={[
              { value: 'all', label: 'All', count: items.length },
              {
                value: 'multi',
                label: 'Multi-font',
                count: items.filter(isMultiFont).length,
                hint: 'Gestures with more than one font'
              },
              { value: 'staged', label: 'Staged', count: stagedHere.length }
            ]}
            value={filter}
            onChange={setFilter}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-t pt-3">
          {view === 'tiles' ? (
            <div
              role="group"
              aria-label="Set the visible gestures to a font"
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="text-xs text-muted-foreground tabular-nums">
                Set visible ({visible.length}) →
              </span>
              {[...fonts, null].map((font) => {
                const plan = planBulk(visible, font, staged, drawnOnly);
                return (
                  <BulkButton
                    key={font ?? 'draft'}
                    plan={plan}
                    scope="the visible gestures"
                    onBulk={onBulk}
                  >
                    <BulkLabel plan={plan} fonts={fonts} />
                  </BulkButton>
                );
              })}
            </div>
          ) : (
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              Click a cell to choose its font ·
              <span className="flex items-center gap-1">
                <CopiedDot /> copied strokes, not verified
              </span>
            </p>
          )}
          <ResetButton
            ids={stagedIds(visible, staged)}
            scope="the visible gestures"
            onRevert={onRevert}
          />
          <div className="ml-auto flex items-center gap-3">
            <Label
              className="text-xs font-normal"
              title="Setting many at once skips fonts without strokes. A single one can still be chosen."
            >
              <Checkbox
                checked={drawnOnly}
                onCheckedChange={(checked) => setDrawnOnly(checked === true)}
              />
              Drawn only
            </Label>
            <div className="relative">
              <SearchIcon
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="Find…"
                aria-label="Find a gesture"
                className="h-7 w-32 pl-7 md:text-xs"
              />
            </div>
          </div>
        </div>
        <FontLoadNotice fonts={fonts} />
      </div>
      {visible.length > 0 ? (
        <View
          sections={fontSections(visible, grouping)}
          fonts={fonts}
          staged={staged}
          drawnOnly={drawnOnly}
          onStage={onStage}
          onBulk={onBulk}
          onRevert={onRevert}
        />
      ) : (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {items.length === 0 ? 'No gestures.' : 'No gestures match this filter.'}
        </div>
      )}
    </div>
  );
}

/** Loads the fonts the glyphs are drawn in; says so when one can't be, as they'd look wrong. */
function FontLoadNotice({ fonts }: { fonts: readonly FontFamily[] }) {
  const failed_q = useQuery({
    queryKey: ['gesture_fonts_failed', fonts],
    queryFn: async () => {
      const loads = await Promise.allSettled(fonts.map(loadGestureFont));
      return fonts.filter((_, i) => loads[i]?.status === 'rejected');
    },
    staleTime: Infinity
  });
  const failed = failed_q.data ?? [];
  if (failed.length === 0) return null;
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
      Could not load {failed.map((font) => fontChoiceLabel(font)).join(', ')}: its glyphs are shown
      in another font.
      <Button
        size="xs"
        variant="outline"
        disabled={failed_q.isFetching}
        onClick={() => void failed_q.refetch()}
      >
        Try again
      </Button>
    </p>
  );
}
