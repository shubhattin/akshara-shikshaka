// Types only from here: the learn page draws strokes without validating them, so it needs no zod.
import type { z } from 'zod';
import type { AnimationGestureSchema, GestureSchema, StrokePathSchema } from './schemas';

export type GesturePoints = z.infer<typeof StrokePathSchema>;

export type Gesture = z.infer<typeof GestureSchema>;
export type AnimationGesture = z.infer<typeof AnimationGestureSchema>;

export const CANVAS_DIMS = {
  width: 400,
  height: 400
} as const;

export const GESTURE_GAP_DURATION = 100;
