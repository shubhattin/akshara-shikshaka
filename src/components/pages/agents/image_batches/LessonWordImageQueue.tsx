import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckIcon, ClockIcon, DownloadIcon, ExternalLinkIcon, RotateCcwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import type { WordImageJobStatus } from '~/agents/image_batch';
import type { saved_word_image } from '~/components/pages/lesson_add_edit/lesson_add_edit_state';
import { Button } from '~/components/ui/button';
import { Spinner } from '~/components/ui/spinner';
import { WORD_IMAGE_SIZE } from '~/constants';
import { cn } from '~/lib/utils';
import { imageToLoad, isActiveStatus, jobOfWord, queueBlocked } from './image_batch_filters';
import {
  invalidateImageJobs,
  invalidateLessonImages,
  type LessonImageJob
} from './image_batch_queries';
import { SurfaceFrame, WordImage } from './ImageSurface';

/** Images made in the background for a word of the lesson editor. */

type EditedWord = { id?: number; word: string; text_en: string };

/** The image of a job, as the editor keeps the images of its words. */
const editorImage = (
  job: Pick<LessonImageJob, 'word_snapshot' | 'text_en_snapshot'>,
  id: number,
  s3_key: string
): saved_word_image['image'] => ({
  id,
  s3_key,
  description: `${job.text_en_snapshot} (${job.word_snapshot})`,
  width: WORD_IMAGE_SIZE,
  height: WORD_IMAGE_SIZE
});

/** The word's job in the background, and queueing one. */
export function useLessonWordImage(input: {
  lessonId: number;
  word: EditedWord;
  /** The lesson's revision the editor works on */
  revision: number;
  /** The word's image at that revision */
  baseImageId: number | null;
  /** An image was saved to the word on the server: put it into the editor */
  onSavedImage: (saved: saved_word_image) => void;
  /** Start the editor again from the lesson as saved now, dropping unsaved edits */
  onReloadLesson?: () => void;
}) {
  const { lessonId, word, revision, baseImageId, onSavedImage, onReloadLesson } = input;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const saved = word.id !== undefined;

  const jobs_q = useQuery(
    trpc.agents.word_image_jobs_for_lesson.queryOptions(
      { lesson_id: lessonId },
      {
        enabled: saved,
        refetchInterval: ({ state: { data } }) => {
          const current = jobOfWord(data ?? [], word.id);
          return current && isActiveStatus(current.status) ? 10_000 : false;
        }
      }
    )
  );
  const lesson_q = useQuery(
    trpc.agents.get_lesson.queryOptions({ lesson_id: lessonId }, { enabled: saved })
  );
  const job = jobOfWord(jobs_q.data ?? [], word.id);
  const appliedJobId = job?.status === 'applied' ? job.id : null;

  // applied behind the editor's back: see what the lesson is like now
  useEffect(() => {
    if (appliedJobId === null) return;
    void queryClient.invalidateQueries({
      queryKey: trpc.agents.get_lesson.queryKey({ lesson_id: lessonId })
    });
  }, [appliedJobId, lessonId, queryClient, trpc]);

  const queue_mut = useMutation(
    trpc.agents.queue_single_word_image.mutationOptions({
      onSuccess: ({ already_active }) => {
        if (already_active) toast.info('An image of this word is on its way already');
        else {
          toast.success('Queued in OpenAI Batch', {
            description:
              'Save any open edits now — when the image auto-applies later, it updates the lesson revision.'
          });
        }
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => invalidateImageJobs(queryClient, trpc)
    })
  );
  const approve_mut = useMutation(
    trpc.agents.approve_image_job.mutationOptions({
      onSuccess: ({ image_asset_id, revision: saved }, { job_id }) => {
        const approved = jobs_q.data?.find(({ id }) => id === job_id);
        if (approved?.image_s3_key) {
          onSavedImage({
            image: editorImage(approved, image_asset_id, approved.image_s3_key),
            revision: saved
          });
        }
        invalidateLessonImages(queryClient, trpc);
      },
      onError: (error) => toast.error(error.message),
      onSettled: () => invalidateImageJobs(queryClient, trpc)
    })
  );

  const lesson = lesson_q.data;
  const onWord = lesson?.existing_words.some(({ id, has_image }) => id === word.id && has_image);
  const lessonRevision = lesson?.revision ?? 0;
  const behind = appliedJobId !== null && onWord === true && lessonRevision > revision;
  const loadable =
    behind && job
      ? imageToLoad(job, { lessonRevision, editorRevision: revision, baseImageId })
      : null;
  return {
    job,
    /** Its image is on the saved word, but not in this editor yet */
    behind,
    blocked: queueBlocked(word, lesson?.existing_words ?? null),
    active: job !== null && isActiveStatus(job.status),
    loading: saved && (jobs_q.isPending || lesson_q.isPending),
    queueing: queue_mut.isPending,
    queue: () => {
      if (word.id === undefined) return;
      queue_mut.mutate({ word_id: word.id, transport: 'openai_batch', auto_apply: true });
    },
    approving: approve_mut.isPending,
    approve: (jobId: number) => approve_mut.mutate({ job_id: jobId }),
    /** Puts the applied image into the editor beside its unsaved edits, when that is safe */
    load:
      job && loadable
        ? () =>
            onSavedImage({
              image: editorImage(job, loadable.image_asset_id, loadable.image_s3_key),
              revision: lessonRevision
            })
        : null,
    /** Take the lesson as saved now, without the editor's unsaved edits */
    reload: () => {
      invalidateLessonImages(queryClient, trpc);
      onReloadLesson?.();
    }
  };
}

export type LessonWordImage = ReturnType<typeof useLessonWordImage>;

export function QueueWordImageButton({ image }: { image: LessonWordImage }) {
  return (
    <Button
      variant="outline"
      size="lg"
      disabled={image.blocked !== null || image.active || image.loading || image.queueing}
      onClick={image.queue}
      className="h-auto min-h-9 max-w-full shrink py-1.5 whitespace-normal"
    >
      {image.queueing ? <Spinner /> : <ClockIcon />}
      Queue in OpenAI Batch (50% cheaper · auto-applies)
    </Button>
  );
}

const BANNER = {
  staged: { title: 'Staged for OpenAI batch', text: 'It is sent within a few minutes.' },
  queued: { title: 'Queued', text: 'The image is generated in a moment.' },
  submitted: { title: 'In OpenAI batch…', text: 'Usually 10–60 minutes, up to 24 hours.' },
  processing: { title: 'Generating…', text: 'The image is being made or saved.' },
  ready_for_review: { title: 'Ready for review', text: 'Approve it to put it on the word.' },
  failed: { title: 'The queued image failed', text: 'Queue it again, or create one now.' },
  applied: {
    title: 'The image is on the word',
    text: 'Load it into this editor; your unsaved edits stay.'
  }
} as const satisfies Partial<Record<WordImageJobStatus, { title: string; text: string }>>;

const RELOAD_TEXT =
  'The lesson was changed in other ways too, so this editor cannot save over it. Reload it to go on; that discards your unsaved edits.';

type BannerStatus = keyof typeof BANNER;
const hasBanner = (status: WordImageJobStatus): status is BannerStatus =>
  Object.hasOwn(BANNER, status);

function bannerTone(status: BannerStatus) {
  if (status === 'failed') return 'border-destructive/40 bg-destructive/5';
  if (status === 'ready_for_review') return 'border-amber-500/40 bg-amber-500/5';
  if (status === 'applied') return 'border-emerald-500/40 bg-emerald-500/5';
  return 'border-blue-500/30 bg-blue-500/5';
}

const linkClass =
  'inline-flex items-center gap-1 text-xs underline decoration-dotted underline-offset-2 hover:text-primary';

/** Where the job can be followed: its image batch, or the queue on the Images tab. */
function JobLink({ job }: { job: LessonImageJob }) {
  if (job.batch_id === null || job.word_batch_item_id !== null) {
    return (
      <Link
        to="/admin/agents/batches"
        search={{ kind: 'images' }}
        target="_blank"
        className={linkClass}
      >
        Image queue
        <ExternalLinkIcon className="size-3" aria-hidden />
      </Link>
    );
  }
  return (
    <Link
      to="/admin/agents/batches/images/$batchId"
      params={{ batchId: String(job.batch_id) }}
      target="_blank"
      className={linkClass}
    >
      Open batch
      <ExternalLinkIcon className="size-3" aria-hidden />
    </Link>
  );
}

/** Where the background image of the word stands, while that concerns the editor. */
export function WordImageJobBanner({ image }: { image: LessonWordImage }) {
  const { job } = image;
  if (!job || !hasBanner(job.status) || (job.status === 'applied' && !image.behind)) return null;
  const { title, text } = BANNER[job.status];
  const mustReload = job.status === 'applied' && image.load === null;
  return (
    <div
      role="status"
      className={cn(
        'flex w-full max-w-xl flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-sm',
        bannerTone(job.status)
      )}
    >
      {job.image_s3_key ? (
        <SurfaceFrame
          surface="checker"
          small
          className="size-16 shrink-0 rounded-lg border border-border/60"
        >
          <WordImage s3Key={job.image_s3_key} alt={`Image of ${job.word_snapshot}`} eager />
        </SurfaceFrame>
      ) : null}
      <div className="flex min-w-44 flex-1 flex-col items-start gap-0.5">
        <p className="font-medium">{title}</p>
        <p className="text-xs break-words text-muted-foreground">
          {job.error ?? (mustReload ? RELOAD_TEXT : text)}
        </p>
        <JobLink job={job} />
      </div>
      {job.status === 'ready_for_review' ? (
        <Button size="sm" disabled={image.approving} onClick={() => image.approve(job.id)}>
          {image.approving ? <Spinner className="size-3.5" /> : <CheckIcon />}
          Approve
        </Button>
      ) : null}
      {job.status === 'applied' ? (
        <Button size="sm" variant="outline" onClick={image.load ?? image.reload}>
          {mustReload ? <RotateCcwIcon /> : <DownloadIcon />}
          {mustReload ? 'Reload lesson' : 'Load image'}
        </Button>
      ) : null}
    </div>
  );
}
