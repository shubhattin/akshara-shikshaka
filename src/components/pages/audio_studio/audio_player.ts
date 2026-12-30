import { useEffect, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';

/**
 * The page's one sound at a time: starting any of them stops the one before, whether a plain clip
 * or a waveform. A sound has an id; while its waveform is on screen, playing it plays that.
 */

type Sound = { id: string; pause: () => void };

export function createAudioPlayer() {
  let active: Sound | null = null;
  let element: HTMLAudioElement | null = null;
  const waveforms = new Map<string, () => void>();
  const listeners = new Set<() => void>();

  const setActive = (sound: Sound | null) => {
    active = sound;
    for (const listener of listeners) listener();
  };
  const stop = () => {
    const sound = active;
    if (!sound) return;
    setActive(null);
    sound.pause();
  };
  /** The sound plays from now on. */
  const started = (sound: Sound) => {
    if (active?.id !== sound.id) stop();
    setActive(sound);
  };
  const ended = (id: string) => {
    if (active?.id === id) setActive(null);
  };
  const failed = (id: string) => {
    if (active?.id !== id) return;
    setActive(null);
    toast.error('Couldn’t play this audio. Check your connection, then try again.');
  };

  const playClip = (id: string, url: string) => {
    const audio = (element ??= new Audio());
    started({ id, pause: () => audio.pause() });
    audio.src = url;
    audio.onended = () => ended(id);
    // also rejects when stopped before it could start, which is no failure
    audio.play().catch(() => failed(id));
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    playing: () => active?.id ?? null,
    started,
    ended,
    stop,
    toggle: (id: string, url: string) => {
      if (active?.id === id) {
        stop();
        return;
      }
      const playWaveform = waveforms.get(id);
      if (playWaveform) playWaveform();
      else playClip(id, url);
    },
    /** A waveform of the sound is on screen; returns how to take it off again. */
    addWaveform: (id: string, play: () => void) => {
      waveforms.set(id, play);
      return () => {
        waveforms.delete(id);
        ended(id);
      };
    }
  };
}

export type AudioPlayer = ReturnType<typeof createAudioPlayer>;

export const audioUrl = (s3Key: string) => `${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${s3Key}`;

export function useAudioPlayer(): AudioPlayer {
  const [player] = useState(createAudioPlayer);
  useEffect(() => player.stop, [player]);
  return player;
}

/** The id of the sound playing now. */
export const usePlaying = (player: AudioPlayer) =>
  useSyncExternalStore(player.subscribe, player.playing, () => null);
