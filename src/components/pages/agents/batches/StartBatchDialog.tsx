import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import {
  BATCH_AUTO_APPLY,
  BATCH_PARALLELISM,
  BATCH_REFERENCE_META,
  BATCH_REFERENCES,
  DEFAULT_BATCH_PROMPT,
  MAX_BATCH_GESTURES,
  type BatchAutoApply,
  type BatchReference
} from '~/agents/batch';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { ModelPicker } from '../chat/ModelPicker';

/** Queue one Gesture Creator run per selected gesture, each in its own focused chat. */
export function StartBatchDialog({
  gestureIds,
  open,
  onOpenChange
}: {
  gestureIds: number[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [model, setModel] = useState<AgentModelId>(AGENT_KIND_META.gesture_creator.defaultModel);
  const [prompt, setPrompt] = useState(DEFAULT_BATCH_PROMPT);
  const [reference, setReference] = useState<BatchReference>('none');
  const [autoApply, setAutoApply] = useState<BatchAutoApply>('never');
  const [parallelism, setParallelism] = useState<number>(BATCH_PARALLELISM.default);

  const base_q = useQuery(
    trpc.agents.batch_base_coverage.queryOptions(
      { gesture_ids: gestureIds },
      { enabled: open && gestureIds.length > 0 && gestureIds.length <= MAX_BATCH_GESTURES }
    )
  );

  const create_mut = useMutation(
    trpc.agents.create_batch.mutationOptions({
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_batches.queryKey() });
        toast.success(`Batch started with ${result.items} gestures`);
        onOpenChange(false);
        void navigate({
          to: '/admin/agents/batches/$batchId',
          params: { batchId: String(result.batch_id) }
        });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const submit = () => {
    const clampedParallelism = Math.min(
      BATCH_PARALLELISM.max,
      Math.max(BATCH_PARALLELISM.min, Math.floor(parallelism) || BATCH_PARALLELISM.default)
    );
    const trimmedTitle = title.trim();
    if (gestureIds.length > MAX_BATCH_GESTURES) {
      toast.error(`A batch takes at most ${MAX_BATCH_GESTURES} gestures; select fewer.`);
      return;
    }
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      toast.error('The prompt cannot be empty.');
      return;
    }
    create_mut.mutate({
      gesture_ids: gestureIds,
      model,
      prompt: trimmedPrompt,
      reference,
      auto_apply: autoApply,
      parallelism: clampedParallelism,
      title: trimmedTitle === '' ? undefined : trimmedTitle
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Run agents on {gestureIds.length} gestures</DialogTitle>
          <DialogDescription>
            One Gesture Creator run per gesture, each in its own focused chat. Runs queue through
            QStash and leave a proposal for review.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {base_q.data && base_q.data.needs_base > 0 ? <BaseCoverageNote {...base_q.data} /> : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="batch-title">Title (optional)</Label>
            <Input
              id="batch-title"
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              maxLength={120}
              placeholder="e.g. Trace Devanagari vowels"
            />
          </div>
          <div className="flex items-center gap-2">
            <Label id="batch-model-label">Model</Label>
            <span aria-labelledby="batch-model-label">
              <ModelPicker value={model} onChange={setModel} />
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="batch-prompt">Prompt</Label>
            <Textarea
              id="batch-prompt"
              value={prompt}
              onChange={(event) => setPrompt(event.currentTarget.value)}
              maxLength={2000}
              rows={3}
              className="text-sm"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Reference</Label>
            <RadioGroup
              value={reference}
              onValueChange={(next) => {
                const parsed = BATCH_REFERENCES.find((id) => id === next);
                if (parsed) setReference(parsed);
              }}
            >
              {BATCH_REFERENCES.map((id) => (
                <label key={id} className="flex cursor-pointer items-start gap-2 text-sm">
                  <RadioGroupItem value={id} aria-label={BATCH_REFERENCE_META[id].label} />
                  <span>
                    <span className="font-medium">{BATCH_REFERENCE_META[id].label}</span>
                    <span className="block text-xs text-muted-foreground">
                      {BATCH_REFERENCE_META[id].hint}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Auto-apply</Label>
            <RadioGroup
              value={autoApply}
              onValueChange={(next) => {
                const parsed = BATCH_AUTO_APPLY.find((id) => id === next);
                if (parsed) setAutoApply(parsed);
              }}
            >
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <RadioGroupItem value="never" aria-label="Never auto-apply" />
                <span>
                  <span className="font-medium">Never</span>
                  <span className="block text-xs text-muted-foreground">
                    Every proposal waits for review.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <RadioGroupItem value="when_empty" aria-label="Auto-apply when empty" />
                <span>
                  <span className="font-medium">When empty</span>
                  <span className="block text-xs text-muted-foreground">
                    Gestures without strokes get the proposal saved right away as Unreviewed.
                  </span>
                </span>
              </label>
            </RadioGroup>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="batch-parallelism">Agents at once</Label>
            <Input
              id="batch-parallelism"
              type="number"
              min={BATCH_PARALLELISM.min}
              max={BATCH_PARALLELISM.max}
              value={parallelism}
              onChange={(event) => setParallelism(Number(event.currentTarget.value))}
              className="w-28"
            />
            <p className="text-xs text-muted-foreground">
              {BATCH_PARALLELISM.min}–{BATCH_PARALLELISM.max}, {BATCH_PARALLELISM.default}{' '}
              recommended; QStash free plan allows up to 10 across all apps.
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={create_mut.isPending || gestureIds.length === 0}>
            {create_mut.isPending ? <Spinner /> : null}
            Start batch
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Akṣaras built on a base (का on क) reuse the base's strokes when it has some; the rest are
 * traced from the glyph alone.
 */
function BaseCoverageNote({
  with_base,
  needs_base,
  missing
}: {
  with_base: number;
  needs_base: number;
  missing: string[];
}) {
  const all = with_base === needs_base;
  return (
    <p
      className={
        all
          ? 'rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
          : 'rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
      }
    >
      {with_base} of {needs_base} akṣaras with a sign (का on क) will build on their base’s strokes.
      {all ? null : (
        <>
          {' '}
          The rest trace from the glyph alone; draw their base first:{' '}
          <span className="font-medium">
            {missing.slice(0, 12).join(' ')}
            {missing.length > 12 ? ` +${missing.length - 12}` : ''}
          </span>
        </>
      )}
    </p>
  );
}
