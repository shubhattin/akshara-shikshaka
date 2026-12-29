'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  createContext,
  useContext,
  Children,
  isValidElement,
  lazy,
  Suspense
} from 'react';
import type Konva from 'konva';
import { cn } from '~/lib/utils';
import { MdPlayArrow, MdArrowForward, MdClose, MdReplay } from 'react-icons/md';
import { animateGesture, sleep } from '~/tools/stroke_data/animation';
import { scoreGlyphStroke, type GestureScore } from '~/tools/stroke_data/gesture_scoring';
import {
  CANVAS_DIMS,
  GESTURE_GAP_DURATION,
  type GesturePoints,
  type Gesture
} from '~/tools/stroke_data/types';
import { useAnimationControls } from 'framer-motion';
import * as m from 'framer-motion/m';
import { SlimMotion } from '~/components/SlimMotion';
import { AiOutlineSignature } from 'react-icons/ai';
import { atom, useAtom, useSetAtom } from 'jotai';
import { useHydrateAtoms } from 'jotai/utils';
import {
  canvas_current_mode,
  current_gesture_index_atom,
  is_drawing_atom,
  completed_gestures_count_atom,
  is_animating_current_gesture_atom,
  scaling_factor_atom,
  animated_gesture_lines_atom,
  current_gesture_points_atom,
  miss_count_atom,
  rejected_stroke_atom
} from './practice_state';
import { missHaptic, SHAKE_DURATION_S, SHAKE_X, SKIP_AFTER_MISSES } from './miss_feedback';
import { MissRing, SkipArrow } from './MissFeedback';
import { useTRPC } from '~/api/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTurnstile } from 'react-turnstile';
import TurnstileWidget, { TURNSTILE_ENABLED } from '~/components/Turnstile';
import { deepCopy } from '~/tools/deep_copy';
import { Button } from '~/components/ui/button';
import { Skeleton } from '~/components/ui/skeleton';
import { toast } from 'sonner';
import { canSubmitPlayMetrics, playMetricsToken, usePlayAuth } from '~/lib/play_metrics_auth';
import { useInvalidateUserDashboard } from '~/api/routers/user/invalidate_user_dashboard';

/** Minimum positional slack for a drawn stroke, in on-screen pixels */
const MIN_TOLERANCE_CSS_PX = 10;
const SCALING_FACTOR_FOR_WIDTH = 0.85;

const PracticeKonvaCanvas = lazy(() => import('./PracticeCanvas'));

// The placeholders are as big as the canvas will be (see SCALING_FACTOR_FOR_WIDTH), so nothing
// below moves when it arrives; the skeleton also stands in for the canvas's 1.5px frame.
const practiceCanvasFallback = (
  <div className="flex size-[min(400px,85vw)] items-center justify-center rounded-[18.5px] bg-white dark:bg-slate-950" />
);

type text_data_type = {
  id: number;
  uuid: string;
  text: string;
  script_id: number;
  gestures?: Gesture[] | null;
  /** The font variant and its revision these strokes are (sent with attempts, scored against them) */
  variant_id?: number;
  revision?: number;
};

type Props = {
  text_data: text_data_type;
  play_gesture_on_mount?: boolean;
  /** Practise without saving attempts (e.g. trying unsaved strokes before applying them) */
  sandbox?: boolean;
  // rendered on complete - can be ReactNode or a function that receives restartPractice callback
  children?: React.ReactNode | ((restartPractice: () => Promise<void>) => React.ReactNode);
};

const turnstile_token_atom = atom<string | null>(null);

function PracticeWrapper(props: Props) {
  // Initialize atoms with default values
  useHydrateAtoms([
    [canvas_current_mode, 'none' as const],
    [current_gesture_index_atom, 0],
    [is_drawing_atom, false],
    [completed_gestures_count_atom, 0],
    [is_animating_current_gesture_atom, false],
    [animated_gesture_lines_atom, []],
    [rejected_stroke_atom, null],
    [miss_count_atom, 0]
  ]);

  const setTurnstileToken = useSetAtom(turnstile_token_atom);
  const { authReady, isAuthed } = usePlayAuth();
  const showTurnstile = TURNSTILE_ENABLED && authReady && !isAuthed && !props.sandbox;

  return (
    <SlimMotion>
      <Practice {...props}>
        {
          /* SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration */ props.children as React.ReactNode
        }
      </Practice>
      {showTurnstile ? <TurnstileWidget setToken={setTurnstileToken} /> : null}
    </SlimMotion>
  );
}

// Context to share Practice state and actions with subcomponents
type PracticeContextValue = {
  isCompleted: boolean;
  restartPractice: () => Promise<void>;
};

const PracticeContext = createContext<PracticeContextValue | null>(null);

function usePracticeContext(): PracticeContextValue {
  const ctx = useContext(PracticeContext);
  if (!ctx) throw new Error('Practice subcomponents must be used within <Practice>');
  return ctx;
}

// oxlint-disable-next-line complexity -- Practice orchestrates canvas, gesture, and submission state; extracted helpers cover sub-concerns; refactor to smaller hooks deferred
function Practice({ text_data, play_gesture_on_mount, sandbox, children }: Props) {
  const stageRef = useRef<Konva.Stage | null>(null);
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [turnstileToken, setTurnstileToken] = useAtom(turnstile_token_atom);
  const turnstile = useTurnstile();
  const turnstileRef = useRef(turnstile);
  useEffect(() => {
    turnstileRef.current = turnstile;
  }, [turnstile]);
  const resetTurnstile = () => turnstileRef.current?.reset();
  const { authReady, isAuthed } = usePlayAuth();
  const invalidateUserDashboard = useInvalidateUserDashboard();
  const turnstileTokenRef = useRef(turnstileToken);
  turnstileTokenRef.current = turnstileToken;
  const authReadyRef = useRef(authReady);
  authReadyRef.current = authReady;
  const isAuthedRef = useRef(isAuthed);
  isAuthedRef.current = isAuthed;

  // Practice state from atoms
  const [canvasCurrentMode, setCanvasCurrentMode] = useAtom(canvas_current_mode);
  const [currentGestureIndex, setCurrentGestureIndex] = useAtom(current_gesture_index_atom);
  const [isDrawing, setIsDrawing] = useAtom(is_drawing_atom);
  const [completedGesturesCount, setCompletedGesturesCount] = useAtom(
    completed_gestures_count_atom
  );
  const [isAnimatingCurrentGesture, setIsAnimatingCurrentGesture] = useAtom(
    is_animating_current_gesture_atom
  );
  const [scalingFactor, setScalingFactor] = useAtom(scaling_factor_atom);
  const setAnimatedGestureLines = useSetAtom(animated_gesture_lines_atom);
  const setCurrentGesturePoints = useSetAtom(current_gesture_points_atom);

  // wrong-stroke feedback: the board shakes and glows red, the ink fades; no text
  const setRejectedStroke = useSetAtom(rejected_stroke_atom);
  const [missCount, setMissCount] = useAtom(miss_count_atom);
  const [missId, setMissId] = useState<number | null>(null);
  const boardControls = useAnimationControls();

  const userGestureVectorsRef = useRef<
    {
      index: number;
      drawn_vector: number[];
      min_tolerance: number;
    }[]
  >([]);

  const flattenPoints = (pts: GesturePoints[]): number[] => pts.flatMap(([x, y]) => [x, y]);

  const upsertUserVector = (gestureIndex: number, drawn: GesturePoints[], minTolerance: number) => {
    const vectors = userGestureVectorsRef.current;
    const next = {
      index: gestureIndex,
      drawn_vector: flattenPoints(drawn),
      min_tolerance: minTolerance
    };
    // we also record the failed attempts
    vectors.push(next);
  };

  const submit_user_recording_mut = useMutation(
    trpc.user_gesture_recordings.submit_user_gesture_recording.mutationOptions({
      onSuccess: () => {
        setTurnstileToken(null);
        resetTurnstile();
        invalidateUserDashboard();
      },
      onError: (e) => {
        setTurnstileToken(null);
        resetTurnstile();
        toast.error(e.message || 'Failed to save practice');
        // the version practised is gone: load the current one, so the next attempt is kept
        if (e.data?.code === 'CONFLICT') {
          void queryClient.invalidateQueries(
            trpc.text_gestures.get_text_gesture_data.queryFilter({
              id: text_data.id,
              uuid: text_data.uuid
            })
          );
        }
      }
    })
  );

  const submit_user_gesture_recording_func = async (completed: boolean) => {
    const vectors = deepCopy(userGestureVectorsRef.current);
    userGestureVectorsRef.current = [];
    if (sandbox) return;

    if (
      vectors.length === 0 ||
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime type check for gesture id before TRPC submission; validated via Zod schema at boundary
      typeof text_data.id !== 'number' ||
      !text_data.uuid
    ) {
      return;
    }

    const MAX_RETRIES = 8;
    const RETRY_DELAY = 400;

    const submit = async (retries: number = 0): Promise<void> => {
      if (retries > MAX_RETRIES) {
        toast.error('Could not save this practice attempt');
        return;
      }

      const ready = authReadyRef.current;
      const authed = isAuthedRef.current;
      const token = turnstileTokenRef.current;

      if (!ready) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
        return submit(retries + 1);
      }

      if (!TURNSTILE_ENABLED && !authed) {
        return;
      }

      if (!canSubmitPlayMetrics(ready, authed, token)) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
        return submit(retries + 1);
      }

      await submit_user_recording_mut.mutateAsync({
        gesture_id: text_data.id,
        gesture_uuid: text_data.uuid,
        // the server scores against the version practised, not whichever is current by now
        variant_id: text_data.variant_id,
        revision: text_data.revision,
        vectors,
        completed,
        turnstile_token: playMetricsToken(authed, token)
      });
    };

    await submit();
  };

  const updateScalingFactor = useCallback(() => {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime env check for SSR; window may be undefined during server render
    if (typeof window === 'undefined') return;
    // calculate scale based on available width, cap to 1
    const availableWidth = window.innerWidth * SCALING_FACTOR_FOR_WIDTH;
    const scaleX = availableWidth / CANVAS_DIMS.width;
    const scale = Math.min(1, scaleX);
    setScalingFactor(scale);
  }, [setScalingFactor]);

  useLayoutEffect(() => {
    updateScalingFactor();
    window.addEventListener('resize', updateScalingFactor);
    const unsub_func = () => {
      window.removeEventListener('resize', updateScalingFactor);
    };
    return () => {
      unsub_func();
    };
  }, [updateScalingFactor]);

  const gestureData = useMemo(() => text_data.gestures ?? [], [text_data.gestures]);

  const totalGestures = gestureData.length;

  // One playback at a time: starting another (play all, guidance, restart) cancels the last
  const playbackRef = useRef<AbortController | null>(null);
  const beginPlayback = useCallback(() => {
    playbackRef.current?.abort();
    playbackRef.current = new AbortController();
    return playbackRef.current.signal;
  }, []);
  useEffect(() => () => playbackRef.current?.abort(), []);

  /** Resolves `false` if the playback was cancelled before the stroke finished */
  const playGestureWithKonva = useCallback(
    async (gesture: Gesture, signal: AbortSignal): Promise<boolean> => {
      const gestureLineId = gesture.index;

      setAnimatedGestureLines((prev) => [
        ...prev.filter((line) => line.index !== gestureLineId),
        {
          index: gestureLineId,
          points: gesture.points,
          color: gesture.color,
          width: gesture.width,
          gesture_type: 'current_animated_gesture',
          simulate_pressure: gesture.simulate_pressure,
          reveal: 0
        }
      ]);

      return animateGesture(
        gesture,
        (frame) => {
          setAnimatedGestureLines((prev) =>
            prev.map((line) =>
              line.index === gestureLineId
                ? { ...line, reveal: frame.isComplete ? undefined : frame.reveal }
                : line
            )
          );
        },
        { signal }
      );
    },
    [setAnimatedGestureLines]
  );

  const playAllGestures = useCallback(async () => {
    const signal = beginPlayback();
    setCanvasCurrentMode('playing');
    // clear user drawn gestures
    setCurrentGesturePoints([]);
    setAnimatedGestureLines([]);

    for (const gesture of gestureData) {
      if (!(await playGestureWithKonva(gesture, signal))) return; // Not a guidance gesture
      if (!(await sleep(GESTURE_GAP_DURATION, signal))) return;
    }

    setCanvasCurrentMode('none');
  }, [
    beginPlayback,
    gestureData,
    setCanvasCurrentMode,
    setCurrentGesturePoints,
    setAnimatedGestureLines,
    playGestureWithKonva
  ]);

  useEffect(() => {
    // on mount play the gesture
    if (play_gesture_on_mount) void playAllGestures();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only playback; replaying on data refetch would clear user's in-progress drawing
  }, []);

  const playGestureIndex = async (gestureIndex: number, signal = beginPlayback()) => {
    // Disable drawing while playing the guided animation for the current gesture
    setIsDrawing(false);
    setIsAnimatingCurrentGesture(true);
    // This is a guidance gesture; if cancelled, whatever cancelled it owns the state now
    if (!(await playGestureWithKonva(gestureData[gestureIndex], signal))) return;
    setIsAnimatingCurrentGesture(false);
    setIsDrawing(true);
  };

  // Handle user gesture drawing from Konva canvas
  const handleUserStroke = async (userPoints: GesturePoints[]) => {
    const currentGesture = gestureData[currentGestureIndex];
    if (!currentGesture) return;

    // Tolerance is in logical canvas units, so a smaller on-screen canvas gets more slack.
    // Sent with the attempt so the server re-scores against the same slack.
    // Capped to the server's max so the attempt is never rejected on tolerance alone.
    const minTolerance = Math.min(200, MIN_TOLERANCE_CSS_PX / (scalingFactor || 1));

    // Evaluate gesture accuracy with error handling
    let result: GestureScore = { score: 0, passed: false, issue: 'mismatch', checks: {} };
    try {
      result = scoreGlyphStroke(
        userPoints,
        gestureData.map((gesture) => gesture.points),
        currentGestureIndex,
        { minTolerance }
      );
    } catch (error) {
      console.error('Error evaluating stroke accuracy:', error);
      // Treat evaluation errors as failed attempts
    }

    // A tap only counts for dot strokes (bindu, nukta); anywhere else it's an accidental touch
    if (userPoints.length < 2 && !result.passed) {
      setCurrentGesturePoints([]);
      return;
    }

    // Store/override latest attempt for this gesture
    try {
      upsertUserVector(currentGesture.index, userPoints, minTolerance);
    } catch (e) {
      console.error('Error saving user stroke vectors:', e);
    }

    if (result.passed) {
      setRejectedStroke(null);
      playNextGesture();
    } else {
      showMiss(userPoints);
    }
  };

  /** A wrong stroke, without words: the board shakes and glows red, the ink fades on its own. */
  const showMiss = (userPoints: GesturePoints[]) => {
    const id = performance.now();
    setMissCount((misses) => misses + 1);
    setMissId(id);
    setRejectedStroke({ id, points: userPoints });
    // the board is free at once: the red copy fades on its own, the learner can draw over it
    setCurrentGesturePoints([]);
    missHaptic();
    void boardControls.start({
      x: SHAKE_X,
      transition: { duration: SHAKE_DURATION_S, ease: 'easeOut' }
    });
  };

  const playNextGesture = () => {
    setCurrentGesturePoints([]);
    setMissCount(0);

    setCurrentGestureIndex(currentGestureIndex + 1);
    setCompletedGesturesCount(completedGesturesCount + 1);
    setIsDrawing(false);
    // for the previous gesture, we reset the gesture tyoe attribute to null form current_animated_gesture
    setAnimatedGestureLines((prev) =>
      prev.map((line, i) => (i === prev.length - 1 ? { ...line, gesture_type: null } : line))
    );
    if (currentGestureIndex < totalGestures - 1) {
      const signal = beginPlayback();
      void (async () => {
        if (await sleep(300, signal)) await playGestureIndex(currentGestureIndex + 1, signal);
      })();
    } else {
      setCanvasCurrentMode('none');
      submit_user_gesture_recording_func(true);
      setCurrentGestureIndex(0);
    }
  };

  const clearCurrentAnimatedGesture = () => {
    setAnimatedGestureLines((prev) =>
      prev.filter((line) => line.gesture_type !== 'current_animated_gesture')
    );
  };

  const replayCurrentGesture = () => {
    if (canvasCurrentMode !== 'practicing' || isAnimatingCurrentGesture) return;
    clearCurrentAnimatedGesture();
    playGestureIndex(currentGestureIndex);
  };

  const skipCurrentGesture = () => {
    if (canvasCurrentMode !== 'practicing' || isAnimatingCurrentGesture) return;

    setRejectedStroke(null);

    // Move to next gesture
    playNextGesture();
  };

  const resetPractice = useCallback(async () => {
    playbackRef.current?.abort();
    setIsAnimatingCurrentGesture(false);
    setCanvasCurrentMode('none');
    setCurrentGestureIndex(0);
    setCompletedGesturesCount(0);
    setRejectedStroke(null);
    setMissCount(0);
    setIsDrawing(false);
    setAnimatedGestureLines([]);
    userGestureVectorsRef.current = [];
  }, [
    setRejectedStroke,
    setMissCount,
    setCanvasCurrentMode,
    setCurrentGestureIndex,
    setCompletedGesturesCount,
    setIsDrawing,
    setAnimatedGestureLines,
    setIsAnimatingCurrentGesture
  ]);

  const restartPractice = async () => {
    await resetPractice();
    await playAllGestures();
    // startPractice();
  };

  const startPractice = async () => {
    setCanvasCurrentMode('practicing');
    setCurrentGestureIndex(0);
    setCompletedGesturesCount(0);
    setRejectedStroke(null);
    setMissCount(0);
    setAnimatedGestureLines([]);
    clearCurrentAnimatedGesture();
    userGestureVectorsRef.current = [];
    // we cannot pass currentGestureIndex here as it is not upto date with setCurrentGestureIndex call in this function
    playGestureIndex(0);
  };

  useEffect(() => {
    // reset state on unmount
    return () => {
      void resetPractice();
    };
  }, [text_data.id, text_data.uuid, resetPractice]);

  const isCompleted = completedGesturesCount === gestureData.length;
  const skipArrowShown =
    canvasCurrentMode === 'practicing' && !isCompleted && missCount >= SKIP_AFTER_MISSES;

  // Detect custom Completed slot usage
  // SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration.
  const hasCustomCompleted = Children.toArray(children as React.ReactNode).some(
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    (child) => isValidElement(child) && (child.type as any)?._slot === 'PracticeCompleted'
  );
  // Detect CanvasCenterCompleted slot usage
  // SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration.
  const hasCanvasCenterCompleted = Children.toArray(children as React.ReactNode).some(
    (child) =>
      // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
      isValidElement(child) && (child.type as any)?._slot === 'PracticeCanvasCenterCompleted'
  );
  // Detect custom NotFound slot usage
  // SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration.
  const hasCustomNotFound = Children.toArray(children as React.ReactNode).some(
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    (child) => isValidElement(child) && (child.type as any)?._slot === 'PracticeNotFound'
  );
  // SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration.
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime check for render-prop vs ReactNode; branches on function type for compound Practice API
  const renderedChildren = typeof children === 'function' ? null : (children as React.ReactNode);

  if (!gestureData.length) {
    return (
      <PracticeContext.Provider value={{ isCompleted: false, restartPractice: async () => {} }}>
        {renderedChildren}
        {hasCustomNotFound ? (
          // SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration.
          Children.toArray(children as React.ReactNode)
            .filter(
              // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
              (child) => isValidElement(child) && (child.type as any)?._slot === 'PracticeNotFound'
            )
            // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
            .map((child, idx) => <div key={idx}>{(child as any).props?.children}</div>)
        ) : (
          <PracticeNotFoundDefault />
        )}
      </PracticeContext.Provider>
    );
  }
  if (scalingFactor === null) return <PracticeLoadingSkeleton />;

  return (
    <PracticeContext.Provider value={{ isCompleted, restartPractice }}>
      <div className="space-y-4">
        {/* <div className="text-center">
        <h2 className="mb-2 text-2xl font-bold">Practice: {text_data.text}</h2>
      </div> */}

        {/* {canvasCurrentMode === 'practicing' && completedGesturesCount !== totalGestures && null} */}
        {/* {canvasCurrentMode === 'practicing' && completedGesturesCount !== gestureData.length && (
        <div className="flex justify-center">
          <ProgressDisplay
            currentGesture={currentGestureIndex + 1}
            totalGestures={totalGestures}
            completedCount={completedGesturesCount}
          />
        </div>
      )} */}

        {/* Custom slots (e.g., <Practice.Completed />) */}
        {renderedChildren}
        {/* Default Completed fallback when no custom Completed is provided */}
        {isCompleted && !hasCustomCompleted && <PracticeCompletedDefault />}

        <div className="flex justify-center">
          <div className="relative">
            {/* CanvasCenterCompleted slot - centered overlay when completed */}
            {isCompleted && hasCanvasCenterCompleted && (
              <div className="pointer-events-none absolute inset-0 z-40 mt-4 flex justify-center">
                <div className="pointer-events-auto">
                  {Children.toArray(
                    /* SAFETY: children prop is ReactNode union - assertion narrows for Children.toArray iteration */ children as React.ReactNode
                  )
                    .filter(
                      (child) =>
                        isValidElement(child) &&
                        // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
                        (child.type as any)?._slot === 'PracticeCanvasCenterCompleted'
                    )
                    .map((child, idx) => (
                      // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
                      <div key={idx}>{(child as any).props?.children}</div>
                    ))}
                </div>
              </div>
            )}

            {/* shakes on a miss; the frame inside keeps its own CSS transitions */}
            <m.div className="relative" animate={boardControls}>
              {/* Option 4: Top-lit metallic glass bevel frame (satin light pad / obsidian-indigo bevel in dark) */}
              <div
                className={cn(
                  'relative rounded-[20px] p-[1.5px] leading-none transition-all duration-300',
                  isDrawing
                    ? 'bg-linear-to-b from-sky-400 via-indigo-500 to-sky-400/70 shadow-[0_14px_38px_-12px_rgba(59,130,246,0.4)] dark:from-sky-300/90 dark:via-indigo-400/70 dark:to-sky-400/50 dark:shadow-[0_18px_42px_-16px_rgba(56,189,248,0.45)]'
                    : 'bg-linear-to-b from-indigo-300/90 via-sky-200/85 to-indigo-200/90 shadow-[0_18px_42px_-14px_rgba(79,70,229,0.22),0_4px_12px_-4px_rgba(15,23,42,0.08)] dark:from-indigo-300/55 dark:via-slate-400/18 dark:to-sky-400/25 dark:shadow-[0_18px_38px_-16px_rgba(2,6,23,0.85)]'
                )}
              >
                <Suspense fallback={practiceCanvasFallback}>
                  <PracticeKonvaCanvas
                    key={`${text_data.uuid}-${text_data.id}`}
                    ref={stageRef}
                    gestureData={gestureData}
                    onUserStroke={handleUserStroke}
                  />
                </Suspense>
              </div>
              <MissRing missId={missId} />
            </m.div>

            {(canvasCurrentMode === 'none' || canvasCurrentMode === 'playing') && (
              <>
                <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-between p-3">
                  <div className="pointer-events-auto">
                    <Button
                      data-tour="canvas-play"
                      aria-label="Watch stroke animation"
                      onClick={() => {
                        if (canvasCurrentMode === 'playing') return;
                        playAllGestures();
                      }}
                      size="icon"
                      className={cn(
                        'gap-1',
                        'bg-linear-to-r from-orange-400 via-amber-400 to-yellow-500 text-white shadow-lg backdrop-blur-xl',
                        'border border-white/30 dark:border-white/20',
                        'hover:border-white/40 hover:from-orange-500 hover:via-amber-500 hover:to-yellow-600 hover:shadow-xl',
                        'dark:from-orange-400 dark:via-amber-600 dark:to-yellow-600 dark:text-white',
                        'dark:hover:from-orange-600 dark:hover:via-amber-700 dark:hover:to-yellow-700',
                        'rounded-full transition-all duration-300'
                      )}
                    >
                      <MdPlayArrow className="size-6 text-base drop-shadow" />
                    </Button>
                  </div>
                  <div className="pointer-events-auto">
                    <Button
                      data-tour="canvas-practice"
                      aria-label="Practice writing"
                      onClick={() => {
                        if (totalGestures === 0 || canvasCurrentMode === 'playing') return;
                        startPractice();
                      }}
                      size={'icon'}
                      className={cn(
                        'gap-1',
                        'bg-linear-to-r from-emerald-400 to-emerald-500 text-white shadow-lg backdrop-blur-xl',
                        'border border-white/30 dark:border-white/20',
                        'hover:border-white/40 hover:from-emerald-500 hover:to-emerald-600 hover:shadow-xl',
                        'dark:from-emerald-600 dark:to-emerald-700 dark:text-white',
                        'dark:hover:from-emerald-700 dark:hover:to-emerald-800',
                        'rounded-full transition-all duration-300'
                      )}
                    >
                      <AiOutlineSignature className="size-6 text-base drop-shadow" />
                    </Button>
                  </div>
                </div>
              </>
            )}

            {canvasCurrentMode === 'practicing' && completedGesturesCount !== totalGestures && (
              <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-between p-3">
                <div className="pointer-events-auto">
                  <Button
                    onClick={() => {
                      if (isAnimatingCurrentGesture || completedGesturesCount === totalGestures)
                        return;
                      replayCurrentGesture();
                    }}
                    size="icon"
                    className={cn(
                      'gap-1 text-base',
                      'bg-linear-to-r from-blue-400 to-blue-600 text-white shadow-lg backdrop-blur-xl',
                      'border border-white/30 dark:border-white/20',
                      'hover:border-white/40 hover:from-blue-500 hover:to-blue-700 hover:shadow-xl',
                      'dark:from-blue-700 dark:to-blue-900 dark:text-white',
                      'dark:hover:from-blue-800 dark:hover:to-blue-950',
                      'rounded-full transition-all duration-300'
                    )}
                  >
                    <MdReplay className="size-6 text-base drop-shadow" />
                  </Button>
                </div>
                <SkipArrow show={skipArrowShown} onSkip={skipCurrentGesture} />
                <div className="pointer-events-auto">
                  <Button
                    onClick={async () => {
                      submit_user_gesture_recording_func(false);
                      restartPractice();
                    }}
                    size="icon"
                    className={cn(
                      'gap-1 text-base',
                      'bg-linear-to-r from-gray-200 via-gray-400 to-gray-600 text-gray-800 shadow-lg backdrop-blur-xl',
                      'border border-white/30 dark:border-white/20',
                      'hover:border-white/40 hover:from-gray-300 hover:via-gray-500 hover:to-gray-700 hover:shadow-xl',
                      'dark:from-gray-700 dark:via-gray-800 dark:to-gray-900 dark:text-white',
                      'dark:hover:from-gray-800 dark:hover:via-gray-900 dark:hover:to-black',
                      'rounded-full transition-all duration-300'
                    )}
                  >
                    <MdClose className="size-6 text-base drop-shadow" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </PracticeContext.Provider>
  );
}

// Completed slot subcomponent
const PracticeCompleted = ({
  children
}: {
  children?: React.ReactNode | ((restartPractice: () => Promise<void>) => React.ReactNode);
}) => {
  const { isCompleted, restartPractice } = usePracticeContext();
  if (!isCompleted) return null;
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime check for render-prop vs element; compound component supports both
  if (typeof children === 'function') {
    return <>{children(restartPractice)}</>;
  }
  if (children) return <>{children}</>;
  return <PracticeCompletedDefault />;
};
// SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
(PracticeCompleted as any)._slot = 'PracticeCompleted' as const;

// Default Completed UI
const PracticeCompletedDefault = () => {
  const { restartPractice } = usePracticeContext();
  return (
    <div className="flex justify-center">
      <m.div
        className={cn(
          'flex items-center gap-4 rounded-lg border border-yellow-200 bg-white/95 px-5 py-3 shadow-lg backdrop-blur-xl',
          'dark:border-yellow-800 dark:bg-gray-900/95'
        )}
        initial={{ y: -20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -20, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
      >
        <div className="flex items-center gap-3">
          <span className="text-2xl">🎉</span>
          <div className="flex flex-col">
            <span className="text-base font-bold text-yellow-800 dark:text-yellow-200">
              Congratulations!
            </span>
            <span className="text-sm text-yellow-700 dark:text-yellow-300">
              All gestures completed
            </span>
          </div>
        </div>

        <div className="h-8 w-px bg-gray-300 dark:bg-gray-600"></div>

        <Button
          onClick={() => restartPractice()}
          className={cn(
            'gap-1.5',
            'bg-linear-to-r from-gray-200 via-gray-400 to-gray-600 text-gray-800 shadow-md backdrop-blur-xl',
            'border border-white/30 dark:border-white/20',
            'hover:border-white/40 hover:from-gray-300 hover:via-gray-500 hover:to-gray-700 hover:shadow-lg',
            'dark:from-gray-700 dark:via-gray-800 dark:to-gray-900 dark:text-white',
            'dark:hover:from-gray-800 dark:hover:via-gray-900 dark:hover:to-black',
            'transition-all duration-300'
          )}
        >
          <MdArrowForward className="size-4" />
          Play Again
        </Button>
      </m.div>
    </div>
  );
};

// CanvasCenterCompleted slot subcomponent - renders via overlay only
const PracticeCanvasCenterCompleted = ({ children: _children }: { children?: React.ReactNode }) => {
  // This component acts as a marker; actual rendering happens in the overlay above
  return null;
};
// SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
(PracticeCanvasCenterCompleted as any)._slot = 'PracticeCanvasCenterCompleted' as const;

// NotFound slot subcomponent
const PracticeNotFound = ({ children: _children }: { children?: React.ReactNode }) => {
  // This component acts as a marker; actual rendering happens in the main component
  return null;
};
// SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
(PracticeNotFound as any)._slot = 'PracticeNotFound' as const;

// Default NotFound UI
const PracticeNotFoundDefault = () => {
  return <div className="text text-center text-muted-foreground">Comming Soon...</div>;
};

type PracticeComponent = typeof PracticeWrapper & {
  Completed: typeof PracticeCompleted;
  CanvasCenterCompleted: typeof PracticeCanvasCenterCompleted;
  NotFound: typeof PracticeNotFound;
};

// SAFETY: validated at boundary - type assertion is safe based on prior schema check.
const PracticeExport = PracticeWrapper as PracticeComponent;
PracticeExport.Completed = PracticeCompleted;
PracticeExport.CanvasCenterCompleted = PracticeCanvasCenterCompleted;
PracticeExport.NotFound = PracticeNotFound;

export default PracticeExport;

export const PracticeLoadingSkeleton = () => {
  return (
    <div className="space-y-4">
      <div className="flex justify-center">
        <div className="relative">
          <Skeleton className="size-[calc(min(400px,85vw)+3px)] rounded-[20px] border border-border/70" />
          <Skeleton className="absolute top-3 left-3 h-8 w-8 rounded-full" />
          <Skeleton className="absolute top-3 right-3 h-8 w-8 rounded-full" />
        </div>
      </div>
    </div>
  );
};
