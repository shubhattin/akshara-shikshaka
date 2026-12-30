import { useId, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import {
  BookTextIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  RotateCcwIcon,
  TriangleAlertIcon
} from 'lucide-react';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import { Spinner } from '~/components/ui/spinner';
import { Switch } from '~/components/ui/switch';
import type { AcceptedWordsPart } from '../chat/message_parts';
import {
  appliedSummary,
  planApply,
  proposalRows,
  type ApplyMode,
  type ApplyPlan,
  type ProposalRow,
  type WordEdit,
  type WordEdits
} from './proposal_words';
import { ProposalWordRow } from './ProposalWordRow';
import { useApplyWords } from './use_apply_words';

type ApplyWords = ReturnType<typeof useApplyWords>;

const wordCount = (count: number) => `${count} ${count === 1 ? 'word' : 'words'}`;

/** The lesson's akṣara and id, linked to its editor unless that is right beside the card. */
function LessonLink({ output, linked }: { output: ProposeLessonWordsOutput; linked: boolean }) {
  const id = <>#{output.lesson_id}</>;
  return linked ? (
    <Link
      to="/lessons/edit/$id"
      params={{ id: String(output.lesson_id) }}
      target="_blank"
      title="Open this lesson in the editor"
      className="ml-1 font-normal text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-primary"
    >
      {id}
      <ExternalLinkIcon className="mb-0.5 ml-0.5 inline size-3" aria-hidden />
    </Link>
  ) : (
    <span className="ml-1 font-normal text-muted-foreground">{id}</span>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
      <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** Quick picks: the agent's best words, all of them, or none. */
function PickButtons({
  rows,
  disabled,
  onPick
}: {
  rows: readonly ProposalRow[];
  disabled: boolean;
  onPick: (picked: (row: ProposalRow) => boolean) => void;
}) {
  const picked = rows.filter((row) => row.picked).length;
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <span className="mr-auto tabular-nums" aria-live="polite">
        {picked} of {rows.length} picked
      </span>
      <Button
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => onPick((row) => row.item.recommended)}
      >
        Recommended
      </Button>
      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onPick(() => true)}>
        All
      </Button>
      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onPick(() => false)}>
        None
      </Button>
    </div>
  );
}

function ModeChoice({
  mode,
  lessonWords,
  disabled,
  onChange
}: {
  mode: ApplyMode;
  lessonWords: number;
  disabled: boolean;
  onChange: (mode: ApplyMode) => void;
}) {
  const id = useId();
  return (
    <RadioGroup
      value={mode}
      disabled={disabled}
      onValueChange={(next) => onChange(next === 'replace' ? 'replace' : 'append')}
      aria-label={`The lesson has ${wordCount(lessonWords)}`}
      className="flex w-auto flex-wrap items-center gap-x-4 gap-y-1.5"
    >
      {(
        [
          { value: 'append', label: 'Append', hint: `keep its ${wordCount(lessonWords)}` },
          { value: 'replace', label: 'Replace', hint: 'only the picked words stay' }
        ] as const
      ).map(({ value, label, hint }) => (
        <Label
          key={value}
          htmlFor={`${id}-${value}`}
          className="flex cursor-pointer items-center gap-1.5 text-xs font-medium"
        >
          <RadioGroupItem id={`${id}-${value}`} value={value} />
          {label}
          <span className="font-normal text-muted-foreground">({hint})</span>
        </Label>
      ))}
    </RadioGroup>
  );
}

/** Why nothing can be applied right now, if so. */
function blockedReason(plan: ApplyPlan): string | null {
  if (plan.words.length === 0) return 'Tick the words to apply.';
  if (plan.hasErrors) return 'Fix the marked words first.';
  return plan.count === 0 ? 'The lesson has every picked word already.' : null;
}

/** What went wrong with the last save, and the way on. */
function ApplyProblem({ review }: { review: ApplyWords }) {
  if (!review.error) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
    >
      <TriangleAlertIcon className="size-3.5 shrink-0" />
      <span className="min-w-40 flex-1 break-words">{review.error}</span>
      {review.conflict ? (
        <Button
          size="xs"
          variant="outline"
          disabled={review.reloading}
          onClick={() => void review.reload()}
        >
          {review.reloading ? <Spinner className="size-3" /> : <RotateCcwIcon />}
          Reload lesson
        </Button>
      ) : null}
    </div>
  );
}

function AppliedStatus({
  output,
  review
}: {
  output: ProposeLessonWordsOutput;
  review: ApplyWords;
}) {
  if (!review.applied) return null;
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
    >
      <CheckCircle2Icon className="size-3.5 shrink-0" />
      Applied: {appliedSummary(review.applied)}
      {review.editor ? null : (
        <Link
          to="/lessons/edit/$id"
          params={{ id: String(output.lesson_id) }}
          target="_blank"
          className="underline underline-offset-2"
        >
          Open the lesson
        </Link>
      )}
    </p>
  );
}

/** The save button; replacing words or applying beside unsaved editor edits asks once more, in place. */
function ApplyButtons({
  plan,
  mode,
  review,
  onApply
}: {
  plan: ApplyPlan;
  mode: ApplyMode;
  review: ApplyWords;
  onApply: () => void;
}) {
  const [confirmReason, setConfirmReason] = useState<'replace' | 'dirty' | null>(null);
  const blocked = blockedReason(plan);
  const disabled = blocked !== null || !review.lesson || review.pending || review.conflict;
  const icon = review.pending ? <Spinner className="size-3.5" /> : <CheckIcon />;
  if (confirmReason !== null && !disabled) {
    const dirty = confirmReason === 'dirty';
    return (
      <div className="flex flex-col gap-2">
        {dirty ? (
          <Notice>
            The lesson editor has unsaved edits. Applying now updates the lesson on the server and
            will prevent saving those unsaved editor edits without reloading.
          </Notice>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" autoFocus onClick={() => setConfirmReason(null)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              setConfirmReason(null);
              onApply();
            }}
          >
            {icon}
            {dirty
              ? plan.removed.length > 0
                ? `Apply anyway (removes ${wordCount(plan.removed.length)})`
                : 'Apply anyway'
              : `Remove ${wordCount(plan.removed.length)} and save`}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        disabled={disabled}
        onClick={() => {
          if (review.editor?.isDirty()) setConfirmReason('dirty');
          else if (plan.removed.length > 0) setConfirmReason('replace');
          else onApply();
        }}
      >
        {icon}
        {mode === 'replace' ? 'Replace with' : 'Apply'} {wordCount(plan.count)}
      </Button>
      {blocked ? <span className="text-xs text-muted-foreground">{blocked}</span> : null}
    </div>
  );
}

function WordsReview({
  output,
  words
}: {
  output: ProposeLessonWordsOutput;
  words: {
    rows: ProposalRow[];
    review: ApplyWords;
    editRow: (index: number, edit: WordEdit) => void;
    pickRows: (picked: (row: ProposalRow) => boolean) => void;
  };
}) {
  const { rows, review, editRow, pickRows } = words;
  const [chosenMode, setMode] = useState<ApplyMode>('append');
  const [reuse, setReuse] = useState(true);
  const lessonWords = review.lesson?.existing_words ?? [];
  // an empty lesson has nothing to replace
  const mode = lessonWords.length > 0 ? chosenMode : 'append';
  const plan = planApply(rows, mode, lessonWords);
  const written = rows.filter((row) => row.picked && (mode === 'replace' || !row.in_lesson));
  // for an edited word the server looks for media when it is saved
  const mayReuse = written.some((row) => row.reusable !== null || row.wordEdited);
  return (
    <>
      <PickButtons rows={rows} disabled={review.pending} onPick={pickRows} />
      <ul aria-label="Proposed words" className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <ProposalWordRow
            key={row.index}
            row={row}
            lessonText={output.lesson_text}
            scriptId={output.base_word_script_id}
            reuse={reuse}
            copies={mode === 'replace' || !row.in_lesson}
            disabled={review.pending}
            onEdit={(edit) => editRow(row.index, edit)}
          />
        ))}
      </ul>
      <div className="flex flex-col gap-2.5 border-t border-border/70 pt-2.5">
        {lessonWords.length > 0 ? (
          <ModeChoice
            mode={mode}
            lessonWords={lessonWords.length}
            disabled={review.pending}
            onChange={setMode}
          />
        ) : null}
        {plan.removed.length > 0 ? (
          <Notice>
            Removes {wordCount(plan.removed.length)} of the lesson: {plan.removed.join(', ')}
          </Notice>
        ) : null}
        {mayReuse ? (
          <Label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium">
            <Switch
              size="sm"
              checked={reuse}
              disabled={review.pending}
              onCheckedChange={setReuse}
            />
            Reuse existing image/audio
          </Label>
        ) : null}
        {review.lessonError ? (
          <p role="alert" className="text-xs text-destructive">
            Couldn’t load the lesson: {review.lessonError}
          </p>
        ) : null}
        <ApplyProblem review={review} />
        <AppliedStatus output={output} review={review} />
        <ApplyButtons
          // another set of removed words needs another confirmation
          key={`${mode}:${plan.removed.join('|')}`}
          plan={plan}
          mode={mode}
          review={review}
          onApply={() => review.apply(plan, mode, reuse)}
        />
      </div>
    </>
  );
}

/**
 * A Word Creator proposal that passed the checks: tick, fix and save its words in one go. Nothing is
 * in the lesson until then.
 */
export function WordProposalCard({ part }: { part: AcceptedWordsPart }) {
  const { output } = part;
  const [edits, setEdits] = useState<WordEdits>({});
  // what was saved is unticked (its edits stay on show), so the next save adds other words only
  const review = useApplyWords(output, () =>
    setEdits((prev) =>
      Object.fromEntries(output.words.map((_, index) => [index, { ...prev[index], picked: false }]))
    )
  );
  const rows = proposalRows(output, edits, review.lesson?.existing_words ?? null);

  const editRow = (index: number, edit: WordEdit) => {
    if (!review.conflict) review.dismissError();
    setEdits((prev) => ({ ...prev, [index]: { ...prev[index], ...edit } }));
  };
  const pickRows = (picked: (row: ProposalRow) => boolean) =>
    setEdits((prev) =>
      Object.fromEntries(
        rows.map((row) => [row.index, { ...prev[row.index], picked: picked(row) }])
      )
    );

  return (
    <section
      aria-label={`Proposed words for ${output.lesson_text}`}
      className="flex flex-col gap-2.5 rounded-xl border border-primary/30 bg-card p-3"
    >
      <header className="flex flex-col gap-1">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <BookTextIcon className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            {rows.length > 0 ? 'Proposed words for' : 'No words for'}{' '}
            <span className="text-base">{output.lesson_text}</span>
            <LessonLink output={output} linked={!review.editor} />
          </span>
        </p>
        {output.summary ? <p className="text-sm text-foreground/90">{output.summary}</p> : null}
      </header>
      {rows.length === 0 && output.no_words_reason ? (
        <Notice>{output.no_words_reason}</Notice>
      ) : null}
      {output.warnings.map((warning) => (
        <Notice key={warning}>{warning}</Notice>
      ))}
      {rows.length > 0 ? (
        <WordsReview output={output} words={{ rows, review, editRow, pickRows }} />
      ) : null}
    </section>
  );
}
