import { createFileRoute, notFound } from '@tanstack/react-router';
import type { LessonPanelView } from '~/components/pages/agents/lesson_hub/LessonAgentPanel';
import { routeHeadFromPageMeta } from '~/components/tags/getPageMetaTags';
import { z } from 'zod';
import { createServerFn } from '@tanstack/react-start';
import { adminServerFnMiddleware } from '@/lib/adminServerFn';
import { Effect } from 'effect';
import { dbRun } from '~/effect/database';
import { runLoaderEffect } from '~/effect/run';
import LessonEditClient from './-LessonEditClient';

const getTextLessonForEdit = Effect.fn('getTextLessonForEdit')(function* (id: number) {
  return yield* dbRun('get_text_lesson_for_edit', async (db) =>
    db.query.text_lessons.findFirst({
      where: (tbl, { eq }) => eq(tbl.id, id),
      columns: {
        id: true,
        uuid: true,
        lang_id: true,
        text: true,
        text_key: true,
        base_word_script_id: true,
        order: true,
        category_id: true,
        audio_id: true,
        revision: true
      },
      orderBy: (tbl, { asc }) => [asc(tbl.text)],
      with: {
        category: {
          columns: {
            id: true,
            name: true
          }
        },
        gestures: {
          columns: {
            text_gesture_id: true
          },
          with: {
            text_gesture: {
              columns: {
                id: true,
                text: true,
                script_id: true
              }
            }
          }
        },
        words: {
          columns: {
            id: true,
            word: true,
            text_en: true,
            image_id: true,
            audio_id: true,
            order: true
          },
          orderBy: (tbl, { asc }) => [asc(tbl.order), asc(tbl.id)]
        }
      }
    })
  );
});

const loader$ = createServerFn({ method: 'GET' })
  .middleware([adminServerFnMiddleware])
  .validator(z.object({ rawId: z.string().min(1) }))
  .handler(({ data }) =>
    runLoaderEffect(
      Effect.gen(function* () {
        const parsed = z.coerce.number().int().positive().safeParse(data.rawId);
        if (!parsed.success) {
          return { text_lesson_info: null };
        }
        const text_lesson_info = yield* getTextLessonForEdit(parsed.data);
        return { text_lesson_info };
      })
    )
  );

const AGENT_VIEW = /^(list|chat:[\w-]{1,64})$/;

const isAgentView = (value: string): value is LessonPanelView => AGENT_VIEW.test(value);

type EditSearch = {
  /** The Word Creator beside the editor: list | chat:<id> */
  agent?: LessonPanelView;
};

const parseEditSearch = (search: { agent?: unknown }): EditSearch => {
  const agent = String(search.agent);
  return { agent: isAgentView(agent) ? agent : undefined };
};

export const Route = createFileRoute('/(auth)/_auth/lessons/edit/$id')({
  validateSearch: parseEditSearch,
  loader: async ({ params }) => {
    const { text_lesson_info } = await loader$({ data: { rawId: params.id } });
    if (!text_lesson_info) throw notFound();
    return { text_lesson_info };
  },
  // never open the editor on what the loader returned on an earlier visit, before the last save
  gcTime: 0,
  head: ({ loaderData }) =>
    routeHeadFromPageMeta({
      title: loaderData?.text_lesson_info
        ? `${loaderData.text_lesson_info.text} - Edit Text Lesson`
        : 'Edit Text Lesson',
      description: loaderData?.text_lesson_info
        ? `${loaderData.text_lesson_info.text} - Edit Text Lesson`
        : null
    }),
  component: LessonsEditRoute
});

function LessonsEditRoute() {
  const { text_lesson_info } = Route.useLoaderData();
  const { agent } = Route.useSearch();

  return <LessonEditClient key={text_lesson_info.id} lesson={text_lesson_info} agent={agent} />;
}
