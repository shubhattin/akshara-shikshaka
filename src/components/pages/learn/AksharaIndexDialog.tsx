'use client';
import { LayoutGrid } from 'lucide-react';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '~/components/ui/dialog';
import { useLastNonNull } from '~/hooks/use_last_non_null';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';
import type { LessonLayout } from '~/state/curriculum';
import type { script_and_lang_list_type } from '~/state/lang_list';
import type { Chapter, Lesson } from './AksharaIndexContent';

const AksharaIndexContent = deferredComponent(
  async () => (await import('./AksharaIndexContent')).AksharaIndexContent
);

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
          className="h-10 max-w-full min-w-0 shrink gap-0 overflow-hidden rounded-xl border-indigo-200/85 bg-white p-0 font-semibold shadow-2xs hover:border-indigo-400/75 hover:bg-indigo-50/40 dark:border-border/75 dark:bg-background/95 dark:hover:border-indigo-400/60 dark:hover:bg-accent/50"
          disabled={totalLessons === 0}
          aria-label={
            hasCounter ? `Lessons chart (${currentPosition} of ${totalLessons})` : 'Lessons chart'
          }
        />
      }
    >
      <span className="flex h-full min-w-0 items-center gap-2 px-2.5 sm:px-3">
        <LayoutGrid className="size-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
        {/* shorter on narrow phones, so a long counter (447/447) is never cut off */}
        <span className="truncate text-xs text-foreground sm:text-sm">
          <span className="max-[410px]:hidden">Lessons chart</span>
          <span className="hidden max-[410px]:inline">Chart</span>
        </span>
      </span>
      {hasCounter ? (
        <span className="flex h-full shrink-0 items-center border-l border-indigo-200/75 bg-indigo-50/80 px-2.5 text-xs font-semibold text-indigo-900 tabular-nums sm:px-3 dark:border-border/60 dark:bg-muted/40 dark:text-foreground">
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
  usePreloadWhenIdle(AksharaIndexContent);
  // the last chapter laid out, kept while the next one loads
  const shown = useLastNonNull(layout);
  const shownLessons = shown?.sections.flatMap((s) => s.rows.flatMap((r) => r.lessons)) ?? [];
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
        <AksharaIndexContent
          fallback={<div className="h-80" />}
          shown={shown}
          shownLessons={shownLessons}
          stale={!layout}
          chapters={chapters}
          chapterId={chapterId}
          onChapterChange={onChapterChange}
          selectedLessonId={selectedLessonId}
          scriptFontClass={scriptFontClass}
          langName={langName}
          scriptName={scriptName}
          onSelect={onSelect}
        />
      </DialogContent>
    </Dialog>
  );
};
