import { useState } from 'react';
import { Redo2, TriangleAlertIcon, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '~/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '~/components/ui/tooltip';
import { modKeyLabel, useUndoRedoKeys } from '~/hooks/use_undo_redo_keys';
import { cn } from '~/lib/utils';
import { FONT_TOAST_POSITION, STAGING_TOAST_ID } from './font_parts';
import { FontReviewDialog } from './FontReviewDialog';
import { NO_STAGED_FONTS, summarizeStaged, type StagedFonts } from './font_staging';
import type { FontStaging } from './use_font_staging';

/** The staged font changes at the bottom of the page: undo, discard, or review and save them. */
export function FontStagingDock({
  staging,
  categoryId,
  shortcutsBlocked = false
}: {
  staging: FontStaging;
  /** The category on the page; changes of the others are counted apart */
  categoryId: number | null;
  /** Disable ⌘/Ctrl+Z while an alert dialog (e.g. discard confirm) is open */
  shortcutsBlocked?: boolean;
}) {
  const { staged, canUndo, canRedo, edit, undo, redo } = staging;
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const count = staged.size;
  // the last change was taken back in the overview: staging again must not reopen it
  if (reviewing && count === 0) setReviewing(false);

  useUndoRedoKeys(undo, redo, !saving && !shortcutsBlocked);

  const discard = () => {
    edit(() => NO_STAGED_FONTS);
    toast.info(`Discarded ${count} staged change${count === 1 ? '' : 's'}`, {
      id: STAGING_TOAST_ID,
      position: FONT_TOAST_POSITION,
      action: { label: 'Undo', onClick: undo }
    });
  };
  const modLabel = modKeyLabel();

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-3 pb-[env(safe-area-inset-bottom)]">
        <TooltipProvider delay={200}>
          <div
            role="region"
            aria-label="Staged font changes"
            className={cn(
              'animate-in duration-180 ease-[ease-in-out] fade-in slide-in-from-bottom-4',
              'pointer-events-auto flex max-w-full items-center gap-1.5 rounded-full border border-border/70',
              'bg-card/95 px-2 py-1.5 shadow-lg backdrop-blur-md',
              'dark:border-white/10 dark:bg-slate-900/90'
            )}
          >
            <DockStatus staged={staged} categoryId={categoryId} />
            <div className="h-5 w-px shrink-0 bg-border/80" aria-hidden />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={!canUndo}
                    onClick={undo}
                    aria-label="Undo"
                    className="rounded-full"
                  />
                }
              >
                <Undo2 />
              </TooltipTrigger>
              <TooltipContent side="top">Undo ({modLabel}+Z)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={!canRedo}
                    onClick={redo}
                    aria-label="Redo"
                    className="rounded-full"
                  />
                }
              >
                <Redo2 />
              </TooltipTrigger>
              <TooltipContent side="top">Redo ({modLabel}+Shift+Z)</TooltipContent>
            </Tooltip>
            <div className="h-5 w-px shrink-0 bg-border/80" aria-hidden />
            <Button
              size="sm"
              variant="ghost"
              disabled={count === 0}
              title="Discard every staged change"
              onClick={discard}
              className="rounded-full px-2 sm:px-3"
            >
              Discard
            </Button>
            <Button
              size="sm"
              disabled={count === 0}
              onClick={() => {
                toast.dismiss(STAGING_TOAST_ID);
                setReviewing(true);
              }}
              className="rounded-full px-3 tabular-nums"
            >
              <span className="sm:hidden">Review ({count})</span>
              <span className="max-sm:hidden">Review & Save ({count})</span>
            </Button>
          </div>
        </TooltipProvider>
      </div>
      <FontReviewDialog
        open={reviewing && count > 0}
        onOpenChange={setReviewing}
        staging={staging}
        onDiscard={discard}
        onSavingChange={setSaving}
      />
    </>
  );
}

/** `● 12 staged  9 swaps · 2 publish · 1 draft · +3 in other categories  ⚠ 1 empty` */
function DockStatus({ staged, categoryId }: { staged: StagedFonts; categoryId: number | null }) {
  const changes = [...staged.values()];
  const { total, swaps, published, drafted, empty } = summarizeStaged(changes);
  const elsewhere = changes.filter((change) => change.categoryId !== categoryId).length;
  const breakdown = [
    swaps > 0 && `${swaps} swap${swaps === 1 ? '' : 's'}`,
    published > 0 && `${published} publish`,
    drafted > 0 && `${drafted} draft`,
    elsewhere > 0 && `+${elsewhere} in other categories`
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-1.5 px-1.5 text-xs sm:gap-2 sm:px-2 sm:text-sm"
    >
      <span
        aria-hidden
        className={cn(
          'size-2 shrink-0 rounded-full',
          total > 0 ? 'bg-amber-500' : 'bg-emerald-500'
        )}
      />
      <span className="font-medium whitespace-nowrap tabular-nums">
        {total > 0 ? (
          <>
            {total}
            <span className="max-sm:hidden"> staged</span>
          </>
        ) : (
          <>
            <span className="sm:hidden">0</span>
            <span className="max-sm:hidden">Nothing staged</span>
          </>
        )}
      </span>
      {breakdown ? (
        <span className="truncate text-xs text-muted-foreground tabular-nums max-md:hidden">
          {breakdown}
        </span>
      ) : null}
      {empty > 0 ? (
        <span
          title="New fonts without strokes"
          className="flex shrink-0 items-center gap-0.5 pr-0.5 text-xs font-medium whitespace-nowrap text-destructive sm:gap-1"
        >
          <TriangleAlertIcon className="size-3 shrink-0" aria-hidden />
          <span className="tabular-nums">{empty}</span>
          <span className="max-sm:sr-only">empty</span>
        </span>
      ) : null}
    </div>
  );
}
