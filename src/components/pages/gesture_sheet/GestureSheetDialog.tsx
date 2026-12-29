'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircleIcon, FileImageIcon, FileTextIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPCClient } from '~/api/client';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import {
  gesturePreviewKey,
  type GesturePreviewRow
} from '~/components/gesture/useGesturePreviewById';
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
import { Label } from '~/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Spinner } from '~/components/ui/spinner';
import { Switch } from '~/components/ui/switch';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { fontsForScript, parseFontFamily } from '~/state/font_scripts';
import { COLUMN_CHOICES, sheetFileName } from './sheet_layout';
import {
  downloadSheetPdf,
  downloadSheetPng,
  prepareSheetCell,
  renderFullSheet,
  type SheetCell,
  type SheetOptions,
  type SheetText
} from './sheet_render';

export type SheetGestureItem = {
  id: number;
  text: string;
  updated_at: Date | string;
  /** In the list's font (`initialFont`): shown until the sheet's own strokes are loaded */
  stroke_count: number;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The category's gestures, in the list's order */
  gestures: SheetGestureItem[];
  scriptId: number;
  /** The font to start with; each gesture's current one by default */
  initialFont?: FontFamily;
  scriptName: string;
  categoryName: string;
};

/**
 * Export a printable stroke-order sheet of a category's gestures: pick the gestures and a few
 * layout options, see the sheet live, and download it as one PNG or as A4 PDF pages.
 */
export function GestureSheetDialog({ open, onOpenChange, ...rest }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-full flex-col gap-4 sm:max-w-5xl md:h-[min(90vh,54rem)]">
        {/* mounted only while open, so every opening starts with all gestures ticked */}
        {open ? <SheetDialogBody {...rest} /> : null}
      </DialogContent>
    </Dialog>
  );
}

const PREVIEW_ID_BATCH = 50;

type SheetGesture = {
  cell: SheetCell;
  /** The gesture does not have the asked font: it is drawn in another one */
  otherFont: boolean;
};

/**
 * The list's gestures in one font, made ready to draw, by id. Saved strokes come from the cards'
 * preview cache where they are loaded already, the rest in batches of the same endpoint.
 */
function useSheetGestures(gestures: SheetGestureItem[], fontFamily: FontFamily | undefined) {
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [
      'gesture_sheet_cells',
      fontFamily ?? 'default',
      gestures.map((g) => [g.id, new Date(g.updated_at).getTime()])
    ],
    queryFn: async () => {
      const previewKey = (g: SheetGestureItem) => gesturePreviewKey(g.id, g.updated_at, fontFamily);
      const rows = new Map<number, GesturePreviewRow>();
      const missing: SheetGestureItem[] = [];
      for (const g of gestures) {
        const hit = queryClient.getQueryData<GesturePreviewRow | null>(previewKey(g));
        if (hit) rows.set(g.id, hit);
        else missing.push(g);
      }
      for (let i = 0; i < missing.length; i += PREVIEW_ID_BATCH) {
        const chunk = missing.slice(i, i + PREVIEW_ID_BATCH);
        const got = await client.text_gestures.get_gesture_previews.query({
          ids: chunk.map((g) => g.id),
          fontFamily
        });
        const byId = new Map(got.map((row) => [row.id, row]));
        for (const g of chunk) {
          const row = byId.get(g.id);
          if (!row) continue;
          rows.set(g.id, row);
          queryClient.setQueryData(previewKey(g), row);
        }
      }
      const drawn = [...rows.values()].filter((row) => row.gestures.some((s) => s.points.length));
      const ready = await Promise.all(
        drawn.map(async (row): Promise<SheetGesture> => ({
          cell: await prepareSheetCell(queryClient, row),
          otherFont: fontFamily !== undefined && row.font_family !== fontFamily
        }))
      );
      return new Map(ready.map((gesture) => [gesture.cell.id, gesture]));
    },
    enabled: gestures.length > 0,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    // holds canvas images: keep the Map as it is
    structuralSharing: false
  });
}

const DEFAULT_OPTIONS: SheetOptions = {
  columns: 4,
  numbers: true,
  arrows: true,
  glyph: true,
  strokeCount: true
};

const TOGGLES = [
  { key: 'numbers', label: 'Stroke numbers' },
  { key: 'arrows', label: 'Direction arrows' },
  { key: 'glyph', label: 'Glyph guide' },
  { key: 'strokeCount', label: 'Stroke count' }
] as const satisfies readonly { key: keyof SheetOptions; label: string }[];

function sheetText(script: string, category: string, count: number, options: SheetOptions) {
  const hints = [
    options.numbers && 'numbers give the stroke order',
    options.arrows && 'arrows the direction'
  ].filter(Boolean);
  return {
    title: `${script} · ${category} — stroke order`,
    subtitle: [`${count} akṣara${count === 1 ? '' : 's'}`, hints.join(', ')]
      .filter(Boolean)
      .join('  ·  ')
  } satisfies SheetText;
}

function SheetDialogBody({
  gestures,
  scriptId,
  initialFont,
  scriptName,
  categoryName
}: Omit<Props, 'open' | 'onOpenChange'>) {
  const [font, setFont] = useState(initialFont);
  const cells_q = useSheetGestures(gestures, font);
  const loaded = cells_q.data;
  const strokesOf = (g: SheetGestureItem) =>
    loaded ? (loaded.get(g.id)?.cell.strokes.length ?? 0) : g.stroke_count;
  const recorded = gestures.filter((g) => strokesOf(g) > 0);
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [options, setOptions] = useState<SheetOptions>(DEFAULT_OPTIONS);
  const [exporting, setExporting] = useState<'png' | 'pdf' | null>(null);

  const chosen = recorded.filter((g) => !excluded.has(g.id));
  const printed = useMemo(
    () =>
      gestures
        .filter((g) => !excluded.has(g.id))
        .map((g) => loaded?.get(g.id))
        .filter((g): g is SheetGesture => !!g),
    [loaded, gestures, excluded]
  );
  const cells = useMemo(() => printed.map((g) => g.cell), [printed]);
  const otherFonts = printed.filter((g) => g.otherFont).length;
  const text = useMemo(
    () => sheetText(scriptName, categoryName, cells.length, options),
    [scriptName, categoryName, cells.length, options]
  );

  const allChosen = chosen.length === recorded.length;
  const toggle = (id: number, on: boolean) => {
    const next = new Set(excluded);
    if (on) next.delete(id);
    else next.add(id);
    setExcluded(next);
  };

  const download = async (kind: 'png' | 'pdf') => {
    setExporting(kind);
    try {
      const name = font ? `${categoryName} ${shortFontLabel(font)}` : categoryName;
      const fileName = sheetFileName(scriptName, name, kind);
      if (kind === 'png') await downloadSheetPng(cells, options, text, fileName);
      else await downloadSheetPdf(cells, options, text, fileName);
    } catch (err) {
      toast.error(`Could not make the ${kind.toUpperCase()}`, {
        description: err instanceof Error ? err.message : undefined
      });
    } finally {
      setExporting(null);
    }
  };

  const ready = cells_q.isSuccess && cells.length > 0;
  const fontItems = [
    { label: 'Current / Default', value: 'default' },
    ...fontsForScript(scriptId).map((family) => ({ label: shortFontLabel(family), value: family }))
  ];

  return (
    <>
      <DialogHeader>
        <DialogTitle>Download stroke order sheet</DialogTitle>
        <DialogDescription>
          {scriptName} · {categoryName}: pick the gestures to print, as a PNG or A4 PDF.
        </DialogDescription>
      </DialogHeader>

      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto md:grid-cols-[17rem_minmax(0,1fr)] md:overflow-hidden">
        <div className="flex min-h-0 flex-col gap-3">
          <div className="flex flex-col gap-3 rounded-lg border bg-card/50 p-3">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">Font</span>
                <Select
                  items={fontItems}
                  value={font ?? 'default'}
                  onValueChange={(value) => setFont(parseFontFamily(String(value)))}
                >
                  <SelectTrigger size="sm" className="w-44" aria-label="Font">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {fontItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {font && otherFonts > 0 ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {otherFonts} without {shortFontLabel(font)}, shown in another font
                </p>
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Columns</span>
              <div className="flex items-center rounded-lg border bg-background p-0.5" role="group">
                {COLUMN_CHOICES.map((n) => (
                  <Button
                    key={n}
                    size="sm"
                    variant={options.columns === n ? 'secondary' : 'ghost'}
                    aria-pressed={options.columns === n}
                    onClick={() => setOptions({ ...options, columns: n })}
                    className="h-7 w-9 tabular-nums"
                  >
                    {n}
                  </Button>
                ))}
              </div>
            </div>
            {TOGGLES.map(({ key, label }) => (
              <Label key={key} className="justify-between font-normal">
                {label}
                <Switch
                  size="sm"
                  checked={options[key]}
                  onCheckedChange={(on) => setOptions({ ...options, [key]: on })}
                />
              </Label>
            ))}
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border">
            <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
              <span className="text-sm">
                <span className="font-semibold tabular-nums">
                  {chosen.length}/{recorded.length}
                </span>{' '}
                <span className="text-muted-foreground">selected</span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7"
                disabled={recorded.length === 0}
                onClick={() =>
                  setExcluded(allChosen ? new Set(recorded.map((g) => g.id)) : new Set())
                }
              >
                {allChosen ? 'Select none' : 'Select all'}
              </Button>
            </div>
            <ul className="max-h-64 min-h-0 flex-1 overflow-y-auto p-1 md:max-h-none">
              {gestures.map((g) => {
                const strokes = strokesOf(g);
                const empty = strokes === 0;
                const otherFont = font !== undefined && loaded?.get(g.id)?.otherFont;
                return (
                  <li key={g.id}>
                    <Label
                      className={cn(
                        'gap-3 rounded-md px-2 py-1.5 font-normal',
                        empty ? 'text-muted-foreground' : 'cursor-pointer hover:bg-accent'
                      )}
                      title={empty ? 'No strokes recorded yet' : undefined}
                    >
                      <Checkbox
                        checked={!empty && !excluded.has(g.id)}
                        disabled={empty}
                        onCheckedChange={(on) => toggle(g.id, on)}
                      />
                      <span className="truncate text-base leading-tight">{g.text}</span>
                      {otherFont ? (
                        <span className="text-xs text-amber-700 dark:text-amber-400">
                          other font
                        </span>
                      ) : null}
                      <span
                        className={cn(
                          'ml-auto shrink-0 text-xs tabular-nums',
                          empty ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'
                        )}
                      >
                        {empty ? 'empty' : `${strokes} str`}
                      </span>
                    </Label>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        <div className="min-h-64 overflow-y-auto rounded-lg border bg-muted/40 p-3 md:min-h-0">
          {cells_q.isError ? (
            <PreviewNote error>
              Could not load the gestures.{' '}
              <Button
                size="sm"
                variant="link"
                className="h-auto p-0"
                onClick={() => cells_q.refetch()}
              >
                Retry
              </Button>
            </PreviewNote>
          ) : !cells_q.isSuccess ? (
            <PreviewNote>
              <Spinner /> Preparing the sheet…
            </PreviewNote>
          ) : recorded.length === 0 ? (
            <PreviewNote>No gestures in this category have strokes recorded yet.</PreviewNote>
          ) : cells.length === 0 ? (
            <PreviewNote>Select at least one gesture.</PreviewNote>
          ) : (
            <SheetPreview cells={cells} options={options} text={text} />
          )}
        </div>
      </div>

      <DialogFooter className="items-center">
        <span className="mr-auto hidden text-xs text-muted-foreground sm:block">
          PDF: A4 portrait, whole rows per page
        </span>
        <Button
          variant="outline"
          disabled={!ready || exporting !== null}
          onClick={() => download('png')}
        >
          {exporting === 'png' ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <FileImageIcon data-icon="inline-start" />
          )}
          Download PNG
        </Button>
        <Button disabled={!ready || exporting !== null} onClick={() => download('pdf')}>
          {exporting === 'pdf' ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <FileTextIcon data-icon="inline-start" />
          )}
          Download PDF
        </Button>
      </DialogFooter>
    </>
  );
}

function PreviewNote({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  return (
    <div
      className={cn(
        'flex h-full min-h-48 items-center justify-center gap-2 text-sm',
        error ? 'text-destructive' : 'text-muted-foreground'
      )}
    >
      {error ? <AlertCircleIcon className="size-4" /> : null}
      {children}
    </div>
  );
}

/** The sheet as the PNG will be, redrawn as the selection or options change. */
function SheetPreview({
  cells,
  options,
  text
}: {
  cells: SheetCell[];
  options: SheetOptions;
  text: SheetText;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    renderFullSheet(cells, options, text, scale, canvas.current);
  }, [cells, options, text]);
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label={text.title}
      className="mx-auto block h-auto w-full max-w-3xl rounded-sm bg-white shadow-md ring-1 ring-black/5"
    />
  );
}
