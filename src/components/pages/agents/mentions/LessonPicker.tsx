import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '~/components/ui/command';
import { Skeleton } from '~/components/ui/skeleton';
import { useDebouncedValue } from '~/hooks/use_debounced_value';
import { cn } from '~/lib/utils';
import { lang_list_obj } from '~/state/lang_list';
import { FilterSelect } from '../gesture_hub/FilterSelect';
import { WordCountPill } from '../word/LessonPill';

export type PickableLesson =
  inferRouterOutputs<AppRouter>['agents']['list_lessons_for_picker'][number];

const RESULT_LIMIT = 100;
/** The only language with lessons so far, and the one the Word Creator's dictionaries cover. */
const LANG_ID = lang_list_obj.Sanskrit;
const ALL = 'all';

/** Pick one lesson by its akṣara, key ("kA" → का), id or category; empty lessons stand out. */
export function LessonPicker({
  onPick,
  exclude,
  className
}: {
  onPick: (lesson: PickableLesson) => void;
  /** Lessons already picked, left out of the list */
  exclude?: ReadonlySet<number>;
  className?: string;
}) {
  const trpc = useTRPC();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(ALL);
  const search = useDebouncedValue(query.trim());
  const categories_q = useQuery(
    trpc.text_lessons.categories.get_categories.queryOptions({ lang_id: LANG_ID })
  );
  const lessons_q = useQuery(
    trpc.agents.list_lessons_for_picker.queryOptions(
      {
        search: search || undefined,
        lang_id: LANG_ID,
        category_id: category === ALL ? undefined : Number(category),
        limit: RESULT_LIMIT
      },
      // word counts change as words are applied; the list stays while the next search loads
      { staleTime: 30_000, placeholderData: keepPreviousData }
    )
  );
  /** The list still answers an older search: Enter must not pick from it */
  const outdated = search !== query.trim() || lessons_q.isPlaceholderData;
  const lessons = (lessons_q.data ?? []).filter((lesson) => !exclude?.has(lesson.id));

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Command shouldFilter={false} className="h-auto rounded-xl border border-border/70">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          maxLength={100}
          placeholder="Search a lesson: क, ka, #12, category…"
          aria-label="Search lessons"
          autoFocus
        />
        <CommandList className="max-h-72" aria-label="Lessons" aria-busy={outdated}>
          {lessons_q.isPending ? (
            <div className="flex flex-col gap-1.5 p-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ) : lessons_q.isError ? (
            <p className="px-3 py-4 text-sm text-destructive">Couldn’t load the lessons.</p>
          ) : (
            <>
              <CommandEmpty>{outdated ? 'Searching…' : 'No lesson matches.'}</CommandEmpty>
              {lessons.map((lesson) => (
                <CommandItem
                  key={lesson.id}
                  value={String(lesson.id)}
                  onSelect={() => {
                    if (!outdated) onPick(lesson);
                  }}
                  className={cn('transition-opacity', outdated && 'opacity-60')}
                >
                  <span className="w-10 text-center text-lg leading-none">{lesson.text}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {lesson.category_name ?? 'Uncategorised'}
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      {lesson.text_key} · #{lesson.id}
                    </span>
                  </span>
                  <WordCountPill count={lesson.word_count} />
                </CommandItem>
              ))}
            </>
          )}
        </CommandList>
      </Command>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <FilterSelect
          label="Filter by category"
          value={category}
          options={[
            { value: ALL, label: 'All categories' },
            ...(categories_q.data ?? []).map(({ id, name }) => ({ value: String(id), label: name }))
          ]}
          onChange={setCategory}
          className="w-48"
        />
        {lessons_q.data && lessons_q.data.length >= RESULT_LIMIT ? (
          <span>First {RESULT_LIMIT} shown: search to narrow it down</span>
        ) : null}
      </div>
    </div>
  );
}
