import { memo } from 'react';
import { LayersIcon } from 'lucide-react';
import { MAX_WORD_BATCH_LESSONS } from '~/agents/word_batch';
import type { CategoryFilter } from '~/agents/gesture_review';
import { LipiSearchInput, type LipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import { Skeleton } from '~/components/ui/skeleton';
import { Switch } from '~/components/ui/switch';
import { cn } from '~/lib/utils';
import {
  COVERAGES,
  coverageOf,
  groupByCategory,
  type Coverage,
  type PickerLesson,
  type pickerCounts
} from './word_batch_filters';

export type BatchPickerLesson = PickerLesson & {
  active_batch_item: { batch_id: number; batch_title: string; status: string } | null;
};

const PILOT_SIZE = 40;

function FilterPill({
  active,
  label,
  count,
  title,
  onClick
}: {
  active: boolean;
  label: string;
  count: number;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        'cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        active
          ? 'border-primary/60 bg-primary/10 font-medium text-foreground'
          : 'border-border/70 text-muted-foreground hover:bg-muted/60'
      )}
    >
      {label}
      <span className="ml-1 tabular-nums opacity-70">{count}</span>
    </button>
  );
}

/** Why the lesson may not need another batch, for the tile's tooltip. */
function tileTitle({ text, word_count, active_batch_item: active }: BatchPickerLesson) {
  const words = `${word_count} ${word_count === 1 ? 'word' : 'words'}`;
  if (!active) return `${text} · ${words}`;
  const state = active.status === 'proposed' ? 'waiting for review' : active.status;
  return `${text} · ${words} · ${state} in “${active.batch_title || `Batch #${active.batch_id}`}”`;
}

const LessonTile = memo(function LessonTile({
  lesson,
  checked,
  onToggle
}: {
  lesson: BatchPickerLesson;
  checked: boolean;
  onToggle: (id: number) => void;
}) {
  const active = lesson.active_batch_item;
  return (
    <button
      type="button"
      aria-pressed={checked}
      aria-label={tileTitle(lesson)}
      title={tileTitle(lesson)}
      onClick={() => onToggle(lesson.id)}
      className={cn(
        'flex min-h-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border px-1 py-1.5 transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        checked
          ? 'border-primary bg-primary/12 ring-1 ring-primary/50'
          : 'border-border/60 bg-card hover:bg-muted/60'
      )}
    >
      <span className="text-lg leading-tight font-medium text-foreground">{lesson.text}</span>
      {active ? (
        <span className="inline-flex items-center gap-0.5 text-[10px] leading-none text-amber-700 tabular-nums dark:text-amber-300">
          <LayersIcon className="size-2.5" aria-hidden />#{active.batch_id}
        </span>
      ) : (
        <span
          className={cn(
            'inline-flex items-center gap-1 text-[10px] leading-none tabular-nums',
            coverageOf(lesson.word_count) === 'populated'
              ? 'text-emerald-700 dark:text-emerald-400'
              : 'text-muted-foreground'
          )}
        >
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full',
              {
                empty: 'bg-muted-foreground/40',
                few: 'bg-amber-500',
                populated: 'bg-emerald-500'
              }[coverageOf(lesson.word_count)]
            )}
          />
          {lesson.word_count}
        </span>
      )}
    </button>
  );
});

function LessonGrid({
  lessons,
  selected,
  onToggle
}: {
  lessons: readonly BatchPickerLesson[];
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
}) {
  const groups = groupByCategory(lessons);
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <section key={group.key} className="flex flex-col gap-1.5">
          {groups.length > 1 ? (
            <h3 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              {group.title}
            </h3>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))] gap-1.5">
            {group.lessons.map((lesson) => (
              <LessonTile
                key={lesson.id}
                lesson={lesson}
                checked={selected.has(lesson.id)}
                onToggle={onToggle}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** The lessons of a new word batch: narrowed by how many words they have, category and search. */
export function LessonBatchPicker({
  lessons,
  loading,
  error,
  onRetry,
  counts,
  coverage,
  onCoverageChange,
  category,
  onCategoryChange,
  hideActive,
  onHideActiveChange,
  search,
  onSearchChange,
  typing,
  selected,
  onSelect,
  onToggle
}: {
  /** Those the filters leave */
  lessons: readonly BatchPickerLesson[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  counts: ReturnType<typeof pickerCounts>;
  coverage: Coverage;
  onCoverageChange: (coverage: Coverage) => void;
  category: CategoryFilter;
  onCategoryChange: (category: CategoryFilter) => void;
  hideActive: boolean;
  onHideActiveChange: (hide: boolean) => void;
  search: string;
  onSearchChange: (search: string) => void;
  typing: LipiTyping;
  selected: ReadonlySet<number>;
  onSelect: (ids: number[]) => void;
  onToggle: (id: number) => void;
}) {
  const ids = lessons.map((lesson) => lesson.id);
  const notShown = selected.size - ids.filter((id) => selected.has(id)).length;
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 p-3 md:min-h-0">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Words so far">
        {COVERAGES.map(({ value, label, hint }) => (
          <FilterPill
            key={value}
            active={coverage === value}
            label={label}
            title={hint}
            count={counts.coverage[value]}
            onClick={() => onCoverageChange(value)}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Category">
        {counts.categories.map(({ value, label, count }) => (
          <FilterPill
            key={value}
            active={category === value}
            label={label}
            count={count}
            onClick={() => onCategoryChange(value)}
          />
        ))}
      </div>
      <LipiSearchInput
        value={search}
        onChange={onSearchChange}
        typing={typing}
        placeholder="Find lessons (ka kha, गि, #12 …)"
      />
      <Label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-normal text-muted-foreground">
        <Switch size="sm" checked={hideActive} onCheckedChange={onHideActiveChange} />
        Hide lessons in active batches
        {hideActive && counts.hiddenActive > 0 ? (
          <span className="tabular-nums">({counts.hiddenActive} hidden)</span>
        ) : null}
      </Label>

      <div className="min-h-56 flex-1 overflow-y-auto rounded-lg border border-border/60 bg-muted/20 p-2 max-md:max-h-80">
        {loading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(3.5rem,1fr))] gap-1.5">
            {Array.from({ length: 24 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-xs">
            <p className="text-destructive">Couldn’t load the lessons: {error}</p>
            <Button size="xs" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : lessons.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">
            No lessons match these filters.
          </p>
        ) : (
          <LessonGrid lessons={lessons} selected={selected} onToggle={onToggle} />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="mr-auto tabular-nums" aria-live="polite">
          <strong className="font-semibold text-foreground">{selected.size}</strong> selected
          {notShown > 0 ? ` · ${notShown} not shown` : ''}
          {selected.size > MAX_WORD_BATCH_LESSONS ? (
            <span className="text-destructive"> · at most {MAX_WORD_BATCH_LESSONS}</span>
          ) : null}
        </span>
        {selected.size > 0 ? (
          <Button size="xs" variant="ghost" onClick={() => onSelect([])}>
            Clear
          </Button>
        ) : null}
        {ids.length > PILOT_SIZE ? (
          <Button
            size="xs"
            variant="outline"
            title="Select only the first lessons, to judge the words before running the rest"
            onClick={() => onSelect(ids.slice(0, PILOT_SIZE))}
          >
            First {PILOT_SIZE} (pilot)
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={ids.length === 0}
          onClick={() => onSelect([...new Set([...selected, ...ids])])}
        >
          Select filtered ({ids.length})
        </Button>
      </div>
    </div>
  );
}
