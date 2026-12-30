import { useState } from 'react';
import {
  CheckIcon,
  ExpandIcon,
  FlowerIcon,
  ImageIcon,
  RecycleIcon,
  StepForwardIcon,
  Volume2Icon
} from 'lucide-react';
import { WORD_IMAGE_JOB_STATUS_META } from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { highlightAksharaClusters } from '~/util/akshara_matcher';
import type { ProposalRow } from '../word/proposal_words';
import { blockedReason, wordCount } from '../word/review_controls';
import { ConfirmDialog } from './ConfirmDialog';
import type { ImageSlot } from './coupled_image';
import { CoupledImageThumb, ImageStatusDot } from './CoupledImageThumb';
import type { BulkAcceptTarget, WordBatchActions } from './use_word_batch_actions';
import { ConflictBadge, CostTag, OverlapBadge, RevisingBadge } from './WordItemBadges';
import type { WordBatchDetail, WordBatchItem, WordBatchProposal } from './word_batch_queries';
import { bulkSummary, reviewPlan, siblingOverlaps, type ReviewPlan } from './word_review';

/** One lesson on the board: its proposal, how it stands now, and what accepting it saves. */
type BoardEntry = {
  row: WordBatchProposal;
  item: WordBatchItem;
  review: ReviewPlan;
};

/** Why the lesson cannot be accepted from the board as it is, if so. */
function acceptBlocked({ row, item, review }: BoardEntry): string | null {
  if (item.chat_streaming) return 'The agent is revising these words';
  if (item.tool_call_id !== row.tool_call_id) return 'A newer proposal is loading';
  if (item.revision_conflict) return 'The lesson was edited since the run: compare it in Review';
  if (review.plan.words.length === 0) return 'Nothing is recommended: pick words in Review';
  return blockedReason(review.plan);
}

/** Why there is no picture to show, for the frame's tooltip. */
function frameTitle(slot: ImageSlot): string | undefined {
  switch (slot.kind) {
    case 'active': {
      const { label, hint } = WORD_IMAGE_JOB_STATUS_META[slot.image.status];
      return `${label}: ${hint}`;
    }
    case 'failed':
      return `Failed: ${slot.image.error ?? WORD_IMAGE_JOB_STATUS_META.failed.hint}`;
    case 'plaque':
      return 'A $0 lotus plaque of the letter is drawn when it is accepted';
    case 'reuse':
      return `Reuses the image of ${slot.lessonText}`;
    case 'kept':
      return 'Keeps the image it has in the lesson';
    default:
      return undefined;
  }
}

function FrameIcon({ slot }: { slot: ImageSlot }) {
  switch (slot.kind) {
    case 'active':
    case 'failed':
      return <ImageStatusDot status={slot.image.status} />;
    case 'plaque':
      return <FlowerIcon className="size-3.5" aria-label="Lotus plaque" />;
    case 'reuse':
      return <RecycleIcon className="size-3.5" aria-label="Reuses an image" />;
    case 'kept':
      return <ImageIcon className="size-3.5" aria-label="Has an image" />;
    default:
      return null;
  }
}

/** What the word's picture is, in the 32×32 before the word. */
function WordImage({ slot }: { slot: ImageSlot }) {
  return slot.kind === 'ready' ? (
    <CoupledImageThumb
      image={slot.image}
      size={32}
      className={cn(
        'size-8 shrink-0 rounded-md ring-1 ring-foreground/10',
        !slot.included && 'opacity-40'
      )}
    />
  ) : (
    <span
      title={frameTitle(slot)}
      className="grid size-8 shrink-0 place-items-center rounded-md border border-dashed border-border/70 text-muted-foreground"
    >
      <FrameIcon slot={slot} />
    </span>
  );
}

function WordLine({
  row,
  lessonText,
  reuse,
  slot
}: {
  row: ProposalRow;
  lessonText: string;
  reuse: boolean;
  /** Left out when the batch makes no pictures */
  slot?: ImageSlot;
}) {
  const media = reuse && !row.in_lesson ? row.reusable : null;
  return (
    <li
      title={row.in_lesson ? `${row.word}: already in the lesson` : undefined}
      className={cn(
        'flex min-w-0 gap-2',
        slot ? 'items-center' : 'items-baseline',
        row.in_lesson && 'opacity-60'
      )}
    >
      {slot ? <WordImage slot={slot} /> : null}
      <span className="max-w-[60%] shrink-0 truncate py-0.5 text-base leading-snug font-medium">
        {highlightAksharaClusters(row.word, lessonText).map((part, index) => (
          <span key={index} className={cn(part.highlighted && 'text-primary')}>
            {part.text}
          </span>
        ))}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{row.text_en}</span>
      {row.in_lesson ? (
        <CheckIcon className="size-3 shrink-0 self-center text-emerald-600" aria-hidden />
      ) : null}
      {media ? (
        <span
          title={`Reuses the ${[media.image && 'image', media.audio && 'audio'].filter(Boolean).join(' and ')} of ${row.item.cross_lesson_match?.lesson_text ?? 'another lesson'}`}
          className="flex shrink-0 gap-0.5 self-center text-muted-foreground"
        >
          {media.image && !slot ? <ImageIcon className="size-3" aria-label="Has an image" /> : null}
          {media.audio ? <Volume2Icon className="size-3" aria-label="Has audio" /> : null}
        </span>
      ) : null}
    </li>
  );
}

function CardActions({
  entry,
  pending,
  busy,
  onOpen,
  onAccept,
  onReject
}: {
  entry: BoardEntry;
  pending: ReturnType<WordBatchActions['pendingOf']>;
  /** A bulk accept is going on */
  busy: boolean;
  onOpen: () => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const { item, review } = entry;
  const blocked = acceptBlocked(entry);
  const saving = pending !== undefined || busy;
  return (
    <div className="mt-auto flex items-center gap-1.5 pt-0.5">
      <span title={blocked ?? undefined}>
        <Button size="sm" disabled={blocked !== null || saving} onClick={onAccept}>
          {pending === 'accept' ? <Spinner className="size-3.5" /> : <CheckIcon />}
          Accept{review.plan.count > 0 ? ` ${review.plan.count}` : ''}
        </Button>
      </span>
      <Button size="sm" variant={blocked ? 'default' : 'outline'} onClick={onOpen}>
        <ExpandIcon />
        Review
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground"
        disabled={item.chat_streaming || saving}
        onClick={onReject}
      >
        {pending === 'reject' ? <Spinner className="size-3.5" /> : null}
        Reject
      </Button>
    </div>
  );
}

function LessonCard({
  entry,
  reuse,
  withImages,
  overlaps,
  selected,
  pending,
  busy,
  onToggle,
  onOpen,
  onAccept,
  onReject
}: {
  entry: BoardEntry;
  reuse: boolean;
  /** The batch makes pictures with its words */
  withImages: boolean;
  overlaps: ReturnType<typeof siblingOverlaps>;
  selected: boolean;
  pending: ReturnType<WordBatchActions['pendingOf']>;
  busy: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const { row, item, review } = entry;
  const recommended = review.rows.filter((word) => word.item.recommended);
  const extra = review.rows.length - recommended.length;
  const text = row.lesson_text;
  const showImages = withImages || row.coupled_images.length > 0;
  const hasBadges = item.chat_streaming || item.revision_conflict || overlaps.length > 0;
  return (
    <li
      className={cn(
        // hundreds of cards: those off screen are not laid out
        'flex min-w-0 flex-col gap-2.5 rounded-xl border p-3 transition-colors [contain-intrinsic-size:auto_15rem] [content-visibility:auto]',
        selected ? 'border-primary/50 bg-primary/5' : 'border-border/70 bg-card/40',
        item.revision_conflict && 'border-amber-500/50'
      )}
    >
      <div className="flex items-center gap-2.5">
        {/* a wrapping label: Base UI searches the whole page for the label of a bare checkbox */}
        <label className="-m-1.5 cursor-pointer p-2">
          <Checkbox checked={selected} onCheckedChange={onToggle} />
          <span className="sr-only">Select {text}</span>
        </label>
        <button
          type="button"
          onClick={onOpen}
          title="Open in the review dialog"
          className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 rounded-md text-left outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="text-2xl leading-tight font-semibold">{text}</span>
          <span className="truncate text-xs text-muted-foreground">
            {row.category ?? 'Uncategorized'}
            {row.existing_words.length > 0 ? ` · has ${wordCount(row.existing_words.length)}` : ''}
          </span>
        </button>
        <CostTag toolCallId={row.tool_call_id} cost={row.cost} />
      </div>
      {hasBadges ? (
        <div className="flex flex-wrap gap-1">
          {item.chat_streaming ? <RevisingBadge /> : null}
          {item.revision_conflict ? <ConflictBadge /> : null}
          <OverlapBadge overlaps={overlaps} />
        </div>
      ) : null}
      {recommended.length > 0 ? (
        <ul
          aria-label={`Recommended words for ${text}`}
          className={cn(
            'flex flex-col',
            showImages ? 'gap-1' : 'gap-0.5',
            item.chat_streaming && 'opacity-50'
          )}
        >
          {recommended.map((word) => (
            <WordLine
              key={word.index}
              row={word}
              lessonText={text}
              reuse={reuse}
              slot={showImages ? review.slots[word.index] : undefined}
            />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No word is recommended.</p>
      )}
      {extra > 0 ? (
        <button
          type="button"
          onClick={onOpen}
          title="Words proposed but not recommended"
          className="cursor-pointer self-start rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          +{extra} extra {extra === 1 ? 'candidate' : 'candidates'}
        </button>
      ) : null}
      <CardActions
        entry={entry}
        pending={pending}
        busy={busy}
        onOpen={onOpen}
        onAccept={onAccept}
        onReject={onReject}
      />
    </li>
  );
}

type Confirm =
  | { kind: 'bulk'; items: BulkAcceptTarget[]; summary: ReturnType<typeof bulkSummary> }
  | { kind: 'replace'; entry: BoardEntry };

const lessonCount = (count: number) => `${count} ${count === 1 ? 'lesson' : 'lessons'}`;

function confirmCopy(confirm: Confirm, replacing: boolean) {
  if (confirm.kind === 'replace') {
    const { review } = confirm.entry;
    return {
      title: `Replace the words of ${confirm.entry.row.lesson_text}?`,
      description: `Saves ${wordCount(review.plan.count)} and removes ${review.plan.removed.join(', ')}.`,
      action: `Remove ${wordCount(review.plan.removed.length)} and save`,
      destructive: true
    };
  }
  const { lessons, words, losingLessons, removedWords } = confirm.summary;
  const losing =
    losingLessons > 0
      ? ` ${lessonCount(losingLessons)} ${losingLessons === 1 ? 'loses' : 'lose'} ${wordCount(removedWords)} saved now.`
      : '';
  return {
    title: `Accept ${lessonCount(lessons)}?`,
    description: `Saves ${wordCount(words)}: the recommended ones of each lesson${
      replacing ? ', keeping existing meanings' : ''
    }.${losing} Lessons edited since their run are skipped.`,
    action: `Accept ${lessonCount(lessons)}`,
    destructive: losingLessons > 0
  };
}

/** The proposals waiting for review: accept one, a selection or all clean ones, or step through. */
export function WordReviewBoard({
  config,
  rows,
  itemOf,
  isWaiting,
  loading,
  emptyMessage,
  actions,
  onOpen
}: {
  config: WordBatchDetail['batch']['word_config'];
  /** The proposals to review that the page's filters leave */
  rows: readonly WordBatchProposal[];
  itemOf: (itemId: number) => WordBatchItem | undefined;
  isWaiting: (itemId: number) => boolean;
  loading: boolean;
  emptyMessage: string;
  actions: WordBatchActions;
  /** Step through the lessons shown, from this one */
  onOpen: (itemId: number) => void;
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const reuse = config.reuse_cross_lesson_media;
  const entries = rows.flatMap((row): BoardEntry[] => {
    const item = itemOf(row.id);
    return item ? [{ row, item, review: reviewPlan(row, config.apply_mode, {}, { reuse }) }] : [];
  });
  const [first] = entries;
  if (!first) {
    return loading ? (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-60 w-full rounded-xl" />
        ))}
      </div>
    ) : (
      <p className="py-10 text-center text-sm text-muted-foreground">{emptyMessage}</p>
    );
  }

  const selected = entries.filter(({ row }) => picked.has(row.id));
  const clean = entries.filter((entry) => acceptBlocked(entry) === null);
  const selectedClean = selected.filter((entry) => acceptBlocked(entry) === null);
  const allSelected = selected.length === entries.length;
  const toAccept = selected.length > 0 ? selectedClean : clean;
  const { bulk } = actions;

  const acceptOne = ({ row, review }: BoardEntry) =>
    actions.accept(row, review, { reuseMedia: reuse });
  const acceptMany = async (items: readonly BulkAcceptTarget[]) => {
    const accepted = new Set(await actions.acceptAll(items));
    // what is left stays selected, to look at
    setPicked((prev) => new Set([...prev].filter((id) => !accepted.has(id))));
  };
  const copy = confirm ? confirmCopy(confirm, config.apply_mode === 'replace') : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2 pl-3.5 text-xs text-muted-foreground tabular-nums">
          <Checkbox
            checked={allSelected}
            indeterminate={selected.length > 0 && !allSelected}
            onCheckedChange={(next) =>
              setPicked(new Set(next === true ? entries.map(({ row }) => row.id) : []))
            }
          />
          <span className="sr-only">Select all lessons shown: </span>
          {selected.length > 0
            ? `${selected.length} of ${entries.length} selected`
            : `${lessonCount(entries.length)} to review`}
          {selected.length > selectedClean.length
            ? ` · ${selected.length - selectedClean.length} need a look first`
            : ''}
        </label>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          disabled={toAccept.length === 0 || bulk !== null}
          title={
            selected.length > 0
              ? 'Accept the recommended words of the selected lessons'
              : 'Accept the recommended words of every lesson shown that was not edited since its run'
          }
          onClick={() =>
            setConfirm({
              kind: 'bulk',
              items: toAccept.map(({ row }) => ({
                item_id: row.id,
                expected_tool_call_id: row.tool_call_id
              })),
              summary: bulkSummary(toAccept.map(({ review }) => review.plan))
            })
          }
        >
          {bulk ? <Spinner className="size-3.5" /> : <CheckIcon />}
          <span className="tabular-nums">
            {bulk
              ? `Accepting ${bulk.done}/${bulk.total}…`
              : `${selected.length > 0 ? 'Accept selected' : 'Accept all clean'} (${toAccept.length})`}
          </span>
        </Button>
        <Button size="sm" onClick={() => onOpen(first.row.id)}>
          <StepForwardIcon />
          <span className="tabular-nums">Step through ({entries.length})</span>
        </Button>
      </div>

      <ul className="grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
        {entries.map((entry) => {
          const { id } = entry.row;
          return (
            <LessonCard
              key={id}
              entry={entry}
              reuse={reuse}
              withImages={config.image_mode === 'on_proposal'}
              overlaps={siblingOverlaps(entry.row.proposal.words, isWaiting)}
              selected={picked.has(id)}
              pending={actions.pendingOf(id)}
              busy={bulk !== null}
              onToggle={() =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(id)) next.add(id);
                  return next;
                })
              }
              onOpen={() => onOpen(id)}
              onAccept={() =>
                entry.review.plan.removed.length > 0
                  ? setConfirm({ kind: 'replace', entry })
                  : acceptOne(entry)
              }
              onReject={() => actions.reject(id)}
            />
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirm !== null}
        title={copy?.title ?? ''}
        description={copy?.description}
        actionLabel={copy?.action ?? ''}
        destructive={copy?.destructive}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (confirm?.kind === 'bulk') void acceptMany(confirm.items);
          else if (confirm) acceptOne(confirm.entry);
        }}
      />
    </div>
  );
}
