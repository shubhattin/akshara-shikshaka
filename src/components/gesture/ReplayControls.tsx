import { useEffect, useRef, useState, type ReactNode } from 'react';
import { HashIcon, PlayIcon } from 'lucide-react';
import { z } from 'zod';
import { Button } from '~/components/ui/button';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';

/** Replay speeds offered next to gesture previews (as in the inspector). */
export const REPLAY_SPEEDS = [0.5, 1, 1.5, 2] as const;

export type ReplayPrefs = {
  speed: number;
  /** Stroke numbers on the previews */
  numbers: boolean;
};

const DEFAULT_PREFS: ReplayPrefs = { speed: 1, numbers: true };
const STORAGE_KEY = 'akshara.review.replay';

const stored_prefs_schema = z.object({
  speed: z
    .number()
    .refine((speed) => REPLAY_SPEEDS.some((s) => s === speed))
    .catch(DEFAULT_PREFS.speed),
  numbers: z.boolean().catch(DEFAULT_PREFS.numbers)
});

function parsePrefs(raw: string | null): ReplayPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const parsed = stored_prefs_schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * Replay speed and stroke numbers for the review surfaces (review dialog, batch board), shared
 * between them and remembered in this browser.
 */
export function useReplayPrefs() {
  const [raw, setRaw] = useStoredValue(STORAGE_KEY);
  const prefs = parsePrefs(raw);
  const update = (patch: Partial<ReplayPrefs>) => {
    try {
      setRaw(JSON.stringify({ ...prefs, ...patch }));
    } catch {
      // storage unavailable (private mode): the choice just isn't remembered
    }
  };
  return { prefs, update };
}

/**
 * A token that replays several previews together: bump it and every preview given it plays from
 * the start (see `GesturePreview`'s `playToken`).
 */
export function usePlayTogether() {
  const [token, setToken] = useState(0);
  return { token, playAll: () => setToken((t) => t + 1) };
}

/** Speed, stroke numbers and (optionally) play-all for the previews around it. */
export function ReplayControls({
  prefs,
  onChange,
  onPlayAll,
  playAllLabel = 'Play both',
  playAllHint,
  className
}: {
  prefs: ReplayPrefs;
  onChange: (patch: Partial<ReplayPrefs>) => void;
  onPlayAll?: () => void;
  playAllLabel?: string;
  /** Shown after the label (its shortcut key) */
  playAllHint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {onPlayAll ? (
        <Button type="button" size="xs" variant="outline" onClick={onPlayAll}>
          <PlayIcon />
          {playAllLabel}
          {playAllHint}
        </Button>
      ) : null}
      <div
        className="flex items-center rounded-md border border-border/60"
        role="group"
        aria-label="Replay speed"
      >
        {REPLAY_SPEEDS.map((speed) => (
          <Button
            key={speed}
            type="button"
            size="xs"
            variant={prefs.speed === speed ? 'secondary' : 'ghost'}
            aria-pressed={prefs.speed === speed}
            onClick={() => onChange({ speed })}
            className="tabular-nums"
          >
            {speed}×
          </Button>
        ))}
      </div>
      <Button
        type="button"
        size="xs"
        variant={prefs.numbers ? 'secondary' : 'ghost'}
        aria-pressed={prefs.numbers}
        title="Stroke numbers"
        onClick={() => onChange({ numbers: !prefs.numbers })}
        className={cn(!prefs.numbers && 'text-muted-foreground')}
      >
        <HashIcon />
        Numbers
      </Button>
    </div>
  );
}

/** Calls `play` whenever `token` moves past its first value (a "play all" press). */
export function usePlayOnToken(token: number | undefined, play: () => void) {
  const seen = useRef(token);
  useEffect(() => {
    if (token === undefined || token === seen.current) return;
    seen.current = token;
    play();
  }, [token, play]);
}
