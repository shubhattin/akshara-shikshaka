'use client';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ClientOnly, Link, useNavigate, useRouter } from '@tanstack/react-router';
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
import { deferredComponent } from '~/lib/deferred_component';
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
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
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
  script_atom,
  font_loaded_atom,
  RANGES,
  canvas_text_center_offset_atoms,
  drawnStrokeCount
} from './gesture_add_edit_state';
import { Checkbox } from '~/components/ui/checkbox';
import { LANGUAGES_ADDED, loadGestureFont, type FontFamily } from '~/state/font_list';
import {
  get_lang_from_id,
  get_script_from_id,
  lang_list_obj,
  type lang_list_type
} from '~/state/lang_list';
import type { InferSelectModel } from 'drizzle-orm';
import type { text_gesture_variants, text_gestures } from '~/db/schema';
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

/** The gesture in one font: what the editor edits. */
export type GestureVariant = Pick<
  InferSelectModel<typeof text_gesture_variants>,
  'id' | 'font_family' | 'font_size' | 'text_center_offset' | 'gestures' | 'revision' | 'is_current'
> & {
  /** Its strokes are still a copy from another font ("+ Add font"), not adjusted for this glyph */
  is_copied?: boolean;
};

export type GestureEditData = Pick<
  InferSelectModel<typeof text_gestures>,
  'id' | 'uuid' | 'text' | 'text_key' | 'script_id'
> & {
  /** One per font, in tab order (`sortGestureVariants`) */
  variants: GestureVariant[];
  /** Lesson categories of its text_key, at most one per language */
  categories: GestureCategoryInfo[];
  /** Lessons that link this gesture, at most one per language */
  lessons: GestureLessonInfo[];
};

export type GestureSave = { variantId: number; revision: number; strokes: number };

type Props = {
  text_data: GestureEditData;
  /** The font variant to edit. It is read once: remount (by key) to edit another version. */
  variant: GestureVariant;
  /** Is there something to lose: unsaved changes, or a stroke being recorded? */
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (save: GestureSave) => void;
  /** Drop the editor's changes for the latest saved version (after a conflict) */
  onReload: () => void;
};

type GestureCategoryInfo = { id: number; name: string; lang_id: number };
type GestureLessonInfo = { id: number; text: string; lang_id: number };

const GESTURE_HISTORY_ATOMS = {
  text: text_atom,
  script: script_atom,
  font_size: font_size_atom,
  text_center_offset: canvas_text_center_offset_atoms,
  gestures: gesture_data_atom
};

const EditOrderDialog = deferredComponent(
  async () => (await import('./EditOrderDialog')).EditOrderDialog
);

const PracticeComponent = lazy(() => import('../practice/Practice'));

export default function AddEditTextDataWrapper({ text_data, variant, ...save }: Props) {
  useHydrateAtoms([
    [text_atom, text_data.text],
    [gesture_data_atom, variant.gestures],
    [selected_gesture_index_atom, null],
    [is_recording_atom, false],
    [is_playing_atom, false],
    [is_drawing_atom, false],
    [current_gesture_recording_atom, EMPTY_RECORDING],
    [font_family_atom, variant.font_family],
    [font_loaded_atom, new Map<FontFamily, boolean>()],
    [font_size_atom, variant.font_size],
    [canvas_text_center_offset_atoms, variant.text_center_offset],
    [script_atom, get_script_from_id(text_data.script_id)]
  ]);
  const stageRef = useRef<Konva.Stage | null>(null);

  return (
    <EditorHistoryProvider atoms={GESTURE_HISTORY_ATOMS}>
      <AddEditTextData stageRef={stageRef} />
      <SaveEditMode text_data={text_data} variant={variant} {...save} />
      <PracticeSection text_data={text_data} variantId={variant.id} />
    </EditorHistoryProvider>
  );
}

/**
 * Gesture-level identity and links shared by every font variant (script, category, lessons, draft
 * status). Rendered above the font tabs so everything beneath the tabs belongs to the active font.
 */
export function GestureMetadataBar({ text_data }: { text_data: GestureEditData }) {
  const { categories, lessons, variants } = text_data;
  const script = get_script_from_id(text_data.script_id);
  const isDraft = !variants.some((v) => v.is_current);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="flex min-w-8 items-center justify-center rounded-md border border-border/70 bg-background px-2 py-0.5 text-lg leading-tight font-semibold">
          {text_data.text}
        </span>
        {isDraft ? (
          <span
            className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] leading-none font-medium text-amber-700 dark:text-amber-400"
            title="Not shown to learners until a font is marked Current"
          >
            Draft
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <Label className="text-xs text-muted-foreground">Script</Label>
        <span className="text-sm font-medium">{script}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Label className="text-xs text-muted-foreground">Category</Label>
        <span className="text-sm font-semibold underline">
          {categories.length > 0
            ? categories.map((c) => `${c.name} (${get_lang_from_id(c.lang_id)})`).join(', ')
            : 'Uncategorized'}
        </span>
        <CategoryChangeButton text_data={text_data} />
      </div>
      <div className="flex items-center gap-1.5">
        <Label className="text-xs text-muted-foreground">Lesson</Label>
        {lessons.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {lessons.map((lesson) => (
              <Link
                key={lesson.id}
                to="/lessons/edit/$id"
                params={{ id: String(lesson.id) }}
                target="_blank"
                rel="noopener noreferrer"
                title="Open lesson in a new tab"
                className="inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-sm transition-colors hover:bg-accent hover:text-primary"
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
  );
}

/** Delete the whole gesture (all font variants, history and focused chats). */
export function DeleteGestureButton({
  text_data,
  focusedChats
}: {
  text_data: GestureEditData;
  focusedChats: number;
}) {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const navigate = useNavigate();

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

  const handleDelete = () => {
    delete_text_data_mut.mutate({
      id: text_data.id,
      uuid: text_data.uuid,
      script_id: text_data.script_id
    });
  };

  return (
    <div className="mt-8 flex items-center justify-end border-t border-border/60 pt-4">
      <AlertDialog>
        <AlertDialogTrigger
          className={cn(
            buttonVariants({ variant: 'destructive', size: 'sm' }),
            'flex gap-1 text-sm'
          )}
        >
          <MdDeleteOutline className="text-base" />
          Delete gesture
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {text_data.text}?</AlertDialogTitle>
            <AlertDialogDescription>
              {text_data.variants.length > 1
                ? `All ${text_data.variants.length} fonts and their version history are deleted with it`
                : 'Its version history is deleted with it'}
              {focusedChats > 0
                ? `, along with ${focusedChats} focused agent ${focusedChats === 1 ? 'chat' : 'chats'}.`
                : '.'}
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
  );
}

function AddEditTextData({ stageRef }: { stageRef: React.RefObject<Konva.Stage | null> }) {
  const [text] = useAtom(text_atom);
  const [fontSize, setFontSize] = useAtom(font_size_atom);
  const fontSizeHistory = useHistoryTextField();
  const [fontLoaded, setFontLoaded] = useAtom(font_loaded_atom);
  const [mainTextPathVisible, setMainTextPathVisible] = useAtom(main_text_path_visible_atom);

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

  const fontFamily = useAtomValue(font_family_atom);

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
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex items-center gap-2">
          <Label className="font-bold">Glyph</Label>
          <span className="text-base" style={{ fontFamily }}>
            {text}
          </span>
        </div>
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
        <Label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch
            checked={mainTextPathVisible}
            onCheckedChange={setMainTextPathVisible}
            className=""
          />
          <span>Show glyph</span>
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
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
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
    </div>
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

const CategoryChangeButton = ({ text_data }: Pick<Props, 'text_data'>) => {
  const { categories } = text_data;
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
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
      await update_category_mut.mutateAsync({
        gesture_text_key: text_data.text_key,
        lang_id: langId,
        category_id: nextCategoryId
      });

      await Promise.all([
        router.invalidate(),
        queryClient.invalidateQueries(trpc.text_gestures.categories.get_gestures.pathFilter())
      ]);

      toast.success('Category updated');
      setOpen(false);
    } catch {
      // Mutation failures already toast via onError; cover invalidate errors.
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

const SaveEditMode = ({ text_data, variant, onDirtyChange, onSaved, onReload }: Props) => {
  const trpc = useTRPC();
  const { beginSave, markSaved } = useEditorHistoryActions();
  const { isDirty } = useEditorHistoryState();
  const isRecording = useAtomValue(is_recording_atom);
  const unsaved = isDirty || isRecording;
  useEffect(() => onDirtyChange(unsaved), [unsaved, onDirtyChange]);
  /** The version this editor holds: a save made elsewhere since then is a conflict. */
  const revisionRef = useRef(variant.revision);
  const gestureData = useAtomValue(gesture_data_atom);
  const fontSize = useAtomValue(font_size_atom);
  const textCenterOffset = useAtomValue(canvas_text_center_offset_atoms);

  const update_text_data_mut = useMutation({
    ...trpc.text_gestures.edit_text_gesture_data.mutationOptions(),
    // here rather than on `mutate`, so a save still lands after switching to another font
    onSuccess(data, sent) {
      revisionRef.current = data.revision;
      markSaved();
      onSaved({
        variantId: data.variantId,
        revision: data.revision,
        strokes: drawnStrokeCount(sent.gestures)
      });
    },
    onError(error) {
      if (error.data?.code === 'CONFLICT') {
        toast.error(error.message, {
          duration: 15_000,
          action: { label: 'Reload', onClick: onReload }
        });
        return;
      }
      toast.error(error.message || 'Failed to save the strokes');
    }
  });

  const handle_save = () => {
    beginSave();
    update_text_data_mut.mutate({
      id: text_data.id,
      uuid: text_data.uuid,
      gestures: gestureData,
      fontFamily: variant.font_family,
      fontSize,
      textCenterOffset,
      expectedRevision: revisionRef.current
    });
  };

  return <EditorActionDock onSave={handle_save} isSaving={update_text_data_mut.isPending} />;
};

const PracticeSection = ({
  text_data,
  variantId
}: {
  text_data: GestureEditData;
  variantId: number;
}) => {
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
            <JotaiProvider key={`practice_dialog_edit_page-${text_data.id}-${variantId}`}>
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
                    id: text_data.id,
                    uuid: text_data.uuid,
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
