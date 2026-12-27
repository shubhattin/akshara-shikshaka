'use client';

import { AnimatePresence } from 'framer-motion';
import * as m from 'framer-motion/m';
import { useAtom } from 'jotai';
import { MdChevronRight } from 'react-icons/md';
import { getLiveStrokePath } from '~/tools/stroke_data/stroke_render';
import { CANVAS_DIMS, type Gesture } from '~/tools/stroke_data/types';
import { rejected_stroke_atom } from './practice_state';
import { missDurationMs } from './miss_feedback';

/**
 * The stroke just rejected, drawn in red with a soft halo over the board while it fades away.
 * Sits over the Konva stage in the same 400×400 canvas units and never takes the pointer, so the
 * learner can draw again straight away.
 */
export const RejectedStrokeOverlay = ({
  look
}: {
  look: Pick<Gesture, 'width' | 'simulate_pressure'> | undefined;
}) => {
  const [rejected, setRejected] = useAtom(rejected_stroke_atom);
  if (!rejected || !look) return null;
  const done = () => setRejected((current) => (current?.id === rejected.id ? null : current));
  return (
    <svg
      viewBox={`0 0 ${CANVAS_DIMS.width} ${CANVAS_DIMS.height}`}
      className="pointer-events-none absolute inset-0 z-20 size-full"
      aria-hidden="true"
    >
      <m.path
        key={rejected.id}
        d={getLiveStrokePath({
          points: rejected.points,
          width: look.width || 6,
          simulate_pressure: look.simulate_pressure
        })}
        className="fill-red-500 dark:fill-red-400"
        style={{ filter: 'drop-shadow(0 0 6px rgb(239 68 68))' }}
        initial={{ opacity: 1 }}
        animate={{ opacity: [1, 1, 0] }}
        transition={{
          duration: missDurationMs(rejected.points) / 1000,
          times: [0, 0.45, 1],
          ease: 'easeIn'
        }}
        onAnimationComplete={done}
      />
    </svg>
  );
};

/** A red glow round the board that flares and fades with each miss. */
export const MissRing = ({ missId }: { missId: number | null }) =>
  missId === null ? null : (
    <m.div
      key={missId}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-30 rounded-[20px] shadow-[0_0_28px_-4px_rgba(239,68,68,0.7),inset_0_0_36px_-12px_rgba(239,68,68,0.45)] ring-2 ring-red-500/80 dark:ring-red-400/80"
      initial={{ opacity: 0 }}
      animate={{ opacity: [0, 1, 0] }}
      transition={{ duration: 0.75, times: [0, 0.2, 1] }}
    />
  );

/**
 * After repeated misses on one stroke: a small, quiet arrow to move on. No label; it brightens on
 * hover and says what it does to screen readers.
 */
export const SkipArrow = ({ show, onSkip }: { show: boolean; onSkip: () => void }) => (
  <AnimatePresence>
    {show ? (
      <m.button
        type="button"
        onClick={onSkip}
        aria-label="Skip this stroke"
        title="Skip this stroke"
        initial={{ opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.15 } }}
        transition={{ type: 'spring', stiffness: 320, damping: 22, delay: 0.35 }}
        className="pointer-events-auto z-40 flex size-8 items-center justify-center rounded-full bg-white/70 text-slate-400 shadow-sm ring-1 ring-slate-300/60 backdrop-blur transition-colors outline-none hover:bg-white hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:bg-slate-900/60 dark:text-slate-500 dark:ring-white/10 dark:hover:bg-slate-900 dark:hover:text-slate-200"
      >
        <MdChevronRight className="size-5" />
      </m.button>
    ) : null}
  </AnimatePresence>
);
