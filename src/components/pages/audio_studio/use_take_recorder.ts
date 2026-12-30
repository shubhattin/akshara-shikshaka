import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import {
  MAX_RECORDING_SECONDS,
  RECORDING_LIMIT_NOTICE,
  processRecordedBlob,
  type ProcessedRecording
} from '~/util/audio_dsp';
import {
  formatAudioDuration,
  pickSupportedRecordingCodec,
  resolveRecordedCodec,
  stopRecordingAfter,
  type AudioUploadFormat
} from '~/util/audio_recording';

/** The recorder's own output, kept so the clean-up can be redone or undone. */
type RawTake = { blob: Blob; format: AudioUploadFormat; elapsedSec: number };

export type StageTake = {
  /** What it was recorded for, whatever is chosen meanwhile */
  item: AudioStudioItem;
  raw: RawTake;
  clip: ProcessedRecording;
  url: string;
};

export type RecorderPhase =
  | { status: 'idle' }
  /** `previous` comes back when no recording can be started */
  | { status: 'starting'; item: AudioStudioItem; previous: StageTake | null }
  | { status: 'recording'; item: AudioStudioItem; stream: MediaStream }
  | { status: 'processing'; item: AudioStudioItem; raw: RawTake }
  | { status: 'ready'; item: AudioStudioItem; take: StageTake };

const IDLE: RecorderPhase = { status: 'idle' };

const heldTake = (phase: RecorderPhase): StageTake | null => {
  if (phase.status === 'ready') return phase.take;
  return phase.status === 'starting' ? phase.previous : null;
};

/** One take at a time on an open microphone: record, clean up, review. */
export function useTakeRecorder(connect: () => Promise<MediaStream | null>) {
  const [phase, setPhase] = useState<RecorderPhase>(IDLE);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  // Bumped by whatever makes async work still under way stale: a newer step, a discard, unmounting.
  const stepRef = useRef(0);

  const takeUrl = heldTake(phase)?.url;
  useEffect(() => {
    return () => {
      if (takeUrl) URL.revokeObjectURL(takeUrl);
    };
  }, [takeUrl]);
  useEffect(() => {
    return () => {
      stepRef.current += 1;
    };
  }, []);

  const settle = async (item: AudioStudioItem, raw: RawTake, clean: boolean) => {
    const step = ++stepRef.current;
    setPhase({ status: 'processing', item, raw });
    const clip = await processRecordedBlob(raw.blob, {
      trim: clean,
      level: clean,
      fallbackFormat: raw.format
    });
    if (step !== stepRef.current) return;
    setPhase({
      status: 'ready',
      item,
      take: { item, raw, clip, url: URL.createObjectURL(clip.blob) }
    });
  };

  const record = (item: AudioStudioItem, stream: MediaStream, clean: boolean, step: number) => {
    const codec = pickSupportedRecordingCodec();
    if (!codec) throw new Error('This browser cannot record audio.');
    const recorder = new MediaRecorder(
      stream,
      codec.mimeType ? { mimeType: codec.mimeType } : undefined
    );
    const chunks: Blob[] = [];
    const startedAt = performance.now();
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    // Also fires on its own when the microphone goes away: what was recorded is kept.
    recorder.onstop = () => {
      if (recorderRef.current === recorder) recorderRef.current = null;
      if (step !== stepRef.current) return;
      const { format, contentType } = resolveRecordedCodec(codec, recorder.mimeType);
      const blob = new Blob(chunks, { type: contentType });
      if (blob.size === 0) {
        setError('Nothing was recorded. Try again.');
        setPhase(IDLE);
        return;
      }
      void settle(
        item,
        { blob, format, elapsedSec: (performance.now() - startedAt) / 1000 },
        clean
      );
    };
    recorder.start();
    stopRecordingAfter(recorder, MAX_RECORDING_SECONDS, () => toast.info(RECORDING_LIMIT_NOTICE));
    recorderRef.current = recorder;
    setPhase({ status: 'recording', item, stream });
  };

  /** Records a take for the item, in place of the one on stage. */
  const start = async (item: AudioStudioItem, clean: boolean) => {
    const step = ++stepRef.current;
    const previous = heldTake(phase);
    const giveUp = () =>
      setPhase(previous ? { status: 'ready', item: previous.item, take: previous } : IDLE);
    setError(null);
    setPhase({ status: 'starting', item, previous });
    const stream = await connect();
    if (step !== stepRef.current) return;
    if (!stream) {
      giveUp();
      return;
    }
    try {
      record(item, stream, clean, step);
    } catch {
      setError('Couldn’t start recording. Try again, or choose another microphone.');
      giveUp();
    }
  };

  /** Ends the recording, which then becomes the take on stage. */
  const stop = useCallback(() => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }, []);

  const discard = () => {
    stepRef.current += 1;
    setPhase(IDLE);
  };

  /** Clean the take on stage up, or put it back as recorded. */
  const reprocess = (clean: boolean) => {
    if (phase.status === 'ready') void settle(phase.item, phase.take.raw, clean);
    else if (phase.status === 'processing') void settle(phase.item, phase.raw, clean);
  };

  return { phase, error, start, stop, discard, reprocess };
}

export type TakeRecorder = ReturnType<typeof useTakeRecorder>;

/** "1.2s · trimmed 0.4s · +5.1 dB" */
export function describeTake({ raw, clip }: StageTake, clean: boolean): string {
  const length = formatAudioDuration(clip.durationSec ?? raw.elapsedSec);
  if (!clip.processed) return clean ? `${length} · couldn’t clean up, kept as recorded` : length;
  const trimmedMs = clip.trimmedStartMs + clip.trimmedEndMs;
  const parts = [length];
  if (trimmedMs >= 50) parts.push(`trimmed ${formatAudioDuration(trimmedMs / 1000)}`);
  if (Math.abs(clip.gainDb) >= 0.1) {
    parts.push(`${clip.gainDb > 0 ? '+' : '−'}${Math.abs(clip.gainDb).toFixed(1)}\u00a0dB`);
  }
  return parts.join(' · ');
}
