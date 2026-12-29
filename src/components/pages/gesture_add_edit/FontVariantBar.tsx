'use client';

import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { PlusIcon, StarIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '~/components/ui/alert-dialog';
import { Button, buttonVariants } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Label } from '~/components/ui/label';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '~/components/ui/popover';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { loadGestureFont, type FontFamily } from '~/state/font_list';
import {
  fontLabel,
  fontsForScript,
  newGlyphForScript,
  parseFontFamily,
  pickDisplayVariant
} from '~/state/font_scripts';
import type { GestureEditData, GestureVariant } from './AddEditTextGesture';
import { drawnStrokeCount } from './gesture_add_edit_state';

const PILL = 'rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums';

type BarProps = {
  gesture: GestureEditData;
  /** The variant in the editor */
  active: GestureVariant;
  /** The editor has unsaved changes */
  dirty: boolean;
  onSelectFont: (font: FontFamily) => void;
  /** The gesture now has this font: load and open it */
  onAdded: (font: FontFamily) => Promise<void>;
  /** The active font is gone: open this one, whatever the editor holds */
  onDeleted: (next: FontFamily) => Promise<void>;
  /** Make a variant the one learners practice; null for none (a draft) */
  onSetCurrent: (variantId: number | null) => void;
  settingCurrent: boolean;
};

/**
 * The fonts of a gesture as tabs, with what can be done to them: add one, choose the one learners
 * practice (or none: a draft), delete one.
 */
export function FontVariantBar({
  gesture,
  active,
  dirty,
  onSelectFont,
  onAdded,
  onDeleted,
  onSetCurrent,
  settingCurrent
}: BarProps) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-border/70 pb-2">
      <Tabs
        value={active.font_family}
        onValueChange={(value) => {
          const font = parseFontFamily(String(value));
          if (font && font !== active.font_family) onSelectFont(font);
        }}
        className="max-w-full overflow-x-auto"
      >
        <TabsList aria-label="Fonts of this gesture">
          {gesture.variants.map((variant) => (
            <VariantTab
              key={variant.id}
              variant={variant}
              unsaved={dirty && variant.id === active.id}
            />
          ))}
        </TabsList>
      </Tabs>
      <AddFontButton gesture={gesture} active={active} dirty={dirty} onAdded={onAdded} />
      <div className="ml-auto flex items-center gap-1">
        <CurrentControl
          active={active}
          dirty={dirty}
          pending={settingCurrent}
          onSetCurrent={onSetCurrent}
        />
        <DeleteVariantButton
          key={active.id}
          gesture={gesture}
          active={active}
          onDeleted={onDeleted}
        />
      </div>
    </div>
  );
}

function VariantTab({ variant, unsaved }: { variant: GestureVariant; unsaved: boolean }) {
  const strokes = drawnStrokeCount(variant.gestures);
  return (
    <TabsTrigger value={variant.font_family} title={fontLabel(variant.font_family)}>
      {variant.is_current ? (
        <StarIcon
          role="img"
          aria-label="Current"
          className="size-3! fill-amber-400 text-amber-500"
        />
      ) : null}
      {shortFontLabel(variant.font_family)}
      <span
        className={cn(
          PILL,
          strokes > 0
            ? 'bg-foreground/10 text-muted-foreground'
            : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
        )}
      >
        {strokes > 0 ? `${strokes} str` : 'empty'}
      </span>
      {variant.is_copied && strokes > 0 ? (
        <span
          title="Copied from another font — adjust and save to verify for this glyph"
          className={cn(PILL, 'bg-sky-500/10 text-sky-700 dark:text-sky-400')}
        >
          Copied
        </span>
      ) : null}
      {unsaved ? (
        <span
          role="img"
          aria-label="Unsaved changes"
          title="Unsaved changes"
          className="size-1.5 rounded-full bg-amber-500"
        />
      ) : null}
    </TabsTrigger>
  );
}

/** Whether learners practice the active font, and the button that changes it. */
function CurrentControl({
  active,
  dirty,
  pending,
  onSetCurrent
}: {
  active: GestureVariant;
  dirty: boolean;
  pending: boolean;
  onSetCurrent: (variantId: number | null) => void;
}) {
  const [confirming, setConfirming] = useState(false);

  if (active.is_current) {
    return (
      <>
        <span
          className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400"
          title="Learners practice this font"
        >
          <span className="size-1.5 rounded-full bg-emerald-500" />
          Current
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          disabled={pending}
          title="Hide this gesture from learners"
          onClick={() => onSetCurrent(null)}
        >
          Move to draft
        </Button>
      </>
    );
  }

  const empty = drawnStrokeCount(active.gestures) === 0;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        title="Learners will practice this font"
        onClick={() => (empty ? setConfirming(true) : onSetCurrent(active.id))}
      >
        <StarIcon />
        Set as current
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>No strokes in {shortFontLabel(active.font_family)}</AlertDialogTitle>
            <AlertDialogDescription>
              {dirty ? 'The strokes in the editor are not saved yet. ' : ''}
              Learners would get this gesture without strokes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => onSetCurrent(active.id)}>
              Set as current anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function DeleteVariantButton({
  gesture,
  active,
  onDeleted
}: Pick<BarProps, 'gesture' | 'active' | 'onDeleted'>) {
  const trpc = useTRPC();
  const [confirming, setConfirming] = useState(false);
  const label = shortFontLabel(active.font_family);
  const strokes = drawnStrokeCount(active.gestures);
  const blocked =
    gesture.variants.length <= 1
      ? 'Cannot delete the only font variant'
      : active.is_current
        ? 'Switch current or move to draft before deleting'
        : null;

  const delete_mut = useMutation(
    trpc.text_gestures.delete_gesture_variant.mutationOptions({
      async onSuccess() {
        toast.success(`${label} deleted`);
        const rest = gesture.variants.filter((variant) => variant.id !== active.id);
        const next = pickDisplayVariant(rest, gesture.script_id);
        if (next) await onDeleted(next.font_family);
      },
      onError(error) {
        toast.error(error.message || `Could not delete ${label}`);
      }
    })
  );

  return (
    <>
      {/* the title sits on a wrapper: a disabled button takes no pointer events */}
      <span title={blocked ?? `Delete ${label}`}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={blocked ? `Delete ${label}: ${blocked}` : `Delete ${label}`}
          className="text-muted-foreground hover:text-destructive"
          disabled={blocked !== null || delete_mut.isPending}
          onClick={() => setConfirming(true)}
        >
          {delete_mut.isPending ? <Spinner /> : <Trash2Icon />}
        </Button>
      </span>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {strokes > 0 ? `Its ${strokes} stroke${strokes === 1 ? '' : 's'} and ` : 'Its '}
              version history are deleted. Other fonts stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() =>
                delete_mut.mutate({
                  gestureId: gesture.id,
                  uuid: gesture.uuid,
                  variantId: active.id
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The gesture's glyph in another font, at about the size and place it has in the `from` variant. */
async function glyphInFont(gesture: GestureEditData, from: GestureVariant, font: FontFamily) {
  const [{ fitGlyphFontSize, matchGlyphInFont }, { browserCanvasEnv }] = await Promise.all([
    import('~/agents/gesture_creator/glyph_raster'),
    import('~/agents/gesture_creator/browser_canvas')
  ]);
  await loadGestureFont(font).catch((err) => {
    console.error('Font loading failed:', err);
    throw new Error(`Could not load ${fontLabel(font)}`);
  });
  const source = {
    text: gesture.text,
    font_family: from.font_family,
    font_size: from.font_size,
    text_center_offset: from.text_center_offset
  };
  try {
    return await matchGlyphInFont(source, font, browserCanvasEnv);
  } catch (err) {
    // the old font could not be measured: start as a new gesture does
    console.error('Glyph rescale failed:', err);
    const text_center_offset: [number, number] = [0, 0];
    const font_size = await fitGlyphFontSize(
      {
        text: gesture.text,
        font_family: font,
        font_size: newGlyphForScript(gesture.script_id)?.font_size ?? from.font_size,
        text_center_offset
      },
      browserCanvasEnv
    );
    return { font_size, text_center_offset };
  }
}

function AddFontButton({
  gesture,
  active,
  dirty,
  onAdded
}: Pick<BarProps, 'gesture' | 'active' | 'dirty' | 'onAdded'>) {
  const [open, setOpen] = useState(false);
  const missing = fontsForScript(gesture.script_id).filter(
    (font) => !gesture.variants.some((variant) => variant.font_family === font)
  );
  if (missing.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
        <PlusIcon />
        Add font
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <AddFontForm
          gesture={gesture}
          active={active}
          dirty={dirty}
          missing={missing}
          onAdded={async (font) => {
            setOpen(false);
            await onAdded(font);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Mounted while the popover is open, so it starts afresh each time. */
function AddFontForm({
  gesture,
  active,
  dirty,
  missing,
  onAdded
}: Pick<BarProps, 'gesture' | 'active' | 'dirty' | 'onAdded'> & {
  /** The script's fonts this gesture does not have, at least one */
  missing: readonly FontFamily[];
}) {
  const trpc = useTRPC();
  const [picked, setPicked] = useState<FontFamily | undefined>(missing[0]);
  const [copyStrokes, setCopyStrokes] = useState(false);
  const [adding, setAdding] = useState(false);
  const add_mut = useMutation(trpc.text_gestures.add_gesture_variant.mutationOptions());
  const hasStrokes = drawnStrokeCount(active.gestures) > 0;

  // the options show the akṣara in their own font (and the picked one is ready to be measured)
  useEffect(() => {
    for (const font of missing) loadGestureFont(font).catch(() => {});
  }, [missing]);

  const add = async () => {
    if (!picked || adding) return;
    setAdding(true);
    try {
      const copying = copyStrokes && hasStrokes;
      // When copying strokes, measure against the active tab's glyph so the strokes stay aligned.
      // When adding an empty font, let the server compute the canonical glyph (`glyphForNewVariant`)
      // so pending batch or chat proposals traced over that virtual glyph keep matching.
      const payload: Parameters<typeof add_mut.mutateAsync>[0] = {
        gestureId: gesture.id,
        uuid: gesture.uuid,
        fontFamily: picked
      };
      if (copying) {
        const glyph = await glyphInFont(gesture, active, picked);
        payload.fontSize = glyph.font_size;
        payload.textCenterOffset = glyph.text_center_offset;
        payload.gestures = active.gestures;
      }
      await add_mut.mutateAsync(payload);
      await onAdded(picked);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not add ${fontLabel(picked)}`);
    } finally {
      setAdding(false);
    }
  };

  return (
    <>
      <PopoverTitle>Add font</PopoverTitle>
      <RadioGroup
        value={picked ?? ''}
        onValueChange={(value) => setPicked(parseFontFamily(String(value)))}
        disabled={adding}
        aria-label="Font"
        className="gap-0.5"
      >
        {missing.map((font) => (
          <Label
            key={font}
            className="cursor-pointer rounded-md px-1.5 py-1.5 font-normal hover:bg-accent"
          >
            <RadioGroupItem value={font} />
            {shortFontLabel(font)}
            <span className="ml-auto text-lg leading-none" style={{ fontFamily: font }}>
              {gesture.text}
            </span>
          </Label>
        ))}
      </RadioGroup>
      <Label
        className={cn('items-start px-1.5 font-normal', !hasStrokes && 'text-muted-foreground')}
        title={hasStrokes ? undefined : 'The current tab has no saved strokes'}
      >
        <Checkbox
          checked={copyStrokes && hasStrokes}
          disabled={!hasStrokes || adding}
          onCheckedChange={setCopyStrokes}
        />
        <span>
          Copy strokes from {shortFontLabel(active.font_family)}
          {dirty && hasStrokes ? (
            <span className="block text-xs text-muted-foreground">
              Unsaved changes are not copied
            </span>
          ) : null}
        </span>
      </Label>
      <Button size="sm" disabled={!picked || adding} onClick={() => void add()}>
        {adding ? <Spinner /> : null}
        {adding ? 'Adding…' : 'Add'}
      </Button>
    </>
  );
}
