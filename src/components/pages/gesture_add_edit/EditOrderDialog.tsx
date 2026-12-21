'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useAtomValue } from 'jotai';
import {
  ArrowLeftRightIcon,
  GripVerticalIcon,
  Link2Icon,
  MousePointer2Icon,
  PlayIcon,
  Redo2Icon,
  ScissorsIcon,
  SquareIcon,
  Trash2Icon,
  Undo2Icon
} from 'lucide-react';
import { describeDirection, strokeColor, waypointsSpec } from '~/agents/gesture_creator/draft_plan';
import type { StrokeSpec } from '~/agents/gesture_creator/schemas';
import {
  DraftCanvas,
  type DraftPlayback,
  type DraftTool
} from '~/components/pages/agents/gesture/DraftCanvas';
import type { DraftStroke } from '~/components/pages/agents/gesture/draft_state';
import { useGlyphBackground } from '~/components/pages/agents/gesture/use_glyph_background';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { useEditorHistoryActions, useEditorHistoryState } from '~/hooks/useEditorHistory';
import { cn } from '~/lib/utils';
import { wholePiece } from '~/tools/stroke_data/stroke_order';
import type { Gesture } from '~/tools/stroke_data/types';
import { GESTURE_GAP_DURATION } from '~/tools/stroke_data/types';
import {
  canvas_text_center_offset_atoms,
  font_family_atom,
  font_loaded_atom,
  font_size_atom,
  gesture_data_atom,
  text_atom
} from './gesture_add_edit_state';
import { canJoinGestures, canReverseGesture } from './gesture_order';
import { useGestureOrderActions } from './use_gesture_order_actions';

/**
 * The strokes of the gesture being edited in the agents' draft view: each in its own colour,
 * numbered at its start with arrows along it, over the glyph. Drag rows to reorder, reverse,
 * split, join or delete strokes. Every change goes straight into the editor's unsaved gesture (one undo step
 * each); the page's Save button saves it.
 */

type Pt = [number, number];

/**
 * A stable key per stroke for drag and drop and React keys. Gestures carry no id, but their
 * `points` array survives a reorder or delete (only `index` changes), so it is the stroke's
 * identity; a reversed stroke is handed its old key. Undo restores copies, which get new keys.
 */
const strokeKeys = new WeakMap<Gesture['points'], string>();
let nextStrokeKey = 0;
const keyOf = (points: Gesture['points']) => {
  let key = strokeKeys.get(points);
  if (key === undefined) {
    key = `stroke-${++nextStrokeKey}`;
    strokeKeys.set(points, key);
  }
  return key;
};

function strokeSpec(points: Pt[]): StrokeSpec {
  if (points.length >= 2) return waypointsSpec(points);
  // a stroke not recorded yet (or a single tap): nothing to draw but its number
  return points[0] ? { dot: points[0] } : { waypoints: [] };
}

function toDraftStrokes(gestures: Gesture[]): DraftStroke[] {
  const used = new Set<string>();
  return gestures.map((gesture, i) => {
    let key = keyOf(gesture.points);
    // two strokes sharing one points array: keep their keys apart
    if (used.has(key)) key = `${key}-${i}`;
    used.add(key);
    return {
      key,
      spec: strokeSpec(gesture.points),
      points: gesture.points,
      origin: { from: [i + 1], reversed: false },
      pieces: [wholePiece(i + 1, gesture.points.length)]
    };
  });
}

/** Playback pace: ms per 200 canvas units, as the default gesture pace. */
const PLAY_MS_PER_200 = 600;

/** The strokes drawn in order, as the draft editor plays them. */
function usePlayback(strokes: DraftStroke[]) {
  const [playback, setPlayback] = useState<DraftPlayback | null>(null);
  const frame = useRef<number | null>(null);

  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setPlayback(null);
  };

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    []
  );

  const play = () => {
    stop();
    if (strokes.length === 0) return;
    const lengths = strokes.map((s) => {
      let total = 0;
      for (let i = 1; i < s.points.length; i++) {
        total += Math.hypot(
          s.points[i]![0] - s.points[i - 1]![0],
          s.points[i]![1] - s.points[i - 1]![1]
        );
      }
      return Math.max(total, 1);
    });
    const speed = 200 / PLAY_MS_PER_200;
    let index = 0;
    let startedAt = performance.now();
    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const length = lengths[index]!;
      const drawn = elapsed * speed;
      if (drawn < length) {
        setPlayback({ index, length: drawn });
      } else if (elapsed < length / speed + GESTURE_GAP_DURATION) {
        setPlayback({ index, length });
      } else if (index + 1 < strokes.length) {
        index++;
        startedAt = now;
        setPlayback({ index, length: 0 });
      } else {
        frame.current = null;
        setPlayback(null);
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  return { playback, play, stop };
}

function OrderRow({
  stroke,
  index,
  highlighted,
  disabled,
  canJoinNext,
  onHover,
  onReverse,
  onJoinNext,
  onDelete
}: {
  stroke: DraftStroke;
  index: number;
  highlighted: boolean;
  disabled: boolean;
  canJoinNext: boolean;
  onHover: (index: number | null) => void;
  onReverse: () => void;
  onJoinNext: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: stroke.key,
    disabled
  });
  const recorded = stroke.points.length > 0;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onPointerEnter={() => onHover(index)}
      onPointerLeave={() => onHover(null)}
      className={cn(
        'flex items-center gap-2 rounded-lg border bg-background px-1.5 py-1.5 text-sm transition-colors',
        highlighted ? 'border-foreground/30 bg-muted/50' : 'border-border/70',
        isDragging && 'relative z-10 shadow-lg'
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        disabled={disabled}
        aria-label={`Drag stroke ${index + 1} to reorder`}
        className="cursor-grab touch-none rounded p-0.5 text-muted-foreground hover:bg-muted active:cursor-grabbing disabled:cursor-not-allowed"
      >
        <GripVerticalIcon className="size-4" />
      </button>
      <span
        className="grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white"
        style={{ background: strokeColor(index) }}
      >
        {index + 1}
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <p className="truncate font-medium">Stroke {index + 1}</p>
        <p className="truncate text-xs text-muted-foreground">
          {recorded ? describeDirection(stroke.points) : 'not recorded'}
        </p>
      </div>
      <Button
        size="icon-xs"
        variant="ghost"
        title="Reverse the direction"
        aria-label={`Reverse stroke ${index + 1}`}
        disabled={disabled || !canReverseGesture(stroke)}
        onClick={onReverse}
      >
        <ArrowLeftRightIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        title={
          canJoinNext
            ? 'Join with the next stroke into one (reverses one of them if their ends only meet that way)'
            : 'Join with the next stroke: their ends are too far apart'
        }
        aria-label={`Join stroke ${index + 1} with the next`}
        disabled={disabled || !canJoinNext}
        onClick={onJoinNext}
      >
        <Link2Icon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        title="Delete this stroke"
        aria-label={`Delete stroke ${index + 1}`}
        disabled={disabled}
        onClick={onDelete}
      >
        <Trash2Icon />
      </Button>
    </li>
  );
}

function EditOrderBody() {
  const gestures = useAtomValue(gesture_data_atom);
  const text = useAtomValue(text_atom);
  const fontFamily = useAtomValue(font_family_atom);
  const fontSize = useAtomValue(font_size_atom);
  const textCenterOffset = useAtomValue(canvas_text_center_offset_atoms);
  const fontLoaded = useAtomValue(font_loaded_atom).get(fontFamily) ?? false;

  const actions = useGestureOrderActions();
  const { undo, redo } = useEditorHistoryActions();
  const { canUndo, canRedo } = useEditorHistoryState();

  const strokes = useMemo(() => toDraftStrokes(gestures), [gestures]);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [tool, setTool] = useState<DraftTool>('look');
  const { playback, play, stop } = usePlayback(strokes);
  const playing = !!playback;

  // the glyph as the editor canvas shows it, once its font is in
  const background = useGlyphBackground(
    fontLoaded && text.trim()
      ? {
          text,
          font_family: fontFamily,
          font_size: fontSize,
          text_center_offset: textCenterOffset
        }
      : null
  );

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = strokes.findIndex((s) => s.key === active.id);
    const to = strokes.findIndex((s) => s.key === over.id);
    if (from === -1 || to === -1) return;
    actions.move(from, to);
  };

  const onReverse = (index: number) => {
    const key = strokes[index]?.key;
    const next = actions.reverse(index);
    // the reversed stroke keeps its row
    const reversed = next?.[index];
    if (key && reversed) strokeKeys.set(reversed.points, key);
  };

  const onDelete = (index: number) => {
    setHighlight(null);
    actions.remove(index);
  };

  const onSplit = (index: number, point: number) => {
    actions.split(index, point);
    setTool('look');
  };

  const onJoin = (index: number) => {
    setHighlight(null);
    actions.join(index);
  };

  // a highlight past the end (after an undo or delete) would dim every stroke
  const shown = highlight !== null && highlight < strokes.length ? highlight : null;

  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      <div className="mx-auto flex w-full max-w-xs shrink-0 flex-col gap-1.5 sm:mx-0 sm:w-80 sm:max-w-none">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant={tool === 'look' ? 'secondary' : 'ghost'}
            aria-pressed={tool === 'look'}
            onClick={() => setTool('look')}
          >
            <MousePointer2Icon />
            Look
          </Button>
          <Button
            size="xs"
            variant={tool === 'split' ? 'secondary' : 'ghost'}
            aria-pressed={tool === 'split'}
            disabled={playing || strokes.length === 0}
            onClick={() => setTool('split')}
          >
            <ScissorsIcon />
            Split
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => (playing ? stop() : play())}
            disabled={strokes.length === 0}
          >
            {playing ? <SquareIcon /> : <PlayIcon />}
            {playing ? 'Stop' : 'Play'}
          </Button>
          <div className="ml-auto flex items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              title="Undo (Ctrl/⌘+Z)"
              disabled={!canUndo || playing}
              onClick={undo}
            >
              <Undo2Icon />
              Undo
            </Button>
            <Button
              size="xs"
              variant="ghost"
              title="Redo (Ctrl/⌘+Shift+Z)"
              disabled={!canRedo || playing}
              onClick={redo}
            >
              <Redo2Icon />
              Redo
            </Button>
          </div>
        </div>
        <DraftCanvas
          strokes={strokes}
          marks={[]}
          background={background}
          highlight={shown}
          tool={playing ? 'look' : tool}
          playback={playback}
          onHover={setHighlight}
          onSplit={onSplit}
          onMark={() => {}}
          onMarkChange={() => {}}
        />
        <p className="text-xs text-muted-foreground">
          {tool === 'split'
            ? 'Click a stroke where the pen should lift.'
            : 'Hover a stroke to find its row. Changes go straight into the editor; Save there to keep them.'}
        </p>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {strokes.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
            No strokes left. Undo to bring them back.
          </p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext
              items={strokes.map((s) => s.key)}
              strategy={verticalListSortingStrategy}
            >
              <ol
                className="flex flex-col gap-1.5 sm:max-h-[min(60dvh,30rem)] sm:overflow-y-auto sm:pr-1"
                aria-label="Strokes in writing order"
              >
                {strokes.map((stroke, index) => (
                  <OrderRow
                    key={stroke.key}
                    stroke={stroke}
                    index={index}
                    highlighted={shown === index}
                    disabled={playing}
                    canJoinNext={canJoinGestures(gestures, index)}
                    onHover={setHighlight}
                    onReverse={() => onReverse(index)}
                    onJoinNext={() => onJoin(index)}
                    onDelete={() => onDelete(index)}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
        )}
        <p className="text-xs text-muted-foreground">
          Drag rows (or focus a handle, Space, arrows, Space) to reorder; ⇄ reverses a stroke, 🔗
          joins it with the next one where their ends meet.
        </p>
      </div>
    </div>
  );
}

export function EditOrderDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Edit stroke order</DialogTitle>
          <DialogDescription>
            Reorder, reverse, split, join or delete strokes. Each change is one step of the
            editor&apos;s undo history.
          </DialogDescription>
        </DialogHeader>
        {open ? <EditOrderBody /> : null}
      </DialogContent>
    </Dialog>
  );
}
