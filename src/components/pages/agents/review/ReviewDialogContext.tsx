import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';

// Not needed to show an agents page: downloaded right after it.
const StartBatchDialog = deferredComponent(
  async () => (await import('../batches/StartBatchDialog')).StartBatchDialog
);
const GestureReviewDialog = deferredComponent(
  async () => (await import('./GestureReviewDialog')).GestureReviewDialog
);

export type ReviewSession = {
  /** Ordered list of gesture ids to step through (J/K, Prev/Next). */
  gestureIds: number[];
  /** Current position in `gestureIds`. */
  index: number;
  /** When opened from a batch board, prefer that batch's proposals. */
  batchId?: number;
};

export type SetReviewSession = Dispatch<SetStateAction<ReviewSession | null>>;

type ReviewDialogContextValue = {
  openReview: (session: { gestureIds: number[]; index?: number; batchId?: number }) => void;
  openSingleReview: (gestureId: number, batchId?: number) => void;
  openNewBatch: (initialGestureIds?: number[]) => void;
  activeGestureId: number | null;
};

const ReviewDialogContext = createContext<ReviewDialogContextValue | null>(null);

export function useReviewDialog() {
  const ctx = useContext(ReviewDialogContext);
  if (!ctx) throw new Error('useReviewDialog must be used inside ReviewDialogProvider');
  return ctx;
}

export function useOptionalReviewDialog() {
  return useContext(ReviewDialogContext);
}

/**
 * Shared overlay host for `/admin/agents`: opens the Run-First Review Dialog or the
 * `+ New Batch` picker dialog directly over whatever page is active, with zero route hops.
 */
export function ReviewDialogProvider({ children }: { children: React.ReactNode }) {
  usePreloadWhenIdle(GestureReviewDialog, StartBatchDialog);
  const [review, setReview] = useState<ReviewSession | null>(null);
  const [batchPicker, setBatchPicker] = useState<{ open: boolean; initialIds?: number[] }>({
    open: false
  });

  const openReview = useCallback(
    (session: { gestureIds: number[]; index?: number; batchId?: number }) => {
      if (session.gestureIds.length === 0) return;
      const idx = Math.max(0, Math.min(session.index ?? 0, session.gestureIds.length - 1));
      setReview({ gestureIds: session.gestureIds, index: idx, batchId: session.batchId });
    },
    []
  );

  const openSingleReview = useCallback((gestureId: number, batchId?: number) => {
    setReview({ gestureIds: [gestureId], index: 0, batchId });
  }, []);

  const openNewBatch = useCallback((initialGestureIds?: number[]) => {
    setBatchPicker({ open: true, initialIds: initialGestureIds });
  }, []);

  const activeGestureId = review ? (review.gestureIds[review.index] ?? null) : null;

  const value = useMemo<ReviewDialogContextValue>(
    () => ({ openReview, openSingleReview, openNewBatch, activeGestureId }),
    [openReview, openSingleReview, openNewBatch, activeGestureId]
  );

  return (
    <ReviewDialogContext.Provider value={value}>
      {children}
      {review ? (
        <GestureReviewDialog
          session={review}
          onSessionChange={setReview}
          onClose={() => setReview(null)}
        />
      ) : null}
      {batchPicker.open ? (
        <StartBatchDialog
          open={batchPicker.open}
          initialGestureIds={batchPicker.initialIds}
          onOpenChange={(open) => setBatchPicker((prev) => ({ ...prev, open }))}
        />
      ) : null}
    </ReviewDialogContext.Provider>
  );
}
