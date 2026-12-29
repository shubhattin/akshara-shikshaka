'use client';
import { getDefaultStore, useAtom, useAtomValue, useSetAtom } from 'jotai';
import { learn_admin_context_atom } from '~/state/learn_admin_context';
import {
  selected_language_id_atom,
  selected_category_id_atom,
  selected_lesson_id_atom,
  selected_script_id_atom,
  saveLearnPageCookies,
  type text_lesson_type
} from './-learn_page_state';
import { get_lang_from_id, get_script_from_id, script_list_obj } from '~/state/lang_list';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '~/api/client';
import { useState, useEffect, useRef, useMemo } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import { Button } from '~/components/ui/button';
import { ChevronLeft, ChevronRight, ChevronsUpDown } from 'lucide-react';
import { ScriptSelector } from '~/components/pages/learn/ScriptSelector';
import { getScriptFontClass } from '~/components/fonts';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '~/components/ui/command';
import { cn } from '~/lib/utils';
import Practice, { PracticeLoadingSkeleton } from '~/components/pages/practice/Practice';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { MdArrowForward, MdRefresh, MdStop } from 'react-icons/md';
import { transliterate, preloadScriptData } from 'lipilekhika';
import { Skeleton } from '~/components/ui/skeleton';
import {
  type CarouselApi,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious
} from '~/components/ui/carousel';
import { HiSpeakerWave } from 'react-icons/hi2';
import * as m from 'framer-motion/m';
import { SlimMotion } from '~/components/SlimMotion';
import { TiTick } from 'react-icons/ti';
import { layoutLessons } from '~/state/curriculum';
import { WordInfoPopover } from '~/components/pages/learn/WordInfoPopover';
import { AksharaIndexDialog } from '~/components/pages/learn/AksharaIndexDialog';
import {
  LearnWalkthrough,
  LearnWalkthroughTrigger
} from '~/components/pages/learn/LearnWalkthrough';

type Props = {
  init_lang_id: number;
  init_script_id?: number | null;
  saved_category_id?: number | null;
  saved_lesson_id?: number | null;
  init_lessons_list_transliterated?: text_lesson_type[];
  init_words_transliterated?: string[];
  init_varna_transliterated?: string | null;
};

export default function LearnPageComponent(props: Props) {
  const store = useMemo(() => {
    const s = createStore();
    s.set(selected_language_id_atom, props.init_lang_id);
    s.set(selected_script_id_atom, props.init_script_id ?? script_list_obj['Devanagari']);
    s.set(selected_category_id_atom, props.saved_category_id ?? null);
    s.set(selected_lesson_id_atom, props.saved_lesson_id ?? null);
    return s;
  }, []); // oxlint-disable-line react-hooks/exhaustive-deps -- store should only be created once on mount; props are initial values only

  const setAdminContext = useSetAtom(learn_admin_context_atom, { store: getDefaultStore() });
  useEffect(() => () => setAdminContext(null), [setAdminContext]);

  return (
    <JotaiProvider store={store} key={`learn_page`}>
      <SlimMotion>
        <LearnPage {...props} />
      </SlimMotion>
    </JotaiProvider>
  );
}

function LearnPage(props: Props) {
  const [selectedScriptId, setSelectedScriptId] = useAtom(selected_script_id_atom);
  return (
    <LessonsList
      {...props}
      scriptSelect={
        <ScriptSelector
          scriptId={selectedScriptId}
          onScriptChange={(id) => {
            setSelectedScriptId(id);
            saveLearnPageCookies('script_id', id);
          }}
        />
      }
    />
  );
}

const sameLessonIds = (a: { id: number }[], b: { id: number }[]) =>
  a.length === b.length && a.every((lesson, i) => lesson.id === b[i]?.id);

type LessonStep = {
  label: string;
  isChapterBoundary: boolean;
  go: () => void;
};

// oxlint-disable-next-line complexity -- LessonsList wires chapter + lesson selection, transliteration and the carousel together
const LessonsList = (props: Props & { scriptSelect: React.ReactNode }) => {
  const trpc = useTRPC();
  const selectedLanguageId = useAtomValue(selected_language_id_atom);
  const selectedScriptId = useAtomValue(selected_script_id_atom);
  const [selectedCategoryId, setSelectedCategoryId] = useAtom(selected_category_id_atom);
  const [selectedLessonId, setSelectedLessonId] = useAtom(selected_lesson_id_atom);
  const [indexOpen, setIndexOpen] = useState(false);
  const [chapterOpen, setChapterOpen] = useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);

  const selectedScriptName = get_script_from_id(selectedScriptId);
  const scriptFontClass = getScriptFontClass(selectedScriptName);

  useEffect(() => {
    // preload lipi lekhika data for transliteration
    preloadScriptData(selectedScriptName);
  }, [selectedScriptName]);

  const categories_q = useQuery(
    trpc.text_lessons.categories.get_categories.queryOptions(
      { lang_id: selectedLanguageId },
      { enabled: !!selectedLanguageId }
    )
  );
  const categories = categories_q.data ?? [];

  // Always keep a category selected: the saved one if it still exists, else the first.
  useEffect(() => {
    const list = categories_q.data;
    if (!list || list.some((category) => category.id === selectedCategoryId)) return;
    const first = list[0]?.id ?? null;
    setSelectedCategoryId(first);
    saveLearnPageCookies('category_id', first);
  }, [categories_q.data, selectedCategoryId, setSelectedCategoryId]);

  // which lesson to land on once a newly selected chapter's lessons arrive
  const landOnRef = useRef<'first' | 'last'>('first');
  const selectCategory = (category_id: number, landOn: 'first' | 'last' = 'first') => {
    if (category_id === selectedCategoryId) return;
    landOnRef.current = landOn;
    setSelectedLessonId(null);
    setSelectedCategoryId(category_id);
    saveLearnPageCookies('lesson_id', null);
    saveLearnPageCookies('category_id', category_id);
  };
  const categoryIndex = categories.findIndex((c) => c.id === selectedCategoryId);
  const prevCategory = categoryIndex > 0 ? categories[categoryIndex - 1] : undefined;
  const nextCategory = categoryIndex >= 0 ? categories[categoryIndex + 1] : undefined;
  const activeCategoryName =
    categories.find((category) => category.id === selectedCategoryId)?.name ?? 'Select chapter…';

  const lessons_q = useQuery(
    trpc.text_lessons.categories.get_category_text_lesson_list.queryOptions(
      { category_id: selectedCategoryId! },
      {
        enabled: selectedCategoryId !== null
      }
    )
  );
  const { data: lessonsData, isSuccess: lessonsIsSuccess } = lessons_q;

  const [lessonsTransliterated, setTransliteratedLessons] = useState<
    NonNullable<typeof lessons_q.data>
  >(props.init_lessons_list_transliterated ?? []);
  const transliterationVersion = useRef(0);

  useEffect(() => {
    if (!lessonsIsSuccess) return;
    const data = lessonsData;
    if (!data) return;
    transliterationVersion.current += 1;
    const currentVersion = transliterationVersion.current;
    transliterate(
      data.map((lesson) => lesson.text),
      get_lang_from_id(selectedLanguageId),
      selectedScriptName
    ).then((transliterated_texts) => {
      if (currentVersion !== transliterationVersion.current) return;
      setTransliteratedLessons(
        data.map((lesson, i) => ({ ...lesson, text: transliterated_texts[i] }))
      );
    });
  }, [lessonsIsSuccess, lessonsData, selectedLanguageId, selectedScriptName]);

  const lessons =
    lessonsData && sameLessonIds(lessonsTransliterated, lessonsData) ? lessonsTransliterated : null;

  // layout of the akshara index (sections, e.g. one varga a line), from the texts before transliteration
  const lessonLayout = useMemo(() => {
    if (!lessons || !lessonsData) return null;
    const baseText = new Map(lessonsData.map((lesson) => [lesson.id, lesson.text]));
    return layoutLessons(lessons, (lesson) => baseText.get(lesson.id) ?? '', selectedLanguageId);
  }, [lessons, lessonsData, selectedLanguageId]);

  useEffect(() => {
    if (!lessonsData || lessonsData.some((lesson) => lesson.id === selectedLessonId)) return;
    const landOn = landOnRef.current === 'last' ? lessonsData.at(-1) : lessonsData[0];
    landOnRef.current = 'first';
    const id = landOn?.id ?? null;
    setSelectedLessonId(id);
    saveLearnPageCookies('lesson_id', id);
  }, [lessonsData, selectedLessonId, setSelectedLessonId]);

  const selectLesson = (lesson_id: number) => {
    if (lesson_id === selectedLessonId) return;
    setSelectedLessonId(lesson_id);
    saveLearnPageCookies('lesson_id', lesson_id);
  };

  // stepping past either end of a chapter carries on into the neighbouring chapter
  const currentIndex = lessons?.findIndex((l) => l.id === selectedLessonId) ?? -1;
  const prevLesson = lessons && currentIndex > 0 ? lessons[currentIndex - 1] : undefined;
  const nextLesson = lessons && currentIndex >= 0 ? lessons[currentIndex + 1] : undefined;
  const ready = lessons !== null && currentIndex >= 0;
  const prevStep: LessonStep | null = !ready
    ? null
    : prevLesson
      ? { label: prevLesson.text, isChapterBoundary: false, go: () => selectLesson(prevLesson.id) }
      : prevCategory
        ? {
            label: prevCategory.name,
            isChapterBoundary: true,
            go: () => selectCategory(prevCategory.id, 'last')
          }
        : null;
  const nextStep: LessonStep | null = !ready
    ? null
    : nextLesson
      ? { label: nextLesson.text, isChapterBoundary: false, go: () => selectLesson(nextLesson.id) }
      : nextCategory
        ? {
            label: nextCategory.name,
            isChapterBoundary: true,
            go: () => selectCategory(nextCategory.id)
          }
        : null;

  // bring the selected lesson into view, wherever it was selected from (restore, Next, index)
  const [carouselApi, setCarouselApi] = useState<CarouselApi | null>(null);
  useEffect(() => {
    if (!carouselApi || currentIndex < 0) return;
    const frame = requestAnimationFrame(() => {
      carouselApi.reInit();
      if (!carouselApi.slidesInView().includes(currentIndex)) carouselApi.scrollTo(currentIndex);
    });
    return () => cancelAnimationFrame(frame);
  }, [carouselApi, currentIndex, lessons]);

  const chapterNumber = categoryIndex >= 0 ? String(categoryIndex + 1).padStart(2, '0') : null;
  const lessonCount = lessons?.length ?? lessonsData?.length ?? null;

  const chapterField = (
    <div
      data-tour="chapter"
      className="flex h-10 w-full items-center overflow-hidden rounded-xl border border-indigo-200/85 bg-white shadow-2xs transition-colors focus-within:border-indigo-400 hover:border-indigo-400/75 dark:border-border/75 dark:bg-background/95 dark:focus-within:border-indigo-400/70 dark:hover:border-indigo-400/50"
    >
      <Popover open={chapterOpen} onOpenChange={setChapterOpen}>
        <PopoverTrigger
          role="combobox"
          aria-expanded={chapterOpen}
          aria-label="Chapter"
          className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 px-3 text-left transition-colors hover:bg-indigo-50/60 focus-visible:outline-none dark:hover:bg-accent/50"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            {chapterNumber ? (
              <span className="shrink-0 rounded-md bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-700 tabular-nums dark:bg-indigo-400/15 dark:text-indigo-300">
                {chapterNumber}
              </span>
            ) : null}
            <span className="truncate text-[15px] font-bold tracking-tight text-foreground">
              {activeCategoryName}
            </span>
            {lessonCount !== null ? (
              <span className="hidden shrink-0 text-xs font-medium text-muted-foreground tabular-nums md:inline">
                · {lessonCount} {lessonCount === 1 ? 'lesson' : 'lessons'}
              </span>
            ) : null}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search chapter..." className="h-9" />
            <CommandList>
              <CommandEmpty>No chapter found.</CommandEmpty>
              <CommandGroup>
                {categories.map((category, index) => (
                  <CommandItem
                    key={category.id}
                    value={category.name}
                    keywords={[
                      category.id.toString(),
                      category.name.normalize('NFD').replace(/\p{Diacritic}/gu, '')
                    ]}
                    data-checked={selectedCategoryId === category.id ? 'true' : undefined}
                    className="pr-8 hover:bg-accent hover:text-accent-foreground data-[checked=true]:font-semibold"
                    onSelect={() => {
                      setChapterOpen(false);
                      selectCategory(category.id);
                    }}
                  >
                    <span className="w-6 text-xs font-semibold text-muted-foreground tabular-nums">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    {category.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        disabled={!prevCategory}
        aria-label={prevCategory ? `Previous chapter: ${prevCategory.name}` : 'Previous chapter'}
        title={prevCategory ? `Previous: ${prevCategory.name}` : 'Previous chapter'}
        onClick={() => prevCategory && selectCategory(prevCategory.id)}
        className="flex h-full w-9 shrink-0 items-center justify-center border-l border-indigo-200/70 text-indigo-600/80 transition-colors hover:bg-indigo-50/80 hover:text-indigo-700 focus-visible:bg-indigo-50/80 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35 dark:border-border/60 dark:text-muted-foreground dark:hover:bg-accent/60 dark:hover:text-foreground dark:focus-visible:bg-accent/60"
      >
        <ChevronLeft className="size-4" />
      </button>
      <button
        type="button"
        disabled={!nextCategory}
        aria-label={nextCategory ? `Next chapter: ${nextCategory.name}` : 'Next chapter'}
        title={nextCategory ? `Next: ${nextCategory.name}` : 'Next chapter'}
        onClick={() => nextCategory && selectCategory(nextCategory.id)}
        className="flex h-full w-9 shrink-0 items-center justify-center border-l border-indigo-200/70 text-indigo-600/80 transition-colors hover:bg-indigo-50/80 hover:text-indigo-700 focus-visible:bg-indigo-50/80 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35 dark:border-border/60 dark:text-muted-foreground dark:hover:bg-accent/60 dark:hover:text-foreground dark:focus-visible:bg-accent/60"
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );

  // with the index open, every chapter's lessons are fetched ahead, so changing chapters there is quick
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!indexOpen || !categories_q.data) return;
    for (const category of categories_q.data) {
      void queryClient.prefetchQuery(
        trpc.text_lessons.categories.get_category_text_lesson_list.queryOptions({
          category_id: category.id
        })
      );
    }
  }, [indexOpen, categories_q.data, queryClient, trpc]);

  const indexDialog = (
    <AksharaIndexDialog
      open={indexOpen}
      onOpenChange={setIndexOpen}
      lessons={lessons}
      layout={lessonLayout}
      chapters={categories}
      chapterId={selectedCategoryId}
      onChapterChange={(category_id) => selectCategory(category_id)}
      langName={get_lang_from_id(selectedLanguageId)}
      scriptName={selectedScriptName}
      selectedLessonId={selectedLessonId}
      scriptFontClass={scriptFontClass}
      onSelect={(lesson_id) => {
        selectLesson(lesson_id);
        setIndexOpen(false);
      }}
    />
  );

  const setAdminContext = useSetAtom(learn_admin_context_atom, { store: getDefaultStore() });
  useEffect(() => {
    if (selectedLessonId !== null) return;
    const category = categories_q.data?.find((c) => c.id === selectedCategoryId);
    setAdminContext({
      lesson: null,
      gesture_id: null,
      category: category ? { id: category.id, name: category.name } : null
    });
  }, [selectedLessonId, categories_q.data, selectedCategoryId, setAdminContext]);

  const startWalkthrough = () => {
    setChapterOpen(false);
    setIndexOpen(false);
    setWalkthroughOpen(true);
  };

  const initialScriptId = props.init_script_id ?? script_list_obj['Devanagari'];
  const matchesInitialSsr =
    selectedLessonId === props.saved_lesson_id && selectedScriptId === initialScriptId;

  const carouselBasicClassName_akshara = 'basis-1/4 sm:basis-1/5 md:basis-1/6 lg:basis-1/7';
  return (
    <div className="relative space-y-5 px-2 pb-4 sm:px-4">
      {/* Light-mode ambient colour wash matching dark mode's depth and vibrancy */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(ellipse_75%_50%_at_50%_-5%,rgba(99,102,241,0.14),transparent_62%),radial-gradient(ellipse_55%_45%_at_90%_55%,rgba(251,146,60,0.11),transparent_58%),radial-gradient(ellipse_55%_50%_at_10%_70%,rgba(56,189,248,0.13),transparent_60%),linear-gradient(180deg,#eef2ff_0%,#f8faff_45%,#fffbeb_100%)] dark:hidden"
      />

      <div className="mx-auto flex w-full max-w-4xl flex-col gap-2">
        {/* Unified, compact Control Dock — no "Lipi" tag */}
        <div className="w-full overflow-hidden rounded-2xl border border-indigo-200/80 bg-white/90 shadow-md shadow-indigo-950/6 backdrop-blur-md dark:border-border/70 dark:bg-card/85 dark:shadow-sm">
          {/* Top bar: 1 balanced row on desktop; compact 2-row on mobile */}
          <div className="flex flex-col gap-2.5 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4">
            {/* Mobile row 1: Script selector + Lessons chart button; Desktop: Script selector sits on the left */}
            <div className="flex items-center justify-between gap-2 sm:contents">
              <div data-tour="script" className="shrink-0 sm:order-1">
                {props.scriptSelect}
              </div>
              <div className="flex min-w-0 items-center gap-2 sm:order-3 sm:shrink-0">
                <div data-tour="lessons-chart" className="min-w-0 sm:shrink-0">
                  {indexDialog}
                </div>
                {/* Desktop: Guide sits in the dock next to the Lessons chart */}
                <LearnWalkthroughTrigger
                  variant="inline"
                  onStart={startWalkthrough}
                  className="hidden lg:inline-flex"
                />
              </div>
            </div>
            {/* Compact chapter field: mobile row 2 with the Guide, centered fixed width on desktop */}
            <div className="flex w-full min-w-0 items-center gap-2 sm:order-2 sm:w-72 md:w-82">
              <div className="min-w-0 flex-1">{chapterField}</div>
              <LearnWalkthroughTrigger
                variant="icon"
                onStart={startWalkthrough}
                className="sm:hidden"
              />
            </div>
          </div>

          {/* Hairline divider + Lessons strip */}
          <div className="border-t border-indigo-100/90 bg-linear-to-r from-indigo-50/75 via-sky-50/55 to-amber-50/55 px-3 py-2.5 sm:px-4 dark:border-border/50 dark:bg-muted/20 dark:bg-none">
            <Carousel
              data-tour="lessons-strip"
              opts={{
                align: 'start'
              }}
              setApi={setCarouselApi}
              className="w-full min-w-0 px-9 select-none sm:px-10"
            >
              <CarouselContent className="-ml-2">
                {lessons === null && LOADING_SKELETONS.lessons(carouselBasicClassName_akshara)}

                {lessons?.map((lesson) => {
                  const selected = selectedLessonId === lesson.id;
                  return (
                    <CarouselItem
                      key={lesson.id}
                      className={cn('pl-2', carouselBasicClassName_akshara)}
                    >
                      <Button
                        variant={selected ? 'default' : 'outline'}
                        className={cn(
                          'h-11 w-full rounded-xl text-xl font-semibold transition-all duration-200',
                          scriptFontClass,
                          selected
                            ? 'border-transparent bg-linear-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-indigo-600/25 hover:from-blue-700 hover:to-indigo-700 dark:from-blue-500 dark:to-indigo-500'
                            : 'border-indigo-200/75 bg-white text-slate-800 shadow-2xs hover:border-indigo-400 hover:bg-indigo-50/70 hover:text-indigo-900 dark:border-border/70 dark:bg-background/90 dark:text-foreground dark:hover:border-indigo-400/50 dark:hover:bg-accent/70 dark:hover:text-accent-foreground'
                        )}
                        onClick={() => selectLesson(lesson.id)}
                      >
                        {lesson.text}
                      </Button>
                    </CarouselItem>
                  );
                })}
              </CarouselContent>
              <CarouselPrevious className="left-0 size-7.5 border-indigo-200/80 bg-white text-indigo-700 shadow-2xs hover:bg-indigo-50 sm:size-8 dark:border-border/70 dark:bg-background/90 dark:text-foreground" />
              <CarouselNext className="right-0 size-7.5 border-indigo-200/80 bg-white text-indigo-700 shadow-2xs hover:bg-indigo-50 sm:size-8 dark:border-border/70 dark:bg-background/90 dark:text-foreground" />
            </Carousel>
          </div>
        </div>
      </div>

      {/* Mobile / tablet: floating Guide button so it never takes up a full row */}
      <LearnWalkthroughTrigger
        variant="floating"
        onStart={startWalkthrough}
        hidden={walkthroughOpen}
        className="hidden sm:block lg:hidden"
      />
      <LearnWalkthrough open={walkthroughOpen} onOpenChange={setWalkthroughOpen} />

      {lessons !== null && lessons.length === 0 ? (
        <div className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 p-8 text-center">
          <p className="text-sm font-medium text-muted-foreground">
            No lessons in{' '}
            <span className="font-semibold text-foreground">{activeCategoryName}</span> yet.
          </p>
          <div className="flex items-center gap-2">
            {prevCategory ? (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => selectCategory(prevCategory.id)}
              >
                <ChevronLeft className="size-4" />
                {prevCategory.name}
              </Button>
            ) : null}
            {nextCategory ? (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => selectCategory(nextCategory.id)}
              >
                {nextCategory.name}
                <ChevronRight className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {selectedLessonId !== null && (
        <Lesson
          key={selectedLessonId}
          lesson_id={selectedLessonId}
          prevStep={prevStep}
          nextStep={nextStep}
          scriptFontClass={scriptFontClass}
          init_words_transliterated={
            matchesInitialSsr ? props.init_words_transliterated : undefined
          }
          init_varna_transliterated={
            matchesInitialSsr ? props.init_varna_transliterated : undefined
          }
        />
      )}
    </div>
  );
};

/** Tactile prev/next akshara navigation button flanking the canvas on md+ screens */
const LessonStepButton = ({
  dir,
  step,
  scriptFontClass,
  className
}: {
  dir: 'prev' | 'next';
  step: LessonStep | null;
  scriptFontClass: string;
  className?: string;
}) => {
  const Icon = dir === 'prev' ? ChevronLeft : ChevronRight;
  const fallback = dir === 'prev' ? 'Previous' : 'Next';
  return (
    <button
      type="button"
      disabled={!step}
      onClick={() => step?.go()}
      aria-label={`${fallback}: ${step?.label ?? ''}`}
      className={cn(
        'group flex w-24 flex-col items-center justify-center gap-1.5 rounded-2xl border border-indigo-200/80 bg-white/95 px-2.5 py-3.5 text-center shadow-sm shadow-indigo-950/6 backdrop-blur-xs transition-all duration-200 outline-none',
        'hover:-translate-y-0.5 hover:border-indigo-400 hover:bg-indigo-50/40 hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:pointer-events-none disabled:opacity-45',
        'dark:border-border/70 dark:bg-card/85 dark:shadow-xs dark:hover:border-indigo-400/60 dark:hover:bg-card dark:disabled:opacity-35',
        className
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-indigo-500/12 text-indigo-600 transition-colors group-hover:bg-indigo-500/20 dark:bg-muted/70 dark:text-foreground dark:group-hover:bg-indigo-500/12 dark:group-hover:text-indigo-300">
        <Icon className="size-5" />
      </span>
      {step ? (
        <>
          <span
            className={cn(
              'max-w-full truncate font-semibold text-foreground',
              step.isChapterBoundary ? 'text-xs' : cn('text-lg leading-tight', scriptFontClass)
            )}
          >
            {step.label}
          </span>
          {step.isChapterBoundary ? (
            <span className="text-[10px] font-medium text-muted-foreground">
              {dir === 'prev' ? 'Prev chapter' : 'Next chapter'}
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">{fallback}</span>
      )}
    </button>
  );
};

/** Compact prev/next pill bar directly under the canvas on phones */
const LessonStepBar = ({
  prevStep,
  nextStep,
  scriptFontClass
}: {
  prevStep: LessonStep | null;
  nextStep: LessonStep | null;
  scriptFontClass: string;
}) => (
  <div className="mx-auto flex w-full max-w-[400px] items-center justify-between gap-2.5 md:hidden">
    <Button
      variant="outline"
      disabled={!prevStep}
      onClick={() => prevStep?.go()}
      className="h-11 min-w-0 flex-1 justify-start gap-2 rounded-full border-indigo-200/85 bg-white/95 shadow-xs hover:border-indigo-400 hover:bg-indigo-50/50 dark:border-border/70 dark:bg-card/90 dark:shadow-2xs"
    >
      <ChevronLeft className="size-4 shrink-0 text-indigo-600 dark:text-foreground" />
      <span
        className={cn(
          'truncate text-base font-semibold',
          prevStep && !prevStep.isChapterBoundary && scriptFontClass
        )}
      >
        {prevStep?.label ?? 'Previous'}
      </span>
    </Button>
    <Button
      variant="outline"
      disabled={!nextStep}
      onClick={() => nextStep?.go()}
      className="h-11 min-w-0 flex-1 justify-end gap-2 rounded-full border-indigo-200/85 bg-white/95 shadow-xs hover:border-indigo-400 hover:bg-indigo-50/50 dark:border-border/70 dark:bg-card/90 dark:shadow-2xs"
    >
      <span
        className={cn(
          'truncate text-base font-semibold',
          nextStep && !nextStep.isChapterBoundary && scriptFontClass
        )}
      >
        {nextStep?.label ?? 'Next'}
      </span>
      <ChevronRight className="size-4 shrink-0 text-indigo-600 dark:text-foreground" />
    </Button>
  </div>
);

/**
 * As large as the word card's width and the screen's height allow: a taller card pushes the practice
 * canvas down, so only tall screens get the largest. Shared with the loading skeleton.
 */
const WORD_PICTURE_CLASS = 'mx-auto mt-0.5 size-21 shrink-0 sm:size-25 sm:tall:size-32';

/** Renders a lesson word's illustration and collapses if the CDN image fails. Keyed by imageKey at call site. */
const WordIllustration = ({ src, alt }: { src: string; alt: string }) => {
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) {
      setFailed(true);
    }
  }, []);
  if (failed) return null;
  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn(WORD_PICTURE_CLASS, 'object-contain')}
    />
  );
};

const LessonPracticeNotFound = ({
  varna,
  lessonText
}: {
  varna: string | null;
  lessonText?: string;
}) => (
  <m.div
    initial={{ opacity: 0, y: 20 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -20 }}
    transition={{ duration: 0.3 }}
    className="flex h-[320px] w-[320px] max-w-[90vw] flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card/50 p-6 text-center sm:h-[400px] sm:w-[400px]"
  >
    <p className="text-base font-semibold text-muted-foreground">
      Practice for <span className="font-bold text-foreground">{varna ?? lessonText ?? ''}</span> is
      coming soon.
    </p>
  </m.div>
);

// oxlint-disable-next-line complexity -- Lesson composes transliteration, gesture, audio, and carousel state; split into hooks deferred
const Lesson = ({
  lesson_id,
  prevStep,
  nextStep,
  scriptFontClass,
  init_words_transliterated,
  init_varna_transliterated
}: {
  lesson_id?: number | null;
  prevStep: LessonStep | null;
  nextStep: LessonStep | null;
  scriptFontClass: string;
  init_words_transliterated?: string[];
  init_varna_transliterated?: string | null;
}) => {
  const scriptId = useAtomValue(selected_script_id_atom);
  const selectedLanguageId = useAtomValue(selected_language_id_atom);
  const trpc = useTRPC();

  const lesson_info_q = useQuery(
    trpc.text_lessons.get_text_lesson_info.queryOptions(
      { lesson_id: lesson_id! },
      { enabled: !!lesson_id }
    )
  );
  const lesson = lesson_info_q.data;
  const [wordsTransliterated, setWordsTransliterated] = useState<string[]>(
    init_words_transliterated ?? []
  );
  const [varnaTransliterated, setVarnaTransliterated] = useState<string | null>(
    init_varna_transliterated ?? null
  );
  useEffect(() => {
    if (!lesson?.words || !scriptId) return;
    let cancelled = false;
    void transliterate(
      lesson.words.map((w) => w.word),
      get_script_from_id(lesson.base_word_script_id),
      get_script_from_id(scriptId)
    ).then((transliterated_words) => {
      if (!cancelled) setWordsTransliterated(transliterated_words);
    });
    void transliterate(
      lesson.text,
      get_lang_from_id(selectedLanguageId),
      get_script_from_id(scriptId)
    ).then((transliterated_varna) => {
      if (!cancelled) setVarnaTransliterated(transliterated_varna);
    });
    return () => {
      cancelled = true;
    };
  }, [lesson?.words, lesson?.text, lesson?.base_word_script_id, scriptId, selectedLanguageId]);

  const selected_gesture = lesson?.gestures.find(
    (gesture) => gesture.text_gesture.script_id === scriptId
  )?.text_gesture;
  const text_gesture_data_q = useQuery(
    trpc.text_gestures.get_text_gesture_data.queryOptions(
      selected_gesture
        ? { id: selected_gesture.id, uuid: selected_gesture.uuid }
        : ({ id: 0, uuid: '' } as const),
      { enabled: !!selected_gesture }
    )
  );

  // a draft gesture (none of its fonts is current) has no data: same as no gesture for learners
  const practiceNotFound = selected_gesture
    ? (text_gesture_data_q.isSuccess && !text_gesture_data_q.data) || text_gesture_data_q.isError
    : !!lesson?.gestures && !text_gesture_data_q.isLoading;

  // tell the app bar menu what is shown, for its admin "Edit …" links
  const selectedCategoryId = useAtomValue(selected_category_id_atom);
  const categories_q = useQuery(
    trpc.text_lessons.categories.get_categories.queryOptions({ lang_id: selectedLanguageId })
  );
  const categoryName = categories_q.data?.find((c) => c.id === selectedCategoryId)?.name;
  const setAdminContext = useSetAtom(learn_admin_context_atom, { store: getDefaultStore() });
  useEffect(() => {
    setAdminContext({
      lesson: lesson ? { id: lesson.id, text: varnaTransliterated ?? lesson.text } : null,
      gesture_id: selected_gesture?.id ?? null,
      category:
        selectedCategoryId !== null && categoryName
          ? { id: selectedCategoryId, name: categoryName }
          : null
    });
  }, [
    setAdminContext,
    lesson,
    varnaTransliterated,
    selected_gesture?.id,
    selectedCategoryId,
    categoryName
  ]);

  // Audio playback state for word audios and varna audio
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingIndex, setPlayingIndex] = useState<number | null>(null);
  const [playingVarnaAudio, setPlayingVarnaAudio] = useState(false);

  // Stop any playing audio when switching lessons or unmounting
  useEffect(
    () => () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    },
    []
  );

  const cloudfrontUrl = import.meta.env.VITE_AWS_CLOUDFRONT_URL;

  const togglePlay = (index: number, s3_key?: string) => {
    if (!s3_key || !cloudfrontUrl) return;
    if (playingIndex === index) {
      if (audioRef.current) audioRef.current.pause();
      setPlayingIndex(null);
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (playingVarnaAudio) {
      setPlayingVarnaAudio(false);
    }
    const audio = new Audio(`${cloudfrontUrl}/${s3_key}`);
    audioRef.current = audio;
    const clearPlaying = () => setPlayingIndex((cur) => (cur === index ? null : cur));
    audio.onended = clearPlaying;
    audio.onerror = clearPlaying;
    setPlayingIndex(index);
    void audio.play().catch(clearPlaying);
  };

  const togglePlayVarnaAudio = (s3_key?: string) => {
    if (!s3_key || !cloudfrontUrl) return;
    if (playingVarnaAudio) {
      if (audioRef.current) audioRef.current.pause();
      setPlayingVarnaAudio(false);
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (playingIndex !== null) {
      setPlayingIndex(null);
    }
    const audio = new Audio(`${cloudfrontUrl}/${s3_key}`);
    audioRef.current = audio;
    const clearPlaying = () => setPlayingVarnaAudio(false);
    audio.onended = clearPlaying;
    audio.onerror = clearPlaying;
    setPlayingVarnaAudio(true);
    void audio.play().catch(clearPlaying);
  };

  const varnaAudioKey = lesson?.optional_audio?.s3_key;
  const hasWords = !!(lesson?.words && lesson.words.length > 0);
  const firstWordAudioIndex = lesson?.words?.findIndex((w) => !!w.audio?.s3_key) ?? -1;
  const carouselBasicClassName_card = 'basis-1/2 pl-2.5 sm:basis-1/3 md:basis-1/4 lg:basis-1/5';

  return (
    <div className="space-y-4">
      {/* Varna pronunciation chip (when audio exists) */}
      {lesson_info_q.isLoading && LOADING_SKELETONS.varna_text()}
      {lesson && varnaAudioKey ? (
        <div className="flex justify-center">
          <button
            type="button"
            data-tour="varna-audio"
            className={cn(
              'inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-semibold shadow-xs transition-all',
              playingVarnaAudio
                ? 'border-indigo-500/70 bg-indigo-100 text-indigo-800 dark:border-indigo-500/60 dark:bg-indigo-500/10 dark:text-indigo-300'
                : 'border-indigo-200/85 bg-white/95 text-indigo-950 hover:border-indigo-400 hover:bg-indigo-50/70 dark:border-border/70 dark:bg-card/90 dark:text-foreground dark:hover:border-indigo-400/50 dark:hover:bg-accent/60'
            )}
            onClick={() => togglePlayVarnaAudio(varnaAudioKey)}
          >
            {playingVarnaAudio ? (
              <MdStop className="size-4 text-indigo-600 dark:text-indigo-400" />
            ) : (
              <HiSpeakerWave className="size-4 text-indigo-600 dark:text-indigo-400" />
            )}
            <span className={cn('text-lg', scriptFontClass)}>
              {varnaTransliterated ?? lesson.text}
            </span>
          </button>
        </div>
      ) : null}

      {/* Example words strip — padded cleanly so arrows never overlap cards on mobile */}
      {lesson_info_q.isLoading || hasWords ? (
        <div className="mx-auto w-full max-w-4xl">
          <Carousel
            opts={{
              align: 'start'
            }}
            className="w-full min-w-0 px-9 select-none sm:px-11"
          >
            <CarouselContent className="-ml-2.5">
              {lesson_info_q.isLoading &&
                LOADING_SKELETONS.lesson_words(carouselBasicClassName_card)}

              {lesson?.words?.map((w, idx) => {
                const imageKey = w.image?.s3_key;
                const audioKey = w.audio?.s3_key;
                const isPlaying = playingIndex === idx;
                return (
                  <CarouselItem key={w.id} className={carouselBasicClassName_card}>
                    <div
                      className={cn(
                        'flex h-full flex-col items-center justify-center rounded-xl border px-2 py-1.25 text-center shadow-xs transition-all duration-200',
                        isPlaying
                          ? 'border-amber-400 bg-amber-50/90 ring-1 ring-amber-400/40 dark:border-amber-400/80 dark:bg-card/90 dark:ring-amber-400/30'
                          : 'border-amber-200/80 bg-linear-to-b from-white to-amber-50/60 shadow-amber-950/5 hover:border-amber-400/80 hover:shadow-sm dark:border-border/70 dark:bg-card/90 dark:bg-none dark:hover:border-indigo-500/40'
                      )}
                    >
                      <div className="flex min-h-6.5 items-center justify-center gap-1.5">
                        <div className={cn('text-base font-semibold', scriptFontClass)}>
                          <HighlightVarnaInWord
                            word={wordsTransliterated[idx] ?? w.word}
                            varna={varnaTransliterated ?? lesson.text}
                            style="text-amber-600 dark:text-amber-400"
                          />
                        </div>
                        {audioKey ? (
                          <button
                            type="button"
                            data-tour={idx === firstWordAudioIndex ? 'word-audio' : undefined}
                            aria-label={`Play pronunciation of ${wordsTransliterated[idx] ?? w.word}`}
                            className={cn(
                              // the tap area reaches past the icon, but not onto the meaning below
                              'relative inline-flex size-6.5 shrink-0 items-center justify-center rounded-full transition-colors after:absolute after:-inset-x-2 after:-top-1.5 after:bottom-0',
                              isPlaying
                                ? 'bg-amber-500/20 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400'
                                : 'bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 hover:text-amber-800 dark:bg-transparent dark:text-muted-foreground dark:hover:bg-accent dark:hover:text-foreground'
                            )}
                            onClick={() => togglePlay(idx, audioKey)}
                          >
                            {isPlaying ? (
                              <MdStop className="size-3.5" />
                            ) : (
                              <HiSpeakerWave className="size-3.5" />
                            )}
                          </button>
                        ) : null}
                      </div>
                      <WordInfoPopover
                        word={w.word}
                        word_shown={wordsTransliterated[idx] ?? w.word}
                        text_en={w.text_en}
                        image_url={
                          imageKey && cloudfrontUrl ? `${cloudfrontUrl}/${imageKey}` : null
                        }
                        script_font_class={scriptFontClass}
                        audio={
                          audioKey
                            ? { is_playing: isPlaying, toggle: () => togglePlay(idx, audioKey) }
                            : undefined
                        }
                      />
                      {imageKey && import.meta.env.VITE_AWS_CLOUDFRONT_URL ? (
                        <WordIllustration
                          key={imageKey}
                          src={`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${imageKey}`}
                          alt={w.word}
                        />
                      ) : null}
                    </div>
                  </CarouselItem>
                );
              })}
            </CarouselContent>
            <CarouselPrevious className="left-0 size-7.5 border-amber-200/85 bg-white text-amber-700 shadow-2xs hover:bg-amber-50 sm:size-8 dark:border-border/70 dark:bg-card/90 dark:text-foreground" />
            <CarouselNext className="right-0 size-7.5 border-amber-200/85 bg-white text-amber-700 shadow-2xs hover:bg-amber-50 sm:size-8 dark:border-border/70 dark:bg-card/90 dark:text-foreground" />
          </Carousel>
        </div>
      ) : null}

      {/* Practice canvas stage, flanked by tactile previous / next akshara buttons on md+ */}
      <div className="flex items-center justify-center gap-5 lg:gap-8">
        <LessonStepButton
          dir="prev"
          step={prevStep}
          scriptFontClass={scriptFontClass}
          className="hidden md:flex"
        />
        <div className="min-w-0">
          {(text_gesture_data_q.isLoading || (!selected_gesture && !lesson?.gestures)) &&
            LOADING_SKELETONS.gesture_canavs()}
          {practiceNotFound && (
            <LessonPracticeNotFound varna={varnaTransliterated} lessonText={lesson?.text} />
          )}
          {selected_gesture &&
            !text_gesture_data_q.isLoading &&
            text_gesture_data_q.isSuccess &&
            text_gesture_data_q.data && (
              // keyed by the version too: once it changes (an admin edit, or a new current font)
              // practice starts over on it, so no attempt mixes strokes drawn on two versions
              <JotaiProvider
                key={`lesson_learn_page-${lesson_id}-${selected_gesture.id}-${selected_gesture.uuid}-${text_gesture_data_q.data.variant_id}-${text_gesture_data_q.data.revision}`}
              >
                <Practice
                  key={`${selected_gesture.id}-${selected_gesture.uuid}-${text_gesture_data_q.data.variant_id}-${text_gesture_data_q.data.revision}`}
                  text_data={text_gesture_data_q.data}
                  play_gesture_on_mount={true}
                >
                  <Practice.Completed>
                    {(restartPractice) => (
                      <div className="flex justify-center select-none">
                        <m.div
                          className={cn(
                            'flex items-center gap-2 rounded-full border border-emerald-200 bg-white/95 px-4 py-2 shadow-lg backdrop-blur-md sm:gap-3',
                            'dark:border-emerald-800 dark:bg-slate-900/95'
                          )}
                          initial={{ scale: 0, opacity: 0 }}
                          animate={{ scale: 1, opacity: 1 }}
                          exit={{ scale: 0, opacity: 0 }}
                          transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                        >
                          <TiTick className="size-6 text-emerald-600 dark:text-emerald-400" />
                          <div className="leading-tight">
                            <div className="text-sm font-bold text-foreground">
                              Completed{' '}
                              <span className={cn('text-base', scriptFontClass)}>
                                {varnaTransliterated ?? lesson.text}
                              </span>
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => restartPractice()}
                            aria-label="Practice again"
                            className="size-7 rounded-full"
                          >
                            <MdRefresh className="size-4" />
                          </Button>
                        </m.div>
                      </div>
                    )}
                  </Practice.Completed>
                  {nextStep && (
                    <Practice.CanvasCenterCompleted>
                      <m.div
                        initial={{ scale: 0, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0, opacity: 0 }}
                        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                      >
                        <Button
                          size="sm"
                          onClick={() => nextStep.go()}
                          className={cn(
                            'group gap-2 font-bold',
                            'bg-linear-to-r from-blue-600 via-indigo-600 to-indigo-600 text-white',
                            'shadow-lg shadow-indigo-600/25 backdrop-blur-xl',
                            'border border-white/25',
                            'hover:from-blue-700 hover:to-indigo-700 hover:shadow-xl',
                            'rounded-full px-4 transition-all duration-300'
                          )}
                        >
                          {/* on one baseline: centring the boxes lifts the akshara, as Indic
                              fonts carry a much deeper descent (room for marks below) */}
                          <span className="inline-flex items-baseline gap-1.5 leading-none">
                            Next
                            <span
                              className={cn(
                                !nextStep.isChapterBoundary && [scriptFontClass, 'text-[0.9rem]']
                              )}
                            >
                              {nextStep.label}
                            </span>
                          </span>
                          <MdArrowForward className="size-4 transition-transform group-hover:translate-x-0.5" />
                        </Button>
                      </m.div>
                    </Practice.CanvasCenterCompleted>
                  )}
                  <Practice.NotFound>
                    <LessonPracticeNotFound varna={varnaTransliterated} lessonText={lesson?.text} />
                  </Practice.NotFound>
                </Practice>
              </JotaiProvider>
            )}
        </div>
        <LessonStepButton
          dir="next"
          step={nextStep}
          scriptFontClass={scriptFontClass}
          className="hidden md:flex"
        />
      </div>
      <LessonStepBar prevStep={prevStep} nextStep={nextStep} scriptFontClass={scriptFontClass} />
    </div>
  );
};

const HighlightVarnaInWord = ({
  word,
  style,
  varna
}: {
  word: string;
  varna: string;
  style: string;
}) => {
  const splits = word.split(varna);
  return (
    <>
      {splits.map((split, index) => (
        <span key={index}>
          {split}
          {index < splits.length - 1 && <span className={style}>{varna}</span>}
        </span>
      ))}
    </>
  );
};

const LOADING_SKELETONS = {
  lessons: (carouselBasicClassName: string) =>
    [...Array(7)].map((_, index) => (
      <CarouselItem key={index} className={cn('pl-2', carouselBasicClassName)}>
        <Skeleton className="h-11 w-full rounded-xl" />
      </CarouselItem>
    )),
  varna_text: () => (
    <div className="flex justify-center">
      <Skeleton className="h-9 w-24 rounded-full" />
    </div>
  ),
  lesson_words: (carouselBasicClassName: string) =>
    [...Array(5)].map((_, i) => (
      <CarouselItem key={i} className={carouselBasicClassName}>
        <div className="rounded-xl border border-border/70 px-2 py-1.25 shadow-2xs">
          <div className="flex h-6.5 items-center justify-center gap-2">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="size-5 rounded-full" />
          </div>
          <div className="flex h-5 items-center justify-center">
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className={cn(WORD_PICTURE_CLASS, 'rounded-lg')} />
        </div>
      </CarouselItem>
    )),
  gesture_canavs: () => <PracticeLoadingSkeleton />
};
