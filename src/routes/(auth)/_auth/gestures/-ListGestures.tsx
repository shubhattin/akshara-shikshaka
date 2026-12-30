'use client';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { useCategorySearchParam } from '~/hooks/useCategorySearchParam';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Button } from '~/components/ui/button';
import { FONT_SCRIPTS, LANGUAGES_ADDED, type FontFamily } from '~/state/font_list';
import {
  fontAllowedForScript,
  fontLabel,
  fontsForScript,
  parseFontFamily
} from '~/state/font_scripts';
import {
  lang_list_obj,
  script_list_obj,
  type lang_list_type,
  get_script_from_id,
  type script_list_type
} from '~/state/lang_list';
import Cookie from 'js-cookie';
import { useQuery } from '@tanstack/react-query';
import { LESSON_LANG_ID_COOKIE_KEY, SCRIPT_ID_COOKIE_KEY } from '~/state/cookie';
import type { lesson_categories } from '~/db/schema';
import type { InferSelectModel } from 'drizzle-orm';
import { useHydrateAtoms } from 'jotai/react/utils';
import { atom, useAtom } from 'jotai';
import {
  ArrowLeftRightIcon,
  ChevronsUpDown,
  DownloadIcon,
  SplineIcon,
  TypeIcon,
  type LucideIcon
} from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TiEdit } from 'react-icons/ti';
import { atomWithStorage } from 'jotai/utils';
import { cn } from '~/lib/utils';
import { buttonVariants } from '~/components/ui/button';
import { deferredComponent } from '~/lib/deferred_component';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import {
  DiscardStagedDialog,
  type PendingSwitch
} from '~/components/pages/gesture_fonts/DiscardStagedDialog';
import { FONT_TOAST_POSITION, STAGING_TOAST_ID } from '~/components/pages/gesture_fonts/font_parts';
import { droppedBySync, type FontItem } from '~/components/pages/gesture_fonts/font_staging';
import { useFontStaging } from '~/components/pages/gesture_fonts/use_font_staging';
import { useUnsavedChangesGuard } from '~/hooks/useUnsavedChangesGuard';
import {
  GestureCard,
  GestureCardSkeleton,
  type CardLayers,
  type GestureCardItem
} from './-GestureCard';

const GestureSheetDialog = deferredComponent(
  async () =>
    (await import('~/components/pages/gesture_sheet/GestureSheetDialog')).GestureSheetDialog
);

const FontWorkspace = deferredComponent(
  async () => (await import('~/components/pages/gesture_fonts/FontWorkspace')).FontWorkspace
);
const FontStagingDock = deferredComponent(
  async () => (await import('~/components/pages/gesture_fonts/FontStagingDock')).FontStagingDock
);

type CategoryModel = Pick<InferSelectModel<typeof lesson_categories>, 'id' | 'name' | 'order'>;

type Props = {
  /** `?category=` of the page */
  search_category?: number;
  set_search_category: (category_id: number) => void;
  init_script_id: number;
  /** Gestures are grouped by the lesson categories of this language */
  init_lang_id: number;
  init_gesture_categories: CategoryModel[];
};

const script_id_atom = atom<number>(0);
const lang_id_atom = atom<number>(0);
/** The font variant the cards show, kept while editing gestures; null = each one's current font */
const font_filter_atom = atom<FontFamily | null>(null);
/** The list shows every font of its gestures, to change which one is current */
const manage_fonts_atom = atom(false);

export default function ListGesturesWrapper(props: Props) {
  useHydrateAtoms([
    [script_id_atom, props.init_script_id],
    [lang_id_atom, props.init_lang_id]
  ]);
  return <ListGestures {...props} />;
}
const selected_category_id_atom = atomWithStorage<number | null>(
  'selected_gesture_lesson_category_id',
  null
);

// oxlint-disable-next-line complexity -- ListGestures orchestrates category selection and dialogs; extract to smaller hooks deferred
function ListGestures({
  init_lang_id,
  init_gesture_categories,
  search_category,
  set_search_category
}: Props) {
  const trpc = useTRPC();
  const [scriptId, setScriptId] = useAtom(script_id_atom);
  const [langId, setLangId] = useAtom(lang_id_atom);
  const [fontFilter, setFontFilter] = useAtom(font_filter_atom);
  const selectedFont =
    fontFilter && fontAllowedForScript(fontFilter, scriptId) ? fontFilter : undefined;
  const [open, setOpen] = useState(false);
  const [selectedCategoryID, setSelectedCategoryID] = useAtom(selected_category_id_atom);
  useCategorySearchParam({
    selected: selectedCategoryID,
    setSelected: setSelectedCategoryID,
    searchCategory: search_category,
    setSearchCategory: set_search_category
  });
  const [managingFonts, setManagingFonts] = useAtom(manage_fonts_atom);
  // kept here, not in the workspace: staged changes outlive a switch of category
  const staging = useFontStaging();
  const stagedCount = staging.staged.size;
  useUnsavedChangesGuard(
    stagedCount > 0,
    'You have staged font changes that are not saved. Leave and lose them?'
  );
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  /** Staged changes belong to one script and language: ask before a switch loses them. */
  const guardSwitch = (what: PendingSwitch['what'], apply: () => void) => {
    if (stagedCount > 0) setPendingSwitch({ what, count: stagedCount, apply });
    else apply();
  };

  const scriptOptions = FONT_SCRIPTS.map((name) => ({
    name,
    // SAFETY: enum lookup validated - key is from controlled enum list.
    id: script_list_obj[name as script_list_type]
  }));
  const scriptItems = [
    { label: 'Select a Script', value: null },
    ...scriptOptions.map((o) => ({ label: o.name, value: o.id.toString() }))
  ];
  const langOptions = LANGUAGES_ADDED.map((name) => ({
    name,
    // SAFETY: enum lookup validated - key is from controlled enum list.
    id: lang_list_obj[name as lang_list_type]
  }));
  const langItems = [
    { label: 'Select a Language', value: null },
    ...langOptions.map((o) => ({ label: o.name, value: o.id.toString() }))
  ];
  const fontItems = [
    { label: 'Current / Default', value: 'default' },
    ...fontsForScript(scriptId).map((font) => ({ label: fontLabel(font), value: font }))
  ];

  const categories_q = useQuery(
    trpc.text_gestures.categories.get_categories.queryOptions(
      { lang_id: langId },
      {
        enabled: !!langId,
        placeholderData: langId === init_lang_id ? init_gesture_categories : undefined
      }
    )
  );
  const categories = categories_q.data ?? [];

  // keep a valid category selected: the first one when none is stored, or the stored one is gone
  useEffect(() => {
    if (!categories_q.isSuccess || categories_q.isPlaceholderData) return;
    const list = categories_q.data;
    if (selectedCategoryID === 0 || list.some((c) => c.id === selectedCategoryID)) return;
    setSelectedCategoryID(list[0]?.id ?? 0);
  }, [
    categories_q.isSuccess,
    categories_q.isPlaceholderData,
    categories_q.data,
    selectedCategoryID,
    setSelectedCategoryID
  ]);

  const category_gestures_q = useQuery(
    trpc.text_gestures.categories.get_gestures.queryOptions(
      {
        category_id: selectedCategoryID!,
        script_id: scriptId,
        lang_id: langId,
        font_family: selectedFont
      },
      {
        enabled: selectedCategoryID !== null,
        // strokes drawn in the editor's tab meanwhile decide what can be chosen here
        refetchOnWindowFocus: managingFonts || stagedCount > 0 ? 'always' : true
      }
    )
  );
  const categoryName =
    categories.find((c) => c.id === selectedCategoryID)?.name ??
    (selectedCategoryID === 0 ? 'Uncategorized' : 'Gestures');

  // keep staged changes reconciled with refetched category data even when Manage fonts is toggled off
  const { sync: syncStaging } = staging;
  const stagedRef = useRef(staging.staged);
  useEffect(() => {
    stagedRef.current = staging.staged;
  }, [staging.staged]);
  const loadedGestures = category_gestures_q.data?.gestures;
  useEffect(() => {
    if (!loadedGestures || selectedCategoryID === null || stagedRef.current.size === 0) return;
    const category = { id: selectedCategoryID, name: categoryName };
    const items: FontItem[] = loadedGestures.map(
      ({ id, uuid, text, text_key, order, variants }) => ({
        id,
        uuid,
        text,
        text_key,
        script_id: scriptId,
        lesson_order: order,
        variants
      })
    );
    const dropped = droppedBySync(stagedRef.current, items, category);
    syncStaging(items, category);
    if (dropped.length > 0) {
      const shown = dropped.slice(0, 6).map((c) => c.text);
      const more = dropped.length - shown.length;
      toast.info(
        `Dropped ${dropped.length} staged change${dropped.length === 1 ? '' : 's'} (gesture or font removed): ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
        { id: STAGING_TOAST_ID, position: FONT_TOAST_POSITION }
      );
    }
  }, [loadedGestures, selectedCategoryID, categoryName, scriptId, syncStaging]);

  return (
    <div className={cn('flex flex-col gap-6', (managingFonts || stagedCount > 0) && 'pb-20')}>
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-center gap-3 rounded-xl border bg-card/50 p-3">
        <Select
          items={scriptItems}
          value={scriptId?.toString()}
          onValueChange={(val) => {
            if (!val) return;
            const next = Number(val);
            guardSwitch('script', () => {
              setScriptId(next);
              // Nirmala UI covers every script; the other fonts are left behind
              if (fontFilter && !fontAllowedForScript(fontFilter, next)) setFontFilter(null);
              Cookie.set(SCRIPT_ID_COOKIE_KEY, val, { expires: 30 });
            });
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder="Select a Script" />
          </SelectTrigger>
          <SelectContent>
            {scriptOptions.map((opt) => (
              <SelectItem key={opt.id} value={opt.id.toString()}>
                {opt.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={langItems}
          value={langId?.toString()}
          onValueChange={(val) => {
            if (!val) return;
            guardSwitch('language', () => {
              setLangId(Number(val));
              setSelectedCategoryID(null);
              Cookie.set(LESSON_LANG_ID_COOKIE_KEY, val, { expires: 30 });
            });
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue placeholder="Select a Language" />
          </SelectTrigger>
          <SelectContent>
            {langOptions.map((opt) => (
              <SelectItem key={opt.id} value={opt.id.toString()}>
                {opt.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-1">
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
              role="combobox"
              aria-expanded={open}
              className={cn(buttonVariants({ variant: 'outline' }), 'w-50 justify-between')}
            >
              {selectedCategoryID !== null
                ? categories.find((category) => category.id === selectedCategoryID)?.name ||
                  (selectedCategoryID === 0 ? 'Uncategorized' : 'Select category...')
                : 'Select category...'}
              <ChevronsUpDown className="opacity-50" />
            </PopoverTrigger>
            <PopoverContent className="w-50 p-0">
              <Command>
                <CommandInput placeholder="Search category..." className="h-9" />
                <CommandList>
                  <CommandEmpty>No category found.</CommandEmpty>
                  <CommandGroup>
                    {categories.map((category) => (
                      <CommandItem
                        key={category.id}
                        value={category.name}
                        keywords={[category.id.toString()]}
                        data-checked={selectedCategoryID === category.id ? 'true' : undefined}
                        className="pr-8 hover:bg-accent hover:text-accent-foreground data-[checked=true]:font-medium"
                        onSelect={() => {
                          setSelectedCategoryID(category.id);
                          setOpen(false);
                        }}
                      >
                        {category.name}
                      </CommandItem>
                    ))}
                    <CommandItem
                      value="Uncategorized"
                      keywords={['0']}
                      data-checked={selectedCategoryID === 0 ? 'true' : undefined}
                      className="pr-8 hover:bg-accent hover:text-accent-foreground data-[checked=true]:font-medium"
                      onSelect={() => {
                        setSelectedCategoryID(0);
                        setOpen(false);
                      }}
                    >
                      Uncategorized
                    </CommandItem>
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          <Link
            to="/lessons"
            title="Categories are the lesson categories, managed on the Lessons page"
            className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }))}
          >
            <TiEdit className="size-5" />
          </Link>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-3">
          {/* the title sits on a wrapper: a disabled select takes no pointer events */}
          <span
            title={
              managingFonts
                ? 'Viewing all fonts in Manage fonts mode'
                : 'The font variant the cards show and count strokes of'
            }
          >
            <Select
              items={fontItems}
              value={selectedFont ?? 'default'}
              disabled={managingFonts}
              onValueChange={(val) => setFontFilter(parseFontFamily(String(val)) ?? null)}
            >
              <SelectTrigger className="w-52" aria-label="Font">
                <TypeIcon className="text-muted-foreground" />
                {managingFonts ? <SelectValue>All fonts</SelectValue> : <SelectValue />}
              </SelectTrigger>
              <SelectContent>
                {fontItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </span>
          <Button
            variant={managingFonts ? 'secondary' : 'outline'}
            aria-pressed={managingFonts}
            title="Choose the current font of many gestures at once"
            onClick={() => setManagingFonts(!managingFonts)}
          >
            <ArrowLeftRightIcon data-icon="inline-start" />
            Manage fonts
            {stagedCount > 0 ? (
              <>
                <span
                  aria-hidden
                  className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-amber-500 px-1 text-[11px] leading-none font-semibold text-amber-950 tabular-nums"
                >
                  {stagedCount}
                </span>
                <span className="sr-only"> ({stagedCount} staged)</span>
              </>
            ) : null}
          </Button>
        </div>
      </div>
      <DiscardStagedDialog
        pending={pendingSwitch}
        onCancel={() => setPendingSwitch(null)}
        onConfirm={({ apply }) => {
          staging.reset();
          apply();
          setPendingSwitch(null);
        }}
      />

      {selectedCategoryID === null ? (
        <div className="mx-auto w-full max-w-5xl text-center font-semibold text-muted-foreground">
          Please select a category to view gestures.
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
          {category_gestures_q.isLoading ? (
            <GestureGridSkeleton />
          ) : category_gestures_q.data && managingFonts ? (
            <FontWorkspace
              // its filters and grouping start afresh for each category
              key={`${scriptId}:${selectedCategoryID}`}
              gestures={category_gestures_q.data.gestures}
              scriptId={scriptId}
              categoryId={selectedCategoryID}
              categoryName={categoryName}
              staging={staging}
              fallback={<GestureGridSkeleton />}
            />
          ) : category_gestures_q.data ? (
            <DisplayGesturesSection
              data={category_gestures_q.data}
              scriptId={scriptId}
              selectedFont={selectedFont}
              scriptName={get_script_from_id(scriptId) ?? 'Script'}
              categoryName={categoryName}
            />
          ) : null}
        </div>
      )}
      {managingFonts || stagedCount > 0 ? (
        <FontStagingDock
          staging={staging}
          categoryId={selectedCategoryID}
          shortcutsBlocked={pendingSwitch !== null}
        />
      ) : null}
    </div>
  );
}

type GestureItem = GestureCardItem & { text_key: string };

function splitGestures(gestures: GestureItem[]) {
  const unordered = gestures.filter((g) => g.order === null);
  const ordered = gestures
    .filter((g) => g.order !== null)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return { ordered, unordered };
}

type StrokeFilter = 'all' | 'recorded' | 'empty';

const STROKE_FILTERS: { value: StrokeFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'recorded', label: 'Recorded' },
  { value: 'empty', label: 'Empty' }
];

const GESTURE_GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3';

function GestureGridSkeleton() {
  return (
    <div className={GESTURE_GRID_CLASS}>
      {Array.from({ length: 12 }).map((_, i) => (
        <GestureCardSkeleton key={i} />
      ))}
    </div>
  );
}

/** What the cards draw at first: the recorded strokes only. */
const DEFAULT_CARD_LAYERS: CardLayers = { glyph: false, strokes: true };

const CARD_LAYERS = [
  {
    key: 'glyph',
    label: 'Glyph',
    icon: TypeIcon,
    hint: 'Draw each gesture’s glyph, as the editor shows it'
  },
  { key: 'strokes', label: 'Strokes', icon: SplineIcon, hint: 'Draw the recorded strokes' }
] as const satisfies readonly {
  key: keyof CardLayers;
  label: string;
  icon: LucideIcon;
  hint: string;
}[];

function DisplayGesturesSection({
  data,
  scriptId,
  selectedFont,
  scriptName,
  categoryName
}: {
  data: { type: string; gestures: GestureItem[] };
  scriptId: number;
  /** The font the data is about; each gesture's current one without */
  selectedFont: FontFamily | undefined;
  /** For the stroke order sheet's title and file name */
  scriptName: string;
  categoryName: string;
}) {
  const [filter, setFilter] = useState<StrokeFilter>('all');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [layers, setLayers] = useState<CardLayers>(DEFAULT_CARD_LAYERS);
  const total = data.gestures.length;
  const recorded = data.gestures.filter((g) => g.stroke_count > 0).length;
  const missingFont = data.gestures.filter((g) => !g.has_selected_font).length;
  const matches = (g: GestureItem) =>
    filter === 'all' || (filter === 'recorded') === g.stroke_count > 0;

  const sections =
    data.type === 'uncategorized'
      ? [{ key: 'all', title: null, items: data.gestures }]
      : (() => {
          const { ordered, unordered } = splitGestures(data.gestures);
          return [
            { key: 'ordered', title: 'Ordered', items: ordered },
            { key: 'unordered', title: 'Unordered', items: unordered }
          ].filter((sec) => sec.key === 'ordered' || sec.items.length > 0);
        })();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card/50 px-4 py-3">
        <div className="flex min-w-48 flex-1 flex-col gap-1.5">
          <div className="flex items-baseline gap-2 text-sm">
            <span className="font-semibold tabular-nums">
              {recorded}/{total}
            </span>
            <span className="text-muted-foreground">
              gestures recorded
              {selectedFont ? ` in ${shortFontLabel(selectedFont)}` : ''}
              {missingFont > 0 ? ` · ${missingFont} without it` : ''}
            </span>
          </div>
          <div className="h-1.5 w-full max-w-64 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${total ? (recorded / total) * 100 : 0}%` }}
            />
          </div>
        </div>
        <div className="flex items-center rounded-lg border bg-background p-0.5" role="group">
          {STROKE_FILTERS.map((f) => (
            <Button
              key={f.value}
              size="sm"
              variant={filter === f.value ? 'secondary' : 'ghost'}
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className="h-7"
            >
              {f.label}
              <span className="text-xs text-muted-foreground tabular-nums">
                {f.value === 'all' ? total : f.value === 'recorded' ? recorded : total - recorded}
              </span>
            </Button>
          ))}
        </div>
        <div className="flex items-center rounded-lg border bg-background p-0.5" role="group">
          {CARD_LAYERS.map(({ key, label, icon: Icon, hint }) => (
            <Button
              key={key}
              size="sm"
              variant={layers[key] ? 'secondary' : 'ghost'}
              aria-pressed={layers[key]}
              title={hint}
              onClick={() => setLayers({ ...layers, [key]: !layers[key] })}
              className={cn('h-7', !layers[key] && 'text-muted-foreground')}
            >
              <Icon data-icon="inline-start" />
              {label}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={total === 0 || (recorded === 0 && !selectedFont)}
          title="Download a printable stroke order sheet of these gestures"
          onClick={() => setSheetOpen(true)}
        >
          <DownloadIcon data-icon="inline-start" />
          Download
        </Button>
      </div>
      <GestureSheetDialog
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        gestures={sections.flatMap((sec) => sec.items)}
        scriptId={scriptId}
        initialFont={selectedFont}
        scriptName={scriptName}
        categoryName={categoryName}
      />

      {sections.map((sec) => {
        const items = sec.items.filter(matches);
        return (
          <section key={sec.key} className="flex flex-col gap-3">
            {sec.title ? (
              <h3
                className={cn(
                  'flex items-center gap-2 text-base font-semibold',
                  sec.key === 'unordered' && 'text-muted-foreground'
                )}
              >
                {sec.title}
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                  {items.length}
                </span>
              </h3>
            ) : null}
            {items.length > 0 ? (
              <div className={GESTURE_GRID_CLASS}>
                {items.map((g) => (
                  <GestureCard
                    key={g.id}
                    item={g}
                    layers={layers}
                    scriptId={scriptId}
                    selectedFont={selectedFont}
                  />
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                {sec.items.length === 0 ? 'No gestures.' : 'No gestures match this filter.'}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
