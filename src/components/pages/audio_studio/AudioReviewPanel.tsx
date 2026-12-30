import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AudioLinesIcon,
  ExternalLinkIcon,
  MicIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon
} from 'lucide-react';
import { toast } from 'sonner';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { useTRPC } from '~/api/client';
import { Button, buttonVariants } from '~/components/ui/button';
import { useLastNonNull } from '~/hooks/use_last_non_null';
import { cn } from '~/lib/utils';
import { timeAgo } from '../agents/gesture_hub/time';
import { ConfirmDialog } from '../agents/word_batches/ConfirmDialog';
import { audioUrl, usePlaying, type AudioPlayer } from './audio_player';
import { statusOf } from './audio_studio_state';
import { ItemText, KindPill, StatusPill } from './ItemText';
import { invalidateAudio, targetOf, updateItems } from './studio_queries';
import { Waveform } from './Waveform';

/** Rows are added this many at a time: a language has thousands. */
const PAGE_SIZE = 60;

const soundOf = (item: AudioStudioItem) => `review:${item.key}`;

function RowActions({
  item,
  waveOpen,
  onToggleWave,
  onRecord,
  onRemove
}: {
  item: AudioStudioItem;
  waveOpen: boolean;
  onToggleWave: () => void;
  onRecord: () => void;
  onRemove: () => void;
}) {
  const { text } = item;
  const hasAudio = item.audio_id !== null;
  return (
    <div className="flex shrink-0 items-center gap-1 max-sm:w-full">
      <Button
        variant="outline"
        className="touch-manipulation max-sm:h-10 max-sm:flex-1 sm:w-26"
        aria-label={`${hasAudio ? 'Re-record' : 'Record'} ${text}`}
        onClick={onRecord}
      >
        <MicIcon aria-hidden />
        {hasAudio ? 'Re-record' : 'Record'}
      </Button>
      {/* kept in place without audio, so that the rows line up */}
      <Button
        size="icon"
        variant="ghost"
        className={cn('touch-manipulation max-sm:size-10', !hasAudio && 'invisible')}
        aria-label={`Waveform of ${text}`}
        title="Waveform"
        aria-expanded={waveOpen}
        onClick={onToggleWave}
      >
        <AudioLinesIcon aria-hidden />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className={cn('touch-manipulation max-sm:size-10', !hasAudio && 'invisible')}
        aria-label={`Remove the audio of ${text}`}
        title="Remove audio"
        onClick={onRemove}
      >
        <Trash2Icon aria-hidden />
      </Button>
      <Link
        to="/lessons/edit/$id"
        params={{ id: String(item.lesson_id) }}
        target="_blank"
        rel="noopener noreferrer"
        preload={false}
        aria-label={`Edit lesson ${item.lesson_text} (opens in a new tab)`}
        title="Edit lesson"
        className={cn(buttonVariants({ size: 'icon', variant: 'ghost' }), 'max-sm:size-10')}
      >
        <ExternalLinkIcon aria-hidden />
      </Link>
    </div>
  );
}

function ReviewRow({
  item,
  playing,
  player,
  waveOpen,
  onToggleWave,
  onRecord,
  onRemove
}: {
  item: AudioStudioItem;
  playing: boolean;
  player: AudioPlayer;
  waveOpen: boolean;
  onToggleWave: () => void;
  onRecord: () => void;
  onRemove: () => void;
}) {
  const url = item.audio_s3_key ? audioUrl(item.audio_s3_key) : null;
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 [contain-intrinsic-size:auto_3.75rem] [content-visibility:auto]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          size="icon-lg"
          variant={playing ? 'default' : 'secondary'}
          className="touch-manipulation rounded-full max-sm:size-11"
          disabled={url === null}
          aria-label={
            url === null ? `${item.text} has no audio` : `${playing ? 'Stop' : 'Play'} ${item.text}`
          }
          onClick={() => url && player.toggle(soundOf(item), url)}
        >
          {playing ? <SquareIcon className="fill-current" aria-hidden /> : <PlayIcon aria-hidden />}
        </Button>
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate py-0.5 text-lg leading-snug font-medium">
            <ItemText item={item} />
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {item.kind === 'lesson' ? item.lesson_text_key : item.text_en}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:w-28">
          <KindPill item={item} />
          {item.kind === 'word' ? (
            <span
              title={`Lesson ${item.lesson_text}`}
              className="max-w-14 truncate rounded-md bg-muted px-1.5 py-0.5 text-sm leading-snug"
            >
              <span className="sr-only">Lesson </span>
              {item.lesson_text}
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-2 max-sm:w-full lg:w-72">
          <StatusPill status={statusOf(item)} />
          {item.audio_description ? (
            <span
              title={item.audio_description}
              className="min-w-0 truncate text-xs text-muted-foreground max-lg:sm:hidden"
            >
              {item.audio_description}
              {item.audio_updated_at ? ` · ${timeAgo(item.audio_updated_at)}` : ''}
            </span>
          ) : null}
        </div>
        <RowActions
          item={item}
          waveOpen={waveOpen}
          onToggleWave={onToggleWave}
          onRecord={onRecord}
          onRemove={onRemove}
        />
      </div>
      {waveOpen && url ? (
        <div className="min-h-12 px-1 sm:pl-12">
          <Waveform key={url} id={soundOf(item)} url={url} player={player} height={48} />
        </div>
      ) : null}
    </li>
  );
}

function useRemoveAudio(onDone: () => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const remove_mut = useMutation(trpc.audio_assets.attach_existing_audio.mutationOptions());
  const remove = (item: AudioStudioItem) =>
    remove_mut.mutate(
      { target: targetOf(item), audio_id: null },
      {
        onSuccess: () => {
          updateItems(queryClient, trpc, (items) =>
            items.map((other) =>
              other.key === item.key
                ? {
                    ...other,
                    audio_id: null,
                    audio_s3_key: null,
                    audio_type: null,
                    audio_description: null,
                    audio_updated_at: null
                  }
                : other
            )
          );
          void invalidateAudio(queryClient, trpc);
          toast.success(`Removed the audio of ${item.text}`);
          onDone();
        },
        onError: (error) => toast.error(`Couldn’t remove the audio: ${error.message}`)
      }
    );
  return { remove, removing: remove_mut.isPending };
}

/** Every varṇa and word with the audio it has: to listen through, record again or clear. */
export function AudioReviewPanel({
  items,
  player,
  onRecord,
  onClearFilters
}: {
  /** As filtered */
  items: readonly AudioStudioItem[];
  player: AudioPlayer;
  onRecord: (item: AudioStudioItem) => void;
  onClearFilters: () => void;
}) {
  const playing = usePlaying(player);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [waveKey, setWaveKey] = useState<string | null>(null);
  const [removingItem, setRemovingItem] = useState<AudioStudioItem | null>(null);
  // still named while the dialog fades out
  const lastRemoving = useLastNonNull(removingItem);
  const { remove, removing } = useRemoveAudio(() => setRemovingItem(null));

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-4 py-12 text-center text-sm">
        <p className="text-muted-foreground">No item matches these filters.</p>
        <Button variant="outline" onClick={onClearFilters}>
          Clear Filters
        </Button>
      </div>
    );
  }
  return (
    <>
      <ul
        aria-label="Audio of varṇas and words"
        className="divide-y divide-border overflow-hidden rounded-xl border border-border"
      >
        {items.slice(0, shown).map((item) => (
          <ReviewRow
            key={item.key}
            item={item}
            playing={playing === soundOf(item)}
            player={player}
            waveOpen={waveKey === item.key}
            onToggleWave={() => setWaveKey(waveKey === item.key ? null : item.key)}
            onRecord={() => onRecord(item)}
            onRemove={() => setRemovingItem(item)}
          />
        ))}
      </ul>
      {items.length > shown ? (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => setShown(shown + PAGE_SIZE)}
        >
          Show {Math.min(PAGE_SIZE, items.length - shown)} More of {items.length - shown}
        </Button>
      ) : null}
      <ConfirmDialog
        open={removingItem !== null}
        title={`Remove the audio of ${lastRemoving?.text ?? ''}?`}
        description="Learners won’t hear it in this lesson anymore. The recording stays in the audio library."
        cancelLabel="Keep Audio"
        actionLabel="Remove Audio"
        destructive
        pending={removing}
        onClose={() => setRemovingItem(null)}
        onConfirm={() => {
          if (!removingItem) return;
          if (playing === soundOf(removingItem)) player.stop();
          remove(removingItem);
        }}
      />
    </>
  );
}
