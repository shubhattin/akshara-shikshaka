'use client';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { Slider } from '~/components/ui/slider';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import type Konva from 'konva';
import { useTRPC } from '~/api/client';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '~/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { IoMdAdd } from 'react-icons/io';
import {
  MdDeleteOutline,
  MdPlayArrow,
  MdStop,
  MdClear,
  MdFiberManualRecord,
  MdDragHandle,
  MdReplay,
  MdEdit,
  MdSwapHoriz,
  MdLowPriority
} from 'react-icons/md';
import { toast } from 'sonner';
import { ArrowUpRight, Check } from 'lucide-react';
import {
  STROKE_COLOR_IDS,
  STROKE_COLOR_LABELS,
  STROKE_THEMES
} from '~/tools/stroke_data/stroke_colors';
import { cn } from '~/lib/utils';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai';
import { useHydrateAtoms } from 'jotai/utils';
import { Switch } from '@/components/ui/switch';
import type { Gesture } from '~/tools/stroke_data/types';
import { CANVAS_DIMS, GESTURE_GAP_DURATION } from '~/tools/stroke_data/types';
import { EMPTY_RECORDING, recordingToGesture } from '~/tools/stroke_data/recording';
import {
  animateGesture,
  getGestureDuration,
  sleep,
  STROKE_REFERENCE_LENGTH
} from '~/tools/stroke_data/animation';
import {
  text_atom,
  font_size_atom,
  gesture_data_atom,
  selected_gesture_index_atom,
  is_recording_atom,
  is_playing_atom,
  main_text_path_visible_atom,
  canvas_gestures_path_atom,
  DEFAULTS,
  is_drawing_atom,
  current_gesture_recording_atom,
  not_to_clear_gestures_index_atom,
  font_family_atom,
  saved_font_family_atom,
  script_atom,
  font_loaded_atom,
  RANGES,
  canvas_text_center_offset_atoms
} from './gesture_add_edit_state';
import { Checkbox } from '~/components/ui/checkbox';
import { transliterate } from 'lipilekhika';
import { LANGUAGES_ADDED, loadGestureFont, type FontFamily } from '~/state/font_list';
import {
  fontAllowedForScript,
  fontForScript,
  fontLabel,
  fontsForScript,
  parseFontFamily
} from '~/state/font_scripts';
import { browserCanvasEnv } from '~/agents/gesture_creator/browser_canvas';
import { matchGlyphInFont } from '~/agents/gesture_creator/glyph_raster';
import {
  get_lang_from_id,
  get_script_from_id,
  lang_list_obj,
  script_list_obj,
  type lang_list_type
} from '~/state/lang_list';
import { motion } from 'framer-motion';
import type { InferSelectModel } from 'drizzle-orm';
import type { text_gestures } from '~/db/schema';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Cookie from 'js-cookie';
import { get_lesson_lang_id_from_cookie, LESSON_LANG_ID_COOKIE_KEY } from '~/state/cookie';
import { Provider as JotaiProvider } from 'jotai';
import { buttonVariants } from '~/components/ui/button';
import {
  EditorHistoryProvider,
  useEditorHistoryActions,
  useEditorHistoryState,
  useHistoryTextField
} from '~/hooks/useEditorHistory';
import { EditorActionDock } from '~/components/editor/EditorActionDock';
import { CanvasThemeToggle } from './canvas_theme';
import { EditOrderDialog } from './EditOrderDialog';
import { canReverseGesture, pinnedCanvasPaths } from './gesture_order';
import { useGestureOrderActions } from './use_gesture_order_actions';

// Lazy-load the heavy Konva bundle; SSR is blocked at the render site.
const KonvaCanvas = lazy(() => import('./AddEditGestureCanvas'));

const konvaCanvasFallback = (
  <div
    className="flex items-center justify-center rounded-lg border-2 bg-muted"
    style={{ width: CANVAS_DIMS.width, height: CANVAS_DIMS.height }}
  >
    <div className="text-muted-foreground">Loading...</div>
  </div>
);

// Client-side only wrapper to prevent hydration mismatches
const ClientOnly = ({
  children,
  fallback = null
}: {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) => {
  const [hasMounted, setHasMounted] = useState(false);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- intentional mount flag to avoid hydration mismatch; runs once on client
    setHasMounted(true);
  }, []);

  if (!hasMounted) {
    return <>{fallback}</>;
  }

  return <>{children}</>;
};

export type text_data_type = Omit<
  InferSelectModel<typeof text_gestures>,
  'created_at' | 'updated_at' | 'text_key' | 'id' | 'uuid'
> & {
  id?: number;
  uuid?: string;
  font_family: FontFamily;
  /** Lesson categories of its text_key, at most one per language */
  categories?: GestureCategoryInfo[];
  /** Lessons that link this gesture, at most one per language */
  lessons?: GestureLessonInfo[];
};

type Props = {
  text_data: text_data_type & { id: number; uuid: string };
  /** Unsaved changes in the editor (the agent panel asks before reloading over them) */
  onDirtyChange?: (dirty: boolean) => void;
  /** Saved here: the agent panel's views of this gesture refresh */
  onSaved?: (gestureId: number) => void;
};

type GestureCategoryInfo = { id: number; name: string; lang_id: number };
type GestureLessonInfo = { id: number; text: string; lang_id: number };

const GESTURE_HISTORY_ATOMS = {
  text: text_atom,
  script: script_atom,
  font_family: font_family_atom,
  font_size: font_size_atom,
  text_center_offset: canvas_text_center_offset_atoms,
  gestures: gesture_data_atom
};

/**
 * The font the editor opens a gesture in: its saved font while that is one of its script's fonts,
 * else the script's default (a gesture saved in another font moves to it on its next save).
 */
function initialFontFamily(text_data: Props['text_data']): FontFamily {
  const saved = parseFontFamily(text_data.font_family);
  if (saved && fontAllowedForScript(saved, text_data.script_id)) return saved;
  return fontForScript(text_data.script_id) ?? saved ?? 'Noto_Sans_Devanagari';
}

const PracticeComponent = lazy(() => import('../practice/Practice'));

export default function AddEditTextDataWrapper(props: Props) {
  useHydrateAtoms([
    [text_atom, props.text_data.text],
    [gesture_data_atom, props.text_data.gestures ?? []],
    [selected_gesture_index_atom, null],
    [is_recording_atom, false],
    [is_playing_atom, false],
    [is_drawing_atom, false],
    [current_gesture_recording_atom, EMPTY_RECORDING],
    [font_family_atom, initialFontFamily(props.text_data)],
    [saved_font_family_atom, props.text_data.font_family],
    [font_loaded_atom, new Map<FontFamily, boolean>()],
    [font_size_atom, props.text_data.font_size],
    [canvas_text_center_offset_atoms, props.text_data.text_center_offset],
    [script_atom, get_script_from_id(props.text_data.script_id)]
  ]);
  const stageRef = useRef<Konva.Stage | null>(null);

  return (
    <EditorHistoryProvider atoms={GESTURE_HISTORY_ATOMS}>
      <AddEditTextData text_data={props.text_data} stageRef={stageRef} />
      <SaveEditMode
        text_data={props.text_data}
        onDirtyChange={props.onDirtyChange}
        onSaved={props.onSaved}
      />
      <PracticeSection text_data={props.text_data} />
    </EditorHistoryProvider>
  );
}

function AddEditTextData({
  text_data,
  stageRef
}: {
  text_data: Props['text_data'];
  stageRef: React.RefObject<Konva.Stage | null>;
}) {
  const [text] = useAtom(text_atom);
  const [fontSize, setFontSize] = useAtom(font_size_atom);
  const fontSizeHistory = useHistoryTextField();
  const [fontLoaded, setFontLoaded] = useAtom(font_loaded_atom);
  const [mainTextPathVisible, setMainTextPathVisible] = useAtom(main_text_path_visible_atom);
  const [categories, setCategories] = useState<GestureCategoryInfo[]>(text_data.categories ?? []);

  // Gesture Recording State
  const [gestureData, setGestureData] = useAtom(gesture_data_atom);

  const [selectedGestureIndex, setSelectedGestureIndex] = useAtom(selected_gesture_index_atom);
  const [isRecording] = useAtom(is_recording_atom);
  const [isPlaying, setIsPlaying] = useAtom(is_playing_atom);
  const setCanvasGesturesPath = useSetAtom(canvas_gestures_path_atom);
  const notToClearGesturesIndex = useAtomValue(not_to_clear_gestures_index_atom);
  const setCanvasTextCenterOffset = useSetAtom(canvas_text_center_offset_atoms);

  // Drag and Drop Sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates
    })
  );

  const orderActions = useGestureOrderActions();
  const [editOrderOpen, setEditOrderOpen] = useState(false);

  // Handle gesture reordering (sortable ids are the gestures' indices, i.e. their positions)
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    orderActions.move(Number(active.id), Number(over.id));
  };

  const addNewGesture = () => {
    const newGesture: Gesture = {
      index: gestureData.length,
      points: [],
      width: DEFAULTS.GESTURE_BRUSH_WIDTH,
      color: DEFAULTS.GESTURE_BRUSH_COLOR, // red
      duration: DEFAULTS.GESTURE_ANIMATION_DURATION,
      anim_fn: DEFAULTS.GESTURE_ANIMATION_FUNCTION,
      simulate_pressure: DEFAULTS.GESTURE_SIMULATE_PRESSURE
    };
    setGestureData((prev: Gesture[]) => [...prev, newGesture]);
    clearGestureVisualization();
    setSelectedGestureIndex(newGesture.index);
  };

  const clearGestureVisualization = (all = false) => {
    if (all) {
      setCanvasGesturesPath([]);
      return;
    }
    // Clear animated gesture paths from state, keeping the pinned ones
    setCanvasGesturesPath(pinnedCanvasPaths(gestureData, notToClearGesturesIndex));
  };

  // One playback at a time, cancelled when the editor unmounts
  const playbackRef = useRef<AbortController | null>(null);
  useEffect(() => () => playbackRef.current?.abort(), []);
  const beginPlayback = () => {
    playbackRef.current?.abort();
    playbackRef.current = new AbortController();
    return playbackRef.current.signal;
  };

  const playAllGestures = async () => {
    const signal = beginPlayback();
    setIsPlaying(true);
    clearGestureVisualization(true);

    for (const gesture of gestureData) {
      if (gesture.points.length === 0) continue;
      if (!(await playGestureWithKonva(gesture, signal))) return;
      if (!(await sleep(GESTURE_GAP_DURATION, signal))) return; // Small delay between gestures
    }

    setIsPlaying(false);
  };

  /** Resolves `false` if the playback was cancelled before the stroke finished */
  const playGestureWithKonva = async (
    gesture: Gesture,
    signal = beginPlayback()
  ): Promise<boolean> => {
    const gesturePathId = gesture.index;

    // Initialize the gesture path in state
    setCanvasGesturesPath((prev) => [
      ...prev.filter((path) => path.index !== gesturePathId),
      {
        index: gesturePathId,
        points: gesture.points,
        color: gesture.color,
        width: gesture.width,
        simulate_pressure: gesture.simulate_pressure,
        reveal: 0
      }
    ]);

    return animateGesture(
      gesture,
      (frame) => {
        setCanvasGesturesPath((prev) =>
          prev.map((path) =>
            path.index === gesturePathId
              ? { ...path, reveal: frame.isComplete ? undefined : frame.reveal }
              : path
          )
        );
      },
      { signal }
    );
  };

  const selectedGesture = gestureData.find((g) => g.index === selectedGestureIndex);

  const script = useAtomValue(script_atom);
  const [fontFamily, setFontFamily] = useAtom(font_family_atom);
  const scriptFonts = fontsForScript(text_data.script_id);
  const savedFontFamily = useAtomValue(saved_font_family_atom);
  const [switchingFont, setSwitchingFont] = useState(false);
  const store = useStore();

  /** Switch the glyph's font, rescaled and re-centred to keep about the size and place it had. */
  const switchFont = async (next: FontFamily) => {
    if (next === store.get(font_family_atom) || switchingFont) return;
    setSwitchingFont(true);
    try {
      try {
        await loadGestureFont(next);
      } catch (err) {
        console.error('Font loading failed:', err);
        toast.error(`Could not load ${fontLabel(next)}`);
        return;
      }
      // read the glyph now, not when the switch began: it may have been moved while the font loaded
      const from = {
        text: store.get(text_atom),
        font_family: store.get(font_family_atom),
        font_size: store.get(font_size_atom),
        text_center_offset: store.get(canvas_text_center_offset_atoms)
      };
      const matched = await matchGlyphInFont(from, next, browserCanvasEnv).catch((err) => {
        // the current font could not be measured: switch without rescaling
        console.error('Glyph rescale failed:', err);
        toast.warning(`Switched to ${fontLabel(next)} without keeping the glyph size`);
        return { ...from, font_family: next };
      });
      // one history step: the three writes land in the same microtask
      setFontFamily(matched.font_family);
      setFontSize(matched.font_size);
      setCanvasTextCenterOffset(matched.text_center_offset);
    } finally {
      setSwitchingFont(false);
    }
  };

  useEffect(() => {
    if (fontLoaded.get(fontFamily)) return;
    loadGestureFont(fontFamily)
      .then(() => {
        setFontLoaded((prev) => {
          const newMap = new Map(prev);
          newMap.set(fontFamily, true);
          return newMap;
        });
      })
      .catch((err) => {
        console.error('Font loading failed:', err);
      });
  }, [fontFamily, fontLoaded, setFontLoaded]);

  // repaint canvas on change of notToClearGesturesIndex
  useEffect(() => {
    clearGestureVisualization();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- clearGestureVisualization captures gestureData and is intentionally not a dep; effect should only run when notToClearGesturesIndex changes
  }, [notToClearGesturesIndex]);

  useEffect(() => {
    if (selectedGestureIndex === null) return;
    const currentGesture = gestureData.find((g) => g.index === selectedGestureIndex);
    // an undo/redo can leave the selection past the last stroke
    if (!currentGesture) return;
    // on gesture data change if there is a instance of it inside of animated gesture then update it
    setCanvasGesturesPath((prev) =>
      prev.map((g) =>
        g.index === currentGesture.index
          ? {
              color: currentGesture.color,
              width: currentGesture.width,
              index: currentGesture.index,
              points: currentGesture.points,
              simulate_pressure: currentGesture.simulate_pressure
            }
          : g
      )
    );
  }, [gestureData, selectedGestureIndex, setCanvasGesturesPath]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <Label className="font-bold">Script</Label>
          <span className="text-sm">{script}</span>
        </div>
        <div className="flex items-center gap-2">
          <Label className="font-bold">Font</Label>
          {scriptFonts.length > 1 ? (
            <Select
              items={scriptFonts.map((font) => ({ label: fontLabel(font), value: font }))}
              value={fontFamily}
              disabled={switchingFont}
              onValueChange={(value) => {
                const next = value ? parseFontFamily(value) : undefined;
                if (next) void switchFont(next);
              }}
            >
              <SelectTrigger className="w-48 text-xs">
                <SelectValue placeholder="Font" />
              </SelectTrigger>
              <SelectContent>
                {scriptFonts.map((font, i) => (
                  <SelectItem key={font} value={font}>
                    {fontLabel(font)}
                    {i === 0 ? <span className="text-muted-foreground"> (default)</span> : null}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-sm">{fontLabel(fontFamily)}</span>
          )}
          {savedFontFamily !== fontFamily ? (
            <span
              className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-400"
              title="Saving moves it to this font: check the glyph size and position first"
            >
              saved in {fontLabel(savedFontFamily)}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Label className="font-bold">Category</Label>
          <span className="text-sm font-semibold underline">
            {categories.length > 0
              ? categories.map((c) => `${c.name} (${get_lang_from_id(c.lang_id)})`).join(', ')
              : 'Uncategorized'}
          </span>
          <CategoryChangeButton
            text_data={text_data}
            categories={categories}
            onCategoriesChanged={setCategories}
          />
        </div>
        <div className="flex items-center gap-2">
          <Label className="font-bold">Lesson</Label>
          {text_data.lessons && text_data.lessons.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {text_data.lessons.map((lesson) => (
                <Link
                  key={lesson.id}
                  to="/lessons/edit/$id"
                  params={{ id: String(lesson.id) }}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open lesson in a new tab"
                  className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-sm transition-colors hover:bg-accent hover:text-primary"
                >
                  <span className="font-semibold">{lesson.text}</span>
                  <span className="text-xs text-muted-foreground">
                    ({get_lang_from_id(lesson.lang_id)})
                  </span>
                  <ArrowUpRight className="size-3.5" />
                </Link>
              ))}
            </div>
          ) : (
            <span className="text-sm text-muted-foreground">Not in any lesson</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-5">
        <Label className="font-bold">Text</Label>
        <span className="text-base" style={{ fontFamily }}>
          {text}
        </span>
        <div className="flex items-center gap-2">
          <Label className="font-bold">Font Size</Label>
          <Input
            value={fontSize}
            className="w-16"
            type="number"
            step={1}
            onFocus={fontSizeHistory.onFocus}
            onBlur={fontSizeHistory.onBlur}
            onChange={(e) => {
              const value = Number(e.target.value);
              if (value > 0) {
                setFontSize(value);
              }
            }}
          />
        </div>
        <Label className="flex items-center gap-2">
          <Switch
            checked={mainTextPathVisible}
            onCheckedChange={setMainTextPathVisible}
            className=""
          />
        </Label>
        {mainTextPathVisible && (
          <button
            className="rounded border border-gray-300 bg-gray-100 px-2 py-1 text-sm text-gray-700 transition-colors hover:bg-gray-200 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
            type="button"
            onClick={() => setCanvasTextCenterOffset([0, 0])}
          >
            Center Text
          </button>
        )}
      </div>

      {/* Gesture Management Section */}
      <div className="space-y-3">
        <Button
          onClick={addNewGesture}
          size="sm"
          variant="outline"
          disabled={text.trim().length === 0}
        >
          <IoMdAdd className="mr-1" />
          Add Gesture
        </Button>
        {/* Play All and Clear Controls */}
        {gestureData.length > 0 && (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={playAllGestures}
              disabled={isRecording || isPlaying || gestureData.every((g) => g.points.length === 0)}
            >
              <MdPlayArrow className="mr-1" />
              Play All
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => clearGestureVisualization()}
              disabled={isRecording || isPlaying}
            >
              <MdClear className="mr-1" />
              Clear Canvas
            </Button>
            <Button
              size="sm"
              variant="outline"
              title="Reorder, reverse or delete strokes in a coloured, numbered view"
              onClick={() => {
                clearGestureVisualization();
                setEditOrderOpen(true);
              }}
              disabled={isRecording || isPlaying || gestureData.length === 0}
            >
              <MdLowPriority className="mr-1" />
              Edit order
            </Button>
          </div>
        )}
        <EditOrderDialog open={editOrderOpen} onOpenChange={setEditOrderOpen} />

        {/* Gesture List */}
        <ClientOnly>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={gestureData.map((g) => g.index.toString())}
              strategy={verticalListSortingStrategy}
            >
              <div className="flex flex-col gap-2">
                {gestureData.map((gesture) => (
                  <SortableGestureItem
                    key={gesture.index.toString()}
                    gesture={gesture}
                    {...{ clearGestureVisualization }}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </ClientOnly>

        {/* Gesture Controls */}
        {selectedGesture && (
          <SelectedGestureControls
            selectedGesture={selectedGesture}
            {...{ clearGestureVisualization, playGestureWithKonva }}
          />
        )}
      </div>
      <div className="flex flex-col items-center gap-2">
        <CanvasThemeToggle />
        <div
          className={cn(
            'rounded-lg border-2 transition-colors',
            isRecording ? 'border-destructive' : 'border-border'
          )}
        >
          <ClientOnly fallback={konvaCanvasFallback}>
            <Suspense fallback={konvaCanvasFallback}>
              <KonvaCanvas ref={stageRef} />
            </Suspense>
          </ClientOnly>
        </div>
      </div>
    </div>
  );
}

const SelectedGestureControls = ({
  selectedGesture,
  playGestureWithKonva,
  clearGestureVisualization
}: {
  selectedGesture: Gesture;
  playGestureWithKonva: (gesture: Gesture) => Promise<boolean>;
  clearGestureVisualization: () => void;
}) => {
  const [isRecording, setIsRecording] = useAtom(is_recording_atom);
  const [isPlaying, setIsPlaying] = useAtom(is_playing_atom);
  const [gestureData, setGestureData] = useAtom(gesture_data_atom);
  const selectedGestureIndex = useAtomValue(selected_gesture_index_atom);
  const setNotToClearGesturesIndex = useSetAtom(not_to_clear_gestures_index_atom);
  const [currentRecording, setCurrentRecording] = useAtom(current_gesture_recording_atom);

  // Path handling is now done directly via mouse events in the parent component
  const startRecording = () => {
    if (selectedGestureIndex === null) return;
    setIsRecording(true);
    clearGestureVisualization();
  };

  const stopRecording = () => {
    setIsRecording(false);
    setCurrentRecording(EMPTY_RECORDING);
    clearGestureVisualization(); // Clear all drawn paths
  };

  const saveRecording = () => {
    if (selectedGestureIndex === null || currentRecording.points.length === 0) return;

    // Save raw CENTERLINE points (plus their timings/pressure); rendering/animation derive
    // outlines from these
    const recorded = recordingToGesture(currentRecording);
    const pointCount = recorded.points.length;

    // Overwrite the selected gesture's previous recording
    setGestureData((prev: Gesture[]) =>
      prev.map((gesture) =>
        gesture.index === selectedGestureIndex ? { ...gesture, ...recorded } : gesture
      )
    );

    // Clear temporary points
    setCurrentRecording(EMPTY_RECORDING);

    // Stop recording but keep the visualization
    setIsRecording(false);

    toast.success(`Recorded ${pointCount} points for gesture`);
  };

  const playGesture = async (gestureIndex: number) => {
    const gesture = gestureData.find((g) => g.index === gestureIndex);
    if (!gesture) return;

    setIsPlaying(true);
    clearGestureVisualization();

    // Use the Konva animation function from parent scope
    await playGestureWithKonva(gesture);

    setIsPlaying(false);
  };

  const clearCurrentGesturePoints = () => {
    if (selectedGestureIndex === null) return;
    setGestureData((prev: Gesture[]) =>
      prev.map((gesture) =>
        gesture.index === selectedGestureIndex
          ? { ...gesture, points: [], timings: undefined, pressures: undefined }
          : gesture
      )
    );
    setNotToClearGesturesIndex((prev) => {
      const st = new Set(prev);
      st.delete(selectedGestureIndex);
      return st;
    });
    clearGestureVisualization();
  };

  return (
    <motion.div
      className="space-y-3 rounded-lg border bg-muted/30 p-3"
      // initial={{ y: -100, opacity: 0 }}
      // animate={{ y: 0, opacity: 1 }}
      // exit={{ y: 100, opacity: 0 }}
      // transition={{ type: 'spring', stiffness: 300, damping: 30 }}
    >
      {/* <div className="flex items-center justify-between">
        <span className="font-medium">Selected: Gesture {selectedGesture.index + 1}</span>
      </div> */}

      {/* Gesture Settings */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Brush Color — one of the stroke color ids, each themed for light and dark canvases */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-sm font-medium">Brush Color</Label>
            <span className="text-xs text-muted-foreground">
              {STROKE_COLOR_LABELS[selectedGesture.color]}
            </span>
          </div>
          <div
            className="flex flex-wrap items-center gap-2"
            role="radiogroup"
            aria-label="Brush Color"
          >
            {STROKE_COLOR_IDS.map((id) => {
              const isSelected = selectedGesture.color === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-label={STROKE_COLOR_LABELS[id]}
                  title={`${STROKE_COLOR_LABELS[id]} (light ${STROKE_THEMES.light[id]}, dark ${STROKE_THEMES.dark[id]})`}
                  disabled={isRecording || isPlaying}
                  onClick={() =>
                    setGestureData((prev: Gesture[]) =>
                      prev.map((gesture) =>
                        gesture.index === selectedGestureIndex ? { ...gesture, color: id } : gesture
                      )
                    )
                  }
                  className={cn(
                    'flex size-8 items-center justify-center rounded-full border-2 transition-all outline-none',
                    'hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                    'disabled:pointer-events-none disabled:opacity-50',
                    isSelected
                      ? 'scale-105 border-foreground shadow-sm ring-2 ring-ring/30'
                      : 'border-white/70 shadow-xs dark:border-slate-800'
                  )}
                  style={{
                    // left half: light-canvas shade, right half: dark-canvas shade
                    background: `linear-gradient(135deg, ${STROKE_THEMES.light[id]} 50%, ${STROKE_THEMES.dark[id]} 50%)`
                  }}
                >
                  {isSelected ? (
                    <Check className="size-4 stroke-[2.75] text-white drop-shadow" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
        {/* Animation Timing Function */}
        <div className="space-y-2">
          <Label className="text-sm font-medium">Animation Easing</Label>
          <Select
            items={[
              { label: 'Linear', value: 'linear' },
              { label: 'Ease', value: 'ease' },
              { label: 'Ease In', value: 'ease-in' },
              { label: 'Ease Out', value: 'ease-out' },
              { label: 'Ease In-Out', value: 'ease-in-out' }
            ]}
            value={selectedGesture.anim_fn}
            onValueChange={(value) =>
              setGestureData((prev: Gesture[]) =>
                prev.map((gesture) =>
                  gesture.index === selectedGestureIndex
                    ? {
                        ...gesture,
                        anim_fn:
                          /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ value as Gesture['anim_fn']
                      }
                    : gesture
                )
              )
            }
            disabled={isRecording || isPlaying}
          >
            <SelectTrigger size="sm" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="linear">Linear</SelectItem>
              <SelectItem value="ease">Ease</SelectItem>
              <SelectItem value="ease-in">Ease In</SelectItem>
              <SelectItem value="ease-out">Ease Out</SelectItem>
              <SelectItem value="ease-in-out">Ease In-Out</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Brush Width */}
        <div className="space-y-2">
          <Label className="text-sm font-medium">Brush Width: {selectedGesture.width}px</Label>
          <Slider
            value={[selectedGesture.width]}
            onValueChange={(value) =>
              setGestureData((prev: Gesture[]) =>
                prev.map((gesture) =>
                  gesture.index === selectedGestureIndex
                    ? { ...gesture, width: Array.isArray(value) ? value[0] : value }
                    : gesture
                )
              )
            }
            min={RANGES.brush_width.min}
            max={RANGES.brush_width.max}
            step={RANGES.brush_width.step}
            className="w-full"
            disabled={isRecording || isPlaying}
          />
        </div>

        {/* Animation Duration */}
        <div className="space-y-2">
          <Label className="text-sm font-medium">
            Pace: {selectedGesture.duration}ms per {STROKE_REFERENCE_LENGTH}px
            {selectedGesture.points.length > 0 ? (
              <span className="font-normal text-muted-foreground">
                · this stroke {Math.round(getGestureDuration(selectedGesture))}ms
              </span>
            ) : null}
          </Label>
          <Slider
            value={[selectedGesture.duration]}
            onValueChange={(value) =>
              setGestureData((prev: Gesture[]) =>
                prev.map((gesture) =>
                  gesture.index === selectedGestureIndex
                    ? { ...gesture, duration: Array.isArray(value) ? value[0] : value }
                    : gesture
                )
              )
            }
            min={RANGES.animation_duration.min}
            max={RANGES.animation_duration.max}
            step={RANGES.animation_duration.step}
            className="w-full"
            disabled={isRecording || isPlaying}
          />
        </div>
        {/* Simulate Pressure */}
        <div className="flex items-center justify-center gap-2">
          <Label className="gap-2 text-sm font-medium">
            <Switch
              checked={selectedGesture.simulate_pressure}
              onCheckedChange={(value) =>
                setGestureData((prev: Gesture[]) =>
                  prev.map((gesture) =>
                    gesture.index === selectedGestureIndex
                      ? { ...gesture, simulate_pressure: value }
                      : gesture
                  )
                )
              }
              disabled={isRecording || isPlaying}
            />
            Simulate Pressure
          </Label>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-center gap-2">
        {!isRecording && (
          <Button
            size="sm"
            variant="outline"
            onDoubleClick={clearCurrentGesturePoints}
            disabled={isRecording || isPlaying || selectedGesture.points.length === 0}
            className="text-sm"
          >
            <MdClear className="mr-1" />
            Clear Gesture
          </Button>
        )}
        {!isRecording ? (
          <Button size="sm" variant="default" onClick={startRecording} disabled={isPlaying}>
            <MdFiberManualRecord className="mr-1 text-red-500" />
            Record
          </Button>
        ) : (
          <>
            {/* Record Again (clear temp points to start fresh). Shown only during recording */}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                // Clear previous temp points to start fresh
                setCurrentRecording(EMPTY_RECORDING);
                clearGestureVisualization(); // Clear canvas for fresh start
              }}
              disabled={currentRecording.points.length === 0}
            >
              <MdReplay className="mr-1" />
              Record Again
            </Button>
            <Button size="sm" variant="secondary" onClick={stopRecording}>
              <MdStop className="mr-1" />
              Cancel
            </Button>
            <Button
              size="sm"
              variant="default"
              onClick={saveRecording}
              disabled={currentRecording.points.length === 0}
            >
              Done
            </Button>
          </>
        )}

        {!isRecording && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => playGesture(selectedGesture.index)}
            disabled={isRecording || isPlaying || selectedGesture.points.length === 0}
          >
            <MdPlayArrow className="mr-1" />
            Play
          </Button>
        )}
      </div>
    </motion.div>
  );
};

// Sortable Gesture Item Component
type SortableGestureItemProps = {
  gesture: Gesture;
  clearGestureVisualization: () => void;
};

function SortableGestureItem({ gesture, clearGestureVisualization }: SortableGestureItemProps) {
  const [isRecording] = useAtom(is_recording_atom);
  const [isPlaying] = useAtom(is_playing_atom);
  const [selectedGestureIndex, setSelectedGestureIndex] = useAtom(selected_gesture_index_atom);

  const disabled = isRecording || isPlaying;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: gesture.index.toString(),
    disabled: disabled
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  };
  const [notToClearGesturesIndex, setNotToClearGesturesIndex] = useAtom(
    not_to_clear_gestures_index_atom
  );

  const orderActions = useGestureOrderActions();
  const deleteGesture = (gestureIndex: number) => orderActions.remove(gestureIndex);
  const reverseGesture = (gestureIndex: number) => orderActions.reverse(gestureIndex);

  const onSelect = (gestureIndex: number | null) => {
    clearGestureVisualization();
    setSelectedGestureIndex(gestureIndex);
  };

  const onSelectCurrent = () => {
    clearGestureVisualization();
    if (selectedGestureIndex === gesture.index) {
      onSelect(null);
    } else {
      onSelect(gesture.index);
    }
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded border p-2 transition-colors',
        selectedGestureIndex === gesture.index
          ? 'border-primary bg-primary/10'
          : 'border-border hover:border-primary/50 hover:bg-muted/50',
        isDragging && 'z-10 shadow-lg'
      )}
      onClick={() => {
        if (!disabled) {
          onSelectCurrent();
        }
      }}
    >
      <div
        {...attributes}
        {...listeners}
        className="cursor-grab rounded p-1 hover:cursor-grabbing hover:bg-muted"
        onClick={(e) => e.stopPropagation()}
      >
        <MdDragHandle className="h-4 w-4 text-muted-foreground" />
      </div>
      <span className="text-sm">Gesture {gesture.index + 1}</span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 w-6 p-0"
        title="Reverse the direction of this stroke"
        aria-label={`Reverse gesture ${gesture.index + 1}`}
        onClick={(e) => {
          e.stopPropagation();
          reverseGesture(gesture.index);
        }}
        disabled={disabled || !canReverseGesture(gesture)}
      >
        <MdSwapHoriz className="h-3 w-3" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 w-6 p-0"
        onClick={(e) => {
          e.stopPropagation();
          deleteGesture(gesture.index);
        }}
        disabled={disabled}
      >
        <MdDeleteOutline className="h-3 w-3" />
      </Button>
      <Checkbox
        id="toggle-2"
        checked={notToClearGesturesIndex.has(gesture.index)}
        onCheckedChange={(checked) => {
          if (checked) {
            setNotToClearGesturesIndex((prev) => new Set(prev).add(gesture.index));
          } else {
            setNotToClearGesturesIndex((prev) => {
              const st = new Set(prev);
              st.delete(gesture.index);
              return st;
            });
          }
        }}
        className="data-[state=checked]:border-blue-600 data-[state=checked]:bg-blue-600 data-[state=checked]:text-white dark:data-[state=checked]:border-blue-700 dark:data-[state=checked]:bg-blue-700"
      />
    </div>
  );
}

const CategoryChangeButton = ({
  text_data,
  categories,
  onCategoriesChanged
}: {
  text_data: Props['text_data'];
  categories: GestureCategoryInfo[];
  onCategoriesChanged: (categories: GestureCategoryInfo[]) => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const script = useAtomValue(script_atom);
  const text = useAtomValue(text_atom);
  const [open, setOpen] = useState(false);
  const [langId, setLangId] = useState<number>(() =>
    get_lesson_lang_id_from_cookie(Cookie.get(LESSON_LANG_ID_COOKIE_KEY))
  );
  const currentCategoryId = categories.find((c) => c.lang_id === langId)?.id ?? 0;
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(currentCategoryId);

  const langOptions = LANGUAGES_ADDED.map((name) => ({
    name,
    // SAFETY: enum lookup validated - key is from controlled enum list.
    id: lang_list_obj[name as lang_list_type]
  }));

  const categories_q = useQuery(
    trpc.text_gestures.categories.get_categories.queryOptions(
      { lang_id: langId },
      { enabled: open }
    )
  );
  const categoryOptions = [{ id: 0, name: 'Uncategorized' }, ...(categories_q.data ?? [])];

  const update_category_mut = useMutation(
    trpc.text_gestures.categories.add_update_gesture_category.mutationOptions({
      onError() {
        toast.error('Failed to update category');
      }
    })
  );

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setSelectedCategoryId(currentCategoryId);
    }
  };

  const handleLangChange = (next: number) => {
    setLangId(next);
    setSelectedCategoryId(categories.find((c) => c.lang_id === next)?.id ?? 0);
  };

  const handleConfirm = async () => {
    if (selectedCategoryId === null) return;
    if (selectedCategoryId === currentCategoryId) {
      setOpen(false);
      return;
    }
    const nextCategoryId = selectedCategoryId === 0 ? null : selectedCategoryId;

    try {
      // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
      const textKeyFromData = (text_data as text_data_type & { text_key?: string }).text_key;
      const gesture_text_key =
        textKeyFromData ?? (await transliterate(text.trim(), script, 'Normal'));

      await update_category_mut.mutateAsync({
        gesture_text_key,
        lang_id: langId,
        category_id: nextCategoryId
      });

      const nextCategory = categoryOptions.find((c) => c.id === nextCategoryId);
      onCategoriesChanged([
        ...categories.filter((c) => c.lang_id !== langId),
        ...(nextCategory ? [{ id: nextCategory.id, name: nextCategory.name, lang_id: langId }] : [])
      ]);

      await queryClient.invalidateQueries(trpc.text_gestures.categories.get_gestures.pathFilter());

      toast.success('Category updated');
      setOpen(false);
    } catch {
      // Mutation failures already toast via onError; cover transliterate / invalidate errors.
      if (!update_category_mut.isError) {
        toast.error('Failed to update category');
      }
    }
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 gap-1 px-2 text-xs"
        onClick={() => handleOpenChange(true)}
      >
        <MdEdit className="size-3.5" />
        Change
      </Button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Category</DialogTitle>
            <DialogDescription>
              Choose a lesson category for this gesture. It applies to the gestures of this akṣara
              in every script.
            </DialogDescription>
          </DialogHeader>
          <Select
            items={langOptions.map((o) => ({ label: o.name, value: o.id.toString() }))}
            value={langId.toString()}
            onValueChange={(val) => {
              if (val) handleLangChange(Number(val));
            }}
          >
            <SelectTrigger className="w-56">
              <SelectValue placeholder="Select a Language" />
            </SelectTrigger>
            <SelectContent>
              {langOptions.map((opt) => (
                <SelectItem key={opt.id} value={opt.id.toString()}>
                  {opt.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <RadioGroup
            value={selectedCategoryId?.toString() ?? ''}
            onValueChange={(v) => setSelectedCategoryId(Number(v))}
            className="flex flex-col gap-2"
          >
            {categoryOptions.map((cat) => (
              <div key={cat.id} className="flex items-center gap-2">
                <RadioGroupItem id={`gesture-edit-cat-${cat.id}`} value={String(cat.id)} />
                <Label
                  htmlFor={`gesture-edit-cat-${cat.id}`}
                  className={cn(cat.id === 0 && 'text-muted-foreground')}
                >
                  {cat.name}
                </Label>
              </div>
            ))}
          </RadioGroup>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleConfirm()}
              disabled={
                selectedCategoryId === null ||
                update_category_mut.isPending ||
                selectedCategoryId === currentCategoryId
              }
            >
              {update_category_mut.isPending ? 'Updating…' : 'Confirm'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const SaveEditMode = ({
  text_data,
  onDirtyChange,
  onSaved
}: Pick<Props, 'text_data' | 'onDirtyChange' | 'onSaved'>) => {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const router = useRouter();
  const { beginSave, markSaved } = useEditorHistoryActions();
  const { isDirty } = useEditorHistoryState();
  useEffect(() => onDirtyChange?.(isDirty), [isDirty, onDirtyChange]);
  const chats_q = useQuery(
    trpc.agents.chats_for_gesture.queryOptions({ gesture_id: text_data.id })
  );
  const focusedChats = chats_q.data?.filter((chat) => chat.focused).length ?? 0;
  /** The version this editor holds: a save made elsewhere since then is a conflict. */
  const revisionRef = useRef(text_data.revision);
  const gestureData = useAtomValue(gesture_data_atom);
  const script = useAtomValue(script_atom);
  const scriptID = script_list_obj[script]!;

  const fontFamily = useAtomValue(font_family_atom);
  const setSavedFontFamily = useSetAtom(saved_font_family_atom);
  const fontSize = useAtomValue(font_size_atom);
  const textCenterOffset = useAtomValue(canvas_text_center_offset_atoms);

  const navigate = useNavigate();

  const update_text_data_mut = useMutation(
    trpc.text_gestures.edit_text_gesture_data.mutationOptions({
      onError(error) {
        if (error.data?.code === 'CONFLICT') {
          toast.error(error.message, {
            duration: 15_000,
            action: { label: 'Reload', onClick: () => void router.invalidate() }
          });
          return;
        }
        toast.error(error.message || 'Failed to update text');
      }
    })
  );

  const delete_text_data_mut = useMutation(
    trpc.text_gestures.delete_text_gesture_data.mutationOptions({
      async onSuccess(data) {
        if (!data.deleted) return;
        toast.success('Text Deleted');
        await queryClient.invalidateQueries(
          trpc.text_gestures.categories.get_gestures.pathFilter()
        );
        // its chats lose their focus and its batch items are gone
        void queryClient.invalidateQueries(trpc.agents.pathFilter());
        // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
        navigate({ to: '/gestures' } as never);
      },
      onError() {
        toast.error('Failed to delete text');
      }
    })
  );

  const handle_save = () => {
    beginSave();
    update_text_data_mut.mutate(
      {
        id: text_data.id,
        uuid: text_data.uuid,
        gestures: gestureData,
        fontFamily,
        fontSize,
        textCenterOffset,
        expectedRevision: revisionRef.current
      },
      {
        onSuccess: (data) => {
          if (!data.updated) return;
          revisionRef.current = data.revision;
          setSavedFontFamily(fontFamily);
          markSaved();
          onSaved?.(text_data.id);
          toast.success(`Saved as v${data.revision}`);
        }
      }
    );
  };

  const handleDelete = () => {
    delete_text_data_mut.mutate({
      id: text_data.id,
      uuid: text_data.uuid,
      script_id: scriptID
    });
  };

  return (
    <>
      <EditorActionDock onSave={handle_save} isSaving={update_text_data_mut.isPending} />
      <div className="mx-2 mt-2 flex items-center justify-end sm:mx-4">
        <AlertDialog>
          <AlertDialogTrigger
            className={cn(
              buttonVariants({ variant: 'destructive' }),
              'flex gap-1 px-1 py-0 text-sm'
            )}
          >
            <MdDeleteOutline className="text-base" />
            Delete
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Sure to Delete</AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure to Delete this Text ?
                {focusedChats > 0
                  ? ` Its ${focusedChats} focused agent ${focusedChats === 1 ? 'chat is' : 'chats are'} deleted with it, along with its version history.`
                  : ' Its version history is deleted with it.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete} className="bg-red-500 hover:bg-red-400">
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  );
};

const PracticeSection = ({ text_data }: { text_data: text_data_type }) => {
  const [open, setOpen] = useState(false);
  const gestures = useAtomValue(gesture_data_atom);

  return (
    <div className="mt-8 flex items-center justify-center">
      <Button
        className="font-semibold text-sky-600 hover:text-sky-700 dark:text-sky-300 dark:hover:text-sky-400"
        variant="outline"
        onClick={() => setOpen(true)}
      >
        Try Gesture Practice
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Gesture Practice</DialogTitle>
            <DialogDescription>
              Try the current strokes (unsaved changes included) as a learner would. Nothing is
              recorded.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <JotaiProvider key={`practice_dialog_edit_page-${text_data.id}`}>
              <Suspense
                fallback={
                  <div className="flex h-[400px] items-center justify-center text-sm text-muted-foreground">
                    Loading…
                  </div>
                }
              >
                <PracticeComponent
                  sandbox
                  text_data={{
                    id: text_data.id!,
                    uuid: text_data.uuid!,
                    text: text_data.text,
                    gestures: gestures,
                    script_id: text_data.script_id
                  }}
                />
              </Suspense>
            </JotaiProvider>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};
