'use client';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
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

const Label = ({
  tone,
  title,
  subtitle,
  hint
}: {
  tone: Tone;
  title: string;
  subtitle?: string;
  hint?: string;
}) =>
  subtitle ? (
    <div className="flex items-stretch gap-2">
      <span className={cn('my-0.5 w-[3px] shrink-0 rounded-full', TONES[tone].accent)} />
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="text-[13px] font-semibold text-foreground">{title}</span>
        <span className="flex items-baseline gap-1 text-[11px] whitespace-nowrap">
          <span className={cn('font-medium', TONES[tone].text)}>{subtitle}</span>
          {hint ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground/45">
                ·
              </span>
              <span className="text-muted-foreground/75">{hint}</span>
            </>
          ) : null}
        </span>
      </div>
    </div>
  ) : (
    <div className="flex items-baseline gap-1.5">
      <span className={cn('h-3 w-[3px] shrink-0 self-center rounded-full', TONES[tone].accent)} />
      <span className="text-[13px] font-semibold text-foreground">{title}</span>
      {hint ? <span className="truncate text-[11px] text-muted-foreground">{hint}</span> : null}
    </div>
  );

type ChartLine = {
  key: string;
  title?: string;
  subtitle?: string;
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
              besideLabels && 'md:flex-row md:items-center md:gap-3'
            )}
          >
            {line.title ? (
              <div className={cn(besideLabels && 'md:w-34 md:shrink-0')}>
                <Label
                  tone={section.tone}
                  title={line.title}
                  subtitle={line.subtitle}
                  hint={line.hint}
                />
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
    <div className="flex flex-col gap-5 md:flex-row md:gap-6">
      {renderSection(first, true)}
      <div className="flex flex-col gap-5 md:border-l md:border-border/60 md:pl-6">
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
  <div className="py-1">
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
  const activeTitle = active.section.title ?? active.row.title ?? 'Series';
  const activeSubtitle = active.section.title ? undefined : active.row.subtitle;
  const activeHint = active.section.title ? active.section.hint : active.row.hint;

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
        subtitle: section.title ? undefined : rows[0]!.subtitle,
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
    <div className="flex flex-col gap-4">
      {/* stays in view while the consonant chart below scrolls */}
      <div className="sticky top-0 z-10 bg-popover pt-1">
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
                <span className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] font-semibold text-foreground">
                  <span>{activeTitle}</span>
                  {activeSubtitle ? (
                    <span className={cn('text-[11px] font-medium', tone.text)}>
                      {activeSubtitle}
                    </span>
                  ) : null}
                  {activeHint ? (
                    <span className="text-[11px] font-normal text-muted-foreground/75">
                      {activeSubtitle ? `· ${activeHint}` : activeHint}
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
      </div>
      <div className="pb-1">
        <p className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          Pick a consonant
        </p>
        <Chart sections={chart} dense />
      </div>
    </div>
  );
};

/** The height of an element (via a callback ref), kept up to date as its content changes. */
const useHeight = () => {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | 'auto'>('auto');
  useEffect(() => {
    if (!node) return;
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, height] as const;
};

/** `value`, or while it is null the last non-null value it had (state adjusted during render). */
const useLastNonNull = <V,>(value: V | null) => {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
};

type Chapter = { id: number; name: string };

/** ‹ › and a pill per chapter, to change the chapter without leaving the index. */
const ChapterNav = ({
  chapters,
  chapterId,
  onChange
}: {
  chapters: Chapter[];
  chapterId: number | null;
  onChange: (chapter_id: number) => void;
}) => {
  const index = chapters.findIndex((c) => c.id === chapterId);
  const prev = index > 0 ? chapters[index - 1] : undefined;
  const next = index >= 0 ? chapters[index + 1] : undefined;
  const listRef = useRef<HTMLDivElement>(null);
  // keep the current pill in view when the pills scroll (phones)
  useEffect(() => {
    const list = listRef.current;
    const pill = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !pill) return;
    const left = pill.offsetLeft - (list.clientWidth - pill.clientWidth) / 2;
    list.scrollTo({ left, behavior: 'smooth' });
  }, [chapterId]);
  return (
    <div className="flex items-center gap-1.5">
      <Button
        variant="outline"
        size="icon-sm"
        className="shrink-0 rounded-full"
        disabled={!prev}
        onClick={() => prev && onChange(prev.id)}
        aria-label={prev ? `Previous chapter: ${prev.name}` : 'Previous chapter'}
      >
        <ChevronLeft />
      </Button>
      <div
        ref={listRef}
        className="flex min-w-0 flex-1 [scrollbar-width:none] gap-1 overflow-x-auto rounded-full bg-muted/70 p-1"
      >
        {chapters.map((chapter, i) => {
          const current = chapter.id === chapterId;
          return (
            <button
              key={chapter.id}
              type="button"
              aria-current={current ? 'true' : undefined}
              onClick={() => onChange(chapter.id)}
              className={cn(
                'relative flex shrink-0 grow items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
                current ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {current ? (
                <motion.span
                  layoutId="akshara-index-chapter"
                  transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }}
                  className="absolute inset-0 rounded-full bg-background shadow-sm ring-1 ring-border/60"
                />
              ) : null}
              <span className="relative text-[10px] text-indigo-600 tabular-nums dark:text-indigo-300">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className="relative">{chapter.name}</span>
            </button>
          );
        })}
      </div>
      <Button
        variant="outline"
        size="icon-sm"
        className="shrink-0 rounded-full"
        disabled={!next}
        onClick={() => next && onChange(next.id)}
        aria-label={next ? `Next chapter: ${next.name}` : 'Next chapter'}
      >
        <ChevronRight />
      </Button>
    </div>
  );
};

/**
 * The scrolling body of the index. Its height follows its content with an animation, and new
 * content (another chapter) eases in; `stale` content can't be clicked, and is dimmed if it
 * stays stale for a moment.
 */
const AnimatedBody = ({
  contentKey,
  stale,
  children
}: {
  contentKey: string | number;
  stale: boolean;
  children: ReactNode;
}) => {
  const [measureRef, height] = useHeight();
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      className="-mx-1 min-h-0 overflow-y-auto px-1"
      initial={false}
      animate={{ height }}
      transition={reduceMotion ? { duration: 0 } : { type: 'spring', bounce: 0, duration: 0.32 }}
    >
      <div ref={measureRef}>
        <motion.div
          key={contentKey}
          initial={reduceMotion ? false : { opacity: 0.6, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          aria-busy={stale}
          className={cn(
            'mx-auto w-fit max-w-full transition-opacity duration-150',
            // dim only a slow load: a cached chapter swaps in well before the delay is up
            stale && 'pointer-events-none opacity-40 delay-300'
          )}
        >
          {children}
        </motion.div>
      </div>
    </motion.div>
  );
};

const IndexTriggerButton = ({
  lessons,
  selectedLessonId
}: {
  lessons: Lesson[] | null;
  selectedLessonId: number | null;
}) => {
  const totalLessons = lessons?.length ?? 0;
  const currentIndex = lessons?.findIndex((l) => l.id === selectedLessonId) ?? -1;
  const currentPosition = currentIndex >= 0 ? currentIndex + 1 : null;
  const hasCounter = currentPosition !== null && totalLessons > 0;

  return (
    <DialogTrigger
      render={
        <Button
          variant="outline"
          className="h-10 gap-0 overflow-hidden rounded-xl border-indigo-200/85 bg-white p-0 font-semibold shadow-2xs hover:border-indigo-400/75 hover:bg-indigo-50/40 dark:border-border/75 dark:bg-background/95 dark:hover:border-indigo-400/60 dark:hover:bg-accent/50"
          disabled={totalLessons === 0}
          aria-label={
            hasCounter ? `Lessons chart (${currentPosition} of ${totalLessons})` : 'Lessons chart'
          }
        />
      }
    >
      <span className="flex h-full items-center gap-2 px-2.5 sm:px-3">
        <LayoutGrid className="size-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <span className="truncate text-xs text-foreground sm:text-sm">Lessons chart</span>
      </span>
      {hasCounter ? (
        <span className="flex h-full items-center border-l border-indigo-200/75 bg-indigo-50/80 px-2.5 text-xs font-semibold text-indigo-900 tabular-nums sm:px-3 dark:border-border/60 dark:bg-muted/40 dark:text-foreground">
          {currentPosition}
          <span className="text-indigo-500/80 dark:text-muted-foreground">/{totalLessons}</span>
        </span>
      ) : null}
    </DialogTrigger>
  );
};

/**
 * Every akshara of the chapter, laid out as in the curriculum, to jump straight to one; the
 * chapter can be changed from here too.
 *
 * The dialog keeps one width (from `sm`) and a fixed top, so changing chapters only changes its
 * height, which is animated downwards. While the next chapter loads, the last one stays (dimmed
 * if the load is slow) so the dialog never collapses; the new one then eases in.
 */
export const AksharaIndexDialog = <T extends Lesson>({
  open,
  onOpenChange,
  lessons,
  layout,
  chapters,
  chapterId,
  onChapterChange,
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
  chapters: Chapter[];
  chapterId: number | null;
  onChapterChange: (chapter_id: number) => void;
  selectedLessonId: number | null;
  scriptFontClass: string;
  langName: script_and_lang_list_type;
  scriptName: script_and_lang_list_type;
  onSelect: (lesson_id: number) => void;
}) => {
  // the last chapter laid out, kept while the next one loads
  const shown = useLastNonNull(layout);
  // a chapter change clears the selection until the new chapter loads: keep the series view
  // (keyed by the selection) as it is meanwhile, instead of resetting it for a frame
  const seriesKey = useLastNonNull(selectedLessonId);
  const stale = !layout;
  const shownLessons = shown?.sections.flatMap((s) => s.rows.flatMap((r) => r.lessons)) ?? [];
  const position = new Map(shownLessons.map((lesson, index) => [lesson.id, index + 1]));
  const props = { position, selectedLessonId, scriptFontClass, onSelect };
  const chapterName = chapters.find((c) => c.id === chapterId)?.name ?? 'All aksharas';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <IndexTriggerButton lessons={lessons} selectedLessonId={selectedLessonId} />
      {/* pinned near the top (not centred), so a height change never moves the header and pills */}
      <DialogContent className="top-[6vh] flex max-h-[88vh] translate-y-0 flex-col gap-3 p-4 sm:top-[10vh] sm:max-h-[80vh] sm:max-w-[min(45rem,calc(100%-2rem))] sm:p-5">
        <DialogHeader className="gap-0.5 pr-8">
          <DialogTitle className="text-base">{chapterName}</DialogTitle>
          <DialogDescription className="text-xs">
            {shown
              ? `${shownLessons.length} aksharas · pick one to jump straight to it`
              : 'Loading…'}
          </DialogDescription>
        </DialogHeader>
        {chapters.length > 1 ? (
          <ChapterNav chapters={chapters} chapterId={chapterId} onChange={onChapterChange} />
        ) : null}
        <AnimatedBody contentKey={shownLessons[0]?.id ?? 'empty'} stale={stale}>
          {shown?.layout === 'series' ? (
            <SeriesIndex
              key={seriesKey}
              layout={shown}
              langName={langName}
              scriptName={scriptName}
              {...props}
            />
          ) : shown ? (
            <GridIndex layout={shown} {...props} />
          ) : null}
        </AnimatedBody>
      </DialogContent>
    </Dialog>
  );
};
