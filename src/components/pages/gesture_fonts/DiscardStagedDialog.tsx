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
import { useLastNonNull } from '~/hooks/use_last_non_null';

/** A switch that would lose the staged font changes, waiting for a yes. */
export type PendingSwitch = { what: 'script' | 'language'; count: number; apply: () => void };

/** Asks before a switch of script or language drops the staged font changes. */
export function DiscardStagedDialog({
  pending,
  onCancel,
  onConfirm
}: {
  pending: PendingSwitch | null;
  onCancel: () => void;
  onConfirm: (pending: PendingSwitch) => void;
}) {
  // stays readable while the dialog closes
  const shown = useLastNonNull(pending);
  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        {shown ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Discard {shown.count} staged font change{shown.count === 1 ? '' : 's'}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                Staged changes are not saved yet. Switching to another {shown.what} loses them.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => onConfirm(shown)}>
                Discard and switch
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
