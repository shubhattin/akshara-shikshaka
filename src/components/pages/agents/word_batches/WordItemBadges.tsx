import { CopyIcon, TriangleAlertIcon, ZapIcon } from 'lucide-react';
import { PLAQUE_FALLBACK_TOOL_CALL_ID, SANKHYA_SEED_TOOL_CALL_ID } from '~/agents/word_batch';
import { Spinner } from '~/components/ui/spinner';
import { formatUsd } from '../batches/batch_format';
import { Badge } from '../word/ProposalWordRow';
import { lessonListLabel, type siblingOverlaps } from './word_review';

/** How a proposal was made without an agent; null when one made it. */
function madeWithoutAgent(toolCallId: string | null) {
  if (toolCallId === SANKHYA_SEED_TOOL_CALL_ID) {
    return { label: 'Saṅkhyā · $0', title: 'The number words, from a list' };
  }
  if (toolCallId === PLAQUE_FALLBACK_TOOL_CALL_ID) {
    return {
      label: 'Plaque · $0',
      title: 'The dictionary has no word for it: a plaque of the letter'
    };
  }
  return null;
}

/** What the proposal cost, or that it was made without an agent. */
export function CostTag({ toolCallId, cost }: { toolCallId: string | null; cost: number }) {
  const made = madeWithoutAgent(toolCallId);
  if (!made) {
    return (
      <span title="Cost of its runs" className="text-xs text-muted-foreground tabular-nums">
        {formatUsd(cost)}
      </span>
    );
  }
  return (
    <span
      title={made.title}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-emerald-500/40 px-1.5 py-px text-[11px] leading-4 font-medium text-emerald-700 dark:text-emerald-400"
    >
      <ZapIcon className="size-2.5" aria-hidden />
      {made.label}
    </span>
  );
}

export function ConflictBadge() {
  return (
    <Badge tone="warn" title="The lesson was edited since this run: compare before accepting">
      <TriangleAlertIcon className="mr-1 mb-0.5 inline size-3" aria-hidden />
      Revision conflict
    </Badge>
  );
}

/** Recommended words that other lessons of the batch propose too. */
export function OverlapBadge({ overlaps }: { overlaps: ReturnType<typeof siblingOverlaps> }) {
  if (overlaps.length === 0) return null;
  return (
    <Badge
      title={overlaps
        .map(({ word, lessons }) => `${word}: also proposed in ${lessonListLabel(lessons, 6)}`)
        .join('\n')}
    >
      <CopyIcon className="mr-1 mb-0.5 inline size-3" aria-hidden />
      Sibling overlap
      {overlaps.length > 1 ? ` (${overlaps.length})` : ''}
    </Badge>
  );
}

/** A steered chat is replying: its next proposal replaces this one. */
export function RevisingBadge() {
  return (
    <span
      role="status"
      title="The agent is revising these words; its next proposal replaces them"
      className="inline-flex items-center gap-1 rounded-md border border-primary/40 px-1.5 py-px text-[11px] leading-4 font-medium text-primary"
    >
      <Spinner className="size-2.5" />
      Revising…
    </span>
  );
}
