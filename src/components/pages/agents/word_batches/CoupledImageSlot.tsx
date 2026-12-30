import { useId, useState, type ReactNode } from 'react';
import {
  ImageIcon,
  ImageOffIcon,
  ImagePlusIcon,
  PencilIcon,
  RecycleIcon,
  Trash2Icon
} from 'lucide-react';
import {
  IMAGE_BATCH_POLL_NOTICE,
  IMAGE_INSTANT_COST_WARNING,
  WORD_IMAGE_JOB_STATUS_META,
  type ImageTransport,
  type WordImageJobStatus
} from '~/agents/image_batch';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '~/components/ui/popover';
import { Spinner } from '~/components/ui/spinner';
import { Switch } from '~/components/ui/switch';
import { Textarea } from '~/components/ui/textarea';
import { cn } from '~/lib/utils';
import type { ProposalRow } from '../word/proposal_words';
import {
  promptForMeaning,
  type CoupledImage,
  type ImageDecision,
  type ImageSlot,
  type ReadyImage
} from './coupled_image';
import { CoupledImageThumb, ImageStatusDot } from './CoupledImageThumb';
import type { CoupledImageActions } from './use_word_batch_actions';

type SlotProps = {
  itemId: number;
  row: ProposalRow;
  /** The words are being saved or revised */
  disabled: boolean;
  actions: CoupledImageActions;
  onDecide: (jobId: number, decision: ImageDecision) => void;
};

const TRANSPORTS = [
  { value: 'openai_batch', title: IMAGE_BATCH_POLL_NOTICE },
  { value: 'instant', title: IMAGE_INSTANT_COST_WARNING }
] as const satisfies { value: ImageTransport; title: string }[];

/** The same action through either transport, the cheap one first. */
function TransportButtons({
  labels,
  about,
  disabled,
  onPick
}: {
  labels: Record<ImageTransport, string>;
  /** What the buttons do and to which word, for screen readers */
  about: string;
  disabled: boolean;
  onPick: (transport: ImageTransport) => void;
}) {
  return (
    <div role="group" aria-label={about} className="flex flex-wrap gap-1">
      {TRANSPORTS.map(({ value, title }) => (
        <Button
          key={value}
          size="xs"
          variant="outline"
          disabled={disabled}
          title={title}
          onClick={() => onPick(value)}
        >
          {labels[value]}
        </Button>
      ))}
    </div>
  );
}

/** A 64×64 frame for what is not a picture (yet). */
function Frame({
  title,
  className,
  children
}: {
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      title={title}
      className={cn(
        'grid size-16 shrink-0 place-items-center rounded-lg border border-dashed border-border text-muted-foreground',
        className
      )}
    >
      {children}
    </div>
  );
}

function SlotLayout({ frame, children }: { frame: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 sm:w-64">
      {frame}
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">{children}</div>
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-[11px] leading-4 text-muted-foreground">{children}</p>
);

/** The word means something else by now than what the picture was made for. */
const StaleMeaning = ({ image }: { image: CoupledImage }) => (
  <p className="text-[11px] leading-4 break-words text-amber-700 dark:text-amber-400">
    Made for “{image.text_en_snapshot}”
  </p>
);

const BACKDROPS = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
] as const;

function EnlargedImage({ image }: { image: ReadyImage }) {
  const [tone, setTone] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  );
  return (
    <>
      <CoupledImageThumb
        image={image}
        size={320}
        tone={tone}
        className="aspect-square h-auto w-full rounded-md"
      />
      <div className="flex items-center gap-2">
        <PopoverTitle className="min-w-0 flex-1 truncate">
          {image.word_snapshot}{' '}
          <span className="text-xs font-normal text-muted-foreground">
            {image.text_en_snapshot}
          </span>
        </PopoverTitle>
        <div role="group" aria-label="Backdrop" className="flex gap-0.5">
          {BACKDROPS.map(({ value, label }) => (
            <Button
              key={value}
              size="xs"
              variant={tone === value ? 'secondary' : 'ghost'}
              aria-pressed={tone === value}
              onClick={() => setTone(value)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
    </>
  );
}

function ZoomableThumb({ image, faded }: { image: ReadyImage; faded: boolean }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Enlarge the image of ${image.word_snapshot}`}
        title="Enlarge"
        className="shrink-0 cursor-zoom-in overflow-hidden rounded-lg ring-1 ring-foreground/10 outline-none hover:ring-primary/60 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <CoupledImageThumb
          image={image}
          size={64}
          className={cn('size-16 transition-opacity', faded && 'opacity-40')}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-85 max-w-[calc(100vw-2rem)]">
        <EnlargedImage image={image} />
      </PopoverContent>
    </Popover>
  );
}

/** Edit the prompt and make the picture again. What was typed outlives closing the popover. */
function RemakeControl({
  image,
  row,
  disabled,
  onRemake
}: {
  image: CoupledImage;
  row: ProposalRow;
  disabled: boolean;
  onRemake: (transport: ImageTransport, prompt: string | undefined) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [edited, setEdited] = useState<string | null>(null);
  const prompt = edited ?? promptForMeaning(image, row.text_en);
  const failed = image.status === 'failed';
  const label = failed ? 'Edit prompt' : 'Redo';
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            aria-label={`${label}: image of ${image.word_snapshot}`}
            title="Edit the prompt and regenerate"
          />
        }
      >
        <PencilIcon />
        {label}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
        <Label htmlFor={id}>Prompt for {image.word_snapshot}</Label>
        <Textarea
          id={id}
          value={prompt}
          maxLength={8000}
          onChange={(event) => setEdited(event.currentTarget.value)}
          className="max-h-64 min-h-40 overscroll-contain text-xs"
        />
        {failed ? null : (
          <p className="text-xs text-muted-foreground">
            The image shown now is discarded once you regenerate.
          </p>
        )}
        <TransportButtons
          about={`Regenerate the image of ${image.word_snapshot}`}
          labels={{
            openai_batch: 'Regenerate (Batch · 50% off)',
            instant: 'Regenerate now (Instant · 2×)'
          }}
          disabled={disabled || prompt.trim() === ''}
          onPick={(transport) => {
            // the prompt stays, in case this is refused
            setOpen(false);
            onRemake(transport, prompt === image.prompt_snapshot ? undefined : prompt.trim());
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The picture is deleted, so the first press only asks. */
function DiscardButton({
  word,
  disabled,
  onDiscard
}: {
  word: string;
  disabled: boolean;
  onDiscard: () => void;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      size={armed ? 'xs' : 'icon-xs'}
      variant={armed ? 'destructive' : 'ghost'}
      disabled={disabled}
      aria-label={
        armed ? `Discard the image of ${word}: press to confirm` : `Discard the image of ${word}`
      }
      title={armed ? 'Press again to delete the image' : 'Discard the image'}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (armed) onDiscard();
        setArmed(!armed);
      }}
    >
      {armed ? 'Discard?' : <Trash2Icon />}
    </Button>
  );
}

function SlotSwitch({
  label,
  word,
  checked,
  disabled,
  onChange
}: {
  label: string;
  word: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Label className="flex h-5 cursor-pointer items-center gap-1.5 text-xs font-medium">
      <Switch size="sm" checked={checked} disabled={disabled} onCheckedChange={onChange} />
      {label}
      <span className="sr-only"> for {word}</span>
    </Label>
  );
}

function ReadyControls({
  slot,
  ...props
}: SlotProps & { slot: Extract<ImageSlot, { kind: 'ready' }> }) {
  const { row, disabled, actions, onDecide } = props;
  const { image, included, note, staleMeaning } = slot;
  const pending = actions.isPending(`job:${image.id}`);
  const locked = disabled || pending;
  const saved = row.picked && included;
  return (
    <SlotLayout frame={<ZoomableThumb image={image} faded={pending || !saved} />}>
      {note ? (
        <Note>{note}</Note>
      ) : (
        <>
          <SlotSwitch
            label={saved ? 'Included' : 'Skipped'}
            word={row.word}
            checked={saved}
            disabled={locked || !row.picked}
            onChange={(next) => onDecide(image.id, { imageChoice: next ? 'use' : 'skip' })}
          />
          <div className="-ml-2 flex items-center gap-0.5">
            <RemakeControl
              image={image}
              row={row}
              disabled={locked}
              onRemake={(transport, prompt) =>
                actions.regenerate({ job_id: image.id, prompt, transport })
              }
            />
            {image.status === 'applied' ? null : (
              <DiscardButton
                word={image.word_snapshot}
                disabled={locked}
                onDiscard={() => actions.discard(image.id)}
              />
            )}
            {pending ? <Spinner className="size-3" /> : null}
          </div>
        </>
      )}
      {staleMeaning ? <StaleMeaning image={image} /> : null}
    </SlotLayout>
  );
}

function progressLabel(status: WordImageJobStatus) {
  if (status === 'submitted') return 'In OpenAI batch…';
  return status === 'processing' ? 'Generating…' : WORD_IMAGE_JOB_STATUS_META[status].label;
}

function ActiveControls({
  slot,
  row,
  disabled,
  onDecide
}: SlotProps & { slot: Extract<ImageSlot, { kind: 'active' }> }) {
  const { image, included, note, staleMeaning } = slot;
  return (
    <SlotLayout
      frame={
        <Frame className="border-solid bg-muted/60 motion-safe:animate-pulse">
          <ImageIcon className="size-5" aria-hidden />
        </Frame>
      }
    >
      <span
        title={WORD_IMAGE_JOB_STATUS_META[image.status].hint}
        className="inline-flex items-center gap-1.5 rounded-md border border-border/80 px-1.5 py-px text-[11px] leading-4 font-medium"
      >
        <ImageStatusDot status={image.status} />
        {progressLabel(image.status)}
      </span>
      {note ? (
        <Note>{note}</Note>
      ) : (
        <SlotSwitch
          label="Auto-attach when ready"
          word={row.word}
          checked={row.picked && included}
          disabled={disabled || !row.picked}
          onChange={(attachPending) => onDecide(image.id, { attachPending })}
        />
      )}
      {staleMeaning ? <StaleMeaning image={image} /> : null}
    </SlotLayout>
  );
}

function FailedControls({ image, ...props }: SlotProps & { image: CoupledImage }) {
  const { row, disabled, actions } = props;
  const pending = actions.isPending(`job:${image.id}`);
  const locked = disabled || pending;
  const reason = image.error ?? WORD_IMAGE_JOB_STATUS_META.failed.hint;
  return (
    <SlotLayout
      frame={
        <Frame title={reason} className="border-destructive/40 bg-destructive/5 text-destructive">
          {pending ? (
            <Spinner className="size-4" />
          ) : (
            <ImageOffIcon className="size-5" aria-hidden />
          )}
        </Frame>
      }
    >
      <p title={reason} className="line-clamp-2 text-[11px] leading-4 break-words text-destructive">
        {reason}
      </p>
      <TransportButtons
        about={`Try the image of ${image.word_snapshot} again`}
        labels={{ openai_batch: 'Retry (Batch)', instant: 'Retry (Instant · 2×)' }}
        disabled={locked}
        onPick={(transport) => actions.regenerate({ job_id: image.id, transport })}
      />
      <div className="-ml-2">
        <RemakeControl
          image={image}
          row={row}
          disabled={locked}
          onRemake={(transport, prompt) =>
            actions.regenerate({ job_id: image.id, prompt, transport })
          }
        />
      </div>
    </SlotLayout>
  );
}

function GenerateControls({ itemId, row, disabled, actions }: SlotProps) {
  const word = row.word.trim().normalize('NFC');
  const text_en = row.text_en.trim();
  // only a word that is saved needs a picture
  if (!row.picked || word === '' || text_en === '') return null;
  const pending = actions.isPending(`word:${itemId}:${word}`);
  return (
    <SlotLayout
      frame={
        <Frame>
          {pending ? (
            <Spinner className="size-4" />
          ) : (
            <ImagePlusIcon className="size-5 opacity-60" aria-hidden />
          )}
        </Frame>
      }
    >
      <p className="text-xs font-medium text-muted-foreground">
        {pending ? 'Queueing…' : 'Generate image'}
      </p>
      <TransportButtons
        about={`Generate an image for ${word}`}
        labels={{ openai_batch: 'Batch · 50% off', instant: 'Instant · 2×' }}
        disabled={disabled || pending}
        onPick={(transport) => actions.enqueue({ item_id: itemId, word, text_en, transport })}
      />
    </SlotLayout>
  );
}

const PassiveBadge = ({ title, children }: { title: string; children: ReactNode }) => (
  <p
    title={title}
    className="inline-flex w-fit items-center gap-1 rounded-md border border-border/80 px-1.5 py-0.5 text-[11px] leading-4 font-medium text-muted-foreground"
  >
    {children}
  </p>
);

/** The picture of one proposed word: look at it, keep or skip it, make it (again), or wait for it. */
export function CoupledImageSlot({ slot, ...props }: SlotProps & { slot: ImageSlot }) {
  switch (slot.kind) {
    case 'ready':
      return <ReadyControls key={slot.image.id} slot={slot} {...props} />;
    case 'active':
      return <ActiveControls slot={slot} {...props} />;
    case 'failed':
      return <FailedControls key={slot.image.id} image={slot.image} {...props} />;
    case 'none':
      return <GenerateControls {...props} />;
    case 'plaque':
      return (
        <PassiveBadge title="A lotus plaque of the letter is drawn when the word is saved">
          <ImageIcon className="size-3" aria-hidden />
          $0 lotus plaque
        </PassiveBadge>
      );
    case 'reuse':
      return (
        <PassiveBadge title={`The word gets the image it has in ${slot.lessonText}`}>
          <RecycleIcon className="size-3" aria-hidden />
          Reuses image
        </PassiveBadge>
      );
    case 'kept':
      return (
        <PassiveBadge title="The lesson’s word has an image already">
          <ImageIcon className="size-3" aria-hidden />
          Keeps its image
        </PassiveBadge>
      );
    case 'hidden':
      return null;
  }
}
