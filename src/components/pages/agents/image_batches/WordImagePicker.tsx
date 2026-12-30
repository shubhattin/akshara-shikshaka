import { memo } from 'react';
import { ImageOffIcon } from 'lucide-react';
import {
  MAX_IMAGE_BATCH_WORDS,
  WORD_IMAGE_JOB_STATUS_META,
  type WordImageJobStatus
} from '~/agents/image_batch';
import type { CategoryFilter } from '~/agents/gesture_review';
import { LipiSearchInput, type LipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import { Checkbox } from '~/components/ui/checkbox';
import { Label } from '~/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Skeleton } from '~/components/ui/skeleton';
import { Switch } from '~/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import { get_lang_from_id } from '~/state/lang_list';
import { FilterSelect } from '../gesture_hub/FilterSelect';
import { COVERAGES, type Coverage, type pickerCounts } from './image_batch_filters';
import type { PickerLanguage, PickerWord } from './image_batch_queries';
import { LessonBadge } from './ImageJobBadges';
import { SurfaceFrame, WordImage } from './ImageSurface';

const FIRST_FEW = 40;

const tagClass = 'shrink-0 rounded border px-1 text-[10px] leading-4 font-medium';

function LanguageSelect({
  languages,
  langId,
  onChange
}: {
  languages: readonly PickerLanguage[];
  langId: number;
  onChange: (langId: number) => void;
}) {
  // the language on show stays a choice, also without any word
  const options = languages.some(({ lang_id }) => lang_id === langId)
    ? languages
    : [{ lang_id: langId, word_count: 0, missing_image_count: 0 }, ...languages];
  return (
    <Select
      items={options.map(({ lang_id }) => ({
        label: get_lang_from_id(lang_id),
        value: String(lang_id)
      }))}
      value={String(langId)}
      onValueChange={(next) => {
        if (next !== null) onChange(Number(next));
      }}
    >
      <SelectTrigger aria-label="Language" size="sm" className="min-w-32 font-medium">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="min-w-64">
        {options.map(({ lang_id, word_count, missing_image_count }) => (
          <SelectItem key={lang_id} value={String(lang_id)}>
            <span className="flex w-full items-center justify-between gap-4">
              {get_lang_from_id(lang_id)}
              <span className="text-xs text-muted-foreground tabular-nums">
                {missing_image_count} missing of {word_count}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ActiveJobTag({ job }: { job: NonNullable<PickerWord['active_job']> }) {
  const status: WordImageJobStatus = job.status;
  const where = job.batch_id === null ? '' : ` in “${job.batch_title || `Batch #${job.batch_id}`}”`;
  return (
    <span
      title={`${WORD_IMAGE_JOB_STATUS_META[status].hint}${where}`}
      className={cn(tagClass, 'border-blue-500/40 text-blue-700 dark:text-blue-400')}
    >
      {WORD_IMAGE_JOB_STATUS_META[status].label}
    </span>
  );
}

const WordRow = memo(function WordRow({
  word,
  checked,
  onToggle
}: {
  word: PickerWord;
  checked: boolean;
  onToggle: (wordId: number) => void;
}) {
  const hasMeaning = word.text_en.trim() !== '';
  return (
    <li className="[contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]">
      <label
        className={cn(
          'flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors',
          checked ? 'bg-primary/10' : 'hover:bg-muted/70'
        )}
      >
        <Checkbox checked={checked} onCheckedChange={() => onToggle(word.word_id)} />
        {word.image_s3_key ? (
          <SurfaceFrame
            surface="checker"
            small
            className="size-10 shrink-0 rounded-md border border-border/60"
          >
            <WordImage s3Key={word.image_s3_key} alt="" />
          </SurfaceFrame>
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-md border border-dashed border-border text-muted-foreground/50">
            <ImageOffIcon className="size-4" aria-hidden />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm leading-snug font-medium">{word.word}</span>
          <span
            className={cn(
              'truncate text-xs',
              hasMeaning ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-300'
            )}
          >
            {hasMeaning ? word.text_en : 'No English meaning: nothing to draw'}
          </span>
        </span>
        {word.stale_image ? (
          <span
            title={`The image was made for “${word.image_description ?? ''}”`}
            className={cn(tagClass, 'border-amber-500/40 text-amber-700 dark:text-amber-300')}
          >
            Stale
          </span>
        ) : null}
        {word.is_plaque ? (
          <span
            title="A letter’s own name: its image is drawn, not generated"
            className={cn(tagClass, 'border-border text-muted-foreground')}
          >
            Plaque
          </span>
        ) : null}
        {word.active_job ? <ActiveJobTag job={word.active_job} /> : null}
        <LessonBadge text={word.lesson_text} />
      </label>
    </li>
  );
});

/** The words of a new image batch: one language, narrowed by image, category and search. */
export function WordImagePicker({
  languages,
  langId,
  onLangChange,
  words,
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
  languages: readonly PickerLanguage[];
  langId: number;
  onLangChange: (langId: number) => void;
  /** Those the filters leave */
  words: readonly PickerWord[];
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
  onSelect: (wordIds: number[]) => void;
  onToggle: (wordId: number) => void;
}) {
  const ids = words.map((word) => word.word_id);
  const notShown = selected.size - ids.filter((id) => selected.has(id)).length;
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 p-3 md:min-h-0">
      <div className="flex flex-wrap items-center gap-2">
        <LanguageSelect languages={languages} langId={langId} onChange={onLangChange} />
        <FilterSelect
          label="Category"
          value={String(category)}
          options={counts.categories.map(({ value, label, count }) => ({
            value: String(value),
            label: value === 'all' ? 'All categories' : label,
            count
          }))}
          onChange={(value) =>
            onCategoryChange(value === 'all' || value === 'none' ? value : Number(value))
          }
          className="min-w-40 flex-1"
        />
      </div>
      <Tabs
        value={coverage}
        onValueChange={(value) =>
          onCoverageChange(COVERAGES.find((option) => option.value === value)?.value ?? 'missing')
        }
      >
        <TabsList aria-label="Which words" className="w-full">
          {COVERAGES.map(({ value, label, hint }) => (
            <TabsTrigger key={value} value={value} title={hint}>
              {label}
              <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                {counts.coverage[value]}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <LipiSearchInput
        value={search}
        onChange={onSearchChange}
        typing={typing}
        placeholder="Find a word, meaning or lesson (गज, elephant, ka …)"
      />
      <Label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-normal text-muted-foreground">
        <Switch size="sm" checked={hideActive} onCheckedChange={onHideActiveChange} />
        Hide words in active job
        {hideActive && counts.hiddenActive > 0 ? (
          <span className="tabular-nums">({counts.hiddenActive} hidden)</span>
        ) : null}
      </Label>

      <div className="min-h-56 flex-1 overflow-y-auto overscroll-contain rounded-lg border border-border/60 bg-muted/20 p-1 max-md:max-h-80">
        {loading ? (
          <div className="flex flex-col gap-1 p-1">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-xs">
            <p className="text-destructive">Couldn’t load the words: {error}</p>
            <Button size="xs" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : words.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">
            {coverage === 'missing' && search.trim() === ''
              ? 'Every word here has an image, or one on its way.'
              : 'No words match these filters.'}
          </p>
        ) : (
          <ul aria-label="Words" className="flex flex-col gap-0.5">
            {words.map((word) => (
              <WordRow
                key={word.word_id}
                word={word}
                checked={selected.has(word.word_id)}
                onToggle={onToggle}
              />
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="mr-auto tabular-nums" aria-live="polite">
          <strong className="font-semibold text-foreground">{selected.size}</strong> selected
          {notShown > 0 ? ` · ${notShown} not shown` : ''}
          {selected.size > MAX_IMAGE_BATCH_WORDS ? (
            <span className="text-destructive"> · at most {MAX_IMAGE_BATCH_WORDS}</span>
          ) : null}
        </span>
        {selected.size > 0 ? (
          <Button size="xs" variant="ghost" onClick={() => onSelect([])}>
            Clear
          </Button>
        ) : null}
        {ids.length > FIRST_FEW ? (
          <Button
            size="xs"
            variant="outline"
            title="Select only the first words, to judge the images before making the rest"
            onClick={() => onSelect(ids.slice(0, FIRST_FEW))}
          >
            Select first {FIRST_FEW}
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          disabled={ids.length === 0}
          onClick={() => onSelect([...new Set([...selected, ...ids])])}
        >
          Select all visible ({ids.length})
        </Button>
      </div>
    </div>
  );
}
