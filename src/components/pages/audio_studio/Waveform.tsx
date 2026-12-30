import { useEffect, useState } from 'react';
import WaveSurferPlayer from '@wavesurfer/react';
import type WaveSurfer from 'wavesurfer.js';
import type { AudioPlayer } from './audio_player';

/** A clip drawn as a waveform to click into. The page's player starts and stops it by its id. */
export function Waveform({
  id,
  url,
  player,
  height = 64
}: {
  id: string;
  url: string;
  player: AudioPlayer;
  height?: number;
}) {
  const [wave, setWave] = useState<WaveSurfer | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!wave) return;
    return player.addWaveform(id, () => void wave.play());
  }, [wave, id, player]);

  if (failed) {
    return <p className="text-xs text-muted-foreground">Couldn’t draw the waveform.</p>;
  }
  return (
    <WaveSurferPlayer
      url={url}
      height={height}
      waveColor="#94a3b8"
      progressColor="#10b981"
      cursorColor="#ef4444"
      barWidth={2}
      barGap={1}
      barRadius={2}
      dragToSeek
      onReady={setWave}
      onError={() => setFailed(true)}
      onPlay={(playing) => player.started({ id, pause: () => playing.pause() })}
      onPause={() => player.ended(id)}
      onFinish={() => player.ended(id)}
    />
  );
}
