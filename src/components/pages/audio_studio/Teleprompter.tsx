import { Link } from '@tanstack/react-router';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  SquareIcon,
  Volume2Icon
} from 'lucide-react';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { Button } from '~/components/ui/button';
import { audioUrl } from './audio_player';
import { statusOf } from './audio_studio_state';
import { ItemText, STATUS_LABELS } from './ItemText';
import { DesktopKeyHint } from './StageControls';

/** Where the item stands in the queue, and the way to its neighbours and its lesson. */
export function StageHeader({
  item,
  position,
  total,
  canPrev,
  canNext,
  onStep
}: {
  item: AudioStudioItem;
  /** From 1; 0 when the filters leave the item out */
  position: number;
  total: number;
  canPrev: boolean;
  canNext: boolean;
  onStep: (direction: 'next' | 'prev') => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-muted-foreground tabular-nums">
        {position > 0 ? (
          <>
            <span className="font-medium text-foreground">{position}</span> / {total} in queue
          </>
        ) : (
          `Not in this queue (${total})`
        )}
      </p>
      <div className="ml-auto flex items-center gap-1">
        <Link
          to="/lessons/edit/$id"
          params={{ id: String(item.lesson_id) }}
          target="_blank"
          rel="noopener noreferrer"
          preload={false}
          className="mr-1 flex items-center gap-1 rounded-md p-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="max-sm:sr-only">Edit lesson</span>
          <ExternalLinkIcon className="size-4 sm:size-3" aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </Link>
        <Button
          variant="outline"
          className="touch-manipulation max-sm:h-10 max-sm:px-3"
          disabled={!canPrev}
          onClick={() => onStep('prev')}
        >
          <ChevronLeftIcon aria-hidden />
          Prev
          <DesktopKeyHint>K</DesktopKeyHint>
        </Button>
        <Button
          variant="outline"
          className="touch-manipulation max-sm:h-10 max-sm:px-3"
          disabled={!canNext}
          onClick={() => onStep('next')}
        >
          Next
          <DesktopKeyHint>J</DesktopKeyHint>
          <ChevronRightIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** What to say: large enough to read from where the microphone is. */
export function Teleprompter({ item }: { item: AudioStudioItem }) {
  return (
    <div
      aria-live="polite"
      className="flex min-h-40 flex-col items-center justify-center gap-3 text-center sm:min-h-48"
    >
      <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        {item.kind === 'lesson' ? (
          'Varṇa'
        ) : (
          <>
            Word · lesson <span className="text-sm text-foreground">{item.lesson_text}</span>
          </>
        )}
      </span>
      <div className="flex max-w-full items-center justify-center gap-5 max-sm:flex-col">
        {item.image_s3_key ? (
          <img
            key={item.image_s3_key}
            src={audioUrl(item.image_s3_key)}
            alt=""
            width={80}
            height={80}
            className="size-20 shrink-0 rounded-lg bg-muted object-cover ring-1 ring-foreground/10"
          />
        ) : null}
        <p className="max-w-full py-1 text-4xl leading-normal font-semibold text-balance wrap-anywhere sm:text-5xl sm:leading-normal">
          <ItemText item={item} />
        </p>
      </div>
      <p className="max-w-prose text-base text-pretty text-muted-foreground">
        {item.kind === 'lesson' ? item.lesson_text_key : item.text_en}
      </p>
    </div>
  );
}

/** What a new recording replaces, to be heard first. */
export function CurrentAudio({
  item,
  playing,
  disabled,
  onToggle
}: {
  item: AudioStudioItem;
  playing: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  if (!item.audio_s3_key) return null;
  return (
    <Button size="sm" variant="secondary" disabled={disabled} onClick={onToggle}>
      {playing ? <SquareIcon aria-hidden /> : <Volume2Icon aria-hidden />}
      {playing ? 'Stop' : 'Play'} current audio ({STATUS_LABELS[statusOf(item)]})
      {disabled ? null : <DesktopKeyHint>P</DesktopKeyHint>}
    </Button>
  );
}
