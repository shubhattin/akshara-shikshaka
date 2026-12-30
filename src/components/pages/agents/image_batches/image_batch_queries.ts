import type { QueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import type { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';

type AgentOutputs = inferRouterOutputs<AppRouter>['agents'];
export type ImageBatchRow = AgentOutputs['list_image_batches'][number];
export type ImageBatchDetail = AgentOutputs['get_image_batch'];
export type ImageJob = ImageBatchDetail['jobs'][number];
export type PickerWord = AgentOutputs['image_batch_picker_words']['words'][number];
export type PickerLanguage = AgentOutputs['image_batch_picker_words']['languages'][number];
export type ActiveOpenAiBatch =
  AgentOutputs['staged_image_queue_summary']['active_openai_batches'][number];
export type LessonImageJob = AgentOutputs['word_image_jobs_for_lesson'][number];

export type TRPC = ReturnType<typeof useTRPC>;

/** Refetch everything that shows image jobs: the pages, the queue, the picker, the lesson editor. */
export function invalidateImageJobs(queryClient: QueryClient, trpc: TRPC) {
  for (const filter of [
    trpc.agents.list_image_batches.pathFilter(),
    trpc.agents.staged_image_queue_summary.pathFilter(),
    trpc.agents.get_image_batch.pathFilter(),
    trpc.agents.image_batch_picker_words.pathFilter(),
    trpc.agents.word_image_jobs_for_lesson.pathFilter()
  ]) {
    void queryClient.invalidateQueries(filter);
  }
}

/** Refetch what shows the pictures of lesson words, after one was put on a word or taken off. */
export function invalidateLessonImages(queryClient: QueryClient, trpc: TRPC) {
  for (const filter of [
    trpc.text_lessons.pathFilter(),
    trpc.image_assets.pathFilter(),
    trpc.agents.get_lesson.pathFilter(),
    trpc.agents.list_lessons_for_picker.pathFilter()
  ]) {
    void queryClient.invalidateQueries(filter);
  }
}
