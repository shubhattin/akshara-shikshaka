import type { ComponentProps, ReactNode } from 'react';
import {
  CheckIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
  TriangleAlertIcon
} from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';
import { KeyHint } from '../agents/review/KeyHint';
import type { AudioPlayer } from './audio_player';
import { takeWarnings } from './audio_studio_state';
import { LiveMicMeter, RecordingTimer } from './LiveMicMeter';
import { describeTake, type RecorderPhase } from './use_take_recorder';
import { Waveform } from './Waveform';

/** The sound of the take on stage */
export const STAGE_TAKE = 'stage-take';

/** Only where there is a keyboard to press. */
export function DesktopKeyHint({ children, className }: ComponentProps<typeof KeyHint>) {
  return (
    <KeyHint className={cn('max-sm:hidden pointer-coarse:hidden', className)}>{children}</KeyHint>
  );
}

const onSolid = 'border-current/30 bg-transparent text-inherit';
const big =
  'h-14 touch-manipulation gap-2 px-5 text-base sm:h-11 [&_svg:not([class*=size-])]:size-5';

/** What is recorded, or was: always as high, but for warnings, so that the buttons stay in place. */
function SoundPanel({
  phase,
  clean,
  player,
  error
}: {
  phase: RecorderPhase;
  clean: boolean;
  player: AudioPlayer;
  error: string | null;
}) {
  const [sound, caption] = panelContent(phase, clean, player, error);
  const warnings = phase.status === 'ready' ? takeWarnings(phase.take.clip) : [];
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="flex h-16 flex-col justify-center">{sound}</div>
      <div className="flex min-h-6 items-center justify-center pt-1 text-center text-xs text-muted-foreground tabular-nums">
        {caption}
      </div>
      {warnings.map((warning) => (
        <p
          key={warning}
          role="alert"
          className="flex items-center justify-center gap-1.5 pt-1 text-center text-xs font-medium text-amber-700 dark:text-amber-400"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
          {warning}
        </p>
      ))}
    </div>
  );
}

const silence = <div className="border-t border-dashed border-border" />;

function panelContent(
  phase: RecorderPhase,
  clean: boolean,
  player: AudioPlayer,
  error: string | null
): [ReactNode, ReactNode] {
  switch (phase.status) {
    case 'recording':
      return [
        <LiveMicMeter key="meter" stream={phase.stream} />,
        <span key="timer" className="flex items-center gap-2 text-foreground">
          <span
            className="size-2.5 rounded-full bg-red-500 motion-safe:animate-pulse"
            aria-hidden
          />
          <span className="sr-only">Recording</span>
          <RecordingTimer />
        </span>
      ];
    case 'processing':
      return [silence, clean ? 'Trimming and leveling…' : 'Preparing the take…'];
    case 'ready':
      return [
        <Waveform key={phase.take.url} id={STAGE_TAKE} url={phase.take.url} player={player} />,
        describeTake(phase.take, clean)
      ];
    default:
      return [
        silence,
        error ? (
          <span key="error" role="alert" className="text-destructive">
            {error}
          </span>
        ) : null
      ];
  }
}

/** Record and Stop are one button, so that it keeps the focus. */
function RecordButton({
  phase,
  hasAudio,
  onRecord,
  onStop
}: {
  phase: RecorderPhase;
  hasAudio: boolean;
  onRecord: () => void;
  onStop: () => void;
}) {
  const recording = phase.status === 'recording';
  const busy = phase.status === 'starting' || phase.status === 'processing';
  return (
    <Button
      disabled={busy}
      onClick={recording ? onStop : onRecord}
      className={cn(
        big,
        'min-w-44 max-sm:flex-1',
        recording && 'bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-700'
      )}
    >
      {busy ? (
        <Spinner className="size-5" />
      ) : recording ? (
        <SquareIcon className="fill-current" aria-hidden />
      ) : (
        <MicIcon aria-hidden />
      )}
      {recording ? 'Stop' : hasAudio ? 'Record Again' : 'Record'}
      <DesktopKeyHint className={onSolid}>Space</DesktopKeyHint>
    </Button>
  );
}

export function StageControls({
  phase,
  clean,
  error,
  hasAudio,
  player,
  playing,
  autoAdvance,
  onRecord,
  onStop,
  onPlayTake,
  onSave
}: {
  phase: RecorderPhase;
  clean: boolean;
  error: string | null;
  hasAudio: boolean;
  player: AudioPlayer;
  playing: string | null;
  autoAdvance: boolean;
  onRecord: () => void;
  onStop: () => void;
  onPlayTake: () => void;
  onSave: () => void;
}) {
  const playingTake = playing === STAGE_TAKE;
  return (
    <div className="flex flex-col gap-4 max-sm:contents">
      <SoundPanel phase={phase} clean={clean} player={player} error={error} />
      {/* on a phone within reach of the thumb, however long the text above it */}
      <div className="flex flex-wrap items-center justify-center gap-2 max-sm:sticky max-sm:bottom-[env(safe-area-inset-bottom)] max-sm:z-10 max-sm:-mx-3 max-sm:bg-background/95 max-sm:px-3 max-sm:py-2">
        {phase.status === 'ready' ? (
          <>
            <Button
              variant="outline"
              className={cn(big, 'max-sm:flex-1')}
              aria-label={playingTake ? 'Pause the take' : 'Play the take'}
              onClick={onPlayTake}
            >
              {playingTake ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
              {playingTake ? 'Pause' : 'Play'}
              <DesktopKeyHint>P</DesktopKeyHint>
            </Button>
            <Button variant="outline" className={cn(big, 'max-sm:flex-1')} onClick={onRecord}>
              <RotateCcwIcon aria-hidden />
              Re-record
              <DesktopKeyHint>R</DesktopKeyHint>
            </Button>
            <Button className={cn(big, 'min-w-44 max-sm:w-full')} onClick={onSave}>
              <CheckIcon aria-hidden />
              {autoAdvance ? 'Save & Next' : 'Save'}
              <DesktopKeyHint className={onSolid}>Enter</DesktopKeyHint>
            </Button>
          </>
        ) : (
          <RecordButton phase={phase} hasAudio={hasAudio} onRecord={onRecord} onStop={onStop} />
        )}
      </div>
    </div>
  );
}
