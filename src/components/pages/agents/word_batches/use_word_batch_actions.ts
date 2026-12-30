import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { BatchItemStatus } from '~/agents/batch';
import { useRefreshLesson } from '../lesson_hub/use_refresh_lesson';
import {
  batchInput,
  invalidateCoupledImages,
  invalidateProposals,
  invalidateWordBatch,
  type BulkAccepted,
  type WordBatchDetail,
  type WordBatchProposal
} from './word_batch_queries';
import { savedSummary, type ReviewPlan } from './word_review';

type PendingAction = 'accept' | 'reject' | 'restore';

/** Items saved per request: a request for hundreds of lessons would outlive its function. */
const BULK_CHUNK = 20;

/** Away from the review dialog's options and Accept button, which toasts at the bottom would cover. */
const TOAST = { position: 'top-left' } as const;

/** The batch with one item in another state, until the refetch says so too. */
function withStatus(batch: WordBatchDetail, itemId: number, status: BatchItemStatus) {
  const before = batch.items.find((item) => item.id === itemId)?.status;
  if (!before || before === status) return batch;
  return {
    ...batch,
    counts: {
      ...batch.counts,
      [before]: batch.counts[before] - 1,
      [status]: batch.counts[status] + 1
    },
    items: batch.items.map((item) =>
      item.id === itemId ? { ...item, status, revision_conflict: false } : item
    )
  };
}

export type BulkAcceptTarget = {
  item_id: number;
  expected_tool_call_id: string | null;
};

type BulkResult = {
  accepted: BulkAccepted['accepted'];
  conflicts: BulkAccepted['conflicts'];
  skipped: BulkAccepted['skipped'];
  /** Why it stopped before the end; what came before is saved */
  error: string | null;
};

/** Send the items a part at a time; a failing request keeps what the ones before it saved. */
async function acceptInChunks(
  targets: readonly BulkAcceptTarget[],
  send: (items: BulkAcceptTarget[]) => Promise<BulkAccepted>,
  onProgress: (done: number) => void
): Promise<BulkResult> {
  const result: BulkResult = { accepted: [], conflicts: [], skipped: [], error: null };
  for (let start = 0; start < targets.length; start += BULK_CHUNK) {
    const chunk = targets.slice(start, start + BULK_CHUNK);
    try {
      const { accepted, conflicts, skipped } = await send(chunk);
      result.accepted.push(...accepted);
      result.conflicts.push(...conflicts);
      result.skipped.push(...skipped);
    } catch (error) {
      result.error = error instanceof Error ? error.message : 'The request failed';
      return result;
    }
    onProgress(start + chunk.length);
  }
  return result;
}

function reportBulk({ accepted, conflicts, skipped, error }: BulkResult, total: number) {
  const summary = [
    `Accepted ${accepted.length} of ${total}`,
    conflicts.length > 0 && `${conflicts.length} changed since loaded`,
    skipped.length > 0 && `${skipped.length} skipped`
  ]
    .filter(Boolean)
    .join(' · ');
  const [left] = [...skipped, ...conflicts];
  if (error) toast.error(`${summary} · stopped`, { description: error });
  else if (left) toast.warning(summary, { description: left.reason });
  else toast.success(summary);
}

/**
 * Accept, reject and restore lessons of a word batch. An item leaves the board the moment its save
 * answers, so a second press never sends it again; several can be on their way at once.
 */
export function useWordBatchActions(
  batchId: number,
  /** A lesson was accepted or rejected; `isWaiting` tells which are still to review */
  onSettled: (itemId: number, isWaiting: (itemId: number) => boolean) => void
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refreshLesson = useRefreshLesson();
  const batchKey = trpc.agents.get_word_batch.queryKey(batchInput(batchId));
  const [pending, setPending] = useState<Readonly<Record<number, PendingAction>>>({});
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);

  const begin = (itemId: number, action: PendingAction) =>
    setPending((prev) => ({ ...prev, [itemId]: action }));
  const end = (itemId: number) =>
    setPending((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => Number(id) !== itemId))
    );

  const batchNow = () => queryClient.getQueryData(batchKey);
  const textOf = (itemId: number) =>
    batchNow()?.items.find((item) => item.id === itemId)?.text ?? 'the lesson';
  const settle = (itemId: number, status: BatchItemStatus) => {
    queryClient.setQueryData(batchKey, (batch) => batch && withStatus(batch, itemId, status));
    void invalidateWordBatch(queryClient, trpc, batchId);
    const waiting = new Set(
      batchNow()?.items.flatMap((item) => (item.status === 'proposed' ? [item.id] : []))
    );
    onSettled(itemId, (id) => waiting.has(id));
  };
  const refetchAll = () => {
    void invalidateWordBatch(queryClient, trpc, batchId);
    void invalidateProposals(queryClient, trpc, batchId);
  };
  /** It may have failed because what is shown here is out of date. */
  const failed = (error: { message: string }) => {
    toast.error(error.message, TOAST);
    refetchAll();
  };

  // `mutate` is stable where the mutation's object is new each render: the board keeps its memo
  const { mutate: sendAccept } = useMutation(
    trpc.agents.accept_word_batch_item.mutationOptions({
      onSuccess: (result) => {
        toast.success(`Saved words to ${textOf(result.item_id)}`, {
          ...TOAST,
          duration: 2000,
          description: savedSummary(result)
        });
        refreshLesson(result.lesson_id, result.revision);
        settle(result.item_id, 'applied');
      },
      onError: failed,
      onSettled: (_result, _error, { item_id }) => end(item_id)
    })
  );
  const { mutate: sendRestore } = useMutation(
    trpc.agents.restore_word_batch_item.mutationOptions({
      onMutate: ({ item_id }) => begin(item_id, 'restore'),
      onSuccess: (_result, { item_id }) => {
        toast.success(`${textOf(item_id)} is back to review`, TOAST);
        refetchAll();
      },
      onError: failed,
      onSettled: (_result, _error, { item_id }) => end(item_id)
    })
  );
  const { mutate: sendReject } = useMutation(
    trpc.agents.reject_word_batch_item.mutationOptions({
      onMutate: ({ item_id }) => begin(item_id, 'reject'),
      onSuccess: (_result, { item_id }) => {
        toast.success(`Rejected the words for ${textOf(item_id)}`, {
          ...TOAST,
          action: { label: 'Undo', onClick: () => sendRestore({ item_id }) }
        });
        settle(item_id, 'rejected');
      },
      onError: failed,
      onSettled: (_result, _error, { item_id }) => end(item_id)
    })
  );
  const { mutateAsync: sendBulk } = useMutation(
    trpc.agents.bulk_accept_word_batch_items.mutationOptions()
  );

  /**
   * Save the words picked for one lesson, for the very proposal on show. `overrideRevision` saves
   * although the lesson was edited since the run, pinning `expected_revision` so the server still
   * verifies under its row lock that nothing changed after what the admin just compared.
   */
  const accept = (
    row: Pick<WordBatchProposal, 'id' | 'tool_call_id' | 'current_revision'>,
    { words, mode }: Pick<ReviewPlan, 'words' | 'mode'>,
    options: { reuseMedia: boolean; overrideRevision?: boolean }
  ) => {
    const { reuseMedia, overrideRevision = false } = options;
    begin(row.id, 'accept');
    sendAccept({
      item_id: row.id,
      words,
      mode,
      reuse_cross_lesson_media: reuseMedia,
      force_override_revision: overrideRevision,
      expected_revision: overrideRevision ? row.current_revision : undefined,
      expected_tool_call_id: row.tool_call_id
    });
  };

  /** Accept the recommended words of these lessons, a part at a time. */
  const acceptAll = async (targets: readonly BulkAcceptTarget[]) => {
    setBulk({ done: 0, total: targets.length });
    const result = await acceptInChunks(
      targets,
      (items) => sendBulk({ batch_id: batchId, items }),
      (done) => setBulk({ done, total: targets.length })
    );
    setBulk(null);
    for (const { lesson_id, revision } of result.accepted) refreshLesson(lesson_id, revision);
    refetchAll();
    reportBulk(result, targets.length);
    return result.accepted.map(({ item_id }) => item_id);
  };

  return {
    pendingOf: (itemId: number): PendingAction | undefined => pending[itemId],
    bulk,
    accept,
    reject: (itemId: number) => sendReject({ item_id: itemId }),
    restore: (itemId: number) => sendRestore({ item_id: itemId }),
    acceptAll
  };
}

export type WordBatchActions = ReturnType<typeof useWordBatchActions>;

/** What an image action is about: a picture, or a word that has none yet. */
export type ImageActionKey = `job:${number}` | `word:${number}:${string}`;

/**
 * Make, remake and discard pictures of proposed words. Each stays pending until what it changed is
 * on show, so its buttons cannot be pressed twice.
 */
export function useCoupledImageActions(
  batchId: number,
  /** The picture is made again: what was decided about the old one no longer counts */
  onRemade: (jobId: number) => void
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<ImageActionKey>>(new Set());
  const begin = (key: ImageActionKey) => setPending((prev) => new Set(prev).add(key));
  const end = (key: ImageActionKey) =>
    setPending((prev) => new Set([...prev].filter((other) => other !== key)));
  const refresh = () => invalidateCoupledImages(queryClient, trpc, batchId);
  /** It may have failed because the picture is not what is shown here any more. */
  const failed = (error: { message: string }) => {
    toast.error(error.message, TOAST);
    return refresh();
  };

  const { mutate: enqueue } = useMutation(
    trpc.agents.enqueue_coupled_word_image.mutationOptions({
      onMutate: ({ item_id, word }) => begin(`word:${item_id}:${word}`),
      onSuccess: refresh,
      onError: failed,
      onSettled: (_result, _error, { item_id, word }) => end(`word:${item_id}:${word}`)
    })
  );
  const { mutate: regenerate } = useMutation(
    trpc.agents.regenerate_image_job.mutationOptions({
      onMutate: ({ job_id }) => begin(`job:${job_id}`),
      onSuccess: (_result, { job_id }) => {
        onRemade(job_id);
        return refresh();
      },
      onError: failed,
      onSettled: (_result, _error, { job_id }) => end(`job:${job_id}`)
    })
  );
  const { mutate: discard } = useMutation(
    trpc.agents.reject_image_job.mutationOptions({
      onMutate: ({ job_id }) => begin(`job:${job_id}`),
      onSuccess: refresh,
      onError: failed,
      onSettled: (_result, _error, { job_id }) => end(`job:${job_id}`)
    })
  );

  return {
    isPending: (key: ImageActionKey) => pending.has(key),
    enqueue,
    regenerate,
    discard: (jobId: number) => discard({ job_id: jobId })
  };
}

export type CoupledImageActions = ReturnType<typeof useCoupledImageActions>;
