import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDownIcon, Columns2Icon, CrosshairIcon, ExternalLinkIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import type { AgentUIMessage } from '~/agents/ui_message';
import {
  GestureInspectorDialog,
  type InspectPane
} from '~/components/gesture/GestureInspectorDialog';
import { GesturePreview, type InspectOptions } from '~/components/gesture/GesturePreview';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import type { FontFamily } from '~/state/font_families';
import { parseFontFamily } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import type { Gesture } from '~/tools/stroke_data/types';
import { FontPill } from '../gesture_hub/FontPill';
import { useOptionalReviewDialog } from '../review/ReviewDialogContext';
import { ApplyGestureDialog } from './ApplyGestureDialog';
import { useGestureInFont } from './use_gesture_in_font';
import { useGlyphBackground } from './use_glyph_background';

type ChatProposal = { toolCallId: string; proposal: ProposedGesture };

/** Every successful proposal of the chat, oldest first. */
export function chatProposals(messages: AgentUIMessage[]): ChatProposal[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === 'tool-propose_gesture' && part.state === 'output-available' && part.output.ok
        ? [{ toolCallId: part.toolCallId, proposal: part.output.proposal }]
        : []
    )
  );
}

const savedStrokes = (gestures: Gesture[]) =>
  [...gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0);

/** Which saved version of a font each proposal of a gesture became, by tool call id. */
export function useAppliedRevisions(gestureId: number, font: string | null | undefined) {
  const trpc = useTRPC();
  const revisions_q = useQuery(
    trpc.agents.list_revisions.queryOptions({
      gesture_id: gestureId,
      font_family: font ? parseFontFamily(font) : undefined
    })
  );
  return useMemo(() => {
    const byCall = new Map<string, number>();
    for (const revision of revisions_q.data ?? []) {
      if (revision.tool_call_id && !byCall.has(revision.tool_call_id)) {
        byCall.set(revision.tool_call_id, revision.revision_no);
      }
    }
    return byCall;
  }, [revisions_q.data]);
}

function CompareDialog({
  open,
  onOpenChange,
  saved,
  proposal,
  background,
  revision
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  saved: Gesture[];
  proposal: ProposedGesture | null;
  background?: string;
  revision: number | undefined;
}) {
  const proposalBackground = useGlyphBackground(proposal);
  const inspect: InspectOptions = {
    title: 'Saved version vs latest proposal',
    panes: [
      { label: `Saved · v${revision ?? '…'}`, gestures: saved, backgroundSrc: background },
      ...(proposal
        ? [
            {
              label: 'Latest proposal',
              gestures: proposal.gestures,
              backgroundSrc: proposalBackground,
              accent: true
            }
          ]
        : [])
    ]
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Saved version vs latest proposal</DialogTitle>
          <DialogDescription>
            Press ▶ on either to play it with its timing, or ⤢ to inspect both side by side.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <figure className="flex flex-col gap-1.5">
            <figcaption className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Saved · v{revision ?? '…'} · {saved.length} strokes
            </figcaption>
            {saved.length > 0 ? (
              <GesturePreview gestures={saved} backgroundSrc={background} inspect={inspect} />
            ) : (
              <p className="flex aspect-square items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                No strokes saved yet
              </p>
            )}
          </figure>
          <figure className="flex flex-col gap-1.5">
            <figcaption className="text-xs font-semibold tracking-wide text-primary uppercase">
              Latest proposal{proposal ? ` · ${proposal.gestures.length} strokes` : ''}
            </figcaption>
            {proposal ? (
              <GesturePreview
                gestures={proposal.gestures}
                backgroundSrc={proposalBackground}
                inspect={inspect}
              />
            ) : (
              <p className="flex aspect-square items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                No proposal in this chat yet
              </p>
            )}
          </figure>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ProposalRow({
  item,
  number,
  appliedAs,
  onApply,
  onInspect
}: {
  item: ChatProposal;
  number: number;
  appliedAs: number | undefined;
  onApply: () => void;
  onInspect: () => void;
}) {
  const background = useGlyphBackground(item.proposal);
  return (
    <li className="flex items-center gap-2.5 rounded-lg p-1.5 hover:bg-muted/50">
      <GesturePreview
        gestures={item.proposal.gestures}
        backgroundSrc={background}
        showStrokeOrder={false}
        size="thumb"
        onInspect={onInspect}
        className="w-14 shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs font-semibold">
          Proposal {number} · {item.proposal.gestures.length} strokes
        </span>
        <span className="line-clamp-2 text-xs text-muted-foreground">{item.proposal.summary}</span>
      </div>
      {appliedAs !== undefined ? (
        <span className="shrink-0 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
          v{appliedAs}
        </span>
      ) : null}
      <Button size="xs" variant="outline" onClick={onApply}>
        {appliedAs !== undefined ? 'Review' : 'Apply'}
      </Button>
    </li>
  );
}

/** One proposal next to the saved strokes, each over its own glyph. */
function ProposalInspector({
  proposal,
  number,
  saved,
  savedBackground,
  revision,
  onClose
}: {
  proposal: ProposedGesture;
  number: number;
  saved: Gesture[];
  savedBackground?: string;
  revision: number | undefined;
  onClose: () => void;
}) {
  const background = useGlyphBackground(proposal);
  const savedPanes: InspectPane[] =
    saved.length > 0
      ? [
          {
            label: `Saved · v${revision ?? '…'}`,
            gestures: saved,
            backgroundSrc: savedBackground
          }
        ]
      : [];
  return (
    <GestureInspectorDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${proposal.text} — proposal ${number}`}
      description={proposal.summary}
      panes={[
        ...savedPanes,
        {
          label: `Proposal ${number}`,
          gestures: proposal.gestures,
          backgroundSrc: background,
          accent: true
        }
      ]}
    />
  );
}

type FocusGestureRow = {
  text: string;
  script_id: number;
  font_family: FontFamily;
  variant_exists: boolean;
  revision: number;
};

/** The focused gesture: its saved strokes, script, and version. */
function FocusLabel({
  gestureId,
  gesture,
  saved,
  background
}: {
  gestureId: number;
  gesture: FocusGestureRow | undefined;
  saved: Gesture[];
  background?: string;
}) {
  const details = gesture
    ? [
        `${get_script_from_id(gesture.script_id) ?? gesture.script_id} #${gestureId}`,
        gesture.variant_exists ? `v${gesture.revision}` : 'new font variant',
        saved.length > 0 ? `${saved.length} strokes` : 'no strokes yet'
      ].join(' · ')
    : `#${gestureId}`;
  return (
    <>
      <CrosshairIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
      {saved.length > 0 ? (
        <GesturePreview
          gestures={saved}
          backgroundSrc={background}
          showStrokeOrder={false}
          size="thumb"
          inspect={{
            title: `${gesture?.text ?? ''} — saved${gesture ? ` v${gesture.revision}` : ''}`,
            label: 'Saved'
          }}
          className="w-9 shrink-0"
        />
      ) : null}
      <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
        <span className="text-lg leading-none font-semibold">{gesture?.text ?? '…'}</span>
        <span className="truncate text-xs text-muted-foreground">{details}</span>
      </span>
      {gesture ? <FontPill font={gesture.font_family} short /> : null}
    </>
  );
}

/**
 * The strip under a focused chat's header: the gesture and font it works on, every proposal of the chat,
 * a saved-vs-latest comparison, and quick dialog / editor actions.
 */
export function FocusBar({
  gestureId,
  fontFamily,
  messages,
  compact
}: {
  gestureId: number;
  /** The font the chat draws (older chats have none: the gesture's current one) */
  fontFamily: FontFamily | null;
  messages: AgentUIMessage[];
  compact: boolean;
}) {
  const reviewDialog = useOptionalReviewDialog();
  const gesture_q = useGestureInFont(gestureId, fontFamily);
  const gesture = gesture_q.data;
  const background = useGlyphBackground(gesture ?? null);
  const proposals = useMemo(() => chatProposals(messages), [messages]);
  const applied = useAppliedRevisions(gestureId, fontFamily);
  const [comparing, setComparing] = useState(false);
  const [applying, setApplying] = useState<ChatProposal | null>(null);
  const [inspecting, setInspecting] = useState<{ item: ChatProposal; number: number } | null>(null);
  const saved = gesture ? savedStrokes(gesture.gestures) : [];
  const latest = proposals.at(-1) ?? null;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/70 bg-muted/20 px-3 py-1.5">
      <FocusLabel gestureId={gestureId} gesture={gesture} saved={saved} background={background} />

      <div className="ml-auto flex items-center gap-1">
        <Popover>
          <PopoverTrigger
            render={<Button variant="ghost" size="xs" disabled={proposals.length === 0} />}
          >
            {proposals.length} {proposals.length === 1 ? 'proposal' : 'proposals'}
            <ChevronDownIcon />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-1.5">
            <ul className="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
              {proposals
                .map((item, index) => ({ item, number: index + 1 }))
                .reverse()
                .map(({ item, number }) => (
                  <ProposalRow
                    key={item.toolCallId}
                    item={item}
                    number={number}
                    appliedAs={applied.get(item.toolCallId)}
                    onApply={() => setApplying(item)}
                    onInspect={() => setInspecting({ item, number })}
                  />
                ))}
            </ul>
          </PopoverContent>
        </Popover>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => setComparing(true)}
          title="Compare the saved version with the latest proposal"
        >
          <Columns2Icon />
          {compact ? null : 'Compare'}
        </Button>
        {reviewDialog ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => reviewDialog.openSingleReview(gestureId, fontFamily)}
            title="Open review dialog (notes, history, practice)"
          >
            Details
          </Button>
        ) : null}
        {compact ? null : (
          <Button
            variant="ghost"
            size="xs"
            nativeButton={false}
            render={
              <Link
                to="/gestures/edit/$id"
                params={{ id: String(gestureId) }}
                search={{ agent: 'list', font: fontFamily ?? undefined }}
                target="_blank"
              />
            }
          >
            Editor
            <ExternalLinkIcon />
          </Button>
        )}
      </div>

      <CompareDialog
        open={comparing}
        onOpenChange={setComparing}
        saved={saved}
        proposal={latest?.proposal ?? null}
        background={background}
        revision={gesture?.revision}
      />
      {inspecting ? (
        <ProposalInspector
          proposal={inspecting.item.proposal}
          number={inspecting.number}
          saved={saved}
          savedBackground={background}
          revision={gesture?.revision}
          onClose={() => setInspecting(null)}
        />
      ) : null}
      {applying ? (
        <ApplyGestureDialog
          open
          onOpenChange={(open) => !open && setApplying(null)}
          proposal={applying.proposal}
          toolCallId={applying.toolCallId}
        />
      ) : null}
    </div>
  );
}
