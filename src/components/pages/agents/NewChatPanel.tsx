import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { BookTextIcon, CrosshairIcon, MessagesSquareIcon, XIcon } from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { AGENT_KIND_META, AGENT_KINDS, type AgentKind } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import { shortFontLabel } from '~/components/gesture/short_font_label';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { fontsForScript, parseFontFamily } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import { AGENT_MENTIONS, AGENT_SUGGESTIONS, LESSON_SUGGESTIONS } from './agent_meta';
import { AgentKindIcon } from './AgentKindIcon';
import { ChatComposer } from './chat/ChatComposer';
import { textMessage, type ComposerMessage } from './chat/composer_message';
import { ModelPicker } from './chat/ModelPicker';
import { useGestureInFont } from './gesture/use_gesture_in_font';
import { FilterSelect } from './gesture_hub/FilterSelect';
import { DraftPill } from './gesture_hub/FontPill';
import { GesturePicker } from './mentions/GesturePicker';
import { LessonPicker } from './mentions/LessonPicker';
import { MobileHistoryButton } from './sidebar/AgentsSidebar';
import { useStartChat } from './use_start_chat';
import { WordCountPill } from './word/LessonPill';

const PLACEHOLDERS = {
  general: 'Ask about gestures, lessons, practice… (@ to mention a gesture)',
  gesture_creator: 'Mention a gesture with @ and say how to draw it…',
  word_creator: 'Mention lessons with @ and ask for words…'
} as const satisfies Record<AgentKind, string>;

const FOCUS_SUGGESTIONS = [
  'Trace it',
  'Trace it again from scratch, following the style guide',
  'Trace it slowly, with ease-in-out'
] as const;

type ChatMode = 'free' | 'gesture' | 'lesson';

const CHAT_MODES = [
  {
    value: 'free',
    label: 'Free chat',
    hint: 'Any gestures and lessons, via mentions',
    Icon: MessagesSquareIcon
  },
  {
    value: 'gesture',
    label: 'Focus on one gesture',
    hint: 'One gesture in one font; grouped under it',
    Icon: CrosshairIcon
  },
  {
    value: 'lesson',
    label: 'Focus on one lesson',
    hint: 'Find words for it; listed in its editor',
    Icon: BookTextIcon
  }
] as const satisfies readonly { value: ChatMode; label: string; hint: string; Icon: LucideIcon }[];

/** What a chat focused on something starts with. */
const FOCUS_START = {
  gesture: {
    kind: 'gesture_creator',
    placeholder: 'Say how to draw it, or just send “Trace it”…',
    suggestions: FOCUS_SUGGESTIONS
  },
  lesson: {
    kind: 'word_creator',
    placeholder: 'Say which words you want, or just pick a suggestion…',
    suggestions: LESSON_SUGGESTIONS
  }
} as const satisfies Record<
  Exclude<ChatMode, 'free'>,
  { kind: AgentKind; placeholder: string; suggestions: readonly string[] }
>;

/** What the Creators do with what they make, under the agent choice. */
const KIND_NOTES = {
  general: null,
  gesture_creator:
    'The Gesture Creator works on the server: you can leave or reload the page and come back to it. Cancel an attempt at any time; nothing is saved until you apply a proposal.',
  word_creator:
    'The Word Creator works on the server: you can leave or reload the page and come back to it. Nothing is saved to a lesson until you pick words from a proposal and apply them.'
} as const satisfies Record<AgentKind, string | null>;

type FocusGesture = inferRouterOutputs<AppRouter>['agents']['get_gesture'];

/** The script's fonts, each saying what the gesture has in it. */
const fontOptions = (gesture: FocusGesture) =>
  fontsForScript(gesture.script_id).map((font) => {
    const variant = gesture.variants.find((v) => v.font_family === font);
    const state = !variant ? 'new' : variant.strokes > 0 ? `${variant.strokes} str` : 'empty';
    return {
      value: font,
      label: `${shortFontLabel(font)} · ${state}${variant?.is_current ? ' ★' : ''}`
    };
  });

/** The gesture and font a focused chat will work on, with a way to pick another. */
function FocusedGestureCard({
  gestureId,
  gesture,
  onFontChange,
  onClear
}: {
  gestureId: number;
  gesture: FocusGesture | undefined;
  onFontChange: (font: FontFamily) => void;
  onClear: () => void;
}) {
  const strokes = gesture?.gestures.filter((g) => g.points.length > 0).length ?? 0;
  const status = !gesture
    ? ''
    : strokes > 0
      ? `${strokes} saved strokes · v${gesture.revision}`
      : gesture.variant_exists
        ? 'No strokes yet'
        : 'New font variant: added when you apply a proposal';
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2.5">
      <span className="w-10 text-center text-3xl leading-none">{gesture?.text ?? '…'}</span>
      <div className="flex min-w-40 flex-1 flex-col">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          {gesture ? (get_script_from_id(gesture.script_id) ?? gesture.script_id) : 'Loading…'}
          <span className="font-normal text-muted-foreground">#{gestureId}</span>
          {gesture?.is_draft ? <DraftPill /> : null}
        </span>
        <span className="text-xs text-muted-foreground">{status}</span>
      </div>
      {gesture ? (
        <FilterSelect
          label="Font to draw"
          value={gesture.font_family}
          options={fontOptions(gesture)}
          onChange={(value) => {
            const font = parseFontFamily(value);
            if (font) onFontChange(font);
          }}
        />
      ) : null}
      <Button variant="ghost" size="icon-sm" aria-label="Pick another gesture" onClick={onClear}>
        <XIcon />
      </Button>
    </div>
  );
}

/** Pick the gesture a focused chat works on, then its font. */
function GestureFocus({
  gestureId,
  font,
  onPick,
  onFontChange
}: {
  gestureId: number | null;
  /** Null: the font it is shown in */
  font: FontFamily | null;
  onPick: (gestureId: number | null) => void;
  onFontChange: (font: FontFamily) => void;
}) {
  const focus_q = useGestureInFont(gestureId, font);
  return gestureId === null ? (
    <GesturePicker onPick={(gesture) => onPick(gesture.id)} />
  ) : (
    <FocusedGestureCard
      gestureId={gestureId}
      gesture={focus_q.data}
      onFontChange={onFontChange}
      onClear={() => onPick(null)}
    />
  );
}

/** The lesson a focused chat will find words for, with a way to pick another. */
function FocusedLessonCard({ lessonId, onClear }: { lessonId: number; onClear: () => void }) {
  const trpc = useTRPC();
  const lesson_q = useQuery(
    trpc.agents.get_lesson.queryOptions({ lesson_id: lessonId }, { retry: false })
  );
  const lesson = lesson_q.data;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2.5">
      <span className="min-w-10 text-center text-3xl leading-none">{lesson?.text ?? '…'}</span>
      <div className="flex min-w-40 flex-1 flex-col">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          {lesson
            ? (lesson.category_name ?? 'Uncategorised')
            : lesson_q.isError
              ? 'Lesson not available'
              : 'Loading…'}
          <span className="font-normal text-muted-foreground">#{lessonId}</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {lesson_q.isError
            ? lesson_q.error.message
            : lesson
              ? lesson.existing_words.map(({ word }) => word).join(', ') || 'No words yet'
              : ''}
        </span>
      </div>
      {lesson ? <WordCountPill count={lesson.existing_words.length} /> : null}
      <Button variant="ghost" size="icon-sm" aria-label="Pick another lesson" onClick={onClear}>
        <XIcon />
      </Button>
    </div>
  );
}

const optionClass = (selected: boolean) =>
  cn(
    'rounded-xl border text-left transition-colors',
    selected
      ? 'border-primary bg-primary/10 ring-1 ring-primary/40'
      : 'border-border bg-card hover:border-foreground/20 hover:bg-muted/40'
  );

function ChatModeChoice({
  mode,
  onChange
}: {
  mode: ChatMode;
  onChange: (mode: ChatMode) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Chat mode">
      {CHAT_MODES.map(({ value, label, hint, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={mode === value}
          onClick={() => onChange(value)}
          className={cn('flex items-start gap-2 px-3 py-2.5', optionClass(mode === value))}
        >
          <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
          <span className="flex flex-col">
            <span className="text-sm font-semibold">{label}</span>
            <span className="text-xs text-muted-foreground">{hint}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function AgentChoice({
  kind: selectedKind,
  onChange
}: {
  kind: AgentKind;
  onChange: (kind: AgentKind) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Agent">
      {AGENT_KINDS.map((kind) => (
        <button
          key={kind}
          type="button"
          role="radio"
          aria-checked={selectedKind === kind}
          onClick={() => onChange(kind)}
          className={cn('flex flex-col gap-1.5 p-4', optionClass(selectedKind === kind))}
        >
          <span className="flex items-center gap-2.5 font-semibold">
            <AgentKindIcon kind={kind} size="lg" />
            {AGENT_KIND_META[kind].label}
          </span>
          <span className="text-xs text-muted-foreground">{AGENT_KIND_META[kind].description}</span>
        </button>
      ))}
    </div>
  );
}

function KindNote({ kind }: { kind: AgentKind }) {
  const note = KIND_NOTES[kind];
  return note ? (
    <p className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      {note}
    </p>
  ) : null;
}

function Suggestions({
  suggestions,
  disabled,
  onPick
}: {
  suggestions: readonly string[];
  disabled: boolean;
  onPick: (suggestion: string) => void;
}) {
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {suggestions.map((suggestion) => (
        <Button
          key={suggestion}
          variant="outline"
          size="sm"
          disabled={disabled}
          className="h-auto rounded-full py-1.5 whitespace-normal"
          onClick={() => onPick(suggestion)}
        >
          {suggestion}
        </Button>
      ))}
    </div>
  );
}

const initialMode = (gestureId: number | undefined, lessonId: number | undefined): ChatMode => {
  if (lessonId !== undefined) return 'lesson';
  return gestureId === undefined ? 'free' : 'gesture';
};

export function NewChatPanel({
  initialFocusId,
  initialFocusFont,
  initialFocusLessonId
}: {
  initialFocusId?: number;
  initialFocusFont?: FontFamily;
  /** Start in a chat focused on this lesson (wins over a gesture) */
  initialFocusLessonId?: number;
}) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<ChatMode>(initialMode(initialFocusId, initialFocusLessonId));
  const [focusId, setFocusId] = useState<number | null>(initialFocusId ?? null);
  const [lessonId, setLessonId] = useState<number | null>(initialFocusLessonId ?? null);
  /** The font picked for it; null takes the one it is shown in */
  const [focusFont, setFocusFont] = useState<FontFamily | null>(initialFocusFont ?? null);
  const pickFocus = (id: number | null) => {
    setFocusId(id);
    setFocusFont(null);
  };
  const [freeKind, setAgentKind] = useState<AgentKind>('gesture_creator');
  const focusStart = mode === 'free' ? null : FOCUS_START[mode];
  const agentKind: AgentKind = focusStart?.kind ?? freeKind;
  const [pickedModel, setPickedModel] = useState<AgentModelId | null>(null);
  const model = pickedModel ?? AGENT_KIND_META[agentKind].defaultModel;

  const { start: startChat, pending } = useStartChat(
    (chatId) => void navigate({ to: '/admin/agents/$chatId', params: { chatId } })
  );
  const focusedOn = { free: null, gesture: focusId, lesson: lessonId }[mode];
  const ready = mode === 'free' || focusedOn !== null;
  const start = (message: ComposerMessage) => {
    if (!ready) return;
    startChat({
      agentKind,
      model,
      focusGestureId: mode === 'gesture' ? (focusId ?? undefined) : undefined,
      focusFontFamily: focusFont ?? undefined,
      focusLessonId: mode === 'lesson' ? (lessonId ?? undefined) : undefined,
      message
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 px-3 py-2 md:hidden">
        <MobileHistoryButton />
        <span className="text-sm font-semibold">New chat</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 md:py-14">
          <div className="flex flex-col gap-1 text-center">
            <h1 className="text-2xl font-black tracking-tight">Agents</h1>
            <p className="text-sm text-muted-foreground">Internal AI helpers for Akshara.</p>
          </div>

          <ChatModeChoice
            mode={mode}
            onChange={(next) => {
              setMode(next);
              setPickedModel(null);
            }}
          />

          {mode === 'gesture' ? (
            <GestureFocus
              gestureId={focusId}
              font={focusFont}
              onPick={pickFocus}
              onFontChange={setFocusFont}
            />
          ) : null}
          {mode === 'lesson' ? (
            lessonId === null ? (
              <LessonPicker onPick={(lesson) => setLessonId(lesson.id)} />
            ) : (
              <FocusedLessonCard lessonId={lessonId} onClear={() => setLessonId(null)} />
            )
          ) : null}
          {mode === 'free' ? (
            <AgentChoice
              kind={agentKind}
              onChange={(kind) => {
                setAgentKind(kind);
                setPickedModel(null);
              }}
            />
          ) : null}

          <KindNote kind={agentKind} />

          {ready ? (
            <ChatComposer
              key={mode}
              busy={pending}
              onSend={start}
              mentions={mode === 'free' ? AGENT_MENTIONS[agentKind] : 'none'}
              placeholder={focusStart?.placeholder ?? PLACEHOLDERS[agentKind]}
              toolbar={<ModelPicker value={model} onChange={setPickedModel} />}
              autoFocus={mode === 'free'}
            />
          ) : null}

          {ready ? (
            <Suggestions
              suggestions={focusStart?.suggestions ?? AGENT_SUGGESTIONS[agentKind]}
              disabled={pending}
              onPick={(suggestion) => start(textMessage(suggestion))}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
