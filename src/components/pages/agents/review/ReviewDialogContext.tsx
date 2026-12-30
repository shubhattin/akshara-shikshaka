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
import type { FontFamily } from '~/state/font_families';

// Not needed to show an agents page: downloaded right after it.
const StartBatchDialog = deferredComponent(
  async () => (await import('../batches/StartBatchDialog')).StartBatchDialog
);
const StartWordBatchDialog = deferredComponent(
  async () => (await import('../word_batches/StartWordBatchDialog')).StartWordBatchDialog
);
const StartImageBatchDialog = deferredComponent(
  async () => (await import('../image_batches/StartImageBatchDialog')).StartImageBatchDialog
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
  /**
   * The font each gesture is reviewed in, by gesture id (a batch can mix scripts, and older ones
   * mix fonts). A gesture without one opens in its current font.
   */
  fonts?: Readonly<Record<number, FontFamily>>;
};

type OpenReviewInput = Omit<ReviewSession, 'index'> & { index?: number };

export type SetReviewSession = Dispatch<SetStateAction<ReviewSession | null>>;

type ReviewDialogContextValue = {
  openReview: (session: OpenReviewInput) => void;
  openSingleReview: (gestureId: number, fontFamily?: FontFamily | null) => void;
  openNewBatch: (initialGestureIds?: number[]) => void;
  openNewWordBatch: () => void;
  openNewImageBatch: () => void;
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
 * Shared overlay host for `/admin/agents`: opens the Run-First Review Dialog or a
 * `+ New Batch` picker dialog (gestures, lessons or words) directly over whatever page is active, with zero route hops.
 */
export function ReviewDialogProvider({ children }: { children: React.ReactNode }) {
  usePreloadWhenIdle(
    GestureReviewDialog,
    StartBatchDialog,
    StartWordBatchDialog,
    StartImageBatchDialog
  );
  const [review, setReview] = useState<ReviewSession | null>(null);
  const [batchPicker, setBatchPicker] = useState<{ open: boolean; initialIds?: number[] }>({
    open: false
  });
  const [wordPickerOpen, setWordPickerOpen] = useState(false);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);

  const openReview = useCallback((session: OpenReviewInput) => {
    if (session.gestureIds.length === 0) return;
    const index = Math.max(0, Math.min(session.index ?? 0, session.gestureIds.length - 1));
    setReview({ ...session, index });
  }, []);

  const openSingleReview = useCallback((gestureId: number, fontFamily?: FontFamily | null) => {
    setReview({
      gestureIds: [gestureId],
      index: 0,
      fonts: fontFamily ? { [gestureId]: fontFamily } : undefined
    });
  }, []);

  const openNewBatch = useCallback((initialGestureIds?: number[]) => {
    setBatchPicker({ open: true, initialIds: initialGestureIds });
  }, []);

  const openNewWordBatch = useCallback(() => setWordPickerOpen(true), []);
  const openNewImageBatch = useCallback(() => setImagePickerOpen(true), []);

  const activeGestureId = review ? (review.gestureIds[review.index] ?? null) : null;

  const value = useMemo<ReviewDialogContextValue>(
    () => ({
      openReview,
      openSingleReview,
      openNewBatch,
      openNewWordBatch,
      openNewImageBatch,
      activeGestureId
    }),
    [
      openReview,
      openSingleReview,
      openNewBatch,
      openNewWordBatch,
      openNewImageBatch,
      activeGestureId
    ]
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
      {wordPickerOpen ? <StartWordBatchDialog open onOpenChange={setWordPickerOpen} /> : null}
      {imagePickerOpen ? <StartImageBatchDialog open onOpenChange={setImagePickerOpen} /> : null}
    </ReviewDialogContext.Provider>
  );
}
