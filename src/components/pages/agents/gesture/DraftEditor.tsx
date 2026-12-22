import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref
} from 'react';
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
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRightIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  GripVerticalIcon,
  Link2Icon,
  MousePointer2Icon,
  PlayIcon,
  Redo2Icon,
  RotateCcwIcon,
  SaveIcon,
  ScissorsIcon,
  SendIcon,
  SparklesIcon,
  SquareIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon
} from 'lucide-react';
import { useTRPC } from '~/api/client';
import { describeDirection, strokeColor } from '~/agents/gesture_creator/draft_plan';
import {
  MAX_DRAFT_MARKS,
  type DraftEditData,
  type DraftMark
} from '~/agents/gesture_creator/schemas';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { DictateButton } from '~/components/voice/DictateButton';
import { cn } from '~/lib/utils';
import type { StrokeOrderEntry } from '~/tools/stroke_data/stroke_order';
import { GESTURE_GAP_DURATION } from '~/tools/stroke_data/types';
import { useOptionalAgentChatContext } from '../chat/agent_chat_context';
import { DraftCanvas, type DraftPlayback, type DraftTool } from './DraftCanvas';
import { useHistory } from './draft_history';
import {
  buildDraftEdit,
  canJoinStrokes,
  initialStrokes,
  isUnchanged,
  joinStrokes,
  nextMarkId,
  reverseStroke,
  splitStroke,
  strokeOrderOf,
  strokesInMark,
  type DraftSource,
  type DraftStroke
} from './draft_state';
import { useGlyphBackground } from './use_glyph_background';

/**
 * The latest draft of a Gesture Creator chat, editable: drag strokes into another order,
 * reverse, split, join or delete them, ring areas of the glyph with a note, then send the edit
 * to the agent. The server traces the edited plan, so the agent can propose it as it is.
 */

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The draft's gesture (for its akṣara) and its glyph as traced, as a light background. */
export function useDraftGlyph(source: Pick<DraftSource, 'gesture_id' | 'glyph'>) {
  const trpc = useTRPC();
  const gesture = useQuery(trpc.agents.get_gesture.queryOptions({ id: source.gesture_id })).data;
  const background = useGlyphBackground(
    gesture
      ? {
          text: gesture.text,
          font_family: source.glyph?.font_family ?? gesture.font_family,
          font_size: source.glyph?.font_size ?? gesture.font_size,
          text_center_offset: source.glyph?.text_center_offset ?? gesture.text_center_offset
        }
      : null
  );
  return { gesture, background };
}

/** Playback pace: ms per 200 canvas units, as the default gesture pace. */
const PLAY_MS_PER_200 = 600;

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

function originBadges(stroke: DraftStroke, index: number) {
  const { origin } = stroke;
  const badges: string[] = [];
  if (origin.from.length > 1) badges.push(`joined ${origin.from.join('+')}`);
  else if (origin.from[0] !== index + 1) badges.push(`was ${origin.from[0]}`);
  if (origin.split_part) badges.push(`split ${origin.split_part}/2`);
  if (origin.reversed) badges.push('reversed');
  return badges;
}

function StrokeRow({
  stroke,
  index,
  highlighted,
  disabled,
  canJoinNext,
  showJoin,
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
  /** Hidden when a joined stroke could go nowhere: no save without the agent, and no agent yet */
  showJoin: boolean;
  onHover: (index: number | null) => void;
  onReverse: () => void;
  onJoinNext: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: stroke.key,
    disabled
  });
  const isDot = 'dot' in stroke.spec;
  const badges = originBadges(stroke, index);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onPointerEnter={() => onHover(index)}
      onPointerLeave={() => onHover(null)}
      className={cn(
        'flex items-center gap-2 rounded-lg border bg-background px-1.5 py-1.5 text-sm transition-colors',
        highlighted ? 'border-foreground/30' : 'border-border/70',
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
        <p className="truncate font-medium">{stroke.spec.label ?? `Stroke ${index + 1}`}</p>
        <p className="truncate text-xs text-muted-foreground">
          {describeDirection(stroke.points)}
          {badges.map((badge) => (
            <span
              key={badge}
              className="ml-1.5 rounded border border-amber-500/40 px-1 text-[10px] text-amber-700 dark:text-amber-400"
            >
              {badge}
            </span>
          ))}
        </p>
      </div>
      <Button
        size="icon-xs"
        variant="ghost"
        title="Reverse the direction"
        aria-label={`Reverse stroke ${index + 1}`}
        disabled={disabled || isDot}
        onClick={onReverse}
      >
        <ArrowLeftRightIcon />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        className={cn(!showJoin && 'hidden')}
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

function MarkRow({
  mark,
  strokes,
  disabled,
  onNote,
  onRemove
}: {
  mark: DraftMark;
  strokes: number[];
  disabled: boolean;
  onNote: (note: string) => void;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-2">
      <span className="grid size-5 shrink-0 place-items-center rounded bg-red-600 text-[11px] font-bold text-white">
        {mark.id}
      </span>
      <Input
        value={mark.note}
        disabled={disabled}
        maxLength={300}
        onChange={(event) => onNote(event.target.value)}
        placeholder={
          strokes.length
            ? `What’s wrong here? (stroke ${strokes.join(', ')})`
            : 'What’s wrong here?'
        }
        className="h-7 text-sm"
        autoFocus
      />
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={`Remove mark ${mark.id}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </li>
  );
}

const TOOLS: { tool: DraftTool; label: string; icon: React.ReactNode; hint: string }[] = [
  {
    tool: 'look',
    label: 'Look',
    icon: <MousePointer2Icon />,
    hint: 'Hover a stroke to find its row. Drag a ring to move it, its edge to resize it.'
  },
  {
    tool: 'split',
    label: 'Split',
    icon: <ScissorsIcon />,
    hint: 'Click a stroke where the pen should lift.'
  },
  {
    tool: 'mark',
    label: 'Mark area',
    icon: <CircleDashedIcon />,
    hint: 'Drag to ring an area the agent got wrong, then say what is wrong. Drag a ring to move it.'
  }
];

function CanvasToolbar({
  tool,
  onTool,
  playing,
  onPlay,
  playHint,
  disabled,
  canSplit,
  canMark,
  history
}: {
  tool: DraftTool;
  onTool: (tool: DraftTool) => void;
  playing: boolean;
  onPlay: () => void;
  playHint?: ReactNode;
  disabled: boolean;
  /** Split: saved without the agent, or sent to it */
  canSplit: boolean;
  /** Mark area (it needs the agent) */
  canMark: boolean;
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };
}) {
  const shown = TOOLS.filter((t) => t.tool === 'look' || (t.tool === 'split' ? canSplit : canMark));
  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((t) => (
        <Button
          key={t.tool}
          size="xs"
          variant={tool === t.tool ? 'secondary' : 'ghost'}
          aria-pressed={tool === t.tool}
          disabled={disabled && t.tool !== 'look'}
          onClick={() => onTool(t.tool)}
        >
          {t.icon}
          {t.label}
        </Button>
      ))}
      <Button size="xs" variant="ghost" onClick={onPlay}>
        {playing ? <SquareIcon /> : <PlayIcon />}
        {playing ? 'Stop' : 'Play'}
        {playHint}
      </Button>
      <div className="ml-auto flex items-center">
        <Button
          size="icon-xs"
          variant="ghost"
          title="Undo (Ctrl/⌘+Z)"
          aria-label="Undo"
          disabled={!history.canUndo || disabled}
          onClick={history.undo}
        >
          <Undo2Icon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          title="Redo (Ctrl/⌘+Shift+Z)"
          aria-label="Redo"
          disabled={!history.canRedo || disabled}
          onClick={history.redo}
        >
          <Redo2Icon />
        </Button>
      </div>
    </div>
  );
}

function DraftStatus({ source }: { source: DraftSource }) {
  if (source.coverage === undefined) return null;
  return (
    <span
      className="flex items-center gap-1 text-xs text-muted-foreground"
      title={source.issues.join('\n') || 'No issues found by the self-checks'}
    >
      {source.ok ? (
        <CheckCircle2Icon className="size-3.5 text-emerald-600" />
      ) : (
        <TriangleAlertIcon className="size-3.5 text-amber-600" />
      )}
      covers {pct(source.coverage)}
      {source.issues.length
        ? ` · ${source.issues.length} note${source.issues.length > 1 ? 's' : ''}`
        : ''}
    </span>
  );
}

/** Strokes a draft edit for the agent can have (`draft_edit_schema`) */
const AGENT_MAX_STROKES = 12;
/** Strokes a save without the agent can have (the stroke-order route) */
const LOCAL_MAX_STROKES = 64;

function footerHint(state: {
  replying: boolean;
  dirty: boolean;
  unchanged: boolean;
  notes: boolean;
}) {
  if (state.replying) return 'Available when the agent finishes.';
  if (!state.dirty) return 'Drag rows to reorder; ⇄ reverses a stroke.';
  if (!state.notes) return 'The agent will propose your version.';
  return state.unchanged
    ? 'The agent will fix what you marked.'
    : 'The agent keeps your changes and fixes what you marked.';
}

/**
 * Strokes with no agent trace behind them (saved, or transferred without an LLM): reordering,
 * reversing, splitting, joining and deleting save without the agent; marks and notes wait until
 * the admin starts an agent chat.
 */
export type DraftLocalSave = {
  /** What saving does, e.g. "Saves a new version" */
  hint: string;
  pending: boolean;
  /** Null when this draft can't be saved without the agent */
  onSave: ((order: StrokeOrderEntry[]) => void) | null;
  agentStarted: boolean;
  onStartAgent: () => void;
  /** An agent chat for this gesture exists (the button continues it) */
  hasChat: boolean;
};

function localHint(state: {
  replying: boolean;
  unchanged: boolean;
  canSave: boolean;
  hint: string;
}) {
  if (state.replying) return 'An agent is working on it: available when it finishes.';
  if (!state.canSave) return 'Start an agent chat to fix it: mark areas, split, join, add notes.';
  if (state.unchanged)
    return 'Drag rows to reorder; ⇄ reverses, Split cuts, 🔗 joins. No agent needed.';
  return `${state.hint} No agent, no cost.`;
}

/** Save the strokes as edited without the agent (reordered, reversed, split, joined, deleted). */
function SaveOrderButton({
  strokes,
  onSave,
  pending,
  hint,
  primary,
  disabled,
  forAgent,
  onStop
}: {
  strokes: DraftStroke[];
  onSave: (order: StrokeOrderEntry[]) => void;
  pending: boolean;
  hint: string;
  primary: boolean;
  /** Nothing to save yet, or an agent or playback is busy */
  disabled: boolean;
  /** Marked areas or a note: what they ask for needs the agent */
  forAgent: boolean;
  onStop: () => void;
}) {
  const canSave = !disabled && !pending && !forAgent && strokes.length > 0;
  return (
    <Button
      size="sm"
      variant={primary ? 'default' : 'outline'}
      disabled={!canSave}
      title={
        forAgent ? 'Marks and notes are for the agent: send them, or remove them to save' : hint
      }
      onClick={() => {
        if (!canSave) return;
        onStop();
        onSave(strokeOrderOf(strokes));
      }}
    >
      {pending ? <Spinner className="size-3.5" /> : <SaveIcon />}
      Save order
    </Button>
  );
}

/** Save order (no agent), Send to agent or Start agent chat, Reset, and what they will do. */
function DraftFooter({
  strokes,
  unchanged,
  dirty,
  notes,
  replying,
  playing,
  local,
  onSend,
  onReset,
  onStop
}: {
  strokes: DraftStroke[];
  unchanged: boolean;
  dirty: boolean;
  notes: boolean;
  replying: boolean;
  playing: boolean;
  local: DraftLocalSave | undefined;
  onSend: () => void;
  onReset: () => void;
  onStop: () => void;
}) {
  const agentTools = !local || local.agentStarted;
  const tooMany = strokes.length > AGENT_MAX_STROKES;
  return (
    <div className="mt-auto flex flex-wrap items-center gap-2">
      {local?.onSave ? (
        <SaveOrderButton
          strokes={strokes}
          onSave={local.onSave}
          pending={local.pending}
          hint={local.hint}
          primary={!agentTools}
          disabled={unchanged || replying || playing}
          forAgent={notes}
          onStop={onStop}
        />
      ) : null}
      {agentTools ? (
        <Button
          size="sm"
          onClick={onSend}
          disabled={!dirty || replying || strokes.length === 0 || tooMany}
          title={tooMany ? `The agent takes at most ${AGENT_MAX_STROKES} strokes` : undefined}
        >
          <SendIcon />
          Send to agent
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={local.onStartAgent} disabled={replying}>
          <SparklesIcon />
          {local.hasChat ? 'Continue with agent' : 'Start agent chat'}
        </Button>
      )}
      {dirty ? (
        <Button size="sm" variant="ghost" onClick={onReset}>
          <RotateCcwIcon />
          Reset
        </Button>
      ) : null}
      <span className="text-xs text-muted-foreground">
        {local && !agentTools
          ? localHint({ replying, unchanged, canSave: !!local.onSave, hint: local.hint })
          : local?.onSave && !unchanged && !notes && !replying
            ? 'Save order keeps your strokes as they are (no agent), or send them to the agent.'
            : footerHint({ replying, dirty, unchanged, notes })}
      </span>
    </div>
  );
}

/** What undo and redo step through: the strokes, the marked areas and the note. */
type DraftState = { strokes: DraftStroke[]; marks: DraftMark[]; note: string };

const freshDraft = (source: DraftSource): DraftState => ({
  strokes: initialStrokes(source),
  marks: [],
  note: ''
});

/** Ctrl/⌘+Z undoes, Ctrl/⌘+Shift+Z or Ctrl+Y redoes; typing in a field keeps its own undo. */
function historyShortcut(event: KeyboardEvent<HTMLElement>): 'undo' | 'redo' | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return null;
  }
  // the key's letter, or (in a non-Latin layout: Devanagari, Cyrillic …) where it sits
  const typed = event.key.toLowerCase();
  const key = /^[a-z]$/.test(typed) ? typed : event.code.replace(/^Key/, '').toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return null;
}

/** What the surface around the editor can do with it (the review dialog's shortcuts). */
export type DraftEditorControls = {
  togglePlay: () => void;
  /** Edits, marks or a note not saved or sent yet */
  isDirty: () => boolean;
};

export function DraftEditor({
  source,
  title,
  onSend,
  replying: replyingProp,
  local,
  controlsRef,
  playHint
}: {
  source: DraftSource;
  title: string;
  /** Send the edit somewhere other than the surrounding chat (the review dialog steers with it) */
  onSend?: (edit: DraftEditData, note: string) => void;
  /** The agent is replying (outside a chat): sending waits */
  replying?: boolean;
  /** Strokes with no trace: save the order without the agent (see `DraftLocalSave`) */
  local?: DraftLocalSave;
  controlsRef?: Ref<DraftEditorControls>;
  /** Shown on Play (its shortcut key) */
  playHint?: ReactNode;
}) {
  const chat = useOptionalAgentChatContext();
  const replying = replyingProp ?? chat?.replying ?? false;
  const sendDraftEdit = onSend ?? chat?.sendDraftEdit;
  const history = useHistory(() => freshDraft(source));
  const sectionRef = useRef<HTMLElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { strokes, marks, note } = history.present;
  const [tool, setTool] = useState<DraftTool>('look');
  const [highlight, setHighlight] = useState<number | null>(null);
  const { playback, play, stop } = usePlayback(strokes);

  const { gesture, background } = useDraftGlyph(source);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const unchanged = isUnchanged(strokes, source);
  const dirty = !unchanged || marks.length > 0 || note.trim().length > 0;
  const playing = !!playback;
  const togglePlay = () => (playing ? stop() : play());
  useImperativeHandle(controlsRef, () => ({ togglePlay, isDirty: () => dirty }));

  // each keeps the same state when nothing changed, so no empty undo step is recorded
  const setStrokes = (change: (prev: DraftStroke[]) => DraftStroke[]) =>
    history.update((prev) => {
      const next = change(prev.strokes);
      return next === prev.strokes ? prev : { ...prev, strokes: next };
    });
  const setMarks = (change: (prev: DraftMark[]) => DraftMark[], mergeKey?: string) =>
    history.update((prev) => {
      const next = change(prev.marks);
      return next === prev.marks ? prev : { ...prev, marks: next };
    }, mergeKey);
  const setNote = (value: string) =>
    history.update((prev) => (prev.note === value ? prev : { ...prev, note: value }), 'note');

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    setStrokes((prev) => {
      const from = prev.findIndex((s) => s.key === active.id);
      const to = prev.findIndex((s) => s.key === over.id);
      return from === -1 || to === -1 ? prev : arrayMove(prev, from, to);
    });
  };

  const update = (index: number, replace: DraftStroke[], count = 1) =>
    setStrokes((prev) => [...prev.slice(0, index), ...replace, ...prev.slice(index + count)]);

  const canSaveLocally = !!local?.onSave;
  const onSplit = (index: number, point: number) => {
    const halves = splitStroke(strokes[index]!, point);
    const max = canSaveLocally ? LOCAL_MAX_STROKES : AGENT_MAX_STROKES;
    if (halves && strokes.length < max) update(index, halves);
    setTool('look');
  };

  const onMark = (area: { x: number; y: number; r: number }) => {
    if (marks.length >= MAX_DRAFT_MARKS) return;
    setMarks((prev) => [...prev, { ...area, id: nextMarkId(prev), note: '' }]);
    setTool('look');
  };

  /** Back to the draft as it came (one step: Undo brings the edits back) */
  const reset = () => {
    stop();
    history.update(() => freshDraft(source));
  };

  /**
   * After a change that removes the focused control (a deleted or joined row, an Undo button
   * that disables), focus the editor again so Ctrl/⌘+Z still reaches it.
   */
  const keepFocus = () =>
    requestAnimationFrame(() => {
      const section = sectionRef.current;
      if (section && !section.contains(document.activeElement)) {
        section.focus({ preventScroll: true });
      }
    });

  const travel = (step: () => void) => {
    stop();
    setHighlight(null);
    setTool('look');
    step();
    keepFocus();
  };
  const undo = () => travel(history.undo);
  const redo = () => travel(history.redo);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = historyShortcut(event);
    if (!action || playing) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'undo') {
      if (history.canUndo) undo();
    } else if (history.canRedo) redo();
  };

  const send = () => {
    if (!dirty || replying || strokes.length === 0 || !sendDraftEdit) return;
    stop();
    sendDraftEdit(buildDraftEdit(source, strokes, marks), note.trim());
  };

  const agentTools = !local || local.agentStarted;
  // a split or joined stroke can be saved (no agent) or sent to the agent
  const canEditPieces = agentTools || canSaveLocally;

  const hint = TOOLS.find((t) => t.tool === tool)!.hint;
  // a highlight past the end (after an undo or delete) would dim every stroke
  const shown = highlight !== null && highlight < strokes.length ? highlight : null;

  return (
    <section
      aria-label={title}
      ref={sectionRef}
      // focusable so Ctrl/⌘+Z works after clicking anywhere in the editor
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-card p-3 outline-none"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">
          {title}
          {gesture ? <span className="ml-1.5 text-base">{gesture.text}</span> : null}
        </h3>
        <DraftStatus source={source} />
      </header>
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex w-full shrink-0 flex-col gap-1.5 sm:w-72">
          <CanvasToolbar
            tool={tool}
            onTool={setTool}
            playing={!!playback}
            onPlay={togglePlay}
            playHint={playHint}
            disabled={playing}
            canSplit={canEditPieces}
            canMark={agentTools}
            history={{ canUndo: history.canUndo, canRedo: history.canRedo, undo, redo }}
          />
          <DraftCanvas
            strokes={strokes}
            marks={marks}
            background={background}
            highlight={shown}
            tool={tool}
            playback={playback}
            onHover={setHighlight}
            onSplit={onSplit}
            onMark={onMark}
            onMarkChange={(id, area) =>
              setMarks(
                (prev) => prev.map((m) => (m.id === id ? { ...m, ...area } : m)),
                `area:${id}`
              )
            }
          />
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext
              items={strokes.map((s) => s.key)}
              strategy={verticalListSortingStrategy}
            >
              <ol className="flex flex-col gap-1.5" aria-label="Strokes in writing order">
                {strokes.map((stroke, index) => (
                  <StrokeRow
                    key={stroke.key}
                    stroke={stroke}
                    index={index}
                    highlighted={shown === index}
                    disabled={playing}
                    canJoinNext={canJoinStrokes(stroke, strokes[index + 1])}
                    showJoin={canEditPieces}
                    onHover={setHighlight}
                    onReverse={() => update(index, [reverseStroke(stroke)])}
                    onJoinNext={() => {
                      update(index, [joinStrokes(stroke, strokes[index + 1]!)], 2);
                      keepFocus();
                    }}
                    onDelete={() => {
                      update(index, []);
                      keepFocus();
                    }}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
          {strokes.length === 0 ? (
            <p className="text-xs text-destructive">
              Every stroke is deleted. Undo, or Reset to start over.
            </p>
          ) : null}
          {marks.length > 0 ? (
            <ul className="flex flex-col gap-1.5" aria-label="Marked areas">
              {marks.map((mark) => (
                <MarkRow
                  key={mark.id}
                  mark={mark}
                  strokes={strokesInMark(strokes, mark)}
                  disabled={playing}
                  onNote={(value) =>
                    setMarks(
                      (prev) => prev.map((m) => (m.id === mark.id ? { ...m, note: value } : m)),
                      `note:${mark.id}`
                    )
                  }
                  onRemove={() => setMarks((prev) => prev.filter((m) => m.id !== mark.id))}
                />
              ))}
            </ul>
          ) : null}
          <div className={cn('relative', !agentTools && 'hidden')}>
            <Textarea
              ref={noteRef}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Anything else for the agent? (optional)"
              className="min-h-14 pr-10 text-sm"
              maxLength={1000}
            />
            <DictateButton
              disabled={replying}
              fieldRef={noteRef}
              value={note}
              onChange={(next) =>
                history.update((prev) => ({ ...prev, note: next.slice(0, 1000) }))
              }
              className="absolute right-1.5 bottom-1.5"
            />
          </div>
          <DraftFooter
            strokes={strokes}
            unchanged={unchanged}
            dirty={dirty}
            notes={marks.length > 0 || !!note.trim()}
            replying={replying}
            playing={playing}
            local={local}
            onSend={send}
            onReset={reset}
            onStop={stop}
          />
        </div>
      </div>
    </section>
  );
}
