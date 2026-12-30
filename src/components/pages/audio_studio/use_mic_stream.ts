import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useStoredValue } from '~/hooks/use_stored_value';

/** Shared with the recorder of the lesson editor, which stores it as JSON. */
const DEVICE_STORAGE_KEY = 'selected_device_id';

function parseDeviceId(stored: string | null): string | null {
  try {
    const deviceId: string | null = JSON.parse(stored ?? 'null');
    return deviceId;
  } catch {
    return null;
  }
}

export type MicState =
  | { status: 'off' }
  | { status: 'connecting' }
  | { status: 'ready'; stream: MediaStream }
  /** Open, but silenced by the system (a call, Siri, the background): recording opens it anew */
  | { status: 'muted'; stream: MediaStream }
  | { status: 'error'; message: string };

const OFF: MicState = { status: 'off' };

const ERROR_MESSAGES = new Map([
  [
    'NotAllowedError',
    'Microphone access is blocked. Allow it for this site in your browser, then try again.'
  ],
  ['NotFoundError', 'No microphone found. Connect one, then try again.'],
  ['NotReadableError', 'Another app is using the microphone. Close it, then try again.']
]);

const stopStream = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop();
};

const isLive = (stream: MediaStream) =>
  stream.getAudioTracks().some((track) => track.readyState === 'live' && !track.muted);

const openState = (stream: MediaStream): MicState => ({
  status: stream.getAudioTracks()[0]?.muted ? 'muted' : 'ready',
  stream
});

/** The chosen microphone, or the default one when it is not there (anymore). */
async function openMic(
  deviceId: string | null
): Promise<{ stream: MediaStream; isFallback: boolean }> {
  const openDefault = () => navigator.mediaDevices.getUserMedia({ audio: true });
  if (!deviceId) return { stream: await openDefault(), isFallback: false };
  try {
    const audio = { deviceId: { exact: deviceId } };
    return { stream: await navigator.mediaDevices.getUserMedia({ audio }), isFallback: false };
  } catch (error) {
    const isGone =
      error instanceof DOMException &&
      ['OverconstrainedError', 'NotFoundError'].includes(error.name);
    if (!isGone) throw error;
    return { stream: await openDefault(), isFallback: true };
  }
}

/**
 * One microphone stream, opened on demand and kept open between takes: opening it again would lose
 * the start of each. Closed by `release`, by choosing another microphone, and on unmount.
 */
export function useMicStream() {
  const [state, setState] = useState<MicState>(OFF);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [storedDevice, storeDevice] = useStoredValue(DEVICE_STORAGE_KEY);
  const deviceId = parseDeviceId(storedDevice);
  const streamRef = useRef<MediaStream | null>(null);
  /** Ends the listening to the open stream's track */
  const listeningRef = useRef<AbortController | null>(null);
  const openingRef = useRef<Promise<MediaStream | null> | null>(null);
  // Bumped when the stream being opened is not wanted anymore.
  const sessionRef = useRef(0);

  const close = useCallback((next: MicState) => {
    sessionRef.current += 1;
    openingRef.current = null;
    listeningRef.current?.abort();
    listeningRef.current = null;
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) stopStream(stream);
    setState(next);
  }, []);
  const release = useCallback(() => close(OFF), [close]);

  const refreshDevices = useCallback(async () => {
    const found = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    // nameless until the microphone may be used
    setDevices(found.filter((device) => device.kind === 'audioinput' && device.deviceId !== ''));
  }, []);

  /** Follow what becomes of the open stream by itself: stopping a track fires none of these. */
  const listenTo = (stream: MediaStream) => {
    const listening = new AbortController();
    listeningRef.current = listening;
    const { signal } = listening;
    const track = stream.getAudioTracks()[0];
    const onMuteChange = () => setState(openState(stream));
    track?.addEventListener('mute', onMuteChange, { signal });
    track?.addEventListener('unmute', onMuteChange, { signal });
    const onEnded = () =>
      close({
        status: 'error',
        message: 'The microphone was disconnected. Connect it, then try again.'
      });
    track?.addEventListener('ended', onEnded, { signal });
  };

  /** The chosen microphone is not there: say which one records instead, and stay with that. */
  const adoptFallback = (stream: MediaStream) => {
    const track = stream.getAudioTracks()[0];
    const label = track?.label || 'the default microphone';
    toast.warning(`Selected microphone unavailable — switched to ${label}.`);
    const fallbackId = track?.getSettings().deviceId;
    if (fallbackId) storeDevice(JSON.stringify(fallbackId));
  };

  const open = async (wanted: string | null): Promise<MediaStream | null> => {
    const session = ++sessionRef.current;
    setState({ status: 'connecting' });
    try {
      const { stream, isFallback } = await openMic(wanted);
      if (session !== sessionRef.current) {
        stopStream(stream);
        return null;
      }
      streamRef.current = stream;
      listenTo(stream);
      if (isFallback) adoptFallback(stream);
      setState(openState(stream));
      void refreshDevices();
      return stream;
    } catch (error) {
      if (session !== sessionRef.current) return null;
      const name = error instanceof DOMException ? error.name : '';
      setState({
        status: 'error',
        message:
          ERROR_MESSAGES.get(name) ?? 'Couldn’t open the microphone. Check it, then try again.'
      });
      return null;
    }
  };

  const startOpening = (wanted: string | null) => {
    const opening = open(wanted).finally(() => {
      if (openingRef.current === opening) openingRef.current = null;
    });
    openingRef.current = opening;
    return opening;
  };

  /** The open stream, opened first if need be; null when that failed (see `state`). */
  const connect = async (): Promise<MediaStream | null> => {
    const stream = streamRef.current;
    if (stream && isLive(stream)) return stream;
    // muted: closed first, as iOS gives a page only one
    if (stream) release();
    return openingRef.current ?? startOpening(deviceId);
  };

  const selectDevice = (next: string) => {
    storeDevice(JSON.stringify(next));
    if (state.status === 'off') return;
    release();
    void startOpening(next);
  };

  useEffect(() => {
    if (!('mediaDevices' in navigator)) return;
    const onChange = () => void refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, [refreshDevices]);
  useEffect(() => release, [release]);

  return {
    state,
    devices,
    /** The microphone in use, else the one chosen */
    deviceId:
      ('stream' in state ? state.stream.getAudioTracks()[0]?.getSettings().deviceId : undefined) ??
      deviceId,
    connect,
    release,
    selectDevice
  };
}

export type MicControl = ReturnType<typeof useMicStream>;
