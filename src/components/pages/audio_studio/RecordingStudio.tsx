import { useEffect, type MouseEvent, type ReactNode } from 'react';
import { CheckIcon, ListXIcon, PartyPopperIcon, TriangleAlertIcon } from 'lucide-react';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { Button } from '~/components/ui/button';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';
import { isRecordingSupported } from '~/util/audio_recording';
import { audioUrl, usePlaying, type AudioPlayer } from './audio_player';
import {
  advanceKey,
  settledKeys,
  stepKey,
  uploadReducer,
  type StudioKeyAction
} from './audio_studio_state';
import { MicBar } from './MicBar';
import { STAGE_TAKE, StageControls } from './StageControls';
import { CurrentAudio, StageHeader, Teleprompter } from './Teleprompter';
import type { MicControl } from './use_mic_stream';
import { useStudioKeys } from './use_studio_keys';
import type { TakeRecorder } from './use_take_recorder';
import { newUploadTake, type UploadQueue } from './use_upload_queue';

/** On until switched off, remembered in this browser. */
function useSetting(name: string) {
  const [stored, store] = useStoredValue(`audio_studio_${name}`);
  return [stored !== 'off', (on: boolean) => store(on ? 'on' : 'off')] as const;
}

function SettingPill({
  on,
  title,
  disabled = false,
  onChange,
  children
}: {
  on: boolean;
  title: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant={on ? 'secondary' : 'outline'}
      aria-pressed={on}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn('touch-manipulation rounded-full px-3', !on && 'text-muted-foreground')}
    >
      <CheckIcon className={cn(!on && 'opacity-25')} aria-hidden />
      {children}
    </Button>
  );
}

/** A button pressed with the mouse does not take the focus: Space then still records. */
function keepKeysOnPage(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  if (!event.target.closest('button:not([role="combobox"])')) return;
  event.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function EmptyStage({
  icon,
  title,
  children
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-4 py-10 text-center">
      {icon}
      <h2 className="text-lg font-semibold text-balance">{title}</h2>
      {children}
    </div>
  );
}

export type RecordingStudioProps = {
  /** Every item of the language */
  items: readonly AudioStudioItem[];
  queue: readonly AudioStudioItem[];
  /** The item chosen; the first left to record until one is */
  itemKey: string | undefined;
  /** Looking for certain items: shown also when they are done */
  isSearching: boolean;
  onItemChange: (key: string | undefined) => void;
  /** Runs it now, or once the user gives up the take on stage */
  leaveTake: (then: () => void) => void;
  onShowEverything: () => void;
  onReview: () => void;
  mic: MicControl;
  recorder: TakeRecorder;
  uploads: UploadQueue;
  player: AudioPlayer;
};

export function RecordingStudio(props: RecordingStudioProps) {
  const { items, queue, itemKey, isSearching, mic, recorder, uploads, player } = props;
  const { phase } = recorder;
  const settled = settledKeys(items, uploads.state);
  const stage =
    phase.status === 'idle'
      ? (items.find(({ key }) => key === itemKey) ??
        queue.find(({ key }) => !settled.has(key)) ??
        (isSearching ? queue[0] : undefined))
      : phase.item;

  const stopRecording = recorder.stop;
  const releaseMic = mic.release;
  // leaving the tab: what is being recorded becomes the take on stage, and the microphone closes
  useEffect(
    () => () => {
      stopRecording();
      releaseMic();
      player.stop();
    },
    [stopRecording, releaseMic, player]
  );

  if (!isRecordingSupported()) {
    return (
      <EmptyStage
        icon={<TriangleAlertIcon className="size-6 text-amber-600" aria-hidden />}
        title="This browser can’t record audio"
      >
        <p className="text-sm text-muted-foreground">
          Open this page over HTTPS in a current Chrome, Firefox or Safari.
        </p>
      </EmptyStage>
    );
  }
  if (!stage) {
    const { savedCount } = uploads.state;
    const complete = queue.length > 0;
    return (
      <EmptyStage
        icon={
          complete ? (
            <PartyPopperIcon className="size-6 text-emerald-600" aria-hidden />
          ) : (
            <ListXIcon className="size-6 text-muted-foreground" aria-hidden />
          )
        }
        title={complete ? 'Queue complete' : 'Nothing to record here'}
      >
        <p className="text-sm text-muted-foreground">
          {complete
            ? `Every item of this queue has its take. ${savedCount} saved this session.`
            : 'No item matches these filters.'}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="outline" onClick={props.onShowEverything}>
            Show All Items
          </Button>
          <Button onClick={props.onReview}>Review Audio</Button>
        </div>
      </EmptyStage>
    );
  }
  return <Stage {...props} item={stage} settled={settled} />;
}

function Stage({
  item,
  settled,
  items,
  queue,
  onItemChange,
  leaveTake,
  mic,
  recorder,
  uploads,
  player
}: RecordingStudioProps & { item: AudioStudioItem; settled: ReadonlySet<string> }) {
  const { phase } = recorder;
  const playing = usePlaying(player);
  const [clean, setClean] = useSetting('trim');
  const [reuse, setReuse] = useSetting('reuse');
  const [autoAdvance, setAutoAdvance] = useSetting('advance');

  const busy = phase.status === 'starting' || phase.status === 'recording';
  const place = { items, queue, from: item.key };
  const prevKey = busy ? null : stepKey(place, 'prev');
  const nextKey = busy ? null : stepKey(place, 'next');
  const currentSound = `current:${item.key}`;

  const goTo = (key: string | null) => {
    if (key === null) return;
    leaveTake(() => {
      player.stop();
      onItemChange(key);
    });
  };
  const record = () => {
    player.stop();
    // chosen until told otherwise: not the first one left, which changes once this one is saved
    onItemChange(item.key);
    void recorder.start(item, clean);
  };
  const play = () => {
    if (phase.status === 'ready') player.toggle(STAGE_TAKE, phase.take.url);
    else if (item.audio_s3_key) player.toggle(currentSound, audioUrl(item.audio_s3_key));
  };
  const save = () => {
    if (phase.status !== 'ready') return;
    player.stop();
    const take = newUploadTake({ item, clip: phase.take.clip, reuse });
    uploads.dispatch({ type: 'enqueue', take });
    recorder.discard();
    const after = uploadReducer(uploads.state, { type: 'enqueue', take });
    const next = advanceKey(place, settledKeys(items, after));
    onItemChange(autoAdvance ? (next ?? undefined) : item.key);
  };

  const actions = {
    record,
    stop: recorder.stop,
    play,
    redo: record,
    save,
    next: () => goTo(nextKey),
    prev: () => goTo(prevKey)
  } satisfies Record<StudioKeyAction, () => void>;
  useStudioKeys(
    {
      record: phase.status === 'idle',
      stop: phase.status === 'recording',
      play: phase.status === 'ready' || (phase.status === 'idle' && item.audio_s3_key !== null),
      redo: phase.status === 'ready',
      save: phase.status === 'ready',
      next: nextKey !== null,
      prev: prevKey !== null
    },
    (action) => actions[action]()
  );

  return (
    <section
      aria-label="Recording studio"
      onMouseDown={keepKeysOnPage}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card/40 p-3 sm:p-4"
    >
      <StageHeader
        item={item}
        position={queue.findIndex(({ key }) => key === item.key) + 1}
        total={queue.length}
        canPrev={prevKey !== null}
        canNext={nextKey !== null}
        onStep={(direction) => actions[direction]()}
      />
      <Teleprompter item={item} />
      <div className="flex min-h-7 flex-wrap items-center justify-center gap-2">
        {settled.has(item.key) ? (
          <span className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
            <CheckIcon className="size-3.5" aria-hidden />
            Recorded this session
          </span>
        ) : null}
        <CurrentAudio
          item={item}
          playing={playing === currentSound}
          disabled={phase.status !== 'idle'}
          onToggle={() =>
            item.audio_s3_key && player.toggle(currentSound, audioUrl(item.audio_s3_key))
          }
        />
      </div>
      <StageControls
        phase={phase}
        clean={clean}
        error={mic.state.status === 'error' ? mic.state.message : recorder.error}
        hasAudio={item.audio_s3_key !== null}
        player={player}
        playing={playing}
        autoAdvance={autoAdvance}
        onRecord={record}
        onStop={recorder.stop}
        onPlayTake={play}
        onSave={save}
      />
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-border pt-3">
        <MicBar mic={mic} disabled={busy} />
        <div role="group" aria-label="Recording settings" className="flex flex-wrap gap-1.5">
          <SettingPill
            on={clean}
            disabled={busy}
            title="Cut the silence around a take and level its volume"
            onChange={(on) => {
              setClean(on);
              player.stop();
              recorder.reprocess(on);
            }}
          >
            Trim &amp; level
          </SettingPill>
          <SettingPill
            on={reuse}
            title="Also save a word’s take on the same word in other lessons, where it has no audio"
            onChange={setReuse}
          >
            Reuse on identical words
          </SettingPill>
          <SettingPill
            on={autoAdvance}
            title="Go to the next item as soon as a take is saved"
            onChange={setAutoAdvance}
          >
            Auto-advance
          </SettingPill>
        </div>
      </div>
    </section>
  );
}
