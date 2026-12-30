import type { QueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { transliterate } from 'lipilekhika';
import type { AudioStudioItem } from '~/agents/server/audio_studio';
import type { useTRPC } from '~/api/client';
import type { AppRouter } from '~/api/trpc_router';
import { get_script_from_id } from '~/state/lang_list';

export type StudioOverview = inferRouterOutputs<AppRouter>['audio_assets']['audio_studio_overview'];

type TRPC = ReturnType<typeof useTRPC>;

/** Refetch what a change of a lesson's audio shows in: the studio and the audio library. */
export function invalidateAudio(queryClient: QueryClient, trpc: TRPC) {
  void queryClient.invalidateQueries(trpc.audio_assets.list_audio_assets.pathFilter());
  return queryClient.invalidateQueries(trpc.audio_assets.audio_studio_overview.pathFilter());
}

/** Change the items on screen at once, before they are fetched again. */
export const updateItems = (
  queryClient: QueryClient,
  trpc: TRPC,
  change: (items: AudioStudioItem[]) => AudioStudioItem[]
) =>
  queryClient.setQueriesData<StudioOverview>(
    trpc.audio_assets.audio_studio_overview.pathFilter(),
    (overview) => overview && { ...overview, items: change(overview.items) }
  );

/** Which varṇa or word an audio is put on. */
export function targetOf({ kind, lesson_id, word_id }: AudioStudioItem) {
  return kind === 'word' && word_id !== null
    ? { kind: 'word' as const, word_id, lesson_id }
    : { kind: 'lesson' as const, lesson_id };
}

/** The longest text and key the server takes. */
const MAX_LENGTH = 150;

export const recordedTextOf = ({ text }: AudioStudioItem) => text.trim().slice(0, MAX_LENGTH);

/** The item's text in the Normal script, for the file's name and the audio's description. */
export async function textKeyOf(item: AudioStudioItem): Promise<string> {
  if (item.kind === 'lesson') return item.lesson_text_key;
  const script = get_script_from_id(item.base_word_script_id);
  const key = await transliterate(item.text, script, 'Normal').catch(() => '');
  return key.trim().slice(0, MAX_LENGTH).trim() || item.lesson_text_key;
}
