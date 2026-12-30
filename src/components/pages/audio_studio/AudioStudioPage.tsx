import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ClipboardListIcon, MicIcon } from 'lucide-react';
import { IoMdArrowRoundBack } from 'react-icons/io';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import { useTRPC } from '~/api/client';
import { AdminListTabs } from '~/components/admin/AdminListTabs';
import { useLipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { get_lang_from_id } from '~/state/lang_list';
import { useSearchTokens } from '../agents/batches/use_batch_search';
import { ConfirmDialog } from '../agents/word_batches/ConfirmDialog';
import { useAudioPlayer, type AudioPlayer } from './audio_player';
import type { AudioStudioSearch } from './audio_studio_search';
import {
  NO_FILTERS,
  categoryOptions,
  coverageOf,
  hasUnsavedWork,
  matchesFilters,
  matchesSearch,
  studioQueue,
  type ItemFilters,
  type StatusFilter
} from './audio_studio_state';
import { AudioReviewPanel } from './AudioReviewPanel';
import { CoverageBar } from './CoverageBar';
import { RecordingStudio } from './RecordingStudio';
import { StudioFilters, type StatusOption } from './StudioFilters';
import type { StudioOverview } from './studio_queries';
import { FailedUploads, UploadStatus } from './UploadQueueTray';
import { useMicStream, type MicControl } from './use_mic_stream';
import { useRomanTexts } from './use_roman_texts';
import { useLeaveGuard, useStudioView } from './use_studio_view';
import { useTakeRecorder, type TakeRecorder } from './use_take_recorder';
import { useUploadQueue, type UploadQueue } from './use_upload_queue';

/** Lessons are edited in other tabs meanwhile: coming back to this one shows them. */
const STALE_MS = 15_000;

function LanguageSelect({
  languages,
  value,
  disabled,
  onChange
}: {
  languages: StudioOverview['languages'];
  value: number;
  disabled: boolean;
  onChange: (langId: number) => void;
}) {
  return (
    <Select
      items={languages.map(({ lang_id }) => ({
        value: lang_id,
        label: get_lang_from_id(lang_id)
      }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger aria-label="Language" className="w-36">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="w-auto max-w-[90vw]">
        {languages.map(({ lang_id, total_items, missing_count }) => (
          <SelectItem key={lang_id} value={lang_id}>
            {get_lang_from_id(lang_id)}
            <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
              {total_items} items · {missing_count} missing
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type Tools = {
  mic: MicControl;
  recorder: TakeRecorder;
  uploads: UploadQueue;
  player: AudioPlayer;
  leaveTake: (then: () => void) => void;
};

/** One language: its filters are shared by both tabs, except for the audio status. */
function StudioLanguage({
  overview,
  view,
  onViewChange,
  tools
}: {
  overview: StudioOverview;
  view: AudioStudioSearch;
  onViewChange: (change: AudioStudioSearch) => void;
  tools: Tools;
}) {
  const { items } = overview;
  const { recorder, uploads, player, leaveTake } = tools;
  const tab = view.tab ?? 'studio';
  const [query, setQuery] = useState('');
  const typing = useLipiTyping('audio_studio_search');
  const tokens = useSearchTokens(query, typing.enabled ? typing.script : null);
  const romanTexts = useRomanTexts(items, tokens.length > 0);
  const [filters, setFilters] = useState<ItemFilters>(NO_FILTERS);
  const [studioStatus, setStudioStatus] = useState<StatusFilter>('missing');
  const [reviewStatus, setReviewStatus] = useState<StatusFilter>('all');

  const found = items.filter((item) => matchesSearch(item, tokens, romanTexts));
  const { before } = uploads.state;
  const queueOf = (status: StatusFilter) => studioQueue(found, { filters, status, before });
  const listed = found.filter((item) => matchesFilters(item, filters));
  const counts = coverageOf(listed);
  const inReview = studioQueue(found, { filters, status: reviewStatus, before: new Map() });
  const categories = categoryOptions(items);
  const category = categories.find(({ value }) => value === filters.category);

  /** Look at the first item of what is listed now, unless a take keeps its own on stage. */
  const refiltered = () => onViewChange({ item: undefined });
  const showEverything = () => {
    setQuery('');
    setFilters(NO_FILTERS);
    setStudioStatus('all');
    setReviewStatus('all');
    refiltered();
  };
  const recordItem = (item: AudioStudioItem) => {
    const go = () => onViewChange({ tab: 'studio', item: item.key });
    const { phase } = recorder;
    if (phase.status !== 'idle' && phase.item.key === item.key) go();
    else leaveTake(go);
  };

  const studioStatuses: StatusOption[] = [
    { value: 'missing', label: 'Missing', count: queueOf('missing').length },
    { value: 'ai', label: 'AI TTS only', count: queueOf('ai').length },
    { value: 'all', label: 'All', count: counts.total }
  ];
  const reviewStatuses: StatusOption[] = [
    { value: 'all', label: 'All', count: counts.total },
    { value: 'missing', label: 'Missing', count: counts.missing },
    { value: 'recorded', label: 'Recorded', count: counts.recorded },
    { value: 'ai', label: 'AI TTS', count: counts.ai }
  ];
  const recording = recorder.phase.status === 'recording' || recorder.phase.status === 'starting';

  return (
    <>
      <CoverageBar
        coverage={coverageOf(items.filter((item) => matchesFilters(item, filters)))}
        scope={
          filters.category === 'all' || !category
            ? get_lang_from_id(overview.lang_id)
            : category.label
        }
      />
      <FailedUploads uploads={uploads} player={player} />
      <StudioFilters
        query={query}
        typing={typing}
        onQueryChange={(next) => {
          setQuery(next);
          refiltered();
        }}
        filters={filters}
        categories={categories}
        onFiltersChange={(next) => {
          setFilters(next);
          refiltered();
        }}
        status={tab === 'studio' ? studioStatus : reviewStatus}
        statuses={tab === 'studio' ? studioStatuses : reviewStatuses}
        onStatusChange={(next) => {
          if (tab === 'review') {
            setReviewStatus(next);
            return;
          }
          setStudioStatus(next);
          refiltered();
        }}
        disabled={recording}
      />
      <TabsContent value="studio">
        <RecordingStudio
          {...tools}
          items={items}
          queue={queueOf(studioStatus)}
          itemKey={view.item}
          isSearching={tokens.length > 0}
          onItemChange={(item) => onViewChange({ item })}
          onShowEverything={showEverything}
          onReview={() => onViewChange({ tab: 'review' })}
        />
      </TabsContent>
      <TabsContent value="review" className="flex flex-col gap-3">
        <AudioReviewPanel
          key={JSON.stringify([filters, reviewStatus, query])}
          items={inReview}
          player={player}
          onRecord={recordItem}
          onClearFilters={showEverything}
        />
      </TabsContent>
    </>
  );
}

function StudioSkeleton() {
  return (
    <div role="status" aria-label="Loading the audio studio…" className="flex flex-col gap-3">
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-112 w-full rounded-xl" />
    </div>
  );
}

/**
 * Recording and reviewing the audio of a language. The takes live up here, above the tabs: one not
 * saved yet survives changing tabs, languages and filters.
 */
export function AudioStudioPage({ search }: { search: AudioStudioSearch }) {
  const trpc = useTRPC();
  const [view, changeView] = useStudioView(search);
  const overview_q = useQuery(
    trpc.audio_assets.audio_studio_overview.queryOptions(
      { lang_id: view.lang },
      { staleTime: STALE_MS, placeholderData: keepPreviousData }
    )
  );
  const player = useAudioPlayer();
  const mic = useMicStream();
  const recorder = useTakeRecorder(mic.connect);
  const uploads = useUploadQueue();
  const { status } = recorder.phase;
  const leaving = useLeaveGuard(hasUnsavedWork(uploads.state.takes, status));

  /** What to do once the take on stage is given up */
  const [afterTake, setAfterTake] = useState<{ run: () => void } | null>(null);
  const leaveTake = (then: () => void) => {
    if (status === 'ready' || status === 'processing') setAfterTake({ run: then });
    else if (status === 'idle') then();
  };

  const overview = overview_q.data;
  const tab = view.tab ?? 'studio';
  return (
    <div className="container mx-auto p-4 max-sm:px-2">
      <div className="my-2 mb-4 flex flex-wrap items-center justify-start gap-x-4 gap-y-2 px-2 max-sm:px-0">
        <Link to="/" className="flex items-center gap-1 text-lg font-semibold">
          <IoMdArrowRoundBack className="inline-block text-xl" aria-hidden />
          Home Page
        </Link>
        <div className="ml-auto">
          <AdminListTabs active="audio" />
        </div>
      </div>
      <h1 className="sr-only">Audio Studio</h1>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          player.stop();
          changeView({ tab: next === 'review' ? 'review' : 'studio' });
        }}
        className="mx-auto w-full max-w-5xl gap-3"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TabsList aria-label="Audio studio" className="max-sm:w-full">
            <TabsTrigger value="studio" className="px-3">
              <MicIcon aria-hidden />
              Recording Studio
            </TabsTrigger>
            <TabsTrigger value="review" className="px-3">
              <ClipboardListIcon aria-hidden />
              Review &amp; Filter
            </TabsTrigger>
          </TabsList>
          <UploadStatus uploads={uploads} />
          {overview ? (
            <div className="ml-auto">
              <LanguageSelect
                languages={overview.languages}
                value={view.lang ?? overview.lang_id}
                disabled={status === 'recording' || status === 'starting'}
                onChange={(lang) =>
                  leaveTake(() => {
                    player.stop();
                    changeView({ lang, item: undefined });
                  })
                }
              />
            </div>
          ) : null}
        </div>
        {overview && !overview_q.isPlaceholderData ? (
          <StudioLanguage
            key={overview.lang_id}
            overview={overview}
            view={view}
            onViewChange={changeView}
            tools={{ mic, recorder, uploads, player, leaveTake }}
          />
        ) : overview_q.isError ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center text-sm">
            <p role="alert" className="text-destructive">
              Couldn’t load the audio studio: {overview_q.error.message}
            </p>
            <Button variant="outline" onClick={() => void overview_q.refetch()}>
              Try Again
            </Button>
          </div>
        ) : (
          <StudioSkeleton />
        )}
      </Tabs>
      <ConfirmDialog
        open={afterTake !== null}
        title="Leave without saving this take?"
        description="The recording on stage was not saved, and cannot be brought back."
        cancelLabel="Keep Take"
        actionLabel="Discard Take"
        destructive
        onClose={() => setAfterTake(null)}
        onConfirm={() => {
          setAfterTake(null);
          recorder.discard();
          afterTake?.run();
        }}
      />
      <ConfirmDialog
        open={leaving.status === 'blocked'}
        title="Leave the audio studio?"
        description="Some recordings are not saved yet. They are lost when you leave."
        cancelLabel="Stay Here"
        actionLabel="Leave Anyway"
        destructive
        onClose={() => leaving.reset?.()}
        onConfirm={() => leaving.proceed?.()}
      />
    </div>
  );
}
