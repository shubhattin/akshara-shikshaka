/**
 * Client-side clean-up of a recorded clip: silence trim, loudness leveling, mono WAV. All but
 * `processRecordedBlob` is plain math on samples in [-1, 1].
 */
import { AUDIO_CONTENT_TYPES, type AudioUploadFormat } from './audio_recording';

export type TrimSilenceOptions = {
  /** Analysis window. */
  frameMs?: number;
  /** Quietest level that may count as speech, unless the whole clip is quiet. */
  floorDb?: number;
  /** Speech may be this far below the loudest frame. */
  relativeDb?: number;
  padStartMs?: number;
  padEndMs?: number;
  fadeMs?: number;
  /** A shorter result is distrusted and the clip is left alone. */
  minDurationMs?: number;
};

export type TrimSilenceResult = {
  samples: Float32Array;
  trimmedStartMs: number;
  trimmedEndMs: number;
};

export type LevelLoudnessOptions = {
  /** Analysis window, in samples: 10ms at the default processing rate. */
  frameSamples?: number;
  targetRmsDb?: number;
  /** Frames below this do not count towards the clip's loudness. */
  activeFloorDb?: number;
  maxBoostDb?: number;
  maxPeakDb?: number;
};

export type LevelLoudnessResult = {
  samples: Float32Array;
  /** Gain really applied, after the boost and peak limits. */
  gainDb: number;
  /** Peak of the returned samples; -Infinity for digital silence. */
  peakDb: number;
};

export type ProcessRecordedOptions = {
  trim?: boolean;
  level?: boolean;
  targetSampleRate?: number;
  /** Format of `blob` itself, reported when it is returned unprocessed. */
  fallbackFormat?: AudioUploadFormat;
};

export type ProcessedRecording = {
  blob: Blob;
  format: AudioUploadFormat;
  contentType: string;
  /** Null when unprocessed: the clip was never decoded. */
  durationSec: number | null;
  trimmedStartMs: number;
  trimmedEndMs: number;
  gainDb: number;
  processed: boolean;
  /** Nothing audible in it, as from a muted microphone; false when unprocessed. */
  isNearSilent: boolean;
};

/** Recorders stop by themselves here: far longer than any varṇa or word. */
export const MAX_RECORDING_SECONDS = 45;
export const RECORDING_LIMIT_NOTICE = `Recording stopped automatically at the ${MAX_RECORDING_SECONDS}-second limit.`;
/** Larger or longer clips are not cleaned up: decoded, they could use up a phone's memory. */
export const MAX_DSP_BLOB_BYTES = 10 * 1024 * 1024;
export const MAX_DSP_DURATION_SECONDS = 60;
/** A clip whose peak is below this is taken for a muted microphone, not for quiet speech. */
export const SILENT_PEAK_DB = -50;

const DEFAULT_SAMPLE_RATE = 24_000;
/** Below this even the loudest frame is only noise. */
const NO_SPEECH_DB = -60;
/** The threshold always stays this far under the loudest frame, so quiet voices survive. */
const MIN_HEADROOM_DB = 12;
const WAV_HEADER_BYTES = 44;

const toDb = (amplitude: number) => 20 * Math.log10(amplitude);
const fromDb = (db: number) => 10 ** (db / 20);

/** RMS of each consecutive window; the last one may be shorter. */
function frameRms(samples: Float32Array, frameSize: number): number[] {
  const frames: number[] = [];
  for (let start = 0; start < samples.length; start += frameSize) {
    const end = Math.min(start + frameSize, samples.length);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] ** 2;
    frames.push(Math.sqrt(sum / (end - start)));
  }
  return frames;
}

function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak;
}

/** Too quiet to be speech, whatever single clicks there are in it. */
function isNearSilent(samples: Float32Array, sampleRate: number): boolean {
  if (peakOf(samples) < fromDb(SILENT_PEAK_DB)) return true;
  const noSpeech = fromDb(NO_SPEECH_DB);
  return frameRms(samples, Math.round(sampleRate / 100)).every((rms) => rms < noSpeech);
}

/** Fades both ends in place, to exactly zero at the outermost samples. */
function fadeEdges(samples: Float32Array, fadeSamples: number) {
  const length = Math.min(fadeSamples, Math.floor(samples.length / 2));
  for (let i = 0; i < length; i++) {
    const gain = 0.5 * (1 - Math.cos((Math.PI * i) / length));
    samples[i] *= gain;
    samples[samples.length - 1 - i] *= gain;
  }
}

/**
 * Cuts the silence around the speech, keeping padding for soft onsets (क, ख) and tails (ः, म्).
 * Returns the input itself, untouched, whenever it cannot tell the speech apart.
 */
export function trimSilence(
  samples: Float32Array,
  sampleRate: number,
  {
    frameMs = 10,
    floorDb = -38,
    relativeDb = -32,
    padStartMs = 60,
    padEndMs = 90,
    fadeMs = 10,
    minDurationMs = 120
  }: TrimSilenceOptions = {}
): TrimSilenceResult {
  const untouched = { samples, trimmedStartMs: 0, trimmedEndMs: 0 };
  const msToSamples = (ms: number) => Math.round((ms * sampleRate) / 1000);
  const samplesToMs = (count: number) => (count * 1000) / sampleRate;

  const frameSize = Math.max(1, msToSamples(frameMs));
  const frames = frameRms(samples, frameSize);
  const loudestDb = toDb(frames.reduce((a, b) => Math.max(a, b), 0));
  if (!(loudestDb >= NO_SPEECH_DB)) return untouched;

  const threshold = fromDb(
    Math.min(Math.max(floorDb, loudestDb + relativeDb), loudestDb - MIN_HEADROOM_DB)
  );
  const speech = frames.flatMap((rms, index) => (rms >= threshold ? [index] : []));
  const first = speech.at(0);
  const last = speech.at(-1);
  if (first === undefined || last === undefined) return untouched;

  const start = Math.max(0, first * frameSize - msToSamples(padStartMs));
  const end = Math.min(samples.length, (last + 1) * frameSize + msToSamples(padEndMs));
  if (samplesToMs(end - start) < minDurationMs) return untouched;

  const trimmed = samples.slice(start, end);
  fadeEdges(trimmed, msToSamples(fadeMs));
  return {
    samples: trimmed,
    trimmedStartMs: samplesToMs(start),
    trimmedEndMs: samplesToMs(samples.length - end)
  };
}

/**
 * Brings the speech to a common loudness with one constant gain, so nothing is compressed or
 * clipped. A very peaky clip therefore lands under the target instead of over the peak ceiling.
 * A near-silent clip is left as it is: there is only noise to boost.
 */
export function levelLoudness(
  samples: Float32Array,
  {
    frameSamples = 240,
    targetRmsDb = -16,
    activeFloorDb = -45,
    maxBoostDb = 18,
    maxPeakDb = -1
  }: LevelLoudnessOptions = {}
): LevelLoudnessResult {
  const active = frameRms(samples, frameSamples).filter((rms) => rms >= fromDb(activeFloorDb));
  const peak = peakOf(samples);
  if (active.length === 0 || peak < fromDb(SILENT_PEAK_DB)) {
    return { samples: samples.slice(), gainDb: 0, peakDb: toDb(peak) };
  }

  const activeRms = Math.sqrt(active.reduce((sum, rms) => sum + rms ** 2, 0) / active.length);
  const gainDb = Math.min(targetRmsDb - toDb(activeRms), maxBoostDb, maxPeakDb - toDb(peak));
  const gain = fromDb(gainDb);
  // Rounding to 32-bit floats may land a hair above the ceiling.
  const ceiling = fromDb(maxPeakDb) * (1 - 1e-6);
  const leveled = samples.map((sample) => Math.max(-ceiling, Math.min(ceiling, sample * gain)));
  return { samples: leveled, gainDb, peakDb: toDb(peakOf(leveled)) };
}

/** 16-bit PCM mono WAV file. */
export function encodeMonoWavBytes(
  samples: Float32Array,
  sampleRate: number
): Uint8Array<ArrayBuffer> {
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);

  ascii(0, 'RIFF');
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // channels
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // bytes per sample frame
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);

  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    const pcm = Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff));
    view.setInt16(WAV_HEADER_BYTES + i * 2, pcm, true);
  });
  return bytes;
}

export function encodeMonoWav(samples: Float32Array, sampleRate: number): Blob {
  return new Blob([encodeMonoWavBytes(samples, sampleRate)], { type: AUDIO_CONTENT_TYPES.wav });
}

/**
 * Decodes offline: an `AudioContext` opens the audio device, which on iOS disturbs the microphone.
 * It is only for browsers that cannot decode without one.
 */
async function decode(blob: Blob, sampleRate: number): Promise<AudioBuffer> {
  try {
    const offline = new OfflineAudioContext(1, 1, sampleRate);
    return await offline.decodeAudioData(await blob.arrayBuffer());
  } catch {
    const context = new AudioContext();
    try {
      // read again: the first try used the bytes up
      return await context.decodeAudioData(await blob.arrayBuffer());
    } finally {
      // Browsers allow only a few open contexts; a failed close must not cost the take.
      await context.close().catch(() => undefined);
    }
  }
}

async function decodeToMono(blob: Blob, sampleRate: number): Promise<Float32Array> {
  const decoded = await decode(blob, sampleRate);
  if (decoded.duration > MAX_DSP_DURATION_SECONDS) throw new Error('Too long to clean up');
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * sampleRate), sampleRate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

/**
 * Cleans a fresh recording into a leveled mono WAV. Never rejects: when nothing is asked for, the
 * clip is too big, or this browser cannot decode it, it comes back as it is, `processed: false`.
 */
export async function processRecordedBlob(
  blob: Blob,
  {
    trim = true,
    level = true,
    targetSampleRate = DEFAULT_SAMPLE_RATE,
    fallbackFormat = 'webm'
  }: ProcessRecordedOptions = {}
): Promise<ProcessedRecording> {
  const unprocessed: ProcessedRecording = {
    blob,
    format: fallbackFormat,
    // Without codec parameters, as storage signs uploads.
    contentType: blob.type.split(';')[0].trim() || AUDIO_CONTENT_TYPES[fallbackFormat],
    durationSec: null,
    trimmedStartMs: 0,
    trimmedEndMs: 0,
    gainDb: 0,
    processed: false,
    isNearSilent: false
  };
  if ((!trim && !level) || blob.size > MAX_DSP_BLOB_BYTES) return unprocessed;

  try {
    const decoded = await decodeToMono(blob, targetSampleRate);
    const trimmed = trim
      ? trimSilence(decoded, targetSampleRate)
      : { samples: decoded, trimmedStartMs: 0, trimmedEndMs: 0 };
    const leveled = level
      ? levelLoudness(trimmed.samples)
      : { samples: trimmed.samples, gainDb: 0 };
    return {
      blob: encodeMonoWav(leveled.samples, targetSampleRate),
      format: 'wav',
      contentType: AUDIO_CONTENT_TYPES.wav,
      durationSec: leveled.samples.length / targetSampleRate,
      trimmedStartMs: trimmed.trimmedStartMs,
      trimmedEndMs: trimmed.trimmedEndMs,
      gainDb: leveled.gainDb,
      processed: true,
      isNearSilent: isNearSilent(leveled.samples, targetSampleRate)
    };
  } catch {
    return unprocessed;
  }
}
