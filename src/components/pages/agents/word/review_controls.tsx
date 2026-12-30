import { useId, type ReactNode } from 'react';
import { TriangleAlertIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import type { ApplyMode, ApplyPlan, ProposalRow } from './proposal_words';

/** Controls of a word review, shared by the chat's proposal card and the word batch dialog. */

export const wordCount = (count: number) => `${count} ${count === 1 ? 'word' : 'words'}`;

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
      <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** Quick picks: the agent's best words, all of them, or none. */
export function PickButtons({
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

export function ModeChoice({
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
export function blockedReason(plan: ApplyPlan): string | null {
  if (plan.words.length === 0) return 'Tick the words to apply.';
  if (plan.hasErrors) return 'Fix the marked words first.';
  return plan.count === 0 ? 'The lesson has every picked word already.' : null;
}
