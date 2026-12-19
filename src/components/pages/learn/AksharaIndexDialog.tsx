'use client';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, LayoutGrid } from 'lucide-react';
import { transliterate } from 'lipilekhika';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '~/components/ui/dialog';
import { cn } from '~/lib/utils';
import type { LessonLayout, LessonRow, LessonSection, Tone } from '~/state/curriculum';
import type { script_and_lang_list_type } from '~/state/lang_list';

type Lesson = { id: number; text: string };

/** Colours of a section (as in the Lipi Lekhika typing chart), in light and dark. */
const TONES = {
  sky: {
    cell: 'border-sky-200 bg-sky-50 text-sky-800 hover:border-sky-400 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-200 dark:hover:border-sky-400/60',
    accent: 'bg-sky-500',
    text: 'text-sky-700 dark:text-sky-300',
    panel: 'border-sky-200/70 bg-sky-50/60 dark:border-sky-400/20 dark:bg-sky-400/5'
  },
  rose: {
    cell: 'border-rose-200 bg-rose-50 text-rose-800 hover:border-rose-400 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-200 dark:hover:border-rose-400/60',
    accent: 'bg-rose-500',
    text: 'text-rose-700 dark:text-rose-300',
    panel: 'border-rose-200/70 bg-rose-50/60 dark:border-rose-400/20 dark:bg-rose-400/5'
  },
  emerald: {
    cell: 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:border-emerald-400 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-200 dark:hover:border-emerald-400/60',
    accent: 'bg-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-300',
    panel: 'border-emerald-200/70 bg-emerald-50/60 dark:border-emerald-400/20 dark:bg-emerald-400/5'
  },
  amber: {
    cell: 'border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-400 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-200 dark:hover:border-amber-400/60',
    accent: 'bg-amber-500',
    text: 'text-amber-700 dark:text-amber-300',
    panel: 'border-amber-200/70 bg-amber-50/60 dark:border-amber-400/20 dark:bg-amber-400/5'
  },
  violet: {
    cell: 'border-violet-200 bg-violet-50 text-violet-800 hover:border-violet-400 dark:border-violet-400/25 dark:bg-violet-400/10 dark:text-violet-200 dark:hover:border-violet-400/60',
    accent: 'bg-violet-500',
    text: 'text-violet-700 dark:text-violet-300',
    panel: 'border-violet-200/70 bg-violet-50/60 dark:border-violet-400/20 dark:bg-violet-400/5'
  }
} satisfies Record<Tone, { cell: string; accent: string; text: string; panel: string }>;

const SELECTED_CELL =
  'border-transparent bg-linear-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-indigo-600/25 hover:border-transparent dark:text-white';

/** Wide screens: at most `columns` cells (3rem, 0.375rem apart) on a line. */
const lineWidth = (columns?: number): CSSProperties | undefined => {
  if (!columns) return undefined;
  const style = { '--line-max': `${columns * 3 + (columns - 1) * 0.375}rem` };
  // SAFETY: a CSS custom property, which CSSProperties has no key for; the value is a length.
  return style as CSSProperties;
};

const Label = ({ tone, title, hint }: { tone: Tone; title: string; hint?: string }) => (
  <div className="flex items-baseline gap-1.5">
    <span className={cn('h-3 w-[3px] shrink-0 self-center rounded-full', TONES[tone].accent)} />
    <span className="text-[13px] font-semibold text-foreground">{title}</span>
    {hint ? <span className="truncate text-[11px] text-muted-foreground">{hint}</span> : null}
  </div>
);

type ChartLine = {
  key: string;
  title?: string;
  hint?: string;
  columns?: number;
  items: ReactNode[];
};
type ChartSection = { key: string; title?: string; hint?: string; tone: Tone; lines: ChartLine[] };

/**
 * Sections of labelled lines. On wide screens a first section of several labelled lines (the
 * vargas) sits on the left with its labels beside the lines, the other sections on the right.
 */
const Chart = ({ sections, dense }: { sections: ChartSection[]; dense?: boolean }) => {
  const [first, ...rest] = sections;
  const twoColumns =
    !!first && rest.length > 0 && first.lines.length >= 3 && first.lines.every((l) => l.title);
  const gap = dense ? 'gap-1' : 'gap-1.5';
  const renderSection = (section: ChartSection, besideLabels: boolean) => (
    <section key={section.key} className="flex flex-col gap-2">
      {section.title ? (
        <Label tone={section.tone} title={section.title} hint={section.hint} />
      ) : null}
      <div className={cn('flex flex-col', dense ? 'gap-1.5' : 'gap-2 sm:gap-1.5')}>
        {section.lines.map((line) => (
          <div
            key={line.key}
            className={cn(
              'flex flex-col gap-1',
              besideLabels && 'sm:flex-row sm:items-center sm:gap-3'
            )}
          >
            {line.title ? (
              <div className={cn(besideLabels && 'sm:w-24 sm:shrink-0')}>
                <Label tone={section.tone} title={line.title} hint={line.hint} />
              </div>
            ) : null}
            <div
              style={lineWidth(line.columns)}
              className={cn('flex flex-wrap', gap, line.columns && 'sm:max-w-(--line-max)')}
            >
              {line.items}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
  if (!first) return null;
  if (!twoColumns) {
    return (
      <div className="flex flex-col gap-5">{sections.map((s) => renderSection(s, false))}</div>
    );
  }
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:gap-6">
      {renderSection(first, true)}
      <div className="flex flex-col gap-5 sm:border-l sm:border-border/60 sm:pl-6">
        {rest.map((s) => renderSection(s, false))}
      </div>
    </div>
  );
};

const Cell = ({
  lesson,
  tone,
  position,
  selected,
  scriptFontClass,
  onSelect
}: {
  lesson: Lesson;
  tone: Tone;
  position: number | undefined;
  selected: boolean;
  scriptFontClass: string;
  onSelect: (lesson_id: number) => void;
}) => (
  <button
    type="button"
    autoFocus={selected}
    aria-current={selected ? 'true' : undefined}
    onClick={() => onSelect(lesson.id)}
    className={cn(
      'relative flex size-11 shrink-0 items-center justify-center rounded-lg border text-xl font-semibold transition-all outline-none sm:size-12',
      'hover:-translate-y-0.5 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-indigo-500',
      scriptFontClass,
      selected ? SELECTED_CELL : TONES[tone].cell
    )}
  >
    <span
      className={cn(
        'absolute top-0.5 left-1 font-sans text-[9px] leading-none font-medium tabular-nums',
        selected ? 'text-white/80' : 'opacity-55'
      )}
    >
      {position}
    </span>
    {lesson.text}
  </button>
);

type IndexProps<T extends Lesson> = {
  layout: LessonLayout<T>;
  position: Map<number, number>;
  selectedLessonId: number | null;
  scriptFontClass: string;
  onSelect: (lesson_id: number) => void;
};

/** Every lesson at once, a line per row (e.g. varga), in labelled sections. */
const GridIndex = <T extends Lesson>({ layout, position, ...props }: IndexProps<T>) => (
  <div className="-mx-1 min-h-0 overflow-y-auto px-1 py-1">
    <Chart
      sections={layout.sections.map((section) => ({
        ...section,
        lines: section.rows.map((row) => ({
          ...row,
          items: row.lessons.map((lesson) => (
            <Cell
              key={lesson.id}
              lesson={lesson}
              tone={section.tone}
              position={position.get(lesson.id)}
              selected={lesson.id === props.selectedLessonId}
              scriptFontClass={props.scriptFontClass}
              onSelect={props.onSelect}
            />
          ))
        }))
      }))}
    />
  </div>
);

/** The consonant of each series, in the script being learnt. */
const useSeriesLabels = (
  bases: string[],
  from: script_and_lang_list_type,
  to: script_and_lang_list_type
) => {
  const [labels, setLabels] = useState<Map<string, string>>(new Map());
  const joined = bases.join(' ');
  useEffect(() => {
    let cancelled = false;
    const texts = joined.split(' ').filter(Boolean);
    void transliterate(texts, from, to).then((out) => {
      if (!cancelled) setLabels(new Map(texts.map((text, i) => [text, out[i] ?? text])));
    });
    return () => {
      cancelled = true;
    };
  }, [joined, from, to]);
  return labels;
};

/**
 * One series (e.g. का कि … कः) at a time, with ‹ › to step through them, and a chart of the
 * consonants to jump straight to any series.
 */
const SeriesIndex = <T extends Lesson>({
  layout,
  position,
  selectedLessonId,
  scriptFontClass,
  onSelect,
  langName,
  scriptName
}: IndexProps<T> & {
  langName: script_and_lang_list_type;
  scriptName: script_and_lang_list_type;
}) => {
  const series = layout.sections.flatMap((section) =>
    section.rows.map((row) => ({ row, section }))
  );
  const currentKey = series.find(({ row }) => row.lessons.some((l) => l.id === selectedLessonId))
    ?.row.key;
  const [activeKey, setActiveKey] = useState(currentKey ?? series[0]?.row.key);
  const activeIndex = Math.max(
    0,
    series.findIndex(({ row }) => row.key === activeKey)
  );
  const active = series[activeIndex];
  const labels = useSeriesLabels(
    series.flatMap(({ row }) => (row.base ? [row.base] : [])),
    langName,
    scriptName
  );
  const labelOf = (row: LessonRow<T>) =>
    (row.base && labels.get(row.base)) ?? row.lessons[0]?.text ?? '';
  if (!active) return null;
  const tone = TONES[active.section.tone];

  const step = (by: number) => {
    const next = series[activeIndex + by];
    if (next) setActiveKey(next.row.key);
  };

  // the consonant chart: a chip per series, on the lines of its section (e.g. one varga a line)
  const chart: ChartSection[] = layout.sections.map((section: LessonSection<T>) => {
    const lines = new Map<number, LessonRow<T>[]>();
    for (const row of section.rows) {
      const line = row.line ?? 0;
      lines.set(line, [...(lines.get(line) ?? []), row]);
    }
    return {
      key: section.key,
      title: section.title,
      hint: section.hint,
      tone: section.tone,
      lines: [...lines.values()].map((rows) => ({
        key: rows[0]!.key,
        title: section.title ? undefined : rows[0]!.title,
        hint: section.title ? undefined : rows[0]!.hint,
        items: rows.map((row) => {
          const isActive = row.key === active.row.key;
          return (
            <button
              key={row.key}
              type="button"
              aria-pressed={isActive}
              aria-label={`Series of ${labelOf(row)}`}
              onClick={() => setActiveKey(row.key)}
              className={cn(
                'relative flex size-10 shrink-0 items-center justify-center rounded-lg border text-lg font-semibold transition-all outline-none',
                'hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-indigo-500',
                scriptFontClass,
                isActive ? SELECTED_CELL : TONES[section.tone].cell
              )}
            >
              {labelOf(row)}
              {row.key === currentKey ? (
                <span
                  className={cn(
                    'absolute top-1 right-1 size-1.5 rounded-full',
                    isActive ? 'bg-white' : 'bg-indigo-500'
                  )}
                  aria-label="current lesson"
                />
              ) : null}
            </button>
          );
        })
      }))
    };
  });

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className={cn('rounded-xl border p-2.5 sm:p-3', tone.panel)}>
        <div className="mb-2.5 flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={activeIndex === 0}
            onClick={() => step(-1)}
            aria-label="Previous series"
          >
            <ChevronLeft />
          </Button>
          <div className="flex min-w-0 flex-1 items-center justify-center gap-2.5">
            <span className={cn('text-2xl leading-none font-bold', tone.text, scriptFontClass)}>
              {labelOf(active.row)}
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-[13px] font-semibold text-foreground">
                {active.section.title ?? active.row.title ?? 'Series'}
                {(active.section.title ? active.section.hint : active.row.hint) ? (
                  <span className="ml-1.5 font-normal text-muted-foreground">
                    {active.section.title ? active.section.hint : active.row.hint}
                  </span>
                ) : null}
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {activeIndex + 1} of {series.length} · {active.row.lessons.length} letters
              </span>
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={activeIndex === series.length - 1}
            onClick={() => step(1)}
            aria-label="Next series"
          >
            <ChevronRight />
          </Button>
        </div>
        <div
          style={lineWidth(active.row.columns)}
          className={cn(
            'mx-auto flex flex-wrap justify-center gap-1.5',
            active.row.columns && 'sm:max-w-(--line-max)'
          )}
        >
          {active.row.lessons.map((lesson) => (
            <Cell
              key={lesson.id}
              lesson={lesson}
              tone={active.section.tone}
              position={position.get(lesson.id)}
              selected={lesson.id === selectedLessonId}
              scriptFontClass={scriptFontClass}
              onSelect={onSelect}
            />
          ))}
        </div>
      </div>
      <div className="-mx-1 min-h-0 overflow-y-auto px-1 pb-1">
        <p className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          Pick a consonant
        </p>
        <Chart sections={chart} dense />
      </div>
    </div>
  );
};

/** Every akshara of the chapter, laid out as in the curriculum, to jump straight to one. */
export const AksharaIndexDialog = <T extends Lesson>({
  open,
  onOpenChange,
  lessons,
  layout,
  chapterName,
  selectedLessonId,
  scriptFontClass,
  langName,
  scriptName,
  onSelect
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lessons: T[] | null;
  layout: LessonLayout<T> | null;
  chapterName: string | null;
  selectedLessonId: number | null;
  scriptFontClass: string;
  langName: script_and_lang_list_type;
  scriptName: script_and_lang_list_type;
  onSelect: (lesson_id: number) => void;
}) => {
  const currentIndex = lessons?.findIndex((l) => l.id === selectedLessonId) ?? -1;
  const position = new Map(lessons?.map((lesson, index) => [lesson.id, index + 1]));
  const props = { position, selectedLessonId, scriptFontClass, onSelect };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            className="h-10 gap-2 rounded-full border-border/70 bg-background/90 px-3.5 font-semibold shadow-2xs hover:border-indigo-400/60"
            disabled={!lessons || lessons.length === 0}
            aria-label="Show all aksharas"
          />
        }
      >
        <LayoutGrid className="size-4 text-muted-foreground" />
        {lessons && currentIndex >= 0 ? (
          <span className="text-sm text-foreground tabular-nums">
            {currentIndex + 1}
            <span className="text-muted-foreground">/{lessons.length}</span>
          </span>
        ) : null}
      </DialogTrigger>
      <DialogContent className="flex max-h-[88vh] flex-col gap-4 p-4 sm:right-0 sm:left-0 sm:mx-auto sm:w-fit sm:max-w-[min(48rem,calc(100%-2rem))] sm:min-w-md sm:translate-x-0 sm:p-5">
        <DialogHeader className="gap-0.5 pr-8">
          <DialogTitle className="text-base">{chapterName ?? 'All aksharas'}</DialogTitle>
          <DialogDescription className="text-xs">
            {lessons?.length ?? 0} aksharas · pick one to jump straight to it
          </DialogDescription>
        </DialogHeader>
        {/* w-fit: centred by left/right 0 + auto margins, so it can use the full width */}
        {layout?.layout === 'series' ? (
          <SeriesIndex
            key={selectedLessonId}
            layout={layout}
            langName={langName}
            scriptName={scriptName}
            {...props}
          />
        ) : layout ? (
          <GridIndex layout={layout} {...props} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
