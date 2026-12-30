import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatAudioDuration,
  isRecordingSupported,
  pickSupportedRecordingCodec,
  resolveRecordedCodec,
  stopRecordingAfter,
  uploadAudioBlobToPresignedUrl
} from './audio_recording';

afterEach(() => vi.unstubAllGlobals());

const supporting =
  (...mimes: string[]) =>
  (mime: string) =>
    mimes.includes(mime);

describe('pickSupportedRecordingCodec', () => {
  it.each([
    [
      'Chrome',
      ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'],
      { mimeType: 'audio/webm;codecs=opus', format: 'webm', contentType: 'audio/webm' }
    ],
    [
      'Safari',
      ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2'],
      { mimeType: 'audio/mp4;codecs=mp4a.40.2', format: 'm4a', contentType: 'audio/mp4' }
    ],
    [
      'older Safari',
      ['audio/mp4'],
      { mimeType: 'audio/mp4', format: 'm4a', contentType: 'audio/mp4' }
    ],
    [
      'Ogg-only Firefox',
      ['audio/ogg;codecs=opus'],
      { mimeType: 'audio/ogg;codecs=opus', format: 'ogg', contentType: 'audio/ogg' }
    ],
    [
      'a browser with only its own default',
      [''],
      { mimeType: '', format: 'webm', contentType: 'audio/webm' }
    ]
  ])('picks the codec for %s', (_, mimes, expected) => {
    expect(pickSupportedRecordingCodec(supporting(...mimes))).toEqual(expected);
  });

  it('gives null when nothing is supported', () => {
    expect(pickSupportedRecordingCodec(() => false)).toBeNull();
  });

  it('asks MediaRecorder by default, and gives null without one', () => {
    expect(pickSupportedRecordingCodec()).toBeNull();
    vi.stubGlobal('MediaRecorder', { isTypeSupported: supporting('audio/mp4') });
    expect(pickSupportedRecordingCodec()?.format).toBe('m4a');
  });
});

describe('resolveRecordedCodec', () => {
  const picked = { mimeType: '', format: 'webm', contentType: 'audio/webm' } as const;

  it('believes what the recorder reports', () => {
    expect(resolveRecordedCodec(picked, 'audio/mp4; codecs=mp4a.40.2')).toEqual({
      mimeType: 'audio/mp4; codecs=mp4a.40.2',
      format: 'm4a',
      contentType: 'audio/mp4'
    });
  });

  it('keeps the picked codec when the report is empty or unknown', () => {
    expect(resolveRecordedCodec(picked, '')).toBe(picked);
    expect(resolveRecordedCodec(picked, 'audio/x-other')).toBe(picked);
  });
});

describe('isRecordingSupported', () => {
  it('needs both MediaRecorder and mediaDevices', () => {
    expect(isRecordingSupported()).toBe(false);
    vi.stubGlobal('MediaRecorder', {});
    vi.stubGlobal('navigator', {});
    expect(isRecordingSupported()).toBe(false);
    vi.stubGlobal('navigator', { mediaDevices: {} });
    expect(isRecordingSupported()).toBe(true);
  });
});

describe('uploadAudioBlobToPresignedUrl', () => {
  const blob = new Blob(['clip'], { type: 'audio/webm;codecs=opus' });
  const input = { uploadUrl: 'https://s3.example.com/key', blob, contentType: 'audio/webm' };

  it('PUTs the blob with exactly the signed content type', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await uploadAudioBlobToPresignedUrl(input);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(input.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'audio/webm' },
      body: blob,
      signal: undefined
    });
  });

  it('rejects with the status when storage refuses', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response(null, { status: 403, statusText: 'Forbidden' })
    );
    await expect(uploadAudioBlobToPresignedUrl(input)).rejects.toThrow(
      'Audio upload failed: 403 Forbidden'
    );
  });

  it('explains a network failure', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(uploadAudioBlobToPresignedUrl(input)).rejects.toThrow('could not reach storage');
  });

  it('passes an abort through as it is', async () => {
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => init.signal?.throwIfAborted());
    await expect(
      uploadAudioBlobToPresignedUrl({ ...input, signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('stopRecordingAfter', () => {
  afterEach(() => vi.useRealTimers());

  const recording = () => {
    vi.useFakeTimers();
    const state: RecordingState = 'recording';
    const recorder: EventTarget & Pick<MediaRecorder, 'state' | 'stop'> = Object.assign(
      new EventTarget(),
      {
        state,
        stop: vi.fn(() => {
          Object.assign(recorder, { state: 'inactive' });
          recorder.dispatchEvent(new Event('stop'));
        })
      }
    );
    const onLimit = vi.fn();
    stopRecordingAfter(recorder, 45, onLimit);
    return { recorder, onLimit };
  };

  it('stops at the limit, and says so', () => {
    const { recorder, onLimit } = recording();
    vi.advanceTimersByTime(44_999);
    expect(recorder.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(onLimit).toHaveBeenCalledOnce();
  });

  it('leaves a recording alone that was stopped before', () => {
    const { recorder, onLimit } = recording();
    recorder.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(onLimit).not.toHaveBeenCalled();
  });
});

describe('formatAudioDuration', () => {
  it.each([
    [0, '0.0s'],
    [1.44, '1.4s'],
    [9.94, '9.9s'],
    [9.96, '0:10'],
    [59.7, '1:00'],
    [75, '1:15'],
    [null, '...'],
    [undefined, '...'],
    [Infinity, '...'],
    [NaN, '...']
  ])('formats %s as %s', (seconds, expected) => {
    expect(formatAudioDuration(seconds)).toBe(expected);
  });
});
