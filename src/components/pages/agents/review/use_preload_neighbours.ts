import { useQueries } from '@tanstack/react-query';
import ms from 'ms';
import { useTRPC } from '~/api/client';
import { glyphBackgroundQueryOptions } from '../gesture/use_glyph_background';
import type { ReviewSession } from './ReviewDialogContext';
import { neighbourGestureIds, reviewInput } from './review_shortcuts';

/**
 * Loads the gestures around the current one (their review data and glyph backgrounds), so
 * Prev/Next and Accept & Next show them at once. They are observed, not just prefetched: whatever
 * refreshes the reviews (a save, a steer, window focus) refreshes these too. Stepping to one still
 * checks the server again (the dialog's own query is always stale).
 */
export function usePreloadNeighbours(session: ReviewSession, enabled: boolean) {
  const trpc = useTRPC();
  const glyphs = useQueries({
    queries: neighbourGestureIds(session).map((gestureId) =>
      trpc.agents.gesture_review.queryOptions(reviewInput(session, gestureId), {
        enabled,
        retry: false,
        staleTime: ms('30s')
      })
    ),
    combine: (results) =>
      results.flatMap(({ data }) =>
        data ? [data.gesture, data.latest_proposal?.proposal ?? null] : []
      )
  });
  // the same glyph can be both the saved one and the proposal's
  const unique = new Map(
    glyphs.map((glyph) => {
      const options = glyphBackgroundQueryOptions(glyph);
      return [JSON.stringify(options.queryKey), options];
    })
  );
  useQueries({ queries: [...unique.values()] });
}
