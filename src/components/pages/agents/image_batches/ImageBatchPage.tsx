import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeftIcon, CheckCheckIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { IMAGE_BATCH_POLL_NOTICE } from '~/agents/image_batch';
import { LipiSearchInput, useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { get_lang_from_id } from '~/state/lang_list';
import { BatchStatePill } from '../batches/BatchStatePill';
import { BatchTitleEditor } from '../batches/BatchTitleEditor';
import { InfoPopover } from '../batches/InfoPopover';
import { useSearchTokens } from '../batches/use_batch_search';
import { timeAgo } from '../gesture_hub/time';
import { MobileHistoryButton } from '../sidebar/AgentsSidebar';
import { ConfirmDialog } from '../word_batches/ConfirmDialog';
import {
  activeCount,
  asBatchState,
  autoTab,
  canBulkApprove,
  formatImageCost,
  imageCount,
  pollInterval,
  tabOfStatus,
  wordMatches,
  type WorkspaceTab
} from './image_batch_filters';
import { invalidateImageJobs, type ImageBatchDetail, type ImageJob } from './image_batch_queries';
import { advanceAfterSettle, byQueueOrder, type ImageReviewSession } from './image_review';
import { ImageBatchReviewDialog } from './ImageBatchReviewDialog';
import { AutoApplyPill, ImageBatchProgress, TransportPill } from './ImageJobBadges';
import { ImageJobGrid } from './ImageJobGrid';
import { ImageJobRows, RetryBar } from './ImageJobRows';
import { SurfaceToggle, useSurface, type Surface } from './ImageSurface';
import { OpenAiQueue } from './OpenAiQueue';
import { useImageJobActions, type ImageJobActions } from './use_image_job_actions';
import { useOpenAiQueueActions } from './use_openai_queue';

const TABS = [
  { value: 'review', label: 'Review' },
  { value: 'done', label: 'Applied & Done' },
  { value: 'queue', label: 'Queue & Issues' }
] as const satisfies { value: WorkspaceTab; label: string }[];

function useImageBatch(batchId: number) {
  const trpc = useTRPC();
  return useQuery(
    trpc.agents.get_image_batch.queryOptions(
      { batch_id: batchId },
      {
        retry: false,
        staleTime: 5000,
        refetchInterval: ({ state: { data } }) => (data ? pollInterval(data.counts) : false)
      }
    )
  );
}

function BatchHeader({ batch, counts }: Pick<ImageBatchDetail, 'batch' | 'counts'>) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<'cancel' | 'delete' | null>(null);
  const { image_config: config } = batch;
  const batchId = batch.id;
  const refresh = () => invalidateImageJobs(queryClient, trpc);

  const rename_mut = useMutation(
    trpc.agents.rename_image_batch.mutationOptions({
      onSuccess: () => {
        refresh();
        toast.success('Batch renamed');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const cancel_mut = useMutation(
    trpc.agents.cancel_image_batch.mutationOptions({
      onSuccess: () => {
        refresh();
        setConfirm(null);
        toast.success('Batch cancelled');
      },
      onError: (error) => toast.error(error.message)
    })
  );
  const delete_mut = useMutation(
    trpc.agents.delete_image_batch.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_image_batches.queryKey() });
        void queryClient.invalidateQueries(trpc.agents.image_batch_picker_words.pathFilter());
        toast.success('Batch deleted');
        void navigate({ to: '/admin/agents/batches', search: { kind: 'images' } });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  return (
    <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
      <MobileHistoryButton />
      <Button
        render={<Link to="/admin/agents/batches" search={{ kind: 'images' }} />}
        nativeButton={false}
        size="icon-sm"
        variant="ghost"
        aria-label="Back to image batches"
        title="Back to image batches"
      >
        <ArrowLeftIcon />
      </Button>
      <BatchTitleEditor
        batchId={batchId}
        title={batch.title}
        pending={rename_mut.isPending}
        onRename={(title, done) =>
          rename_mut.mutate({ batch_id: batchId, title }, { onSuccess: done })
        }
      />
      <TransportPill transport={config.transport} className="max-lg:hidden" />
      {batch.auto_apply ? <AutoApplyPill className="max-sm:hidden" /> : null}
      <BatchStatePill batch={asBatchState({ ...counts, cancelled_at: batch.cancelled_at })} />
      <InfoPopover
        label="Details of this batch"
        rows={[
          { label: 'Model', value: batch.model },
          {
            label: 'Generated by',
            value: config.transport === 'instant' ? 'Instant' : 'OpenAI Batch API'
          },
          config.lang_id != null && { label: 'Language', value: get_lang_from_id(config.lang_id) },
          { label: 'Auto-apply', value: batch.auto_apply ? 'On' : 'Off' },
          {
            label: 'Reuse across lessons',
            value: config.reuse_cross_lesson_images ? 'On' : 'Off'
          },
          { label: 'Skip letter plaques', value: config.skip_plaques ? 'On' : 'Off' },
          { label: 'Started by', value: batch.user_name ?? 'Admin' },
          { label: 'Created', value: new Date(batch.created_at).toLocaleString() },
          batch.cancelled_at && {
            label: 'Cancelled',
            value: new Date(batch.cancelled_at).toLocaleString()
          }
        ]}
      />
      {activeCount(counts) > 0 ? (
        <Button size="sm" variant="destructive" onClick={() => setConfirm('cancel')}>
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:text-destructive"
          onClick={() => setConfirm('delete')}
        >
          <Trash2Icon />
          Delete
        </Button>
      )}
      <ConfirmDialog
        open={confirm === 'cancel'}
        title="Cancel this batch?"
        description="Images not sent yet are dropped, and OpenAI is asked to stop the rest. Images that still arrive are paid for already: they wait for your review."
        cancelLabel="Keep going"
        actionLabel="Cancel batch"
        destructive
        pending={cancel_mut.isPending}
        onConfirm={() => cancel_mut.mutate({ batch_id: batchId })}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        title="Delete this batch?"
        description={
          counts.ready_for_review > 0
            ? `Its ${imageCount(counts.ready_for_review)} still to review ${counts.ready_for_review === 1 ? 'is' : 'are'} deleted too. Images on lessons stay. This cannot be undone.`
            : 'Images on lessons stay. This cannot be undone.'
        }
        cancelLabel="Keep batch"
        actionLabel="Delete batch"
        destructive
        pending={delete_mut.isPending}
        onConfirm={() => delete_mut.mutate({ batch_id: batchId })}
        onClose={() => setConfirm(null)}
      />
    </header>
  );
}

function BatchSummary({ batch, counts }: Pick<ImageBatchDetail, 'batch' | 'counts'>) {
  return (
    <section
      aria-label="Progress"
      className="flex flex-col gap-2 rounded-xl border border-border/70 p-3"
    >
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        <span>
          <span className="font-medium text-foreground">{counts.total - activeCount(counts)}</span>/
          {imageCount(counts.total)} finished
        </span>
        <span>
          <span className="font-medium text-foreground">{formatImageCost(counts.cost)}</span> spent
        </span>
        <span className="ml-auto">{timeAgo(batch.created_at)}</span>
      </p>
      <ImageBatchProgress counts={counts} />
    </section>
  );
}

/** This batch's images waiting for OpenAI, and the OpenAI batches they went out with. */
function BatchQueue({ data }: { data: ImageBatchDetail }) {
  const actions = useOpenAiQueueActions();
  const { batch, counts, openai_batches } = data;
  if (counts.staged === 0 && openai_batches.length === 0) return null;
  return (
    <OpenAiQueue
      staged={counts.staged}
      batches={openai_batches}
      actions={actions}
      sendLabel="Send staged now"
      onSend={() => actions.flush(batch.id)}
    >
      {counts.staged + counts.submitted > 0 ? (
        <p className="text-xs text-pretty text-muted-foreground">{IMAGE_BATCH_POLL_NOTICE}</p>
      ) : null}
    </OpenAiQueue>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="py-10 text-center text-sm text-muted-foreground">{children}</p>;
}

type TabProps = {
  jobs: readonly ImageJob[];
  /** Jobs on this tab, before the search */
  total: number;
  actions: ImageJobActions;
  /** Open one image, to step through these */
  onOpen: (jobIds: number[], jobId: number) => void;
};

function ReviewTab({
  jobs,
  total,
  actions,
  onOpen,
  surface,
  active
}: TabProps & { surface: Surface; active: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const { bulk } = actions;
  if (jobs.length === 0) {
    if (total > 0) return <Empty>No image to review matches this search.</Empty>;
    return (
      <Empty>
        {active
          ? 'Nothing to review yet. Images show up here as they are made.'
          : 'Nothing left to review.'}
      </Empty>
    );
  }
  const ready = jobs.filter(canBulkApprove).map((job) => job.id);
  const flagged = jobs.length - ready.length;
  const overwritten = jobs.filter(
    (job) => canBulkApprove(job) && job.current_image_s3_key !== null
  ).length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground" aria-live="polite">
          {bulk ? (
            <span className="tabular-nums">
              Applying {bulk.done} of {bulk.total}…
            </span>
          ) : flagged > 0 ? (
            `${imageCount(flagged)} with a note: look at ${flagged === 1 ? 'it' : 'them'} one by one.`
          ) : (
            'Click an image to review it by keyboard.'
          )}
        </p>
        <Button
          size="sm"
          disabled={ready.length === 0 || bulk !== null}
          onClick={() => setConfirming(true)}
        >
          {bulk ? <Spinner className="size-3.5" /> : <CheckCheckIcon />}
          <span className="tabular-nums">
            {jobs.length === total ? 'Approve all ready' : 'Approve all shown'} ({ready.length})
          </span>
        </Button>
      </div>
      <ImageJobGrid
        jobs={jobs}
        surface={surface}
        actions={actions}
        onOpen={(jobId) =>
          onOpen(
            jobs.map((job) => job.id),
            jobId
          )
        }
      />
      <ConfirmDialog
        open={confirming}
        title={`Apply ${imageCount(ready.length)}?`}
        description={
          overwritten > 0
            ? `They go live on their lessons at once, and replace the image of ${overwritten} ${overwritten === 1 ? 'word' : 'words'}.`
            : 'They go live on their lessons at once.'
        }
        actionLabel="Approve & apply"
        onConfirm={() => {
          setConfirming(false);
          void actions.approveAll(ready);
        }}
        onClose={() => setConfirming(false)}
      />
    </div>
  );
}

function useRetry() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.agents.retry_image_batch_jobs.mutationOptions({
      onSuccess: ({ requeued, skipped_active }) => {
        invalidateImageJobs(queryClient, trpc);
        toast.success(`Queued ${imageCount(requeued)} again`, {
          description:
            skipped_active > 0
              ? `${skipped_active} skipped: another image of the word is on its way`
              : undefined
        });
      },
      onError: (error) => toast.error(error.message)
    })
  );
}

function DoneTab({
  jobs,
  total,
  actions,
  onOpen,
  surface,
  batchId
}: TabProps & { surface: Surface; batchId: number }) {
  const retry_mut = useRetry();
  if (jobs.length === 0) {
    return <Empty>{total > 0 ? 'No image matches this search.' : 'No image is done yet.'}</Empty>;
  }
  const gallery = jobs.filter((job) => job.status === 'applied');
  const dropped = jobs.filter((job) => job.status !== 'applied');
  const openIn = (list: readonly ImageJob[]) => (jobId: number) =>
    onOpen(
      list.map((job) => job.id),
      jobId
    );
  return (
    <div className="flex flex-col gap-6">
      {gallery.length > 0 ? (
        <ImageJobGrid jobs={gallery} surface={surface} actions={actions} onOpen={openIn(gallery)} />
      ) : null}
      {dropped.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">
              Not applied{' '}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {dropped.length}
              </span>
            </h2>
            <RetryBar
              label={(count) => `Resume ${count} cancelled`}
              jobs={dropped}
              pending={retry_mut.isPending ? (retry_mut.variables?.transport ?? null) : null}
              onRetry={(job_ids, transport, allow_uncertain_submissions) =>
                retry_mut.mutate({
                  batch_id: batchId,
                  job_ids,
                  transport,
                  allow_uncertain_submissions
                })
              }
            />
          </div>
          <ImageJobRows
            label="Rejected and cancelled images"
            jobs={dropped}
            actions={actions}
            onOpen={openIn(dropped)}
          />
        </section>
      ) : null}
    </div>
  );
}

function QueueTab({ jobs, total, actions, onOpen, batchId }: TabProps & { batchId: number }) {
  const retry_mut = useRetry();
  if (jobs.length === 0) {
    return (
      <Empty>
        {total > 0
          ? 'No image matches this search.'
          : 'Nothing on its way, and nothing that needs a retry.'}
      </Empty>
    );
  }
  const ordered = [...jobs].sort(byQueueOrder);
  return (
    <div className="flex flex-col gap-2">
      <RetryBar
        label={(count) => `Retry ${count} failed`}
        jobs={ordered}
        pending={retry_mut.isPending ? (retry_mut.variables?.transport ?? null) : null}
        onRetry={(job_ids, transport, allow_uncertain_submissions) =>
          retry_mut.mutate({ batch_id: batchId, job_ids, transport, allow_uncertain_submissions })
        }
      />
      <ImageJobRows
        label="Images on their way or failed"
        jobs={ordered}
        actions={actions}
        onOpen={(jobId) =>
          onOpen(
            ordered.filter((job) => job.status === 'failed' || job.stuck).map((job) => job.id),
            jobId
          )
        }
      />
    </div>
  );
}

function ImageBatchWorkspace({
  data,
  refreshing
}: {
  data: ImageBatchDetail;
  refreshing: boolean;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { batch, counts, jobs } = data;
  const batchId = batch.id;

  /** Null follows the batch: to the review as soon as there is something in it */
  const [pickedTab, setPickedTab] = useState<WorkspaceTab | null>(null);
  const [sawReview, setSawReview] = useState(false);
  if (counts.ready_for_review > 0 && !sawReview) setSawReview(true);
  const tab = pickedTab ?? autoTab(counts, batch.auto_apply, sawReview);

  const [query, setQuery] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(query, typing.enabled ? typing.script : null);
  const [surface, setSurface] = useSurface();

  const [session, setSession] = useState<ImageReviewSession | null>(null);
  const actions = useImageJobActions(batchId, ({ jobId, from, statusOf }) =>
    setSession((prev) => advanceAfterSettle(prev, jobId, from, statusOf))
  );

  const shown = jobs.filter((job) =>
    wordMatches(
      {
        word: job.word_snapshot,
        text_en: job.text_en_snapshot,
        lesson_text: job.lesson_text,
        lesson_text_key: job.lesson_text_key
      },
      tokens
    )
  );
  const tabProps = (value: WorkspaceTab) => ({
    jobs: shown.filter((job) => tabOfStatus(job.status) === value),
    total: jobs.filter((job) => tabOfStatus(job.status) === value).length,
    actions,
    onOpen: (jobIds: number[], jobId: number) => setSession({ jobIds, jobId })
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <BatchHeader batch={batch} counts={counts} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-4">
          <BatchSummary batch={batch} counts={counts} />
          <BatchQueue data={data} />

          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={tab}
              onValueChange={(value) =>
                setPickedTab(TABS.find((option) => option.value === value)?.value ?? null)
              }
            >
              <TabsList aria-label="Images of this batch">
                {TABS.map(({ value, label }) => (
                  <TabsTrigger key={value} value={value}>
                    {label}
                    <span
                      className={cn(
                        'ml-1 text-xs tabular-nums',
                        value === 'queue' && counts.failed > 0
                          ? 'text-destructive'
                          : 'text-muted-foreground'
                      )}
                    >
                      {tabProps(value).jobs.length}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <LipiSearchInput
              value={query}
              onChange={setQuery}
              typing={typing}
              placeholder="Find a word, meaning or lesson…"
              className="min-w-52 flex-1"
            />
            {tab === 'queue' ? null : <SurfaceToggle surface={surface} onChange={setSurface} />}
            <Button
              size="icon-sm"
              variant="outline"
              aria-label="Refresh batch"
              title="Refresh the batch"
              onClick={() => invalidateImageJobs(queryClient, trpc)}
            >
              <RefreshCwIcon
                className={cn(refreshing && 'animate-spin motion-reduce:animate-none')}
              />
            </Button>
          </div>

          {tab === 'review' ? (
            <ReviewTab {...tabProps('review')} surface={surface} active={activeCount(counts) > 0} />
          ) : tab === 'done' ? (
            <DoneTab {...tabProps('done')} surface={surface} batchId={batchId} />
          ) : (
            <QueueTab {...tabProps('queue')} batchId={batchId} />
          )}
        </div>
      </div>

      {session ? (
        <ImageBatchReviewDialog
          session={session}
          job={jobs.find((job) => job.id === session.jobId)}
          statusOf={(jobId) => jobs.find((job) => job.id === jobId)?.status}
          actions={actions}
          surface={surface}
          onSurfaceChange={setSurface}
          onStep={(jobId) => setSession({ ...session, jobId })}
          onClose={() => setSession(null)}
        />
      ) : null}
    </div>
  );
}

/** An image batch: what to review, what is on its lessons, and what is on its way or went wrong. */
export function ImageBatchPage({ batchId }: { batchId: number }) {
  const batch_q = useImageBatch(batchId);
  // a failed poll keeps what is on show
  if (batch_q.data) {
    return <ImageBatchWorkspace data={batch_q.data} refreshing={batch_q.isFetching} />;
  }
  if (batch_q.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
        {batch_q.error.message}
        <Button
          render={<Link to="/admin/agents/batches" search={{ kind: 'images' }} />}
          nativeButton={false}
          size="sm"
          variant="outline"
        >
          <ArrowLeftIcon />
          Image batches
        </Button>
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
