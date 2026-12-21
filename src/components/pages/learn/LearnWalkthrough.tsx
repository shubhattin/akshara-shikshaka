'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ArrowRight, CircleHelp, X } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';
import {
  computePopoverLayout,
  computeSpotlightRect,
  LEARN_WALKTHROUGH_STEPS,
  type PopoverLayout,
  type SpotlightRect,
  type WalkthroughPlacement,
  type WalkthroughStep
} from './learn_walkthrough_layout';

const isVisibleElement = (el: Element | null): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
};

const getPresentSteps = (steps: readonly WalkthroughStep[]): WalkthroughStep[] =>
  steps.filter((step) => isVisibleElement(document.querySelector(step.target)));

/** Compact trigger button that launches the interactive /learn walkthrough. */
export const LearnWalkthroughTrigger = ({
  onStart,
  className
}: {
  onStart: () => void;
  className?: string;
}) => (
  <Button
    type="button"
    variant="outline"
    size="sm"
    onClick={onStart}
    className={cn(
      'h-8 gap-1.5 rounded-full border-indigo-200/85 bg-white/90 px-3 text-xs font-semibold text-indigo-700 shadow-xs shadow-indigo-950/5 transition-colors hover:border-indigo-400 hover:bg-indigo-50/90 hover:text-indigo-800 dark:border-border/70 dark:bg-card/85 dark:font-medium dark:text-muted-foreground dark:shadow-2xs dark:hover:border-indigo-400/60 dark:hover:bg-card dark:hover:text-foreground',
      className
    )}
  >
    <CircleHelp className="size-3.5 text-indigo-600 dark:text-indigo-400" />
    <span>Guide</span>
  </Button>
);

const PopoverArrow = ({
  placement,
  offset
}: {
  placement: WalkthroughPlacement;
  offset: number;
}) => {
  const base =
    'pointer-events-none absolute size-3 rotate-45 border border-indigo-300/90 bg-white dark:border-indigo-400/55 dark:bg-slate-800';
  if (placement === 'bottom') {
    return (
      <span
        aria-hidden="true"
        style={{ left: offset - 6 }}
        className={cn(base, '-top-[7px] border-r-0 border-b-0')}
      />
    );
  }
  if (placement === 'top') {
    return (
      <span
        aria-hidden="true"
        style={{ left: offset - 6 }}
        className={cn(base, '-bottom-[7px] border-t-0 border-l-0')}
      />
    );
  }
  if (placement === 'right') {
    return (
      <span
        aria-hidden="true"
        style={{ top: offset - 6 }}
        className={cn(base, '-left-[7px] border-t-0 border-r-0')}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{ top: offset - 6 }}
      className={cn(base, '-right-[7px] border-b-0 border-l-0')}
    />
  );
};

const DEFAULT_CARD_SIZE = { width: 288, height: 152 };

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
  if (!open) return null;
  return <LearnWalkthroughSession onClose={() => onOpenChange(false)} />;
};

const LearnWalkthroughSession = ({ onClose }: { onClose: () => void }) => {
  const maskId = useId();
  const reduceMotion = useReducedMotion();
  const cardRef = useRef<HTMLDivElement | null>(null);

  const [activeSteps] = useState<WalkthroughStep[]>(() => getPresentSteps(LEARN_WALKTHROUGH_STEPS));
  const [stepIndex, setStepIndex] = useState(0);
  const [spotlight, setSpotlight] = useState<SpotlightRect | null>(null);
  const [popover, setPopover] = useState<PopoverLayout | null>(null);

  const currentStep = activeSteps[stepIndex] ?? null;

  const measureCurrentStep = useCallback((step: WalkthroughStep | null) => {
    if (!step) {
      setSpotlight(null);
      setPopover(null);
      return;
    }
    const target = document.querySelector(step.target);
    if (!isVisibleElement(target)) {
      setSpotlight(null);
      setPopover(null);
      return;
    }
    const rect = target.getBoundingClientRect();
    const nextSpot = computeSpotlightRect(rect, step.padding, step.rounded);
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const cardWidth = Math.min(DEFAULT_CARD_SIZE.width, viewport.width - 24);
    const measuredHeight = cardRef.current?.offsetHeight ?? DEFAULT_CARD_SIZE.height;
    const nextPopover = computePopoverLayout(
      nextSpot,
      { width: cardWidth, height: measuredHeight },
      viewport,
      step.placement
    );
    setSpotlight(nextSpot);
    setPopover(nextPopover);
  }, []);

  // Scroll the active target into view if needed, then keep spotlight aligned on resize/scroll
  useLayoutEffect(() => {
    if (!currentStep) return;
    const target = document.querySelector(currentStep.target);
    if (isVisibleElement(target)) {
      const rect = target.getBoundingClientRect();
      const outOfView = rect.top < 72 || rect.bottom > window.innerHeight - 160;
      if (outOfView) {
        target.scrollIntoView({
          behavior: reduceMotion ? 'auto' : 'smooth',
          block: 'center',
          inline: 'nearest'
        });
      }
    }

    let rafId = 0;
    const sync = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => measureCurrentStep(currentStep));
    };
    sync();
    // Re-measure once smooth scrolling settles
    const settleTimer = window.setTimeout(sync, 260);
    window.addEventListener('resize', sync);
    window.addEventListener('scroll', sync, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, { capture: true });
    };
  }, [currentStep, measureCurrentStep, reduceMotion]);

  // Re-measure once card mounts or changes text height
  useLayoutEffect(() => {
    if (!currentStep || !cardRef.current) return;
    const observer = new ResizeObserver(() => measureCurrentStep(currentStep));
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [currentStep, measureCurrentStep]);

  const goNext = useCallback(() => {
    if (stepIndex + 1 >= activeSteps.length) {
      onClose();
      return;
    }
    setStepIndex((i) => i + 1);
  }, [stepIndex, activeSteps.length, onClose]);

  const goPrev = useCallback(() => {
    setStepIndex((i) => Math.max(0, i - 1));
  }, []);

  // Keyboard navigation while open
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowRight' || event.key === 'Enter') {
        event.preventDefault();
        goNext();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, goNext, goPrev]);

  if (!currentStep || !spotlight || !popover) return null;

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === activeSteps.length - 1;
  const cardWidth = Math.min(DEFAULT_CARD_SIZE.width, window.innerWidth - 24);
  const springTransition = reduceMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 360, damping: 32 };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Learn page guide: ${currentStep.title}`}
      className="fixed inset-0 z-50"
    >
      {/* Dimmed backdrop with smooth rounded spotlight cutout */}
      <svg
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 h-full w-full cursor-pointer"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            <motion.rect
              initial={false}
              animate={{
                x: spotlight.left,
                y: spotlight.top,
                width: spotlight.width,
                height: spotlight.height,
                rx: spotlight.radius,
                ry: spotlight.radius
              }}
              transition={springTransition}
              fill="black"
            />
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill="rgba(2, 6, 23, 0.62)"
          mask={`url(#${maskId})`}
        />
      </svg>

      {/* Highlight ring around the active control */}
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={{
          left: spotlight.left,
          top: spotlight.top,
          width: spotlight.width,
          height: spotlight.height,
          borderRadius: spotlight.radius
        }}
        transition={springTransition}
        className="pointer-events-none fixed shadow-[0_0_0_4px_rgba(99,102,241,0.28),0_0_18px_rgba(129,140,248,0.38)] ring-2 ring-indigo-500 dark:ring-indigo-400"
      />

      {/* Callout card with arrow pointing to the spotlighted control */}
      <motion.div
        ref={cardRef}
        initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
        animate={{
          opacity: 1,
          scale: 1,
          left: popover.left,
          top: popover.top
        }}
        transition={springTransition}
        style={{ width: cardWidth }}
        className="fixed rounded-2xl border border-indigo-300/90 bg-white p-4 text-slate-900 shadow-[0_18px_46px_-10px_rgba(15,23,42,0.32),0_0_0_1px_rgba(99,102,241,0.14)] dark:border-indigo-400/55 dark:bg-slate-800 dark:text-slate-50 dark:shadow-[0_22px_54px_-10px_rgba(0,0,0,0.85),0_0_26px_-4px_rgba(129,140,248,0.32)]"
      >
        <PopoverArrow placement={popover.placement} offset={popover.arrowOffset} />

        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="rounded-full bg-indigo-500/12 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 tabular-nums dark:bg-indigo-400/15 dark:text-indigo-300">
              {stepIndex + 1} / {activeSteps.length}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close guide"
              className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:outline-none"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={currentStep.id}
              initial={reduceMotion ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.14 }}
              className="flex flex-col gap-1"
            >
              <h3 className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-50">
                {currentStep.title}
              </h3>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {currentStep.description}
              </p>
            </motion.div>
          </AnimatePresence>

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1">
              {isFirst ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                  className="h-7.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  Skip
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={goPrev}
                    className="h-7.5 gap-1 px-2 text-xs"
                  >
                    <ArrowLeft className="size-3.5" />
                    Back
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onClose}
                    className="h-7.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Skip
                  </Button>
                </>
              )}
            </div>

            <Button
              type="button"
              size="sm"
              onClick={goNext}
              className="h-7.5 gap-1 rounded-full bg-linear-to-r from-blue-600 to-indigo-600 px-3 text-xs font-semibold text-white shadow-sm hover:from-blue-700 hover:to-indigo-700 dark:from-blue-500 dark:to-indigo-500"
            >
              <span>{isLast ? 'Done' : 'Next'}</span>
              {!isLast ? <ArrowRight className="size-3.5" /> : null}
            </Button>
          </div>
        </div>
      </motion.div>
    </div>,
    document.body
  );
};
