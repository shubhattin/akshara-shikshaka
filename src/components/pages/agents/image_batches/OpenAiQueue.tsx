import type { ReactNode } from 'react';
import { RefreshCwIcon, SendIcon } from 'lucide-react';
import { IMAGE_BATCH_QUIET_FLUSH_SECONDS } from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { timeAgo } from '../gesture_hub/time';
import { imageCount, nextCheckLabel } from './image_batch_filters';
import type { ActiveOpenAiBatch } from './image_batch_queries';
import { OpenAiStatusBadge } from './ImageJobBadges';
import type { OpenAiQueueActions } from './use_openai_queue';

/** The OpenAI Batch queue, as the list of batches and the page of one batch show it. */

type OpenAiBatch = ActiveOpenAiBatch & {
  /** Only on the page of a batch, which also lists those that are over */
  error?: string | null;
  finished_at?: Date | string | null;
};

/** Not at OpenAI yet, or over: nothing to look at. */
const canCheck = ({ status, openai_batch_id }: OpenAiBatch) =>
  openai_batch_id !== null && !['completed', 'failed', 'expired', 'cancelled'].includes(status);

function OpenAiBatchLine({ batch, actions }: { batch: OpenAiBatch; actions: OpenAiQueueActions }) {
  const checking = actions.checking === batch.id;
  const nextCheck = canCheck(batch) ? nextCheckLabel(batch.next_poll_at) : null;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs text-muted-foreground first:pt-0 last:pb-0">
      <OpenAiStatusBadge status={batch.status} />
      <span className="tabular-nums">
        <span className="font-medium text-foreground">{batch.completed_count}</span>/
        {batch.request_count} done
        {batch.failed_count > 0 ? (
          <span className="text-destructive"> · {batch.failed_count} failed</span>
        ) : null}
      </span>
      <span>
        {batch.finished_at
          ? `finished ${timeAgo(batch.finished_at)}`
          : `sent ${timeAgo(batch.created_at)}`}
      </span>
      {nextCheck ? <span>next check {nextCheck}</span> : null}
      {batch.openai_batch_id ? (
        <code
          translate="no"
          title={batch.openai_batch_id}
          className="max-w-40 truncate font-mono text-[10px] opacity-70 max-sm:hidden"
        >
          {batch.openai_batch_id}
        </code>
      ) : null}
      {canCheck(batch) ? (
        <Button
          size="xs"
          variant="outline"
          className="ml-auto"
          disabled={actions.checking !== null}
          onClick={() => actions.check(batch.id)}
        >
          <RefreshCwIcon className={cn(checking && 'animate-spin motion-reduce:animate-none')} />
          {checking ? 'Checking…' : 'Check status'}
        </Button>
      ) : null}
      {batch.error ? <p className="w-full break-words text-destructive">{batch.error}</p> : null}
    </li>
  );
}

export function OpenAiQueue({
  staged,
  batches,
  actions,
  sendLabel,
  onSend,
  children
}: {
  /** Images waiting to be sent */
  staged: number;
  batches: readonly OpenAiBatch[];
  actions: OpenAiQueueActions;
  sendLabel: string;
  onSend: () => void;
  /** Said below, about the whole queue */
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="OpenAI Batch queue"
      className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-muted/30 p-3"
    >
      {staged > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-60 flex-1 text-xs text-pretty text-muted-foreground">
            <span className="text-sm font-medium text-foreground tabular-nums">
              {imageCount(staged)} staged for OpenAI.
            </span>{' '}
            Sent together once enough are waiting, or {IMAGE_BATCH_QUIET_FLUSH_SECONDS / 60}
            {'\u00a0'}minutes after the last one was added.
          </p>
          <Button size="sm" variant="outline" disabled={actions.flushing} onClick={onSend}>
            {actions.flushing ? <Spinner className="size-3.5" /> : <SendIcon />}
            {sendLabel}
          </Button>
        </div>
      ) : null}
      {batches.length > 0 ? (
        <ul
          aria-label="OpenAI batches"
          className={cn(
            'divide-y divide-border/60',
            staged > 0 && 'border-t border-border/60 pt-2'
          )}
        >
          {batches.map((batch) => (
            <OpenAiBatchLine key={batch.id} batch={batch} actions={actions} />
          ))}
        </ul>
      ) : null}
      {children}
    </section>
  );
}
