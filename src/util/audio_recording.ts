/** Browser helpers shared by every recorder: codec choice, presigned upload, duration label. */

export type AudioUploadFormat = 'webm' | 'wav' | 'm4a' | 'ogg';

/** `mimeType` is for the `MediaRecorder` constructor (empty = browser default). */
export type SelectedAudioCodec = {
  mimeType: string;
  format: AudioUploadFormat;
  contentType: string;
};

export const AUDIO_CONTENT_TYPES = {
  webm: 'audio/webm',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg'
} as const satisfies Record<AudioUploadFormat, string>;

const codec = (mimeType: string, format: AudioUploadFormat): SelectedAudioCodec => ({
  mimeType,
  format,
  contentType: AUDIO_CONTENT_TYPES[format]
});

const RECORDING_CODECS: readonly SelectedAudioCodec[] = [
  // Chrome, Edge, Firefox, Android
  codec('audio/webm;codecs=opus', 'webm'),
  codec('audio/webm', 'webm'),
  // Safari, iOS
  codec('audio/mp4;codecs=mp4a.40.2', 'm4a'),
  codec('audio/mp4', 'm4a'),
  codec('audio/ogg;codecs=opus', 'ogg'),
  // The recorder's own default; `resolveRecordedCodec` finds out what it really produced.
  codec('', 'webm')
];

/** False during SSR, on insecure origins and in browsers without `MediaRecorder`. */
export function isRecordingSupported(): boolean {
  return 'MediaRecorder' in globalThis && 'navigator' in globalThis && 'mediaDevices' in navigator;
}

/** The best codec this browser can record in, or null when it cannot record at all. */
export function pickSupportedRecordingCodec(
  isTypeSupported?: (mime: string) => boolean
): SelectedAudioCodec | null {
  if (!isTypeSupported && !('MediaRecorder' in globalThis)) return null;
  const supports = isTypeSupported ?? ((mime: string) => MediaRecorder.isTypeSupported(mime));
  return RECORDING_CODECS.find(({ mimeType }) => supports(mimeType)) ?? null;
}

/** What a recorder really produced, from its `mimeType` after recording. */
export function resolveRecordedCodec(
  picked: SelectedAudioCodec,
  recorderMimeType: string
): SelectedAudioCodec {
  const container = recorderMimeType.split(';')[0].trim().toLowerCase();
  const actual = RECORDING_CODECS.find(({ contentType }) => contentType === container);
  return actual ? { ...actual, mimeType: recorderMimeType } : picked;
}

/** Stops a running recorder after `maxSeconds`, then calls `onLimit`; not if it stopped before. */
export function stopRecordingAfter(
  recorder: Pick<MediaRecorder, 'state' | 'stop' | 'addEventListener'>,
  maxSeconds: number,
  onLimit: () => void
): void {
  const timer = setTimeout(() => {
    if (recorder.state === 'inactive') return;
    recorder.stop();
    onLimit();
  }, maxSeconds * 1000);
  recorder.addEventListener('stop', () => clearTimeout(timer), { once: true });
}

/** A dropped connection may leave a request hanging: past this it fails, and can be retried. */
export const AUDIO_UPLOAD_TIMEOUT_MS = 90_000;

/** `contentType` must be exactly the type the URL was signed for. */
export async function uploadAudioBlobToPresignedUrl(input: {
  uploadUrl: string;
  blob: Blob;
  contentType: string;
  signal?: AbortSignal;
}): Promise<void> {
  const res = await fetch(input.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': input.contentType },
    body: input.blob,
    signal: input.signal
  }).catch((cause: Error) => {
    if (input.signal?.aborted) throw cause;
    throw new Error('Audio upload failed: could not reach storage', { cause });
  });
  if (!res.ok) {
    throw new Error(`Audio upload failed: ${`${res.status} ${res.statusText}`.trim()}`);
  }
}

/** `1.4s` under ten seconds (typical word clips), `m:ss` from there, `...` while unknown. */
export function formatAudioDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '...';
  const tenths = Math.max(0, Math.round(seconds * 10));
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
