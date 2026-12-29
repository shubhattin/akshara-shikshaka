'use client';

import { useSyncExternalStore } from 'react';
import { CircleHelp } from 'lucide-react';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';
import { cn } from '~/lib/utils';

const LearnWalkthroughSession = deferredComponent(
  async () => (await import('./LearnWalkthroughSession')).LearnWalkthroughSession
);

const GUIDE_SEEN_KEY = 'learn_guide_seen';
const guideSeenListeners = new Set<() => void>();

const subscribeGuideSeen = (onChange: () => void) => {
  guideSeenListeners.add(onChange);
  window.addEventListener('storage', onChange);
  return () => {
    guideSeenListeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
};

const readGuideSeen = () => {
  try {
    return window.localStorage.getItem(GUIDE_SEEN_KEY) === '1';
  } catch {
    return true;
  }
};

const markGuideSeen = () => {
  try {
    window.localStorage.setItem(GUIDE_SEEN_KEY, '1');
  } catch {
    // storage unavailable (private mode) — the attention dot simply stays
  }
  for (const listener of guideSeenListeners) listener();
};

/** Whether the visitor has opened the guide before; `true` on the server so the dot never flashes. */
const useGuideSeen = () => useSyncExternalStore(subscribeGuideSeen, readGuideSeen, () => true);

/** Small pulsing dot that invites first-time visitors to open the guide. */
const AttentionDot = ({ className }: { className?: string }) => (
  <span aria-hidden="true" className={cn('pointer-events-none absolute flex size-2.5', className)}>
    <span className="absolute inline-flex size-full animate-ping rounded-full bg-sky-400 opacity-75 motion-reduce:animate-none" />
    <span className="relative inline-flex size-2.5 rounded-full bg-sky-500 ring-2 ring-white dark:bg-sky-400 dark:ring-slate-900" />
  </span>
);

/**
 * Launches the interactive /learn walkthrough.
 * - `inline`: light-blue pill that sits inside the control dock (desktop).
 * - `icon`: the same without its text, for the narrow dock of phones, where a floating button would
 *   cover the practice canvas or the next-lesson button.
 * - `floating`: fixed bottom-right action button (tablet), so it never takes a full row.
 */
export const LearnWalkthroughTrigger = ({
  onStart,
  variant,
  hidden = false,
  className
}: {
  onStart: () => void;
  variant: 'inline' | 'icon' | 'floating';
  hidden?: boolean;
  className?: string;
}) => {
  const seen = useGuideSeen();
  const start = () => {
    markGuideSeen();
    onStart();
  };

  if (variant === 'floating') {
    return (
      <div
        className={cn(
          'pointer-events-none fixed right-3 bottom-[calc(0.875rem+env(safe-area-inset-bottom))] z-40 transition-all duration-200 sm:right-5 sm:bottom-[calc(1.25rem+env(safe-area-inset-bottom))]',
          hidden && 'translate-y-3 opacity-0',
          className
        )}
      >
        <button
          type="button"
          onClick={start}
          tabIndex={hidden ? -1 : undefined}
          aria-hidden={hidden || undefined}
          aria-label="Open the quick guide to this page"
          className={cn(
            'relative inline-flex h-11 items-center gap-1.5 rounded-full border border-white/60 bg-linear-to-br from-sky-400 via-sky-500 to-cyan-500 pr-4 pl-3 text-sm font-semibold text-white shadow-lg ring-1 shadow-sky-500/35 ring-sky-600/15 transition-[transform,box-shadow] duration-200 outline-none select-none hover:shadow-xl hover:shadow-sky-500/45 focus-visible:ring-3 focus-visible:ring-sky-300 active:scale-95',
            'dark:border-sky-200/25 dark:from-sky-500 dark:via-sky-500 dark:to-cyan-600 dark:shadow-sky-500/25 dark:ring-sky-300/25',
            !hidden && 'pointer-events-auto'
          )}
        >
          <CircleHelp className="size-4.5" strokeWidth={2.4} />
          <span>Guide</span>
          {!seen ? <AttentionDot className="-top-0.5 -right-0.5" /> : null}
        </button>
      </div>
    );
  }

  const iconOnly = variant === 'icon';
  return (
    <button
      type="button"
      onClick={start}
      aria-label="Open the quick guide to this page"
      className={cn(
        'relative inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-sky-300/90 bg-linear-to-br from-sky-50 to-cyan-50 text-sm font-semibold text-sky-800 shadow-xs shadow-sky-600/10 transition-colors outline-none hover:border-sky-400 hover:from-sky-100 hover:to-cyan-100 focus-visible:ring-3 focus-visible:ring-sky-300/70',
        'dark:border-sky-400/40 dark:from-sky-400/15 dark:to-cyan-400/10 dark:text-sky-200 dark:shadow-none dark:hover:border-sky-300/60 dark:hover:from-sky-400/25 dark:hover:to-cyan-400/15 dark:focus-visible:ring-sky-400/40',
        iconOnly ? 'w-10 justify-center' : 'pr-3.5 pl-2',
        className
      )}
    >
      <span className="flex size-6.5 items-center justify-center rounded-lg bg-linear-to-br from-sky-400 to-cyan-500 text-white shadow-xs shadow-sky-500/30 dark:from-sky-400 dark:to-cyan-500">
        <CircleHelp className="size-4" strokeWidth={2.4} />
      </span>
      {iconOnly ? null : <span>Guide</span>}
      {!seen ? <AttentionDot className="-top-1 -right-1" /> : null}
    </button>
  );
};

/**
 * Step-by-step spotlight walkthrough for /learn.
 * Dynamically includes only controls currently rendered on the page (e.g. audio & canvas buttons).
 */
export const LearnWalkthrough = ({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  usePreloadWhenIdle(LearnWalkthroughSession);
  if (!open) return null;
  return <LearnWalkthroughSession onClose={() => onOpenChange(false)} />;
};
