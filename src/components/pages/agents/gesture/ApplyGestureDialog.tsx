import { useState } from 'react';
import { Provider as JotaiProvider } from 'jotai';
import { CheckIcon, TriangleAlertIcon } from 'lucide-react';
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
import { FontPill } from '../gesture_hub/FontPill';
import { PublishDraftsToggle } from '../review/PublishDraftsToggle';
import { useApplyProposal } from './use_apply_proposal';
import { useGlyphBackground } from './use_glyph_background';

/**
 * Review a chat proposal (side-by-side preview + Practice sandbox) and save it in 1 click.
 * Previous versions always remain in revision history for instant Undo / Restore.
 */
export function ApplyGestureDialog({
  open,
  onOpenChange,
  proposal,
  toolCallId
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proposal: ProposedGesture;
  toolCallId: string;
}) {
  const [tab, setTab] = useState<'preview' | 'practice'>('preview');

  const review = useApplyProposal({
    proposal,
    toolCallId,
    enabled: open,
    staleTime: 0,
    onApplied: () => onOpenChange(false)
  });
  const { current, saved, hasSaved, glyphChanged } = review;
  const background = useGlyphBackground(proposal);
  const savedBackground = useGlyphBackground(hasSaved ? (current ?? null) : null);

  const script = get_script_from_id(proposal.script_id);
  const compare: InspectOptions = {
    title: `${proposal.text} — saved vs proposed`,
    panes: [
      { label: 'Saved now', gestures: saved, backgroundSrc: savedBackground },
      { label: 'Proposed', gestures: proposal.gestures, backgroundSrc: background, accent: true }
    ]
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-3 overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              Review proposal: <span className="text-lg">{proposal.text}</span>
            </span>
            <span className="text-sm font-normal text-muted-foreground">
              {script} · #{proposal.gesture_id}
            </span>
            <FontPill font={proposal.font_family} short />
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
            {review.loading ? (
              <Skeleton className="mx-auto aspect-square w-full max-w-sm" />
            ) : hasSaved ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <figure className="flex flex-col gap-1.5">
                  <figcaption className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    Saved now · {saved.length} strokes
                  </figcaption>
                  <GesturePreview
                    gestures={saved}
                    backgroundSrc={savedBackground}
                    inspect={compare}
                  />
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
            The glyph’s size or position changed since this was drawn, so the strokes may no longer
            line up. Ask the agent to trace it again.
          </p>
        ) : null}

        <DialogFooter className="items-center">
          {current ? (
            <p className="mr-auto text-xs text-muted-foreground">
              {review.addsFont ? `${review.addsFontText}. ` : ''}
              {review.effect}
            </p>
          ) : null}
          {review.isDraft ? <PublishDraftsToggle /> : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            disabled={!current || glyphChanged || review.pending}
            onClick={() => review.apply()}
          >
            {review.pending ? <Spinner className="size-4" /> : <CheckIcon />}
            {review.actionLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
