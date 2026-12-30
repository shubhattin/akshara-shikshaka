import { useCallback, useDeferredValue, useId, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import { AGENT_KIND_META } from '~/agents/agent_kinds';
import { BATCH_PARALLELISM } from '~/agents/batch';
import type { CategoryFilter } from '~/agents/gesture_review';
import {
  estimateImageBatchCostUsd,
  IMAGE_BATCH_INSTANT_PARALLELISM,
  IMAGE_BATCH_POLL_NOTICE,
  IMAGE_INSTANT_COST_WARNING,
  type ImageTransport
} from '~/agents/image_batch';
import type { AgentModelId } from '~/agents/models';
import {
  DEFAULT_WORD_BATCH_CONFIG,
  DEFAULT_WORD_BATCH_PROMPT,
  MAX_WORD_BATCH_LESSONS,
  type WordBatchApplyMode,
  type WordBatchConfig
} from '~/agents/word_batch';
import { useLipiTyping } from '~/components/LipiSearchInput';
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
import { Switch } from '~/components/ui/switch';
import { Textarea } from '~/components/ui/textarea';
import { formatUsd } from '../batches/batch_format';
import { useSearchTokens } from '../batches/use_batch_search';
import { ModelPicker } from '../chat/ModelPicker';
import { Notice } from '../word/review_controls';
import { LessonBatchPicker } from './LessonBatchPicker';
import {
  autoTitle,
  filterPickerLessons,
  isSeededLesson,
  parseBudget,
  pickerCounts,
  type Coverage
} from './word_batch_filters';
import { isTypingTarget } from './word_review_keys';

type Settings = {
  /** Null until the admin types one: the title follows the selection */
  title: string | null;
  model: AgentModelId;
  parallelism: string;
  budget: string;
  prompt: string;
  autoAccept: boolean;
  config: WordBatchConfig;
};

const INITIAL_SETTINGS: Settings = {
  title: null,
  model: AGENT_KIND_META.word_creator.defaultModel,
  parallelism: String(BATCH_PARALLELISM.default),
  budget: '',
  prompt: DEFAULT_WORD_BATCH_PROMPT,
  autoAccept: false,
  config: DEFAULT_WORD_BATCH_CONFIG
};

function ToggleRow({
  label,
  hint,
  checked,
  onChange
}: {
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}

/** What accepted words do to the selected lessons that have words. */
function ApplyModeField({
  mode,
  populated,
  autoAccept,
  onChange
}: {
  mode: WordBatchApplyMode;
  /** Selected lessons that have words */
  populated: number;
  autoAccept: boolean;
  onChange: (mode: WordBatchApplyMode) => void;
}) {
  const id = useId();
  const replacing = mode === 'replace';
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
      <legend className="sr-only">What to do with the words these lessons have</legend>
      <p className="text-sm font-medium">
        <span className="tabular-nums">{populated}</span> selected{' '}
        {populated === 1 ? 'lesson has' : 'lessons have'} words already
      </p>
      <RadioGroup
        value={mode}
        onValueChange={(next) => onChange(next === 'replace' ? 'replace' : 'append')}
        aria-label="What accepted words do"
      >
        {(
          [
            {
              value: 'append',
              label: 'Append',
              hint: 'Keep their words and add the accepted ones'
            },
            { value: 'replace', label: 'Replace', hint: 'Only the accepted words stay' }
          ] as const
        ).map(({ value, label, hint }) => (
          <label
            key={value}
            htmlFor={`${id}-${value}`}
            className="flex cursor-pointer items-start gap-2 text-sm"
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <span>
              <span className="font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {replacing && autoAccept ? (
        <p role="status" className="text-xs text-destructive">
          With auto-accept on, their words are replaced without a review.
        </p>
      ) : null}
    </fieldset>
  );
}

const TRANSPORT_OPTIONS = [
  { value: 'openai_batch', label: 'OpenAI Batch API', hint: 'Recommended · 50% cheaper' },
  {
    value: 'instant',
    label: 'Instant',
    hint: `QStash · ${IMAGE_BATCH_INSTANT_PARALLELISM} parallel`
  }
] as const satisfies { value: ImageTransport; label: string; hint: string }[];

/** How the images are made: cheaply in the background, or at once. */
function ImageTransportField({
  transport,
  onChange
}: {
  transport: ImageTransport;
  onChange: (transport: ImageTransport) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2 pb-2">
      <p id={`${id}-label`} className="text-xs font-medium">
        Image transport
      </p>
      <RadioGroup
        value={transport}
        onValueChange={(next) => onChange(next === 'instant' ? 'instant' : 'openai_batch')}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-notice`}
        className="gap-1.5"
      >
        {TRANSPORT_OPTIONS.map(({ value, label, hint }) => (
          <label
            key={value}
            htmlFor={`${id}-${value}`}
            className="flex cursor-pointer items-center gap-2 text-sm"
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <span>
              <span className="font-medium">{label}</span>{' '}
              <span className="text-xs text-muted-foreground">({hint})</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      <div id={`${id}-notice`} aria-live="polite">
        {transport === 'instant' ? (
          <Notice>{IMAGE_INSTANT_COST_WARNING}</Notice>
        ) : (
          <p className="text-xs text-muted-foreground">{IMAGE_BATCH_POLL_NOTICE}</p>
        )}
      </div>
    </div>
  );
}

function SettingsPanel({
  settings,
  suggestedTitle,
  populated,
  budgetInvalid,
  onChange
}: {
  settings: Settings;
  suggestedTitle: string;
  populated: number;
  budgetInvalid: boolean;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const id = useId();
  const { config } = settings;
  const setConfig = (patch: Partial<WordBatchConfig>) =>
    onChange({ config: { ...config, ...patch } });
  return (
    <div className="flex flex-col gap-4 md:overflow-y-auto md:pr-1">
      {populated > 0 ? (
        <ApplyModeField
          mode={config.apply_mode}
          populated={populated}
          autoAccept={settings.autoAccept}
          onChange={(apply_mode) => setConfig({ apply_mode })}
        />
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input
          id={`${id}-title`}
          value={settings.title ?? suggestedTitle}
          onChange={(event) => onChange({ title: event.currentTarget.value })}
          maxLength={120}
          placeholder={suggestedTitle || 'Named after the lessons you select'}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label id={`${id}-model`}>Model</Label>
          <span aria-labelledby={`${id}-model`} className="-ml-2">
            <ModelPicker value={settings.model} onChange={(model) => onChange({ model })} />
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-parallelism`}>Runs at once</Label>
          <Input
            id={`${id}-parallelism`}
            type="number"
            inputMode="numeric"
            min={BATCH_PARALLELISM.min}
            max={BATCH_PARALLELISM.max}
            value={settings.parallelism}
            onChange={(event) => onChange({ parallelism: event.currentTarget.value })}
            className="w-20 tabular-nums"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-budget`}>Budget ($)</Label>
          <Input
            id={`${id}-budget`}
            inputMode="decimal"
            value={settings.budget}
            onChange={(event) => onChange({ budget: event.currentTarget.value })}
            placeholder="No cap"
            aria-invalid={budgetInvalid}
            title="No run starts once the batch has cost this much"
            className="w-24 tabular-nums"
          />
        </div>
      </div>
      {budgetInvalid ? (
        <p role="alert" className="-mt-2 text-xs text-destructive">
          The budget is an amount up to $1000, or blank for no cap.
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-prompt`}>Prompt</Label>
        <Textarea
          id={`${id}-prompt`}
          value={settings.prompt}
          onChange={(event) => onChange({ prompt: event.currentTarget.value })}
          maxLength={2000}
          rows={4}
          className="text-sm"
        />
      </div>
      <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70 p-3">
        <ToggleRow
          label="Auto-accept recommended words"
          hint="Saved as soon as a run finishes. A lesson edited meanwhile still comes to review."
          checked={settings.autoAccept}
          onChange={(autoAccept) => onChange({ autoAccept })}
        />
        <ToggleRow
          label="Letter plaque when no word exists"
          hint="A $0 lotus plaque of the letter, when the dictionary has no word for it."
          checked={config.create_plaque_if_empty}
          onChange={(create_plaque_if_empty) => setConfig({ create_plaque_if_empty })}
        />
        <ToggleRow
          label="Reuse image and audio across lessons"
          hint="Copied when another lesson has the same word."
          checked={config.reuse_cross_lesson_media}
          onChange={(reuse_cross_lesson_media) => setConfig({ reuse_cross_lesson_media })}
        />
        <ToggleRow
          label="Generate images with words"
          hint={
            settings.autoAccept
              ? 'Queues watercolor illustrations for the words as soon as they are saved (skips reusable images and $0 lotus plaques). With auto-accept on, each image is saved to its word without a review.'
              : 'Automatically queues watercolor illustrations for the 4–6 recommended words as soon as each lesson’s proposal lands (skips reusable images and $0 lotus plaques), so you review words and images together.'
          }
          checked={config.image_mode === 'on_proposal'}
          onChange={(on) => setConfig({ image_mode: on ? 'on_proposal' : 'none' })}
        />
        {config.image_mode === 'on_proposal' ? (
          <ImageTransportField
            transport={config.image_transport}
            onChange={(image_transport) => setConfig({ image_transport })}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Why the batch cannot start yet, if so. */
function startBlocked(input: { selected: number; budgetInvalid: boolean; prompt: string }) {
  if (input.selected === 0) return 'Select the lessons to find words for.';
  if (input.selected > MAX_WORD_BATCH_LESSONS) {
    return `A batch takes at most ${MAX_WORD_BATCH_LESSONS} lessons.`;
  }
  if (input.budgetInvalid) return 'Fix the budget first.';
  return input.prompt.trim() === '' ? 'Write a prompt first.' : null;
}

/** Recommended words of a lesson, on average (the agent is asked for 4–6). */
const IMAGES_PER_LESSON = 5;

/** "≈60 images, $0.49": at most, as reused images and plaques cost nothing. */
function imageCostHint(lessons: number, { image_mode, image_transport }: WordBatchConfig) {
  if (image_mode !== 'on_proposal') return null;
  const images = lessons * IMAGES_PER_LESSON;
  return `≈${images} images, up to ${formatUsd(estimateImageBatchCostUsd(images, image_transport))}`;
}

const clampParallelism = (value: string) =>
  Math.min(
    BATCH_PARALLELISM.max,
    Math.max(BATCH_PARALLELISM.min, Math.floor(Number(value)) || BATCH_PARALLELISM.default)
  );

/** Pick lessons and start one Word Creator run for each. Empty lessons are listed first. */
export function StartWordBatchDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [coverage, setCoverage] = useState<Coverage>('empty');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [hideActive, setHideActive] = useState(true);
  const [search, setSearch] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(useDeferredValue(search), typing.enabled ? typing.script : null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [settings, setSettings] = useState<Settings>(INITIAL_SETTINGS);

  // word counts and running batches change all the time: always read afresh
  const lessons_q = useQuery(
    trpc.agents.word_batch_picker_lessons.queryOptions(undefined, { enabled: open, staleTime: 0 })
  );
  const all = useMemo(() => lessons_q.data ?? [], [lessons_q.data]);
  const filters = { coverage, category, hideActive, tokens };
  const picked = all.filter((lesson) => selected.has(lesson.id));
  const populated = picked.filter((lesson) => lesson.word_count > 0).length;
  const seeded = picked.filter(isSeededLesson).length;
  const queued = picked.filter((lesson) => lesson.active_batch_item).length;
  const suggestedTitle = autoTitle(picked);
  const budget = parseBudget(settings.budget);
  const imageCost = imageCostHint(picked.length, settings.config);
  const blocked = startBlocked({
    selected: picked.length,
    budgetInvalid: budget === null,
    prompt: settings.prompt
  });

  const toggle = useCallback(
    (id: number) =>
      setSelected((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    []
  );

  const create_mut = useMutation(
    trpc.agents.create_word_batch.mutationOptions({
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: trpc.agents.list_word_batches.queryKey() });
        void queryClient.invalidateQueries(trpc.agents.word_batch_picker_lessons.pathFilter());
        toast.success(
          `Word batch started with ${result.items} ${result.items === 1 ? 'lesson' : 'lessons'}`
        );
        onOpenChange(false);
        void navigate({
          to: '/admin/agents/batches/words/$batchId',
          params: { batchId: String(result.batch_id) }
        });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const submit = () => {
    if (blocked || !budget || create_mut.isPending) return;
    create_mut.mutate({
      lesson_ids: picked.map((lesson) => lesson.id),
      model: settings.model,
      prompt: settings.prompt.trim(),
      parallelism: clampParallelism(settings.parallelism),
      title: settings.title?.trim() || suggestedTitle,
      budget_usd: budget.usd,
      auto_accept: settings.autoAccept,
      word_config: {
        ...settings.config,
        // the choice is only on show for lessons that have words
        apply_mode: populated > 0 ? settings.config.apply_mode : 'append'
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Escape in a field leaves the field alone, and the selection with it
        if (!next && details.reason === 'escape-key' && isTypingTarget(details.event.target)) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[92dvh] flex-col gap-3 overflow-hidden sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>New word batch</DialogTitle>
          <DialogDescription>
            One Word Creator run per lesson. The words wait on the Review Board until you accept
            them.
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto md:grid-cols-[1.35fr_1fr] md:overflow-hidden">
          <LessonBatchPicker
            lessons={filterPickerLessons(all, filters)}
            loading={lessons_q.isPending}
            error={lessons_q.isError && !lessons_q.data ? lessons_q.error.message : null}
            onRetry={() => void lessons_q.refetch()}
            counts={pickerCounts(all, filters)}
            coverage={coverage}
            onCoverageChange={setCoverage}
            category={category}
            onCategoryChange={setCategory}
            hideActive={hideActive}
            onHideActiveChange={setHideActive}
            search={search}
            onSearchChange={setSearch}
            typing={typing}
            selected={selected}
            onSelect={(ids) => setSelected(new Set(ids))}
            onToggle={toggle}
          />
          <SettingsPanel
            settings={settings}
            suggestedTitle={suggestedTitle}
            populated={populated}
            budgetInvalid={budget === null}
            onChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
          />
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <p
            aria-live="polite"
            className="text-xs text-muted-foreground tabular-nums max-sm:text-center"
          >
            {blocked ?? (
              <>
                <span className="font-medium text-foreground">
                  {picked.length} {picked.length === 1 ? 'lesson' : 'lessons'} selected
                </span>
                {seeded > 0 ? ` · ${seeded} Saṅkhyā seeded at $0` : ''}
                {imageCost ? ` · ${imageCost}` : ''}
                {queued > 0 ? (
                  <span className="text-amber-700 dark:text-amber-300">
                    {' '}
                    · {queued} in another batch already
                  </span>
                ) : null}
              </>
            )}
          </p>
          <div className="flex gap-2 max-sm:w-full max-sm:flex-col-reverse">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={blocked !== null || create_mut.isPending}>
              {create_mut.isPending ? <Spinner /> : null}
              Start word batch
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
