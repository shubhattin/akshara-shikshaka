'use client';

import { forwardRef, useEffect, useRef } from 'react';
import { Stage, Layer, Path } from 'react-konva';
import type Konva from 'konva';
import { useAtom, useAtomValue } from 'jotai';
import type { GesturePoints, Gesture } from '~/tools/stroke_data/types';
import { CANVAS_DIMS } from '~/tools/stroke_data/types';
import { getLiveStrokePath } from '~/tools/stroke_data/stroke_render';
import { getUserGestureColor, resolveStrokeColor } from '~/tools/stroke_data/stroke_colors';
import { KonvaGestureStroke } from '~/components/gesture/KonvaGestureStroke';
import { useResolvedTheme } from '~/components/theme-provider';
import {
  scaling_factor_atom,
  animated_gesture_lines_atom,
  current_gesture_points_atom,
  is_recording_stroke_atom,
  is_drawing_atom,
  current_gesture_index_atom,
  canvas_current_mode,
  completed_gestures_count_atom
} from './practice_state';
import { cn } from '~/lib/utils';

interface PracticeKonvaCanvasProps {
  gestureData: Gesture[];
  onUserStroke: (points: GesturePoints[]) => void;
}

const PracticeKonvaCanvas = forwardRef<Konva.Stage, PracticeKonvaCanvasProps>(
  ({ gestureData, onUserStroke }, ref) => {
    // react-konva's custom renderer is incompatible with React Compiler memoization.
    'use no memo';

    // Canvas state from atoms
    // as we are restricting the parent to render this untill the scaling factor is set
    // we can safely assume that the scaling factor is not null
    const scalingFactor = useAtomValue(scaling_factor_atom)!;
    const animatedGestureLines = useAtomValue(animated_gesture_lines_atom);
    const [currentGesturePoints, setCurrentGesturePoints] = useAtom(current_gesture_points_atom);
    const [isRecordingStroke, setIsRecordingStroke] = useAtom(is_recording_stroke_atom);
    const isDrawing = useAtomValue(is_drawing_atom);
    const canvasCurrentMode = useAtomValue(canvas_current_mode);

    const [completedGesturesCount] = useAtom(completed_gestures_count_atom);
    const resolvedTheme = useResolvedTheme();
    const userInkColor = getUserGestureColor(resolvedTheme);

    // Get current gesture for brush settings
    const currentGestureIndex = useAtomValue(current_gesture_index_atom);
    const currentGesture = gestureData[currentGestureIndex];

    // Calculate responsive canvas dimensions
    const canvasWidth = CANVAS_DIMS.width * scalingFactor;
    const canvasHeight = CANVAS_DIMS.height * scalingFactor;

    // Mouse/touch event handlers for drawing
    const handleStageMouseDown = (e: any) => {
      if (!isDrawing) return;

      setIsRecordingStroke(true);

      const pos = e.target.getStage().getPointerPosition();
      // Scale coordinates back to logical space
      const scaledPos = {
        x: pos.x / scalingFactor,
        y: pos.y / scalingFactor
      };

      setCurrentGesturePoints([[scaledPos.x, scaledPos.y]]);
    };

    const handleStageMouseMove = (e: any) => {
      if (!isDrawing || !isRecordingStroke) return;

      const pos = e.target.getStage().getPointerPosition();
      // Scale coordinates back to logical space
      const scaledPos = {
        x: pos.x / scalingFactor,
        y: pos.y / scalingFactor
      };

      setCurrentGesturePoints((prev) => [...prev, [scaledPos.x, scaledPos.y]]);
    };

    const handleStageMouseUp = () => {
      if (!isDrawing || !isRecordingStroke) return;

      setIsRecordingStroke(false);

      // Apply final smoothing with stroke correction for better results
      let finalGesturePoints: GesturePoints[] = currentGesturePoints;
      // compare the original points recorded for accuarcy and not the smoothened points

      // Single-point taps are passed on too: they are how a dot (bindu, nukta) is drawn
      if (finalGesturePoints.length > 0) {
        onUserStroke(finalGesturePoints);
      }
    };

    // Container ref used to keep the canvas within the viewport
    const containerRef = useRef<HTMLDivElement | null>(null);
    // Track scroll position when locking body to avoid jump-to-top
    const lockedScrollYRef = useRef<number>(0);

    const lockScroll = () => {
      lockedScrollYRef.current = window.scrollY || window.pageYOffset || 0;
      document.body.style.position = 'fixed';
      document.body.style.top = `-${lockedScrollYRef.current}px`;
      document.body.style.left = '0';
      document.body.style.right = '0';
      document.body.style.width = '100%';
      document.body.style.overflow = 'hidden';
    };

    const unlockScroll = () => {
      const top = document.body.style.top;
      document.body.style.position = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.width = '';
      document.body.style.overflow = '';
      const y = top ? Math.abs(parseInt(top, 10)) : lockedScrollYRef.current;
      window.scrollTo(0, y);
    };

    // Prevent pull-to-refresh and other navigation gestures on mobile
    useEffect(() => {
      const shouldLock =
        canvasCurrentMode === 'practicing' && completedGesturesCount !== gestureData.length;
      if (!shouldLock) return;

      // Lock page scroll without jumping to top
      lockScroll();

      // Ensure the full canvas is brought into view when practice starts/continues
      // Use a small delay to ensure the canvas has rendered with correct dimensions
      const scrollTimeout = setTimeout(() => {
        if (!containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        const fullyInView =
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
          rect.right <= (window.innerWidth || document.documentElement.clientWidth);
        if (!fullyInView) {
          containerRef.current.scrollIntoView({
            block: 'center',
            inline: 'center',
            behavior: 'smooth'
          });
        }
      }, 50);

      const isDrawingCanvas = (target: Element | null): boolean => {
        return !!(
          target &&
          (target.closest('[data-drawing-canvas]') ||
            target.hasAttribute('data-drawing-canvas') ||
            target.closest('canvas') ||
            target.tagName === 'CANVAS')
        );
      };

      const preventTouchNavigation = (e: TouchEvent) => {
        // Prevent all browser navigation gestures when touching the drawing canvas
        // SAFETY: DOM target is known to be Element in this canvas handler - safe to narrow from EventTarget.
        if (isDrawingCanvas(e.target as Element)) {
          e.preventDefault();
          e.stopPropagation();
        }
      };

      const preventGestureZoom = (e: Event) => {
        // Prevent pinch-to-zoom and other gesture events on the canvas
        // SAFETY: DOM target is known to be Element in this canvas handler - safe to narrow from EventTarget.
        if (isDrawingCanvas(e.target as Element)) {
          e.preventDefault();
        }
      };

      const preventContextMenu = (e: Event) => {
        // Prevent long press context menu on mobile
        // SAFETY: DOM target is known to be Element in this canvas handler - safe to narrow from EventTarget.
        if (isDrawingCanvas(e.target as Element)) {
          e.preventDefault();
        }
      };

      const preventDoubleClickZoom = (e: Event) => {
        // Prevent double-click zoom on mobile
        // SAFETY: DOM target is known to be Element in this canvas handler - safe to narrow from EventTarget.
        if (isDrawingCanvas(e.target as Element)) {
          e.preventDefault();
        }
      };

      // Add event listeners with passive: false to allow preventDefault
      document.addEventListener('touchstart', preventTouchNavigation, { passive: false });
      document.addEventListener('touchmove', preventTouchNavigation, { passive: false });
      document.addEventListener('touchend', preventTouchNavigation, { passive: false });
      document.addEventListener('gesturestart', preventGestureZoom, { passive: false });
      document.addEventListener('gesturechange', preventGestureZoom, { passive: false });
      document.addEventListener('gestureend', preventGestureZoom, { passive: false });
      document.addEventListener('contextmenu', preventContextMenu, { passive: false });
      document.addEventListener('dblclick', preventDoubleClickZoom, { passive: false });

      return () => {
        // Clear scroll timeout
        clearTimeout(scrollTimeout);

        // Unlock page scroll and restore previous position
        unlockScroll();

        // Remove event listeners
        document.removeEventListener('touchstart', preventTouchNavigation);
        document.removeEventListener('touchmove', preventTouchNavigation);
        document.removeEventListener('touchend', preventTouchNavigation);
        document.removeEventListener('gesturestart', preventGestureZoom);
        document.removeEventListener('gesturechange', preventGestureZoom);
        document.removeEventListener('gestureend', preventGestureZoom);
        document.removeEventListener('contextmenu', preventContextMenu);
        document.removeEventListener('dblclick', preventDoubleClickZoom);
      };
    }, [canvasCurrentMode, completedGesturesCount, gestureData.length]);

    return (
      <div
        ref={containerRef}
        className={cn(
          'relative block touch-none overflow-hidden rounded-[18.5px] bg-linear-to-b from-white via-white to-slate-50/75 select-none',
          'dark:bg-[radial-gradient(ellipse_at_50%_-10%,rgba(129,140,248,0.18)_0%,transparent_52%),linear-gradient(180deg,#181e30_0%,#101522_100%)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]',
          canvasCurrentMode === 'practicing' && 'cursor-crosshair'
        )}
        style={{
          // Critical: Prevent all browser touch gestures on this container
          touchAction: 'none',
          WebkitTouchCallout: 'none',
          WebkitUserSelect: 'none',
          userSelect: 'none',
          // Prevent iOS Safari bounce and zoom
          WebkitOverflowScrolling: 'touch',
          overscrollBehavior: 'none',
          // Prevent context menu on long press
          WebkitTapHighlightColor: 'transparent'
        }}
        data-drawing-canvas="true"
      >
        {/* Minimalist corner registration crop marks behind the transparent Konva stage */}
        <svg
          aria-hidden
          viewBox={`0 0 ${CANVAS_DIMS.width} ${CANVAS_DIMS.height}`}
          className="pointer-events-none absolute inset-0 size-full text-slate-300/80 dark:text-slate-400/28"
        >
          <g stroke="currentColor" strokeWidth={2} fill="none" strokeLinecap="round">
            <path d="M52 74 V52 H74" />
            <path d="M326 52 H348 V74" />
            <path d="M52 326 V348 H74" />
            <path d="M326 348 H348 V326" />
          </g>
        </svg>
        <Stage
          width={canvasWidth}
          height={canvasHeight}
          scale={{ x: scalingFactor, y: scalingFactor }}
          ref={ref}
          onMouseDown={handleStageMouseDown}
          onMouseMove={handleStageMouseMove}
          onMouseUp={handleStageMouseUp}
          onTouchStart={handleStageMouseDown}
          onTouchMove={handleStageMouseMove}
          onTouchEnd={handleStageMouseUp}
          className="relative z-10 block bg-transparent"
        >
          <Layer>
            {/* Animated Gesture Paths (guidance and completed strokes) */}
            {animatedGestureLines.map((line, index) => (
              <KonvaGestureStroke
                key={`gesture-path-${line.index}-${index}`}
                stroke={line}
                color={resolveStrokeColor(line.color, resolvedTheme)}
                reveal={line.reveal}
              />
            ))}

            {/* Current Drawing Stroke (while user is drawing) */}
            {currentGesturePoints.length > 2 && currentGesture && (
              <Path
                data={getLiveStrokePath({
                  points: currentGesturePoints,
                  width: currentGesture.width || 6,
                  simulate_pressure: currentGesture.simulate_pressure
                })}
                fill={userInkColor}
                strokeEnabled={false}
                listening={false}
              />
            )}
          </Layer>
        </Stage>
      </div>
    );
  }
);

PracticeKonvaCanvas.displayName = 'PracticeKonvaCanvas';

export default PracticeKonvaCanvas;
