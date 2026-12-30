import { createFileRoute } from '@tanstack/react-router';
import { routeHeadFromPageMeta } from '~/components/tags/getPageMetaTags';
import { parseAudioStudioSearch } from '~/components/pages/audio_studio/audio_studio_search';
import { AudioStudioPage } from '~/components/pages/audio_studio/AudioStudioPage';

export const Route = createFileRoute('/(auth)/_auth/lessons/audio')({
  validateSearch: parseAudioStudioSearch,
  head: () => routeHeadFromPageMeta({ title: 'Audio Studio' }),
  component: AudioStudioRoute
});

function AudioStudioRoute() {
  return <AudioStudioPage search={Route.useSearch()} />;
}
