import { z } from 'zod';
import { StrokeColorSchema } from './stroke_colors';

/*
 * linear : Equal to cubic-bezier(0.0, 0.0, 1.0, 1.0), animates at an even speed.
 * ease : Equal to cubic-bezier(0.25, 0.1, 0.25, 1.0), the default value, increases in velocity towards the middle of the animation, slowing back down at the end.
 * ease-in: Equal to cubic-bezier(0.42, 0, 1.0, 1.0), starts off slowly, with the speed of the transition of the animating property increasing until complete.
 * ease-out: Equal to cubic-bezier(0, 0, 0.58, 1.0), starts quickly, slowing down the animation continues.
 * ease-in-out: Equal to cubic-bezier(0.42, 0, 0.58, 1.0), with the animating properties slowly transitioning, speeding up, and then slowing down again.
 */
const ANIMATION_FUNCTIONS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export const AnimationsFunctionsEnumSchema = z.enum(ANIMATION_FUNCTIONS);

/*
 * `M` (Move to) `[x, y]` :- Move to point (x, y)
 *
 * `L` (Line to) `[x, y]` :- Line to point (x, y)
 *
 * `Q` (Quadratic Bezier Curve) `[cpx, cpy, x, y]` :- Quadratic Bezier Curve from current point to (x, y) with control point (cpx, cpy)
 */

/**
 * The points recorded and stored are raw and they are only smoothened and processed for display at runtime
 */
export const StrokePathSchema = z.tuple([z.number(), z.number()]);

export const GestureSchema = z.object({
  index: z.int(),
  width: z.number(),
  color: StrokeColorSchema,
  duration: z.number(),
  anim_fn: AnimationsFunctionsEnumSchema,
  simulate_pressure: z.boolean(),
  points: z.array(StrokePathSchema),
  /**
   * Capture metadata parallel to `points` (same length), recorded since these fields were added:
   * ms since the stroke's first point, and pen/stylus pressure 0..1 (absent for mouse and touch).
   * Not used for rendering yet; kept so timing-faithful replay or real pressure can be built later.
   */
  timings: z.array(z.number()).optional(),
  pressures: z.array(z.number()).optional()
});
export const AnimationGestureSchema = GestureSchema.pick({
  index: true,
  width: true,
  color: true,
  points: true,
  simulate_pressure: true
}).extend({
  /** Canvas units of the stroke revealed while it animates; absent once fully drawn */
  reveal: z.number().optional()
});

export type GesturePoints = z.infer<typeof StrokePathSchema>;

export type Gesture = z.infer<typeof GestureSchema>;
export type AnimationGesture = z.infer<typeof AnimationGestureSchema>;

export const CANVAS_DIMS = {
  width: 400,
  height: 400
} as const;

export const GESTURE_GAP_DURATION = 100;
