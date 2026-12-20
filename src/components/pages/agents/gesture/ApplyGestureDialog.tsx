import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Provider as JotaiProvider } from 'jotai';
import { CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import { GesturePreview, type InspectOptions } from '~/components/gesture/GesturePreview';
import Practice from '~/components/pages/practice/Practice';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Skeleton } from '~/components/ui/skeleton';
import { Spinner } from '~/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { get_script_from_id } from '~/state/lang_list';
import { useAgentChatContext } from '../chat/agent_chat_context';
import { useRefreshGesture } from '../gesture_hub/use_refresh_gesture';
import type { Gesture } from '~/tools/stroke_data/types';

type GestureBaseline = {
  revision: number;
  gestures: Gesture[];
  font_family: string;
  font_size: number;
  text_center_offset: [number, number];
};

function savedStrokesOf(current: GestureBaseline | undefined): Gesture[] {
  return current
    ? [...current.gestures].sort((a, b) => a.index - b.index).filter((g) => g.points.length > 0)
    : [];
}

function didGlyphChange(current: GestureBaseline | undefined, proposal: ProposedGesture) {
  return (
    !!current &&
    (current.font_family !== proposal.font_family ||
      current.font_size !== proposal.font_size ||
      current.text_center_offset[0] !== proposal.text_center_offset[0] ||
      current.text_center_offset[1] !== proposal.text_center_offset[1])
  );
}

/**
 * Review a chat proposal (side-by-side preview + Practice sandbox) and save it in 1 click.
 * Previous versions always remain in revision history for instant Undo / Restore.
 */
export function ApplyGestureDialog({
  open,
  onOpenChange,
  proposal,
  toolCallId,
  background
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proposal: ProposedGesture;
  toolCallId: string;
  background?: string;
}) {
  const trpc = useTRPC();
  const { chatId, onGestureSaved } = useAgentChatContext();
  const refreshGesture = useRefreshGesture();
  const [tab, setTab] = useState<'preview' | 'practice'>('preview');

  const current_q = useQuery(
    trpc.agents.get_gesture.queryOptions(
      { id: proposal.gesture_id },
      { staleTime: 0, enabled: open }
    )
  );
  const current = current_q.data;
  const saved = savedStrokesOf(current);
  const hasSaved = saved.length > 0;
  const glyphChanged = didGlyphChange(current, proposal);
  const canApply = !!current && !glyphChanged;

  const apply_mut = useMutation(
    trpc.agents.apply_gesture.mutationOptions({
      onSuccess: () => {
        toast.success(`Saved ${proposal.text}`);
        refreshGesture(proposal.gesture_id);
        onGestureSaved?.(proposal.gesture_id);
        onOpenChange(false);
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const script = get_script_from_id(proposal.script_id);
  const compare: InspectOptions = {
    title: `${proposal.text} — saved vs proposed`,
    panes: [
      { label: 'Saved now', gestures: saved, backgroundSrc: background },
      { label: 'Proposed', gestures: proposal.gestures, backgroundSrc: background, accent: true }
    ]
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-3 overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            Review proposal: <span className="text-lg">{proposal.text}</span>
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {script} · #{proposal.gesture_id}
            </span>
          </DialogTitle>
          <DialogDescription>{proposal.summary}</DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value === 'practice' ? 'practice' : 'preview')}
        >
          <TabsList>
            <TabsTrigger value="preview">{hasSaved ? 'Compare' : 'Preview'}</TabsTrigger>
            <TabsTrigger value="practice">Practice</TabsTrigger>
          </TabsList>

          <TabsContent value="preview" className="pt-3">
            {current_q.isPending ? (
              <Skeleton className="mx-auto aspect-square w-full max-w-sm" />
            ) : hasSaved ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <figure className="flex flex-col gap-1.5">
                  <figcaption className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    Saved now · {saved.length} strokes
                  </figcaption>
                  <GesturePreview gestures={saved} backgroundSrc={background} inspect={compare} />
                </figure>
                <figure className="flex flex-col gap-1.5">
                  <figcaption className="text-xs font-semibold tracking-wide text-primary uppercase">
                    Proposed · {proposal.gestures.length} strokes
                  </figcaption>
                  <GesturePreview
                    gestures={proposal.gestures}
                    backgroundSrc={background}
                    inspect={compare}
                  />
                </figure>
              </div>
            ) : (
              <div className="mx-auto w-full max-w-md">
                <GesturePreview gestures={proposal.gestures} backgroundSrc={background} />
              </div>
            )}
          </TabsContent>

          <TabsContent value="practice" className="flex justify-center pt-3">
            {tab === 'practice' && current ? (
              <JotaiProvider>
                <Practice
                  sandbox
                  play_gesture_on_mount
                  text_data={{
                    id: proposal.gesture_id,
                    uuid: proposal.uuid,
                    text: proposal.text,
                    script_id: proposal.script_id,
                    gestures: proposal.gestures
                  }}
                />
              </JotaiProvider>
            ) : null}
          </TabsContent>
        </Tabs>

        {glyphChanged ? (
          <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            The glyph’s font, size or position changed since this was drawn, so the strokes may no
            longer line up. Ask the agent to trace it again.
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            disabled={!canApply || apply_mut.isPending}
            onClick={() => {
              if (!current) return;
              apply_mut.mutate({
                chat_id: chatId,
                tool_call_id: toolCallId,
                replace_existing: hasSaved,
                expected_revision: current.revision
              });
            }}
          >
            {apply_mut.isPending ? <Spinner className="size-4" /> : <CheckIcon />}
            {hasSaved ? 'Replace & save' : 'Accept & save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
