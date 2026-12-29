import { useDeferredValue, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { SearchIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import {
  BATCH_PARALLELISM,
  BATCH_REFERENCE_META,
  BATCH_REFERENCES,
  DEFAULT_BATCH_PROMPT,
  MAX_BATCH_GESTURES,
  type BatchReference
} from '~/agents/batch';
import { matchesCategory, type CategoryFilter } from '~/agents/gesture_review';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import { Button } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import {
  fontAllowedForScript,
  fontForScript,
  fontLabel,
  parseFontFamily
} from '~/state/font_scripts';
import { get_script_from_id, script_list_obj } from '~/state/lang_list';
import type { inferRouterOutputs } from '@trpc/server';
import { ModelPicker } from '../chat/ModelPicker';
import { FilterSelect, type FilterOption } from '../gesture_hub/FilterSelect';
import { FontPill } from '../gesture_hub/FontPill';
import { batchFontChoice, batchFontHint, strokesInFont } from './batch_fonts';
import { buildPickerLayout } from './batch_picker_groups';

type PickerGesture =
  inferRouterOutputs<AppRouter>['agents']['batch_picker_gestures']['gestures'][number];

type StrokeFilter = 'empty' | 'saved' | 'all';

const DEFAULT_SCRIPT = script_list_obj.Devanagari;
const INITIAL_VISIBLE_LIMIT = 180;

const scriptName = (id: number) => get_script_from_id(id) ?? String(id);

/**
 * The one font the batch draws, kept to those every selected gesture's script can use. With
 * nothing selected yet it follows the script filter.
 */
function useBatchFont(all: PickerGesture[], selectedIds: number[], script: number | 'all') {
  const [picked, setPicked] = useState<FontFamily | null>(null);
  const scriptIds = useMemo(() => {
    const selected = new Set(selectedIds);
    const ofSelection = all.filter((g) => selected.has(g.id));
    if (ofSelection.length > 0) return [...new Set(ofSelection.map((g) => g.script_id))];
    return script === 'all' ? [...new Set(all.map((g) => g.script_id))] : [script];
  }, [all, selectedIds, script]);
  const { fonts, font } = useMemo(() => batchFontChoice(scriptIds, picked), [scriptIds, picked]);
  const defaultFont = scriptIds.length === 1 ? fontForScript(scriptIds[0]!) : null;
  return {
    font,
    setFont: setPicked,
    options: fonts.map((value): FilterOption => ({
      value,
      label: `${fontLabel(value)}${value === defaultFont ? ' (default)' : ''}`
    })),
    hint: batchFontHint({ scriptIds, fonts, font, browsing: script, scriptName })
  };
}

/** One gesture of the picker: its strokes in the batch's font, or that the font is new to it. */
function PickerTile({
  gesture,
  font,
  checked,
  onToggle
}: {
  gesture: PickerGesture;
  font: FontFamily | null;
  checked: boolean;
  onToggle: () => void;
}) {
  const { strokes, exists } = strokesInFont(gesture, font);
  const usable = font !== null && fontAllowedForScript(font, gesture.script_id);
  const label = `${gesture.text} (${scriptName(gesture.script_id)} #${gesture.id})`;
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={onToggle}
      title={
        usable && !exists
          ? `${label} — accepting a proposal adds its ${fontLabel(font)} variant`
          : label
      }
      className={cn(
        'relative flex cursor-pointer flex-col items-center justify-center rounded-lg border px-1 py-1.5 transition-colors',
        checked
          ? 'border-primary bg-primary/12 text-foreground ring-1 ring-primary/50'
          : 'border-border/60 bg-card text-foreground hover:bg-muted/60'
      )}
    >
      {font && gesture.pending_proposal_fonts.includes(font) ? (
        <span
          title="Already has a pending batch proposal in this font"
          className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500"
        />
      ) : null}
      <span className="text-lg leading-tight font-medium">{gesture.text}</span>
      <span
        className={cn(
          'text-[10px] tabular-nums',
          usable && !exists ? 'text-primary/80' : 'text-muted-foreground'
        )}
      >
        {strokes > 0 ? `${strokes} str` : exists ? 'empty' : usable ? 'new' : '–'}
      </span>
    </button>
  );
}

/** How many gestures are picked, and picking or dropping them all. */
function SelectionBar({
  selected,
  drawn,
  visible,
  onSelectVisible,
  onClear
}: {
  selected: number;
  /** Of those, the ones that have strokes in the batch's font already */
  drawn: number;
  visible: number;
  onSelectVisible: () => void;
  onClear: () => void;
}) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>
        <strong className="text-foreground tabular-nums">{selected}</strong> selected
        {selected > MAX_BATCH_GESTURES ? ` (max ${MAX_BATCH_GESTURES})` : ''}
        {drawn > 0 ? ` · ${drawn} already drawn` : ''}
      </span>
      <span className="flex-1" />
      <Button size="xs" variant="outline" disabled={visible === 0} onClick={onSelectVisible}>
        Select visible ({visible})
      </Button>
      {selected > 0 ? (
        <Button size="xs" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      ) : null}
    </div>
  );
}

/** The font every run draws, with why the choice is narrowed when it is. */
function FontField({
  font,
  options,
  hint,
  onChange
}: {
  font: FontFamily | null;
  options: FilterOption[];
  hint: string | null;
  onChange: (font: FontFamily | null) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>Font</Label>
      <FilterSelect
        label="Font"
        value={font ?? ''}
        options={options}
        onChange={(value) => onChange(parseFontFamily(value) ?? null)}
        className="w-full"
      />
      {hint ? (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Self-contained `+ New Batch` dialog with built-in gesture picker (Script, Category, Empty/Saved,
 * Search) and run settings. A batch draws one font: the picker counts strokes in it.
 */
export function StartBatchDialog({
  open,
  onOpenChange,
  initialGestureIds
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialGestureIds?: number[];
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [script, setScript] = useState<number | 'all'>(DEFAULT_SCRIPT);
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [strokeFilter, setStrokeFilter] = useState<StrokeFilter>('empty');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>(() => initialGestureIds ?? []);
  const [showAllVisible, setShowAllVisible] = useState(false);

  const [title, setTitle] = useState('');
  const [model, setModel] = useState<AgentModelId>(AGENT_KIND_META.gesture_creator.defaultModel);
  const [prompt, setPrompt] = useState(DEFAULT_BATCH_PROMPT);
  const [reference, setReference] = useState<BatchReference>('none');
  const [parallelism, setParallelism] = useState<number>(BATCH_PARALLELISM.default);

  const picker_q = useQuery(
    trpc.agents.batch_picker_gestures.queryOptions(undefined, { enabled: open })
  );

  const all = useMemo(() => picker_q.data?.gestures ?? [], [picker_q.data]);

  const { font, setFont, options: fontOptions, hint } = useBatchFont(all, selectedIds, script);

  const inScript = useMemo(
    () => (script === 'all' ? all : all.filter((g) => g.script_id === script)),
    [all, script]
  );

  const inCategory = useMemo(
    () => inScript.filter((g) => matchesCategory(g.category_id, category)),
    [inScript, category]
  );

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return inCategory.filter((g) => {
      const drawn = strokesInFont(g, font).strokes > 0;
      if (strokeFilter === 'empty' && drawn) return false;
      if (strokeFilter === 'saved' && !drawn) return false;
      if (!needle) return true;
      return `${g.text} ${g.text_key} #${g.id} ${scriptName(g.script_id)}`
        .toLowerCase()
        .includes(needle);
    });
  }, [inCategory, search, strokeFilter, font]);

  const pickerLayout = useMemo(
    () =>
      buildPickerLayout(
        visible,
        picker_q.data?.categories ?? [],
        showAllVisible ? undefined : INITIAL_VISIBLE_LIMIT
      ),
    [visible, picker_q.data?.categories, showAllVisible]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedDrawn = useMemo(
    () => all.filter((g) => selectedSet.has(g.id) && strokesInFont(g, font).strokes > 0).length,
    [all, selectedSet, font]
  );
  // deferred together: the font follows the selection
  const coverageInput = useDeferredValue(
    useMemo(
      () => ({
        gesture_ids: selectedIds.slice(0, MAX_BATCH_GESTURES),
        font_family: font ?? undefined
      }),
      [selectedIds, font]
    )
  );

  const base_q = useQuery(
    trpc.agents.batch_base_coverage.queryOptions(coverageInput, {
      enabled: open && coverageInput.gesture_ids.length > 0 && !!coverageInput.font_family
    })
  );

  const create_mut = useMutation(
    trpc.agents.create_batch.mutationOptions({
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.agents.sidebar_gestures.queryKey() });
        toast.success(`Batch started with ${result.items} gestures`);
        onOpenChange(false);
        void navigate({
          to: '/admin/agents/batches/$batchId',
          params: { batchId: String(result.batch_id) }
        });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const scriptOptions: FilterOption[] = [
    { value: 'all', label: 'All scripts', count: all.length },
    ...[...new Set(all.map((g) => g.script_id))]
      .sort((a, b) => a - b)
      .map((id) => ({
        value: String(id),
        label: scriptName(id),
        count: all.filter((g) => g.script_id === id).length
      }))
  ];

  const categoryOptions: FilterOption[] = [
    { value: 'all', label: 'All categories', count: inScript.length },
    ...(picker_q.data?.categories ?? []).map((c) => ({
      value: String(c.id),
      label: c.name,
      count: inScript.filter((g) => g.category_id === c.id).length
    })),
    {
      value: 'none',
      label: 'Uncategorized',
      count: inScript.filter((g) => g.category_id === null).length
    }
  ];

  const emptyCount = inCategory.filter((g) => strokesInFont(g, font).strokes === 0).length;
  const savedCount = inCategory.length - emptyCount;

  const toggleOne = (id: number) =>
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    );

  const setMany = (ids: number[], on: boolean) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });

  const selectVisible = () =>
    setMany(
      visible.map((g) => g.id),
      true
    );

  const submit = () => {
    const clampedParallelism = Math.min(
      BATCH_PARALLELISM.max,
      Math.max(BATCH_PARALLELISM.min, Math.floor(parallelism) || BATCH_PARALLELISM.default)
    );
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error('Enter a title for the batch.');
      return;
    }
    if (selectedIds.length === 0) {
      toast.error('Select at least one gesture.');
      return;
    }
    if (selectedIds.length > MAX_BATCH_GESTURES) {
      toast.error(`A batch takes at most ${MAX_BATCH_GESTURES} gestures; select fewer.`);
      return;
    }
    if (!font) {
      toast.error('The selected gestures share no font; select fewer scripts.');
      return;
    }
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      toast.error('The prompt cannot be empty.');
      return;
    }
    const orderIndex = new Map(all.map((g, i) => [g.id, i]));
    const orderedGestureIds = [...selectedIds].sort(
      (a, b) =>
        (orderIndex.get(a) ?? Number.POSITIVE_INFINITY) -
        (orderIndex.get(b) ?? Number.POSITIVE_INFINITY)
    );
    create_mut.mutate({
      gesture_ids: orderedGestureIds,
      font_family: font,
      model,
      prompt: trimmedPrompt,
      reference,
      parallelism: clampedParallelism,
      title: trimmedTitle
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-3 overflow-hidden sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>New batch run</DialogTitle>
          <DialogDescription>
            Pick gestures to trace in parallel. Every proposal lands on the Series Review Board for
            1-click or bulk acceptance — nothing is saved until you accept it.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto md:grid-cols-[1.25fr_1fr] md:overflow-hidden">
          {/* Left: Gesture picker */}
          <div className="flex min-h-0 flex-col gap-2 rounded-xl border border-border/70 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <FilterSelect
                label="Script"
                value={String(script)}
                options={scriptOptions}
                onChange={(value) => setScript(value === 'all' ? 'all' : Number(value))}
                className="min-w-32 flex-1"
              />
              <FilterSelect
                label="Category"
                value={String(category)}
                options={categoryOptions}
                onChange={(value) =>
                  setCategory(value === 'all' || value === 'none' ? value : Number(value))
                }
                className="min-w-36 flex-1"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'empty', label: 'Empty', count: emptyCount },
                  { id: 'saved', label: 'Saved', count: savedCount },
                  { id: 'all', label: 'All', count: inCategory.length }
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setStrokeFilter(option.id)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                    strokeFilter === option.id
                      ? 'border-primary/60 bg-primary/10 font-medium text-foreground'
                      : 'border-border/70 text-muted-foreground hover:bg-muted/60'
                  )}
                >
                  {option.label}
                  <span className="ml-1 tabular-nums opacity-70">{option.count}</span>
                </button>
              ))}
              {font ? (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  in
                  <FontPill font={font} />
                </span>
              ) : null}
              <div className="relative ml-auto min-w-28 flex-1 sm:max-w-44">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.currentTarget.value)}
                  placeholder="Filter…"
                  className="h-7 pl-7 text-xs"
                />
              </div>
            </div>

            <SelectionBar
              selected={selectedIds.length}
              drawn={selectedDrawn}
              visible={visible.length}
              onSelectVisible={selectVisible}
              onClear={() => setSelectedIds([])}
            />

            <div className="min-h-48 flex-1 overflow-y-auto rounded-lg border border-border/60 bg-muted/20 p-2">
              {picker_q.isPending ? (
                <div className="grid grid-cols-5 gap-1.5">
                  {Array.from({ length: 20 }, (_, i) => (
                    <Skeleton key={i} className="h-12 w-full" />
                  ))}
                </div>
              ) : visible.length === 0 ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  No gestures match these filters.
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {pickerLayout.sections.map((section) => {
                    const showSectionHeading = pickerLayout.sections.length > 1;
                    const renderTile = (g: PickerGesture) => (
                      <PickerTile
                        key={g.id}
                        gesture={g}
                        font={font}
                        checked={selectedSet.has(g.id)}
                        onToggle={() => toggleOne(g.id)}
                      />
                    );

                    if (section.kind === 'grid') {
                      return (
                        <div key={section.key} className="flex flex-col gap-1.5">
                          {showSectionHeading ? (
                            <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                              {section.title}
                            </p>
                          ) : null}
                          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                            {section.items.map(renderTile)}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={section.key} className="flex flex-col gap-2">
                        {showSectionHeading ? (
                          <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                            {section.title}
                          </p>
                        ) : null}
                        {section.groups.map((group) => {
                          const groupIds = group.items.map((item) => item.id);
                          const selectedCount = groupIds.filter((id) => selectedSet.has(id)).length;
                          const allGroupSelected =
                            groupIds.length > 0 && selectedCount === groupIds.length;
                          return (
                            <div
                              key={group.key}
                              className="flex flex-col gap-1.5 rounded-lg border border-border/50 bg-background/60 p-2"
                            >
                              <label className="flex cursor-pointer items-center gap-2 select-none">
                                <Checkbox
                                  checked={allGroupSelected}
                                  onCheckedChange={(next) => setMany(groupIds, next === true)}
                                  aria-label={`Select all expansions of ${group.base}`}
                                />
                                <span className="text-base leading-none font-semibold text-foreground">
                                  {group.base}
                                </span>
                                {script === 'all' ? (
                                  <span className="text-[11px] text-muted-foreground">
                                    · {scriptName(group.script_id)}
                                  </span>
                                ) : null}
                                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                                  {selectedCount > 0
                                    ? `${selectedCount}/${group.items.length}`
                                    : group.items.length}
                                </span>
                              </label>
                              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                                {group.items.map(renderTile)}
                              </div>
                            </div>
                          );
                        })}
                        {section.standalone.length > 0 ? (
                          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                            {section.standalone.map(renderTile)}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  {pickerLayout.truncated ? (
                    <div className="flex justify-center">
                      <Button size="xs" variant="ghost" onClick={() => setShowAllVisible(true)}>
                        Show all {pickerLayout.totalCount} gestures
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {base_q.data && base_q.data.needs_base > 0 ? (
              <BaseCoverageNote {...base_q.data} />
            ) : null}
          </div>

          {/* Right: Run settings */}
          <div className="flex flex-col gap-3 overflow-y-auto pr-0.5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="batch-title">
                Title <span className="text-destructive">*</span>
              </Label>
              <Input
                id="batch-title"
                value={title}
                onChange={(event) => setTitle(event.currentTarget.value)}
                maxLength={120}
                required
                placeholder="e.g. Devanagari Guṇitākṣara क–च"
              />
            </div>

            <FontField font={font} options={fontOptions} hint={hint} onChange={setFont} />

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-col gap-1.5">
                <Label id="batch-model-label">Model</Label>
                <span aria-labelledby="batch-model-label">
                  <ModelPicker value={model} onChange={setModel} />
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="batch-parallelism">Parallelism</Label>
                <Input
                  id="batch-parallelism"
                  type="number"
                  min={BATCH_PARALLELISM.min}
                  max={BATCH_PARALLELISM.max}
                  value={parallelism}
                  onChange={(event) => setParallelism(Number(event.currentTarget.value))}
                  className="w-24"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="batch-prompt">Prompt</Label>
              <Textarea
                id="batch-prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.currentTarget.value)}
                maxLength={2000}
                rows={3}
                className="text-sm"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>Reference</Label>
              <RadioGroup
                value={reference}
                onValueChange={(next) => {
                  const parsed = BATCH_REFERENCES.find((id) => id === next);
                  if (parsed) setReference(parsed);
                }}
              >
                {BATCH_REFERENCES.map((id) => (
                  <label key={id} className="flex cursor-pointer items-start gap-2 text-sm">
                    <RadioGroupItem value={id} aria-label={BATCH_REFERENCE_META[id].label} />
                    <span>
                      <span className="font-medium">{BATCH_REFERENCE_META[id].label}</span>
                      <span className="block text-xs text-muted-foreground">
                        {BATCH_REFERENCE_META[id].hint}
                      </span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            disabled={
              create_mut.isPending ||
              !font ||
              title.trim() === '' ||
              selectedIds.length === 0 ||
              selectedIds.length > MAX_BATCH_GESTURES
            }
          >
            {create_mut.isPending ? <Spinner /> : null}
            Start batch{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Akṣaras built on a base (का on क) reuse the base's strokes when it has some; the rest are
 * traced from the glyph alone.
 */
function BaseCoverageNote({
  with_base,
  needs_base,
  missing
}: {
  with_base: number;
  needs_base: number;
  missing: string[];
}) {
  const all = with_base === needs_base;
  return (
    <p
      className={
        all
          ? 'rounded-md bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
          : 'rounded-md bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
      }
    >
      {with_base} of {needs_base} akṣaras with a sign (का on क) will build on their base’s strokes.
      {all ? null : (
        <>
          {' '}
          Missing bases:{' '}
          <span className="font-medium">
            {missing.slice(0, 12).join(' ')}
            {missing.length > 12 ? ` +${missing.length - 12}` : ''}
          </span>
        </>
      )}
    </p>
  );
}
