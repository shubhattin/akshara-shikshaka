import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DSP_BLOB_BYTES,
  MAX_DSP_DURATION_SECONDS,
  SILENT_PEAK_DB,
  encodeMonoWav,
  encodeMonoWavBytes,
  levelLoudness,
  processRecordedBlob,
  trimSilence
} from './audio_dsp';

const RATE = 24_000;
const ms = (count: number) => (count * RATE) / 1000;
const db = (value: number) => 10 ** (value / 20);

const silence = (durationMs: number) => new Float32Array(ms(durationMs));
/** A sine at the given RMS level. */
const tone = (durationMs: number, rmsDb: number, hz = 220) =>
  Float32Array.from(
    { length: ms(durationMs) },
    (_, i) => db(rmsDb) * Math.SQRT2 * Math.sin((2 * Math.PI * hz * i) / RATE)
  );
const join = (...parts: Float32Array[]) => Float32Array.from(parts.flatMap((part) => [...part]));
const rmsDb = (samples: Float32Array) =>
  10 * Math.log10(samples.reduce((sum, s) => sum + s * s, 0) / samples.length);
const peak = (samples: Float32Array) => samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0);

describe('trimSilence', () => {
  it('cuts the silence down to 60ms before and 90ms after the speech', () => {
    const result = trimSilence(join(silence(500), tone(400, -20), silence(700)), RATE);
    expect(result.trimmedStartMs).toBeCloseTo(440, 5);
    expect(result.trimmedEndMs).toBeCloseTo(610, 5);
    expect(result.samples).toHaveLength(ms(60 + 400 + 90));
  });

  it('keeps a soft onset inside the padding', () => {
    const onset = tone(40, -48);
    const { samples } = trimSilence(join(silence(500), onset, tone(400, -20), silence(500)), RATE);
    // 20ms of the 60ms padding is silence, then the whole onset, untouched by the fade.
    expect(samples.slice(ms(20), ms(60))).toEqual(onset);
  });

  it('ignores steady room noise', () => {
    const noise = (durationMs: number) => tone(durationMs, -55, 90);
    const result = trimSilence(join(noise(500), tone(400, -20), noise(500)), RATE);
    expect(result.trimmedStartMs).toBeCloseTo(440, 5);
    expect(result.trimmedEndMs).toBeCloseTo(410, 5);
  });

  it('still finds a quiet voice below the usual speech floor', () => {
    const result = trimSilence(join(silence(300), tone(300, -44), silence(300)), RATE);
    expect(result.trimmedStartMs).toBeCloseTo(240, 5);
    expect(result.trimmedEndMs).toBeCloseTo(210, 5);
  });

  it('fades both edges to zero without a jump, leaving the middle and the input alone', () => {
    const input = tone(500, -12);
    const before = input.slice();
    const { samples } = trimSilence(input, RATE);
    expect(samples).toHaveLength(input.length);
    expect(samples[0]).toBeCloseTo(0, 10);
    expect(samples.at(-1)).toBeCloseTo(0, 10);
    expect(peak(samples.slice(0, ms(1)))).toBeLessThan(0.05 * peak(input));
    expect(peak(samples.slice(-ms(1)))).toBeLessThan(0.05 * peak(input));
    expect(samples.slice(ms(10), -ms(10))).toEqual(input.slice(ms(10), -ms(10)));
    expect(input).toEqual(before);
  });

  it.each([
    ['digital silence', silence(800)],
    ['faint noise only', tone(800, -70)],
    ['an empty clip', new Float32Array(0)],
    ['a clip too short to judge', tone(100, -20)]
  ])('returns %s untouched', (_, input) => {
    const result = trimSilence(input, RATE);
    expect(result.samples).toBe(input);
    expect(result).toMatchObject({ trimmedStartMs: 0, trimmedEndMs: 0 });
  });

  it('works at other sample rates', () => {
    const rate = 44_100;
    const speech = new Float32Array(rate / 2).fill(0.2);
    const input = join(new Float32Array(rate), speech, new Float32Array(rate));
    const { trimmedStartMs, trimmedEndMs } = trimSilence(input, rate);
    expect(Math.abs(trimmedStartMs - 940)).toBeLessThanOrEqual(10);
    expect(Math.abs(trimmedEndMs - 910)).toBeLessThanOrEqual(10);
  });
});

describe('levelLoudness', () => {
  it.each([-30, -8])('brings speech at %d dBFS to -16 dBFS', (level) => {
    const { samples, gainDb } = levelLoudness(tone(500, level));
    expect(rmsDb(samples)).toBeCloseTo(-16, 1);
    expect(gainDb).toBeCloseTo(-16 - level, 1);
  });

  it('measures the speech only, not the silence around it', () => {
    const { gainDb } = levelLoudness(join(silence(2000), tone(500, -26), silence(2000)));
    expect(gainDb).toBeCloseTo(10, 1);
  });

  it('boosts by 18 dB at most', () => {
    const { samples, gainDb } = levelLoudness(tone(500, -40));
    expect(gainDb).toBe(18);
    expect(rmsDb(samples)).toBeCloseTo(-22, 1);
  });

  it('holds the peak at -1 dBFS by lowering the gain, not by clipping', () => {
    const input = tone(500, -30);
    input[ms(250)] = 0.7;
    input[ms(300)] = -0.7;
    const { samples, gainDb, peakDb } = levelLoudness(input);
    expect(peak(samples)).toBeLessThanOrEqual(db(-1));
    expect(peakDb).toBeLessThanOrEqual(-1);
    expect(peakDb).toBeCloseTo(-1, 3);
    expect(samples[100] / input[100]).toBeCloseTo(db(gainDb), 4);
  });

  it('does not boost a near-silent clip, however low the speech floor', () => {
    // a sine peaks 3 dB above its RMS level
    const quiet = tone(300, SILENT_PEAK_DB - 5);
    const result = levelLoudness(quiet, { activeFloorDb: -90 });
    expect(result.gainDb).toBe(0);
    expect(result.samples).toEqual(quiet);
    expect(result.samples).not.toBe(quiet);
    expect(levelLoudness(tone(300, SILENT_PEAK_DB), { activeFloorDb: -90 }).gainDb).toBe(18);
  });

  it.each([
    ['silent', silence(300)],
    ['noise-only', tone(300, -60)],
    ['empty', new Float32Array(0)]
  ])('returns a copy of %s input with no gain', (_, input) => {
    const result = levelLoudness(input);
    expect(result.gainDb).toBe(0);
    expect(result.samples).toEqual(input);
    expect(result.samples).not.toBe(input);
  });
});

describe('encodeMonoWav', () => {
  const ascii = (bytes: Uint8Array, start: number, end: number) =>
    new TextDecoder().decode(bytes.slice(start, end));

  it('writes a mono 16-bit PCM header', () => {
    const bytes = encodeMonoWavBytes(new Float32Array(10), RATE);
    const view = new DataView(bytes.buffer);
    expect(bytes).toHaveLength(64);
    expect(ascii(bytes, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(56);
    expect(ascii(bytes, 8, 16)).toBe('WAVEfmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(RATE);
    expect(view.getUint32(28, true)).toBe(RATE * 2);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(bytes, 36, 40)).toBe('data');
    expect(view.getUint32(40, true)).toBe(20);
  });

  it('writes little-endian samples, clamping what is out of range', () => {
    const view = new DataView(encodeMonoWavBytes(Float32Array.of(0, 1, -1, 2, -2), RATE).buffer);
    const pcm = [0, 1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true));
    expect(pcm).toEqual([0, 32767, -32768, 32767, -32768]);
  });

  it('round-trips samples to 16-bit precision', () => {
    const input = tone(20, -10);
    const view = new DataView(encodeMonoWavBytes(input, RATE).buffer);
    const worst = input.reduce((max, sample, i) => {
      const pcm = view.getInt16(44 + i * 2, true);
      return Math.max(max, Math.abs(sample - pcm / (pcm < 0 ? 0x8000 : 0x7fff)));
    }, 0);
    expect(worst).toBeLessThanOrEqual(0.5 / 0x7fff + 1e-7);
  });

  it('wraps the bytes in an audio/wav blob', async () => {
    const input = tone(20, -10);
    const blob = encodeMonoWav(input, RATE);
    expect(blob.type).toBe('audio/wav');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(encodeMonoWavBytes(input, RATE));
  });
});

describe('processRecordedBlob', () => {
  afterEach(() => vi.unstubAllGlobals());

  const recording = new Blob(['raw'], { type: 'audio/webm;codecs=opus' });

  /**
   * Web Audio that "decodes" any blob to `samples`, or fails to when given null. Without
   * `decodesOffline`, only an `AudioContext` can.
   */
  const stubWebAudio = (samples: Float32Array | null, { decodesOffline = true } = {}) => {
    const close = vi.fn(async () => undefined);
    const opened = vi.fn();
    const offlineArgs: number[][] = [];
    const decode = async () => {
      if (!samples) throw new Error('unsupported');
      return { duration: samples.length / RATE };
    };
    vi.stubGlobal(
      'AudioContext',
      class {
        close = close;
        decodeAudioData = decode;
        constructor() {
          opened();
        }
      }
    );
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        destination = {};
        constructor(...args: number[]) {
          offlineArgs.push(args);
        }
        async decodeAudioData() {
          if (!decodesOffline) throw new Error('not here');
          return decode();
        }
        createBufferSource() {
          return { buffer: null, connect: () => undefined, start: () => undefined };
        }
        async startRendering() {
          return { getChannelData: () => samples };
        }
      }
    );
    return { close, opened, offlineArgs };
  };

  it('trims, levels and encodes to 24 kHz mono WAV', async () => {
    const { opened, offlineArgs } = stubWebAudio(join(silence(500), tone(400, -26), silence(700)));
    const result = await processRecordedBlob(recording, { fallbackFormat: 'webm' });
    expect(result).toMatchObject({ format: 'wav', contentType: 'audio/wav', processed: true });
    expect(result.durationSec).toBeCloseTo(0.55, 5);
    expect(result.trimmedStartMs).toBeCloseTo(440, 5);
    expect(result.gainDb).toBeCloseTo(10, 0);
    expect(result.blob.size).toBe(44 + ms(550) * 2);
    expect(result.isNearSilent).toBe(false);
    expect(offlineArgs).toEqual([
      [1, 1, RATE],
      [1, ms(1600), RATE]
    ]);
    // it would open the audio device
    expect(opened).not.toHaveBeenCalled();
  });

  it('decodes with an audio context where it cannot offline, and closes it', async () => {
    const { close, opened } = stubWebAudio(tone(400, -26), { decodesOffline: false });
    close.mockRejectedValueOnce(new Error('closed already'));
    expect((await processRecordedBlob(recording)).processed).toBe(true);
    expect(opened).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  const click = silence(800);
  click[ms(400)] = 0.012;
  it.each([
    ['digital silence', silence(800), true],
    ['the noise of a muted microphone', tone(800, -70), true],
    ['a lone click', click, true],
    ['a very quiet voice', tone(800, -44), false]
  ])('tells whether %s is near silent', async (_, samples, isNearSilent) => {
    stubWebAudio(samples);
    const result = await processRecordedBlob(recording);
    expect(result).toMatchObject({ processed: true, isNearSilent });
    if (isNearSilent) expect(result.gainDb).toBe(0);
  });

  it('keeps a recording that is too big as it is, without decoding it', async () => {
    const { opened, offlineArgs } = stubWebAudio(tone(400, -26));
    const big = new Blob([new Uint8Array(MAX_DSP_BLOB_BYTES + 1)], { type: 'audio/webm' });
    const result = await processRecordedBlob(big);
    expect(result.blob).toBe(big);
    expect(result).toMatchObject({ format: 'webm', processed: false, isNearSilent: false });
    expect(offlineArgs).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
  });

  it('keeps a recording that turns out too long, without rendering it', async () => {
    const { offlineArgs } = stubWebAudio(new Float32Array((MAX_DSP_DURATION_SECONDS + 1) * RATE));
    const result = await processRecordedBlob(recording);
    expect(result).toMatchObject({ blob: recording, processed: false });
    expect(offlineArgs).toEqual([[1, 1, RATE]]);
  });

  it('can trim or level alone', async () => {
    stubWebAudio(join(silence(500), tone(400, -26), silence(700)));
    const trimmed = await processRecordedBlob(recording, { level: false });
    expect(trimmed).toMatchObject({ gainDb: 0, processed: true });
    expect(trimmed.durationSec).toBeCloseTo(0.55, 5);
    const leveled = await processRecordedBlob(recording, { trim: false });
    expect(leveled).toMatchObject({ trimmedStartMs: 0, trimmedEndMs: 0, durationSec: 1.6 });
    expect(leveled.gainDb).toBeCloseTo(10, 1);
  });

  it('passes the recording through when nothing is asked for', async () => {
    const { offlineArgs } = stubWebAudio(tone(400, -26));
    const result = await processRecordedBlob(recording, { trim: false, level: false });
    expect(result.blob).toBe(recording);
    expect(result).toMatchObject({
      format: 'webm',
      contentType: 'audio/webm',
      durationSec: null,
      processed: false
    });
    expect(offlineArgs).toEqual([]);
  });

  it('keeps the recording, and closes the context, when it cannot be decoded', async () => {
    const { close } = stubWebAudio(null);
    const untyped = new Blob(['raw']);
    const result = await processRecordedBlob(untyped, { fallbackFormat: 'm4a' });
    expect(result.blob).toBe(untyped);
    expect(result).toMatchObject({ format: 'm4a', contentType: 'audio/mp4', processed: false });
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the recording when the browser has no Web Audio', async () => {
    const result = await processRecordedBlob(recording);
    expect(result).toMatchObject({ blob: recording, processed: false });
  });
});
