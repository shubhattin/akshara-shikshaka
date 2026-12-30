import { ConfirmDialog } from '../word_batches/ConfirmDialog';
import { imageCount } from './image_batch_filters';

/** Asks before images are sent again that OpenAI may be making already. */
export function UncertainRetryDialog({
  open,
  count,
  actionLabel,
  onConfirm,
  onClose
}: {
  open: boolean;
  count: number;
  actionLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={`Send ${imageCount(count)} again?`}
      description={
        <>
          OpenAI may already be running these batches (check <code>akshara_local_batch_id</code> in
          OpenAI’s Batches dashboard before retrying to avoid double billing).
        </>
      }
      actionLabel={actionLabel}
      destructive
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
