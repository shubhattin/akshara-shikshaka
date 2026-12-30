import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRightIcon, InfoIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { BatchCurrentRejectionReason } from '~/api/routers/text_gestures';
import { DraftPill } from '~/components/pages/agents/gesture_hub/FontPill';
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
import { Spinner } from '~/components/ui/spinner';
import { useLastNonNull } from '~/hooks/use_last_non_null';
import { cn } from '~/lib/utils';
import { MAX_BATCH_FONT_CHANGES } from '~/util/gesture_font_limits';
import { FontDiff, OrderBadge } from './font_controls';
import { EmptyBadge, FONT_TOAST_POSITION, GlyphBox } from './font_parts';
import {
  dropDraftTargets,
  dropEmptyTargets,
  fontChoiceLabel,
  fontTransitions,
  isEmptyTarget,
  stagedByCategory,
  stagedUpdates,
  summarizeStaged,
  unstage,
  type FontChoice,
  type StagedChange,
  type StagedFonts
} from './font_staging';
import type { FontStaging } from './use_font_staging';

const changesText = (count: number) => `${count} change${count === 1 ? '' : 's'}`;

type SaveRejection = {
  reason: BatchCurrentRejectionReason;
  gestureIds: number[];
};

const REJECTION_COPY = {
  missing: {
    title: 'Nothing was saved: some gestures no longer exist',
    body: 'These gestures were deleted elsewhere:',
    action: 'Leave out deleted'
  },
  missing_variant: {
    title: 'Nothing was saved: a chosen font was removed',
    body: 'The chosen font is no longer on these gestures:',
    action: 'Leave out stale'
  },
  conflict: {
    title: 'Nothing was saved: fonts changed elsewhere',
    body: 'Another tab or edit changed the current font of these gestures since you staged them:',
    action: 'Leave out changed'
  },
  empty_variant: {
    title: 'Nothing was saved: a chosen font now has 0 strokes',
    body: 'These gestures no longer have drawn strokes in their chosen font:',
    action: 'Drop empty ones'
  }
} satisfies Record<BatchCurrentRejectionReason, { title: string; body: string; action: string }>;

/** Everything about to be saved, to check glyph by glyph before it goes to learners. */
export function FontReviewDialog({
  open,
  onOpenChange,
  staging,
  onDiscard,
  onSavingChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  staging: FontStaging;
  onDiscard: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [rejection, setRejection] = useState<SaveRejection | null>(null);
  const save_mut = useMutation(
    trpc.text_gestures.batch_set_current_variants.mutationOptions({
      async onSuccess(result) {
        if (!result.ok) {
          setRejection({ reason: result.reason, gestureIds: result.gestureIds });
          void queryClient.invalidateQueries(
            trpc.text_gestures.categories.get_gestures.pathFilter()
          );
          return;
        }
        setRejection(null);
        void queryClient.invalidateQueries(trpc.text_gestures.get_gesture_previews.pathFilter());
        // the list has the new fonts before the staged ones go, so no tile jumps back
        await queryClient.invalidateQueries(
          trpc.text_gestures.categories.get_gestures.pathFilter()
        );
        staging.reset();
        onOpenChange(false);
        const already = result.skippedCount > 0 ? ` · ${result.skippedCount} already set` : '';
        toast.success(
          `Saved ${result.updatedCount} font change${result.updatedCount === 1 ? '' : 's'}${already}`,
          {
            position: FONT_TOAST_POSITION
          }
        );
      },
      onError(error) {
        toast.error(error.message || 'Could not save the font changes', {
          position: FONT_TOAST_POSITION
        });
      }
    })
  );
  const saving = save_mut.isPending;
  useEffect(() => {
    onSavingChange?.(saving);
  }, [saving, onSavingChange]);

  const visibleRejection =
    open && rejection && rejection.gestureIds.some((id) => staging.staged.has(id))
      ? rejection
      : null;

  // what was sent stays in view while saving and while the dialog closes
  const shown = useLastNonNull(open && !saving ? staging.staged : null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (!next) setRejection(null);
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={!saving} className="flex max-h-[88dvh] flex-col sm:max-w-2xl">
        {shown ? (
          <ReviewBody
            staged={shown}
            saving={saving}
            rejection={visibleRejection}
            edit={staging.edit}
            onApply={(allowEmpty) => {
              setRejection(null);
              save_mut.mutate({ updates: stagedUpdates(shown.values()), allowEmpty });
            }}
            onBack={() => {
              setRejection(null);
              onOpenChange(false);
            }}
            onDiscard={() => {
              setRejection(null);
              onOpenChange(false);
              onDiscard();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReviewBody({
  staged,
  saving,
  rejection,
  edit,
  onApply,
  onBack,
  onDiscard
}: {
  staged: StagedFonts;
  saving: boolean;
  rejection: SaveRejection | null;
  edit: FontStaging['edit'];
  onApply: (allowEmpty: boolean) => void;
  onBack: () => void;
  onDiscard: () => void;
}) {
  const [allowEmpty, setAllowEmpty] = useState(false);
  const [allowDraft, setAllowDraft] = useState(false);
  const changes = [...staged.values()];
  const { total, empty, drafted } = summarizeStaged(changes);
  const tooMany = total > MAX_BATCH_FONT_CHANGES;
  const categories = stagedByCategory(changes);

  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle>
          Review {total} staged font change{total === 1 ? '' : 's'}
        </DialogTitle>
        <DialogDescription>
          Saved together: every change is made, or none. Learners get the new fonts right away.
        </DialogDescription>
        <ul className="flex flex-wrap gap-1.5 pt-1">
          {fontTransitions(changes).map(({ from, to, count }) => (
            <li
              key={`${from}>${to}`}
              className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs leading-none"
            >
              <span className="font-semibold tabular-nums">{count}</span>
              <FontDiff from={from} to={to} />
            </li>
          ))}
        </ul>
      </DialogHeader>
      <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4">
        {rejection ? (
          <RejectionNotice
            rejection={rejection}
            staged={staged}
            saving={saving}
            onDrop={() => edit((all) => unstage(all, rejection.gestureIds))}
          />
        ) : null}
        {tooMany ? (
          <Notice
            tone="destructive"
            title={`Only ${MAX_BATCH_FONT_CHANGES} changes can be saved at once`}
          >
            Leave out at least {total - MAX_BATCH_FONT_CHANGES} here (by category or row) or on the
            page, save, then stage those again.
          </Notice>
        ) : null}
        {empty > 0 ? (
          <EmptyNotice
            changes={changes.filter(isEmptyTarget)}
            allowed={allowEmpty}
            saving={saving}
            onAllow={setAllowEmpty}
            onDrop={() => edit(dropEmptyTargets)}
          />
        ) : null}
        {drafted > 0 ? (
          <DraftNotice
            changes={changes.filter((change) => change.toFont === null)}
            allowed={allowDraft}
            saving={saving}
            onAllow={setAllowDraft}
            onDrop={() => edit(dropDraftTargets)}
          />
        ) : null}
        <LearnerNotice changes={changes} />
        {categories.map((category) => (
          <section key={category.id} className="flex flex-col">
            <h3 className="sticky top-0 z-10 flex items-center gap-2 bg-popover py-1.5 text-xs font-semibold text-muted-foreground">
              {category.name}
              <span className="font-normal tabular-nums">{category.changes.length}</span>
              {categories.length > 1 ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={saving}
                  onClick={() =>
                    edit((all) =>
                      unstage(
                        all,
                        category.changes.map((change) => change.gestureId)
                      )
                    )
                  }
                  className="ml-auto h-5 px-1.5 text-[11px] font-normal text-muted-foreground"
                >
                  Leave out
                </Button>
              ) : null}
            </h3>
            <ul className="divide-y rounded-lg border">
              {category.changes.map((change) => (
                <ChangeRow
                  key={change.gestureId}
                  change={change}
                  disabled={saving}
                  onRemove={() => edit((all) => unstage(all, [change.gestureId]))}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <DialogFooter className="mt-0">
        <Button
          variant="ghost"
          disabled={saving}
          onClick={onDiscard}
          className="text-destructive hover:text-destructive sm:mr-auto"
        >
          Discard all
        </Button>
        <Button variant="outline" disabled={saving} onClick={onBack}>
          Back
        </Button>
        <Button
          disabled={saving || tooMany || (empty > 0 && !allowEmpty) || (drafted > 0 && !allowDraft)}
          onClick={() => onApply(empty > 0 && allowEmpty)}
          className="tabular-nums"
        >
          {saving ? <Spinner /> : null}
          {saving ? 'Applying…' : `Apply ${changesText(total)}`}
        </Button>
      </DialogFooter>
    </>
  );
}

function Notice({
  tone,
  title,
  children
}: {
  tone: 'destructive' | 'info';
  title: string;
  children: ReactNode;
}) {
  const Icon = tone === 'destructive' ? TriangleAlertIcon : InfoIcon;
  return (
    <div
      className={
        tone === 'destructive'
          ? 'flex gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs'
          : 'flex gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs'
      }
    >
      <Icon
        aria-hidden
        className={
          tone === 'destructive'
            ? 'size-4 shrink-0 text-destructive'
            : 'size-4 shrink-0 text-muted-foreground'
        }
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className={tone === 'destructive' ? 'font-semibold text-destructive' : 'font-semibold'}>
          {title}
        </p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}

/** Most glyphs a notice names; the list below has them all. */
const NAMED_GLYPHS = 24;

function glyphNames(changes: readonly StagedChange[]) {
  const names = changes.slice(0, NAMED_GLYPHS).map((change) => change.text);
  const more = changes.length - names.length;
  return `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Fonts without strokes are saved only once that is said to be meant. */
function EmptyNotice({
  changes,
  allowed,
  saving,
  onAllow,
  onDrop
}: {
  changes: StagedChange[];
  allowed: boolean;
  saving: boolean;
  onAllow: (allowed: boolean) => void;
  onDrop: () => void;
}) {
  return (
    <Notice tone="destructive" title={`${changesText(changes.length)} to a font without strokes`}>
      <p>
        Learners would get these without anything to trace:{' '}
        <span className="text-foreground">{glyphNames(changes)}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={onDrop}
          className="text-foreground"
        >
          Drop empty ones
        </Button>
        <Label className="text-xs font-normal text-foreground">
          <Checkbox
            checked={allowed}
            disabled={saving}
            onCheckedChange={(checked) => onAllow(checked === true)}
          />
          Allow setting empty variant(s) as current
        </Label>
      </div>
    </Notice>
  );
}

function RejectionNotice({
  rejection,
  staged,
  saving,
  onDrop
}: {
  rejection: SaveRejection;
  staged: StagedFonts;
  saving: boolean;
  onDrop: () => void;
}) {
  const copy = REJECTION_COPY[rejection.reason];
  const labels = rejection.gestureIds.map((id) => staged.get(id)?.text ?? `#${id}`);
  const shown = labels.slice(0, NAMED_GLYPHS);
  const more = labels.length - shown.length;
  const names = `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return (
    <Notice tone="destructive" title={copy.title}>
      <p>
        {copy.body} <span className="text-foreground">{names}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={onDrop}
          className="text-foreground"
        >
          {copy.action} ({rejection.gestureIds.length})
        </Button>
      </div>
    </Notice>
  );
}

/** Moving gestures to Draft hides them from learners; ask before applying. */
function DraftNotice({
  changes,
  allowed,
  saving,
  onAllow,
  onDrop
}: {
  changes: StagedChange[];
  allowed: boolean;
  saving: boolean;
  onAllow: (allowed: boolean) => void;
  onDrop: () => void;
}) {
  return (
    <Notice tone="destructive" title={`${changesText(changes.length)} hide gestures from learners`}>
      <p>
        Learners will no longer see these on /learn:{' '}
        <span className="text-foreground">{glyphNames(changes)}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={onDrop}
          className="text-foreground"
        >
          Keep visible
        </Button>
        <Label className="text-xs font-normal text-foreground">
          <Checkbox
            checked={allowed}
            disabled={saving}
            onCheckedChange={(checked) => onAllow(checked === true)}
          />
          Hide {changes.length} gesture{changes.length === 1 ? '' : 's'} from learners
        </Label>
      </div>
    </Notice>
  );
}

/** What changes for learners beyond the font: new gestures and unverified strokes. */
function LearnerNotice({ changes }: { changes: readonly StagedChange[] }) {
  const lines = [
    { label: 'Newly published', of: changes.filter((c) => c.fromFont === null) },
    {
      label: 'Strokes copied from another font, not verified',
      of: changes.filter((c) => c.toIsCopied)
    }
  ].filter((line) => line.of.length > 0);
  if (lines.length === 0) return null;
  return (
    <Notice tone="info" title="What learners will notice">
      <ul className="flex flex-col gap-1">
        {lines.map((line) => (
          <li key={line.label}>
            {line.label} ({line.of.length}):{' '}
            <span className="text-foreground">{glyphNames(line.of)}</span>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

function ChangeRow({
  change,
  disabled,
  onRemove
}: {
  change: StagedChange;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-2.5 py-2">
      <span className="flex w-7 shrink-0 justify-center">
        <OrderBadge order={change.order} />
      </span>
      <div className="flex shrink-0 items-center gap-2">
        <ChangeGlyph text={change.text} font={change.fromFont} />
        <ArrowRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
        <ChangeGlyph text={change.text} font={change.toFont} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1 text-xs">
        <p className="flex flex-wrap items-center gap-x-1.5">
          <FontSide font={change.fromFont} strokes={change.fromStrokes} />
          <span className="flex items-center gap-1.5">
            <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" aria-label="to" />
            <FontSide font={change.toFont} strokes={change.toStrokes} isNew />
          </span>
        </p>
        {isEmptyTarget(change) || change.toIsCopied ? (
          <span className="flex flex-wrap gap-1">
            {isEmptyTarget(change) ? <EmptyBadge /> : null}
            {change.toIsCopied ? (
              <span
                title="Copied from another font — adjust and save to verify for this glyph"
                className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] leading-none font-medium text-sky-700 dark:text-sky-400"
              >
                Copied
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={disabled}
        title="Leave this change out"
        aria-label={`Leave out the change of ${change.text}`}
        onClick={onRemove}
        className="text-muted-foreground"
      >
        <XIcon />
      </Button>
    </li>
  );
}

function ChangeGlyph({ text, font }: { text: string; font: FontChoice }) {
  return (
    <span className="flex size-12 items-center justify-center">
      {font ? <GlyphBox text={text} font={font} className="size-12 text-2xl" /> : <DraftPill />}
    </span>
  );
}

function FontSide({
  font,
  strokes,
  isNew = false
}: {
  font: FontChoice;
  strokes: number;
  isNew?: boolean;
}) {
  return (
    <span className={cn('whitespace-nowrap', isNew ? 'font-medium' : 'text-muted-foreground')}>
      {fontChoiceLabel(font)}
      {font ? <span className="font-normal text-muted-foreground"> {strokes} str</span> : null}
    </span>
  );
}
