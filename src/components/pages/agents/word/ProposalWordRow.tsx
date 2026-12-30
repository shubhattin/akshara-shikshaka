import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ImageIcon, PencilIcon, RecycleIcon, TriangleAlertIcon, Volume2Icon } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import {
  clearTypingContextOnKeyDown,
  createTypingContext,
  handleTypingBeforeInputEvent
} from 'lipilekhika/typing';
import { Checkbox } from '~/components/ui/checkbox';
import { Input } from '~/components/ui/input';
import { cn } from '~/lib/utils';
import { get_script_from_id } from '~/state/lang_list';
import { highlightAksharaClusters } from '~/util/akshara_matcher';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import {
  meaningDiffers,
  type ProposalRow,
  type ReusableMedia,
  type WordEdit
} from './proposal_words';

const BADGE_TONE = {
  plain: 'border-border/80 text-muted-foreground',
  good: 'border-primary/40 bg-primary/10 text-primary',
  done: 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
  warn: 'border-amber-500/40 text-amber-700 dark:text-amber-400'
} as const;

export function Badge({
  tone = 'plain',
  title,
  children
}: {
  tone?: keyof typeof BADGE_TONE;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        'rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium',
        BADGE_TONE[tone]
      )}
    >
      {children}
    </span>
  );
}

const POSITION_TITLE = {
  prefix: 'Starts with the lesson’s akṣara',
  contains: 'Has the lesson’s akṣara further in',
  plaque: 'The name of the letter itself, not a word'
} as const;

/** The word in the lesson's script, typed in Latin letters with Lipi Lekhika as in the editor. */
function WordInput({
  value,
  scriptId,
  label,
  invalid,
  onChange,
  onDone
}: {
  value: string;
  scriptId: number;
  label: string;
  invalid: boolean;
  onChange: (word: string) => void;
  /** `byKey`: Enter or Escape, so the focus was still in the field */
  onDone: (byKey: boolean) => void;
}) {
  const [initial] = useState(value);
  const ctx = useMemo(() => createTypingContext(get_script_from_id(scriptId)), [scriptId]);
  useEffect(() => {
    void ctx.ready;
  }, [ctx]);
  return (
    <Input
      value={value}
      aria-label={label}
      aria-invalid={invalid}
      maxLength={100}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBeforeInput={(event) => void handleTypingBeforeInputEvent(ctx, event, onChange)}
      onBlur={() => {
        ctx.clearContext();
        onDone(false);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault();
          if (event.key === 'Escape') onChange(initial);
          onDone(true);
          return;
        }
        clearTypingContextOnKeyDown(event, ctx);
      }}
      className="h-7 w-36 text-base"
    />
  );
}

/** The word with the lesson's akṣara marked; a click turns it into a field. */
function WordField({
  row,
  lessonText,
  scriptId,
  disabled,
  onChange
}: {
  row: ProposalRow;
  lessonText: string;
  scriptId: number;
  disabled: boolean;
  onChange: (word: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [refocus, setRefocus] = useState(false);
  if (editing && !disabled) {
    return (
      <WordInput
        value={row.word}
        scriptId={scriptId}
        label={`Word (proposed: ${row.item.word})`}
        invalid={row.error !== null}
        onChange={onChange}
        onDone={(byKey) => {
          setRefocus(byKey);
          setEditing(false);
        }}
      />
    );
  }
  return (
    <button
      type="button"
      disabled={disabled}
      // back from the field: keyboard users go on from here
      autoFocus={refocus}
      aria-label={`Edit the word ${row.word || '(blank)'}`}
      title="Edit the word"
      onClick={() => setEditing(true)}
      className="group/word flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-lg leading-none font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:hover:bg-transparent"
    >
      <span className="truncate py-1 leading-snug">
        {row.word.trim() === '' ? (
          <span className="text-sm font-normal text-muted-foreground">(blank)</span>
        ) : (
          highlightAksharaClusters(row.word, lessonText).map((part, index) => (
            <span key={index} className={cn(part.highlighted && 'text-primary')}>
              {part.text}
            </span>
          ))
        )}
      </span>
      <PencilIcon className="size-3 shrink-0 text-muted-foreground opacity-40 group-hover/word:opacity-100 group-focus-visible/word:opacity-100" />
    </button>
  );
}

const mediaName = ({ image, audio }: ReusableMedia) =>
  image && audio ? 'image and audio' : image ? 'image' : 'audio';

/** The same word in another lesson: under which meaning, and what applying copies from it. */
function CrossLessonNote({
  row,
  reuse,
  copies
}: {
  row: ProposalRow;
  /** The admin wants existing media reused */
  reuse: boolean;
  /** Applying writes the word (it does not when the lesson has it and words are appended) */
  copies: boolean;
}) {
  const match = row.item.cross_lesson_match;
  if (!match || row.wordEdited) return null;
  const { reusable } = row;
  const differs = meaningDiffers(match, row.text_en);
  const willReuse = reusable !== null && reuse && copies;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <RecycleIcon
        className={cn('size-3 shrink-0', willReuse && 'text-emerald-600 dark:text-emerald-400')}
        aria-hidden
      />
      <span>
        Used in{' '}
        <Link
          to="/lessons/edit/$id"
          params={{ id: String(match.lesson_id) }}
          target="_blank"
          title="Open that lesson in the editor"
          className="font-medium text-foreground underline decoration-dotted underline-offset-2 hover:text-primary"
        >
          {match.lesson_text}
        </Link>{' '}
        (“{match.text_en}”)
      </span>
      {reusable ? (
        <span className="inline-flex items-center gap-1">
          ·{reusable.image ? <ImageIcon className="size-3" aria-hidden /> : null}
          {reusable.audio ? <Volume2Icon className="size-3" aria-hidden /> : null}
          {willReuse
            ? `its ${mediaName(reusable)} will be reused`
            : copies
              ? `its ${mediaName(reusable)} won’t be reused`
              : `it has ${reusable.image ? 'an ' : ''}${mediaName(reusable)}`}
        </span>
      ) : (
        <span>· no image or audio to reuse</span>
      )}
      {differs ? (
        <span className="text-amber-700 dark:text-amber-400">
          · another meaning there{willReuse && reusable.image ? ': check that the image fits' : ''}
        </span>
      ) : null}
    </p>
  );
}

function RowBadges({ row, extra }: { row: ProposalRow; extra?: ReactNode }) {
  const { item } = row;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {item.recommended ? <Badge tone="good">★ Recommended</Badge> : null}
      {row.in_lesson ? <Badge tone="done">Already in lesson</Badge> : null}
      <Badge title={`${row.syllable_count} syllables`}>{row.syllable_count} syl</Badge>
      {row.match_position ? (
        <Badge title={POSITION_TITLE[row.match_position]}>{row.match_position}</Badge>
      ) : null}
      {row.wordEdited ? (
        <Badge tone="warn" title="The agent’s checks were made on the proposed word">
          Edited, not checked in the dictionary
        </Badge>
      ) : null}
      {row.lacks_akshara ? <Badge tone="warn">Lacks the lesson’s akṣara</Badge> : null}
      {row.warnings.map((warning) => (
        <Badge key={warning} tone="warn">
          {warning}
        </Badge>
      ))}
      {extra}
    </div>
  );
}

function ExistingMeaningHint({
  row,
  disabled,
  onUse
}: {
  row: ProposalRow;
  disabled: boolean;
  onUse: (text_en: string) => void;
}) {
  if (!row.existingTextEn || row.wordEdited) return null;
  const agentMeaning = row.item.text_en.trim();
  const current = row.text_en.trim();
  if (agentMeaning.toLowerCase() === row.existingTextEn.toLowerCase()) return null;
  const showingExisting = current.toLowerCase() === row.existingTextEn.toLowerCase();
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      {showingExisting ? (
        <>
          <span>Kept lesson meaning · Agent suggested “{agentMeaning}”</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUse(agentMeaning)}
            className="font-medium text-primary underline underline-offset-2 hover:text-primary/80 disabled:opacity-50"
          >
            Use suggestion
          </button>
        </>
      ) : (
        <>
          <span>Lesson currently has “{row.existingTextEn}”</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUse(row.existingTextEn!)}
            className="font-medium text-primary underline underline-offset-2 hover:text-primary/80 disabled:opacity-50"
          >
            Keep existing
          </button>
        </>
      )}
    </p>
  );
}

/** One proposed word: tick it, and fix its spelling or meaning in place. */
export function ProposalWordRow({
  row,
  lessonText,
  scriptId,
  reuse,
  copies,
  disabled,
  extraBadges,
  imageSlot,
  onEdit
}: {
  row: ProposalRow;
  lessonText: string;
  scriptId: number;
  reuse: boolean;
  copies: boolean;
  disabled: boolean;
  /** Shown after the row's own badges */
  extraBadges?: ReactNode;
  /** The word's picture and its controls: at the right, or below on a narrow screen */
  imageSlot?: ReactNode;
  onEdit: (edit: WordEdit) => void;
}) {
  const errorId = useId();
  return (
    <li
      className={cn(
        'flex gap-2.5 rounded-lg border px-2.5 py-2 transition-colors',
        imageSlot && 'max-sm:flex-wrap',
        row.picked ? 'border-primary/30 bg-primary/5' : 'border-border/60'
      )}
    >
      {/* a wrapping label: Base UI searches the whole page for the label of a bare checkbox */}
      <label className="mt-1.5 h-fit cursor-pointer">
        <Checkbox
          checked={row.picked}
          disabled={disabled}
          onCheckedChange={(next) => onEdit({ picked: next === true })}
        />
        <span className="sr-only">Apply {row.word || row.item.word}</span>
      </label>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <WordField
            row={row}
            lessonText={lessonText}
            scriptId={scriptId}
            disabled={disabled}
            onChange={(word) => onEdit({ word })}
          />
          <div className="flex min-w-32 flex-1 items-center gap-1">
            <Input
              value={row.text_en}
              disabled={disabled}
              onChange={(event) => onEdit({ text_en: event.currentTarget.value })}
              maxLength={LESSON_WORD_MEANING_MAX_LENGTH}
              placeholder="English meaning"
              aria-label={`English meaning of ${row.word || row.item.word}`}
              aria-invalid={row.error !== null}
              aria-describedby={row.error ? errorId : undefined}
              className="h-7 min-w-0 flex-1 border-transparent bg-transparent px-1.5 hover:border-input focus-visible:border-ring dark:bg-transparent"
            />
            {row.text_en.length >= 75 ? (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                {row.text_en.length}/{LESSON_WORD_MEANING_MAX_LENGTH}
              </span>
            ) : null}
          </div>
        </div>
        <RowBadges row={row} extra={extraBadges} />
        <ExistingMeaningHint
          row={row}
          disabled={disabled}
          onUse={(text_en) => onEdit({ text_en })}
        />
        <CrossLessonNote row={row} reuse={reuse} copies={copies} />
        {row.item.note && !row.wordEdited ? (
          <p className="text-xs text-muted-foreground">{row.item.note}</p>
        ) : null}
        {row.error ? (
          <p id={errorId} className="flex items-center gap-1 text-xs text-destructive">
            <TriangleAlertIcon className="size-3 shrink-0" />
            {row.error}
          </p>
        ) : null}
      </div>
      {imageSlot ? (
        <div className="shrink-0 empty:hidden max-sm:basis-full max-sm:pl-6.5">{imageSlot}</div>
      ) : null}
    </li>
  );
}
