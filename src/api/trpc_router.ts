import { lazy } from '@trpc/server';
import { t } from './trpc_init';
import { text_gestures_router } from './routers/text_gestures';
import { text_lessons_router } from './routers/text_lessons';
import { user_gesture_recordings_router } from './routers/user_gesture_recordings';
import { gesture_stats_router } from './routers/gesture_stats';
import { user_stats_router } from './routers/user/user_stats';

export const appRouter = t.router({
  text_gestures: text_gestures_router,
  text_lessons: text_lessons_router,
  user_gesture_recordings: user_gesture_recordings_router,
  gesture_stats: gesture_stats_router,
  user: user_stats_router,
  // Admin tools, loaded by their first call: the learn page's queries need none of the agent,
  // AI and media code behind them.
  image_assets: lazy(async () => (await import('./routers/image_assets')).image_assets_router),
  audio_assets: lazy(async () => (await import('./routers/audio_assets')).audio_assets_router),
  agents: lazy(async () => (await import('./routers/agents')).agents_router)
});

export type AppRouter = typeof appRouter;
