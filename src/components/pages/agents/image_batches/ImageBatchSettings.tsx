import { useId, type ReactNode } from 'react';
import { InfoIcon } from 'lucide-react';
import {
  IMAGE_BATCH_INSTANT_PARALLELISM,
  IMAGE_BATCH_POLL_NOTICE,
  IMAGE_BATCH_QUIET_FLUSH_SECONDS,
  IMAGE_INSTANT_COST_WARNING,
  type ImageBatchConfig,
  type ImageTransport
} from '~/agents/image_batch';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { Switch } from '~/components/ui/switch';
import { cn } from '~/lib/utils';
import { Notice } from '../word/review_controls';
import { estimateLabel } from './image_batch_filters';

export type ImageBatchSettingsValue = {
  /** Null until the admin types one: the title follows the selection */
  title: string | null;
  autoApply: boolean;
  config: Pick<ImageBatchConfig, 'transport' | 'reuse_cross_lesson_images' | 'skip_plaques'>;
  /** Null until the admin chooses: then it follows how many images there are */
  flush: boolean | null;
};

function ToggleRow({
  label,
  hint,
  checked,
  onChange
}: {
  label: ReactNode;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-pretty text-muted-foreground">{hint}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}

const TRANSPORTS = [
  {
    value: 'openai_batch',
    label: 'OpenAI Batch API',
    detail: 'Recommended · 50% cheaper'
  },
  {
    value: 'instant',
    label: 'Instant',
    detail: `QStash · ${IMAGE_BATCH_INSTANT_PARALLELISM} parallel`
  }
] as const satisfies { value: ImageTransport; label: string; detail: string }[];

/** How the images are made, with what each way costs for the words selected. */
function TransportField({
  transport,
  images,
  onChange
}: {
  transport: ImageTransport;
  images: number;
  onChange: (transport: ImageTransport) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <span id={`${id}-label`} className="text-sm leading-none font-medium">
        How to generate
      </span>
      <RadioGroup
        value={transport}
        onValueChange={(next) => onChange(next === 'instant' ? 'instant' : 'openai_batch')}
        aria-labelledby={`${id}-label`}
      >
        {TRANSPORTS.map(({ value, label, detail }) => (
          <label
            key={value}
            htmlFor={`${id}-${value}`}
            className={cn(
              'flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors',
              transport === value
                ? 'border-primary/60 bg-primary/5'
                : 'border-border/70 hover:bg-muted/50'
            )}
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{detail}</span>
            </span>
            <span className="text-right text-xs text-muted-foreground tabular-nums">
              <span className="block text-sm font-medium text-foreground">
                {estimateLabel(images, value)}
              </span>
              for {images} {images === 1 ? 'word' : 'words'}
            </span>
          </label>
        ))}
      </RadioGroup>
      {transport === 'instant' ? (
        <Notice>{IMAGE_INSTANT_COST_WARNING}</Notice>
      ) : (
        <p className="flex items-start gap-2 rounded-lg border border-blue-500/30 bg-blue-500/5 px-2.5 py-1.5 text-xs text-foreground/80">
          <InfoIcon
            className="mt-px size-3.5 shrink-0 text-blue-600 dark:text-blue-400"
            aria-hidden
          />
          <span className="min-w-0 text-pretty">{IMAGE_BATCH_POLL_NOTICE}</span>
        </p>
      )}
    </div>
  );
}

export function ImageBatchSettings({
  value,
  suggestedTitle,
  images,
  flush,
  onChange
}: {
  value: ImageBatchSettingsValue;
  suggestedTitle: string;
  /** Images the selection asks for */
  images: number;
  /** Whether the batch goes to OpenAI at once, chosen or suggested */
  flush: boolean;
  onChange: (patch: Partial<ImageBatchSettingsValue>) => void;
}) {
  const id = useId();
  const { config, autoApply } = value;
  const setConfig = (patch: Partial<ImageBatchSettingsValue['config']>) =>
    onChange({ config: { ...config, ...patch } });
  return (
    <div className="flex flex-col gap-4 overscroll-contain md:overflow-y-auto md:pr-1">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input
          id={`${id}-title`}
          autoComplete="off"
          value={value.title ?? suggestedTitle}
          onChange={(event) => onChange({ title: event.currentTarget.value })}
          maxLength={120}
          placeholder={suggestedTitle || 'Named after the words you select'}
        />
      </div>
      <TransportField
        transport={config.transport}
        images={images}
        onChange={(transport) => setConfig({ transport })}
      />
      <div className="flex flex-col divide-y divide-border/60 rounded-lg border border-border/70 p-3">
        <ToggleRow
          label="Auto-apply finished images to lessons"
          hint={
            autoApply
              ? 'Finished images go live on lessons immediately; you can still inspect, revert, or regenerate any outlier from the batch page.'
              : 'Finished images wait in the Review tab until you approve them.'
          }
          checked={autoApply}
          onChange={(next) => onChange({ autoApply: next })}
        />
        <ToggleRow
          label="Reuse existing images of the same word"
          hint="Copies an existing image of the same word in this language at $0 before spending OpenAI credits."
          checked={config.reuse_cross_lesson_images}
          onChange={(reuse_cross_lesson_images) => setConfig({ reuse_cross_lesson_images })}
        />
        <ToggleRow
          label={
            <>
              Skip <span className="whitespace-nowrap">-कारः</span> letter plaques
            </>
          }
          hint="Letter plaques are rendered deterministically at $0."
          checked={config.skip_plaques}
          onChange={(skip_plaques) => setConfig({ skip_plaques })}
        />
        {config.transport === 'openai_batch' ? (
          <ToggleRow
            label="Submit to OpenAI immediately"
            hint={
              flush
                ? 'Sent as a batch of its own as soon as you start.'
                : `Waits up to ${IMAGE_BATCH_QUIET_FLUSH_SECONDS / 60} minutes to go out together with other images. You can send it from the batch page any time.`
            }
            checked={flush}
            onChange={(next) => onChange({ flush: next })}
          />
        ) : null}
      </div>
    </div>
  );
}
