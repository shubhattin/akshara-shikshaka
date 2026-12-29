import { atom } from 'jotai';
import type { Gesture, AnimationGesture } from '~/tools/stroke_data/types';
import { EMPTY_RECORDING, type StrokeRecording } from '~/tools/stroke_data/recording';
import type { script_list_type } from '~/state/lang_list';
import { DEFAULT_STROKE_COLOR } from '~/tools/stroke_data/stroke_colors';
import { type FontFamily, DEFAULT_FONT_SIZE } from '~/state/font_list';

// core text related states
export const text_atom = atom('');
export const script_atom = atom<script_list_type>('Devanagari');
/** The font of the variant being edited; it stays the same for the editor's lifetime */
export const font_family_atom = atom<FontFamily>('Noto_Sans_Devanagari');
export const font_loaded_atom = atom<ReadonlyMap<FontFamily, boolean>>(
  new Map<FontFamily, boolean>()
);
export const main_text_path_visible_atom = atom(true);
// SAFETY: validated at boundary - type assertion is safe based on prior schema check.
export const font_size_atom = atom(
  /* SAFETY: validated - DEFAULT_FONT_SIZE is number from controlled constant */ DEFAULT_FONT_SIZE as number
);

// Recording and playback state
export const is_recording_atom = atom(false);
export const is_playing_atom = atom(false);
export const is_drawing_atom = atom(false);

// Gesture data and selection
export const gesture_data_atom = atom<Gesture[]>([]);
export const selected_gesture_index_atom = atom<number | null>(null);
/** Set of gestures that are not to be cleared */
export const not_to_clear_gestures_index_atom = atom<ReadonlySet<number>>(new Set<number>());

/** The stroke being recorded (mouse down state), does not need to store gesture attributes */
export const current_gesture_recording_atom = atom<StrokeRecording>(EMPTY_RECORDING);
/**
 * Used for displaying the animated/ing gestures or the ones that are marked to stay on screen, use for `Play` buttons
 * Stores the attributes of all the different gestures to be used
 */
export const canvas_gestures_path_atom = atom<AnimationGesture[]>([]);

/** offset from the base(Centre) text coordinates, this will be used to restore the position of the text */
export const canvas_text_center_offset_atoms = atom<[number, number]>([0, 0]);

/** Strokes with something drawn: a stroke that was added but not recorded doesn't count. */
export const drawnStrokeCount = (gestures: readonly Gesture[]) =>
  gestures.filter((gesture) => gesture.points.length > 0).length;

// Export constants for use in components
export const DEFAULTS = {
  GESTURE_BRUSH_WIDTH: 12,
  GESTURE_BRUSH_COLOR: DEFAULT_STROKE_COLOR,
  GESTURE_ANIMATION_DURATION: 600,
  FONT_SIZE: DEFAULT_FONT_SIZE,
  GESTURE_ANIMATION_FUNCTION: 'linear',
  GESTURE_SIMULATE_PRESSURE: false
} as const;

export const RANGES = {
  brush_width: {
    min: 6,
    max: 15,
    step: 1
  },
  animation_duration: {
    min: 100,
    max: 1500,
    step: 50
  }
} as const;
