import {
  CheckIcon,
  CloudAlertIcon,
  PlayIcon,
  RotateCwIcon,
  SquareIcon,
  Trash2Icon
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { useLastNonNull } from '~/hooks/use_last_non_null';
import { ConfirmDialog } from '../agents/word_batches/ConfirmDialog';
import { usePlaying, type AudioPlayer } from './audio_player';
import type { UploadTake } from './audio_studio_state';
import type { UploadQueue } from './use_upload_queue';

const takesCount = (count: number) => `${count} ${count === 1 ? 'take' : 'takes'}`;

/** One line that is always there, so that nothing moves as takes come and go. */
export function UploadStatus({ uploads }: { uploads: UploadQueue }) {
  const { takes, savedCount } = uploads.state;
  const sending = takes.filter(({ status }) => status !== 'failed').length;
  return (
    <p
      aria-live="polite"
      className="flex h-5 items-center gap-3 text-xs text-muted-foreground tabular-nums"
    >
      {sending > 0 ? (
        <span className="flex items-center gap-1.5">
          <Spinner className="size-3" />
          Uploading {takesCount(sending)}…
        </span>
      ) : null}
      {savedCount > 0 ? (
        <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
          <CheckIcon className="size-3" aria-hidden />
          {savedCount} saved this session
        </span>
      ) : null}
    </p>
  );
}

function FailedTake({
  take,
  player,
  playing,
  onRetry,
  onDiscard
}: {
  take: UploadTake;
  player: AudioPlayer;
  playing: boolean;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { text, lesson_text, kind } = take.item;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
      <span className="max-w-[50%] truncate py-0.5 text-base leading-snug font-medium">{text}</span>
      {kind === 'word' ? (
        <span className="text-xs text-muted-foreground">lesson {lesson_text}</span>
      ) : null}
      <span className="min-w-0 flex-1 text-xs break-words text-muted-foreground">{take.error}</span>
      <span className="flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${playing ? 'Stop' : 'Play'} the take of ${text}`}
          onClick={() => player.toggle(take.id, take.url)}
        >
          {playing ? <SquareIcon aria-hidden /> : <PlayIcon aria-hidden />}
          {playing ? 'Stop' : 'Play'}
        </Button>
        <Button size="sm" variant="outline" aria-label={`Retry ${text}`} onClick={onRetry}>
          <RotateCwIcon aria-hidden />
          Retry
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`Discard the take of ${text}`}
          title="Discard"
          onClick={onDiscard}
        >
          <Trash2Icon aria-hidden />
        </Button>
      </span>
    </li>
  );
}

/** Takes that could not be saved: they are only in this page, until sent again. */
export function FailedUploads({ uploads, player }: { uploads: UploadQueue; player: AudioPlayer }) {
  const playing = usePlaying(player);
  const [discarding, setDiscarding] = useState<UploadTake | null>(null);
  const lastDiscarding = useLastNonNull(discarding);
  const { dispatch } = uploads;
  const failed = uploads.state.takes.filter(({ status }) => status === 'failed');
  if (failed.length === 0) return null;
  return (
    <section
      aria-label="Failed uploads"
      className="rounded-xl border border-amber-500/50 bg-amber-500/10 px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          <CloudAlertIcon
            className="size-4 shrink-0 text-amber-700 dark:text-amber-400"
            aria-hidden
          />
          {takesCount(failed.length)} not saved. Keep this page open until{' '}
          {failed.length === 1 ? 'it is' : 'they are'}.
        </p>
        <Button size="sm" onClick={() => dispatch({ type: 'retry_all' })}>
          <RotateCwIcon aria-hidden />
          Retry all failed
        </Button>
      </div>
      <ul className="max-h-56 divide-y divide-amber-500/20 overflow-y-auto overscroll-contain">
        {failed.map((take) => (
          <FailedTake
            key={take.id}
            take={take}
            player={player}
            playing={playing === take.id}
            onRetry={() => dispatch({ type: 'retry', id: take.id })}
            onDiscard={() => setDiscarding(take)}
          />
        ))}
      </ul>
      <ConfirmDialog
        open={discarding !== null}
        title={`Discard the take of ${lastDiscarding?.item.text ?? ''}?`}
        description="It was not saved, and cannot be brought back."
        cancelLabel="Keep Take"
        actionLabel="Discard Take"
        destructive
        onClose={() => setDiscarding(null)}
        onConfirm={() => {
          if (discarding) {
            if (playing === discarding.id) player.stop();
            dispatch({ type: 'discard', id: discarding.id });
          }
          setDiscarding(null);
        }}
      />
    </section>
  );
}
