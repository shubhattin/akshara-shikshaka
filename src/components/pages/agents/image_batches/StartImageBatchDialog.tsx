import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { CategoryFilter } from '~/agents/gesture_review';
import { DEFAULT_IMAGE_BATCH_CONFIG } from '~/agents/image_batch';
import { useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Spinner } from '~/components/ui/spinner';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID, get_lang_from_id } from '~/state/lang_list';
import { useSearchTokens } from '../batches/use_batch_search';
import { isTypingTarget } from '../word_batches/word_review_keys';
import {
  autoTitle,
  estimateLabel,
  filterPickerWords,
  imageCount,
  pickerCounts,
  planSelection,
  skippedSummary,
  startBlocked,
  suggestsFlush,
  type Coverage
} from './image_batch_filters';
import { invalidateImageJobs, invalidateLessonImages } from './image_batch_queries';
import { ImageBatchSettings, type ImageBatchSettingsValue } from './ImageBatchSettings';
import { WordImagePicker } from './WordImagePicker';

const INITIAL_SETTINGS: ImageBatchSettingsValue = {
  title: null,
  autoApply: true,
  config: DEFAULT_IMAGE_BATCH_CONFIG,
  flush: null
};

const NOTHING_SELECTED: ReadonlySet<number> = new Set();

/** The words of one language, narrowed by the filters, and which are picked. */
function useWordSelection(open: boolean) {
  const trpc = useTRPC();
  const [langId, setLangId] = useState<number>(DEFAULT_GESTURE_CATEGORY_LANG_ID);
  const [coverage, setCoverage] = useState<Coverage>('missing');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [hideActive, setHideActive] = useState(true);
  const [search, setSearch] = useState('');
  const typing = useLipiTyping('agent_batch_search');
  const tokens = useSearchTokens(useDeferredValue(search), typing.enabled ? typing.script : null);
  const [selected, setSelected] = useState(NOTHING_SELECTED);

  // images and jobs change all the time: always read afresh
  const words_q = useQuery(
    trpc.agents.image_batch_picker_words.queryOptions(
      { lang_id: langId },
      // the languages stay on show while the words of another one load
      { enabled: open, staleTime: 0, placeholderData: keepPreviousData }
    )
  );
  const loading = words_q.isPending || words_q.isPlaceholderData;
  const all = useMemo(
    () => (words_q.isPlaceholderData ? [] : (words_q.data?.words ?? [])),
    [words_q.data, words_q.isPlaceholderData]
  );
  const filters = useMemo(
    () => ({ coverage, category, hideActive, tokens }),
    [coverage, category, hideActive, tokens]
  );
  const shown = useMemo(() => filterPickerWords(all, filters), [all, filters]);
  const counts = useMemo(() => pickerCounts(all, filters), [all, filters]);
  const picked = useMemo(() => all.filter((word) => selected.has(word.word_id)), [all, selected]);

  const toggle = useCallback(
    (wordId: number) =>
      setSelected((prev) => {
        const next = new Set(prev);
        if (!next.delete(wordId)) next.add(wordId);
        return next;
      }),
    []
  );

  return {
    langId,
    picked,
    picker: {
      languages: words_q.data?.languages ?? [],
      langId,
      onLangChange: (next: number) => {
        if (next === langId) return;
        // a batch is of one language
        setLangId(next);
        setSelected(NOTHING_SELECTED);
        setCategory('all');
      },
      words: shown,
      loading,
      error: words_q.isError && !words_q.data ? words_q.error.message : null,
      onRetry: () => void words_q.refetch(),
      counts,
      coverage,
      onCoverageChange: setCoverage,
      category,
      onCategoryChange: setCategory,
      hideActive,
      onHideActiveChange: setHideActive,
      search,
      onSearchChange: setSearch,
      typing,
      selected,
      onSelect: (wordIds: number[]) => setSelected(new Set(wordIds)),
      onToggle: toggle
    }
  };
}

/** Pick words of any language and start making an image of each. */
export function StartImageBatchDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { langId, picked, picker } = useWordSelection(open);
  const [settings, setSettings] = useState(INITIAL_SETTINGS);

  const { config } = settings;
  const plan = planSelection(picked, config);
  const suggestedTitle = autoTitle(get_lang_from_id(langId), picked, plan.images);
  const blocked = startBlocked(picked.length, plan);
  const skipped = skippedSummary(plan);
  const flush = settings.flush ?? suggestsFlush(plan.images);

  const create_mut = useMutation(
    trpc.agents.create_image_batch.mutationOptions({
      onSuccess: (result) => {
        invalidateImageJobs(queryClient, trpc);
        if (result.reused_count > 0) invalidateLessonImages(queryClient, trpc);
        const left = result.skipped_plaques + result.skipped_blank_meaning + result.skipped_active;
        toast.success('Image batch started', {
          description: [
            `${result.queued_count} to generate`,
            result.reused_count > 0 && `${result.reused_count} reused at $0`,
            left > 0 && `${left} skipped`
          ]
            .filter(Boolean)
            .join(' · ')
        });
        onOpenChange(false);
        void navigate({
          to: '/admin/agents/batches/images/$batchId',
          params: { batchId: String(result.batch_id) }
        });
      },
      onError: (error) => toast.error(error.message)
    })
  );

  const submit = () => {
    if (blocked || create_mut.isPending) return;
    create_mut.mutate({
      word_ids: picked.map((word) => word.word_id),
      title: settings.title?.trim() || suggestedTitle,
      auto_apply: settings.autoApply,
      image_config: { ...config, lang_id: langId },
      flush_immediately: config.transport === 'openai_batch' && flush
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        // Escape in a field leaves the field alone, and the selection with it
        if (!next && details.reason === 'escape-key' && isTypingTarget(details.event.target)) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[92dvh] flex-col gap-3 overflow-hidden sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>New image batch</DialogTitle>
          <DialogDescription>
            One watercolor image per word, drawn from its English meaning.
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto md:grid-cols-[1.35fr_1fr] md:overflow-hidden">
          <WordImagePicker {...picker} />
          <ImageBatchSettings
            value={settings}
            suggestedTitle={suggestedTitle}
            images={plan.images}
            flush={flush}
            onChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
          />
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <p
            aria-live="polite"
            className="text-xs text-muted-foreground tabular-nums max-sm:text-center"
          >
            {blocked ?? (
              <>
                <span className="font-medium text-foreground">
                  {picked.length} selected · {imageCount(plan.images)} ·{' '}
                  {estimateLabel(plan.images, config.transport)}
                </span>
                {skipped ? ` · ${skipped}` : ''}
                {config.reuse_cross_lesson_images ? ' · less if some are reused' : ''}
              </>
            )}
          </p>
          <div className="flex gap-2 max-sm:w-full max-sm:flex-col-reverse">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={blocked !== null || create_mut.isPending}>
              {create_mut.isPending ? <Spinner /> : null}
              Start image batch
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
