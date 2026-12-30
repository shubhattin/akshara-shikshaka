import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { RotateCcwIcon, Undo2Icon } from 'lucide-react';
import { WORD_BATCH_ITEM_STATUS_META } from '~/agents/word_batch';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { formatDuration, runSeconds } from '../batches/batch_format';
import { BatchStatusBadge } from '../batches/BatchStatusBadge';
import { wordCount } from '../word/review_controls';
import type { WordBatchActions } from './use_word_batch_actions';
import { CostTag } from './WordItemBadges';
import type { WordBatchItem } from './word_batch_queries';

const linkClass = 'underline decoration-dotted underline-offset-2 hover:text-primary';

const canRerun = (item: WordBatchItem) =>
  item.stuck ||
  item.status === 'failed' ||
  item.status === 'no_proposal' ||
  item.status === 'cancelled';

function ChatLink({ chatId, streaming }: { chatId: string | null; streaming: boolean }) {
  if (!chatId) return null;
  return (
    <Link to="/admin/agents/$chatId" params={{ chatId }} className={linkClass}>
      Open chat{streaming ? ' (replying)' : ''}
    </Link>
  );
}

function LessonLink({ item, children }: { item: WordBatchItem; children: ReactNode }) {
  return (
    <Link
      to="/lessons/edit/$id"
      params={{ id: String(item.text_lesson_id) }}
      target="_blank"
      title="Open the lesson in the editor"
      className={linkClass}
    >
      {children}
    </Link>
  );
}

/** What goes on first, then what needs a re-run, then the queue. */
function runOrder({ status }: WordBatchItem) {
  if (status === 'running') return 0;
  if (status === 'failed' || status === 'no_proposal') return 1;
  return status === 'cancelled' ? 2 : 3;
}

function RunRow({
  item,
  rerunPending,
  onRerun
}: {
  item: WordBatchItem;
  rerunPending: boolean;
  onRerun: () => void;
}) {
  const duration = formatDuration(runSeconds(item.started_at, item.finished_at));
  const working = (item.status === 'running' && !item.stuck) || item.chat_streaming;
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2 [contain-intrinsic-size:auto_3.5rem] [content-visibility:auto]">
      <span className="w-10 shrink-0 text-center text-xl leading-tight font-medium">
        {item.text}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
          <BatchStatusBadge
            status={item.status}
            stuck={item.stuck}
            meta={WORD_BATCH_ITEM_STATUS_META}
          />
          {working ? (
            <Spinner className="size-3 text-blue-600 dark:text-blue-400" aria-label="Working" />
          ) : null}
          <span>{item.category ?? 'Uncategorized'}</span>
          {item.attempts > 1 ? <span>attempt {item.attempts}</span> : null}
          {duration ? <span className="tabular-nums">{duration}</span> : null}
          {item.cost > 0 ? <CostTag toolCallId={null} cost={item.cost} /> : null}
          <ChatLink chatId={item.chat_id} streaming={item.chat_streaming} />
        </p>
        {item.error ? (
          <p
            className={cn(
              'text-xs break-words',
              item.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {item.error}
          </p>
        ) : null}
      </div>
      {canRerun(item) ? (
        <Button size="sm" variant="outline" disabled={rerunPending} onClick={onRerun}>
          <RotateCcwIcon />
          Re-run
        </Button>
      ) : null}
    </li>
  );
}

/** Runs going on, queued, or ended without a proposal, with the exact reason. */
export function WordRunList({
  items,
  rerunPending,
  onRerun,
  onRerunAll
}: {
  items: readonly WordBatchItem[];
  rerunPending: boolean;
  /** Run these items again */
  onRerun: (itemIds: number[]) => void;
  /** Run all of these, every issue on show, again */
  onRerunAll: (itemIds: number[]) => void;
}) {
  if (items.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        No runs going on, and none that needs a re-run.
      </p>
    );
  }
  const again = items.filter(canRerun).map((item) => item.id);
  const ordered = [...items].sort((a, b) => runOrder(a) - runOrder(b));
  return (
    <div className="flex flex-col gap-2">
      {again.length > 1 ? (
        <Button
          size="sm"
          variant="outline"
          className="self-end"
          disabled={rerunPending}
          onClick={() => onRerunAll(again)}
        >
          {rerunPending ? <Spinner className="size-3.5" /> : <RotateCcwIcon />}
          <span className="tabular-nums">Re-run all issues ({again.length})</span>
        </Button>
      ) : null}
      <ul className="flex flex-col gap-1">
        {ordered.map((item) => (
          <RunRow
            key={item.id}
            item={item}
            rerunPending={rerunPending}
            onRerun={() => onRerun([item.id])}
          />
        ))}
      </ul>
    </div>
  );
}

function DoneSummary({ item }: { item: WordBatchItem }) {
  if (item.status !== 'applied') {
    return <span>{WORD_BATCH_ITEM_STATUS_META[item.status].hint}</span>;
  }
  const saved = item.applied_word_ids?.length ?? 0;
  return (
    <span className="tabular-nums">
      <span className="font-medium text-foreground">+{wordCount(saved)}</span>
      {item.applied_revision === null ? null : ` · rev ${item.applied_revision}`}
      {item.applied_revision !== null && item.current_revision > item.applied_revision ? (
        <span title={`The lesson is at rev ${item.current_revision} now`}> · edited since</span>
      ) : null}
    </span>
  );
}

/** Lessons whose words were saved, turned down, or overtaken by another save. */
export function WordDoneList({
  items,
  actions
}: {
  items: readonly WordBatchItem[];
  actions: WordBatchActions;
}) {
  if (items.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">No lesson is done yet.</p>
    );
  }
  return (
    <ul className="grid list-none gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => {
        const pending = actions.pendingOf(item.id) !== undefined;
        return (
          <li
            key={item.id}
            className="flex min-w-0 items-start gap-3 rounded-xl border border-border/60 bg-card/40 p-3 [contain-intrinsic-size:auto_6rem] [content-visibility:auto]"
          >
            <span className="min-w-9 text-center text-2xl leading-tight font-semibold">
              {item.text}
            </span>
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1 text-xs text-muted-foreground">
              <BatchStatusBadge
                status={item.status}
                stuck={false}
                meta={WORD_BATCH_ITEM_STATUS_META}
              />
              <DoneSummary item={item} />
              <span className="flex flex-wrap gap-x-3">
                <LessonLink item={item}>Open lesson</LessonLink>
                <ChatLink chatId={item.chat_id} streaming={item.chat_streaming} />
              </span>
            </div>
            {item.status === 'applied' ? null : (
              <Button
                size="xs"
                variant="outline"
                disabled={pending}
                title="Put these words back on the Review Board"
                onClick={() => actions.restore(item.id)}
              >
                {pending ? <Spinner className="size-3" /> : <Undo2Icon />}
                Restore to review
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
