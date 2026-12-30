import { useEffect, useRef, useState } from 'react';

const BAR_WIDTH = 3;
const BAR_GAP = 2;
/** How often a bar is added, whatever the screen's refresh rate */
const BAR_MS = 50;

/** The loudest sample since the last look, 0 to 1. */
function peakOf(analyser: AnalyserNode, samples: Uint8Array<ArrayBuffer>) {
  analyser.getByteTimeDomainData(samples);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128));
  return peak / 128;
}

function drawBars(canvas: HTMLCanvasElement, peaks: readonly number[]) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const scale = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * scale;
  canvas.height = height * scale;
  context.scale(scale, scale);
  context.fillStyle = getComputedStyle(canvas).color;
  peaks.forEach((peak, index) => {
    const x = width - (peaks.length - index) * (BAR_WIDTH + BAR_GAP);
    // speech is far below full scale: the root lifts it into view
    const bar = Math.max(2, Math.sqrt(peak) * height);
    context.fillRect(x, (height - bar) / 2, BAR_WIDTH, bar);
  });
}

/** Listens to a stream; null when this browser cannot (now): the recording goes on without it. */
function openAnalyser(stream: MediaStream) {
  let context: AudioContext | null = null;
  const close = () => void context?.close().catch(() => undefined);
  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    // iOS starts it suspended when the click that asked for the recording is over
    void context.resume().catch(() => undefined);
    return { analyser, close };
  } catch {
    close();
    return null;
  }
}

/** What the microphone hears, running from right to left while it records. */
export function LiveMicMeter({ stream }: { stream: MediaStream }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const listening = openAnalyser(stream);
    if (!listening) return;
    const { analyser, close } = listening;
    const samples = new Uint8Array(analyser.fftSize);
    const shown = Math.ceil(canvas.clientWidth / (BAR_WIDTH + BAR_GAP));
    let peaks: number[] = [];
    let lastBar = 0;
    let frame = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - lastBar < BAR_MS) return;
      lastBar = now;
      peaks = [...peaks, peakOf(analyser, samples)].slice(-shown);
      drawBars(canvas, peaks);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      close();
    };
  }, [stream]);

  return <canvas ref={canvasRef} aria-hidden className="h-16 w-full text-red-500" />;
}

/** "3.4s" since it appeared */
export function RecordingTimer() {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const startedAt = performance.now();
    const timer = setInterval(() => setElapsedSec((performance.now() - startedAt) / 1000), 100);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.floor(elapsedSec / 60);
  const seconds = (elapsedSec % 60).toFixed(1).padStart(4, '0');
  return (
    <span role="timer" className="font-mono text-sm tabular-nums">
      {minutes}:{seconds}
    </span>
  );
}
