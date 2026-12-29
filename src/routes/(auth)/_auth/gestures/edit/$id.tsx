import { createFileRoute, notFound } from '@tanstack/react-router';
import { routeHeadFromPageMeta } from '~/components/tags/getPageMetaTags';
import GestureEditClient from './-GestureEditClient';
import type { AgentPanelView } from '~/components/pages/agents/gesture_hub/GestureAgentPanel';
import { z } from 'zod';
import {
  gesture_text_key_lesson_category_join,
  lesson_categories,
  lesson_gestures,
  text_gesture_variants,
  text_lessons
} from '@/db/schema';
import { and, eq } from 'drizzle-orm';
import { createServerFn } from '@tanstack/react-start';
import { adminServerFnMiddleware } from '@/lib/adminServerFn';
import { Effect } from 'effect';
import { dbRun } from '~/effect/database';
import { runLoaderEffect } from '~/effect/run';
import type { FontFamily } from '~/state/font_families';
import { parseFontFamily, sortGestureVariants } from '~/state/font_scripts';
import { isCopiedVariant } from '~/agents/server/stroke_count';

const getTextGestureForEdit = Effect.fn('getTextGestureForEdit')(function* (id: number) {
  return yield* dbRun('get_text_gesture_for_edit', async (db) => {
    const text_data = await db.query.text_gestures.findFirst({
      columns: { id: true, uuid: true, text: true, text_key: true, script_id: true },
      where: (tbl, { eq }) => eq(tbl.id, id),
      with: {
        variants: {
          columns: {
            id: true,
            font_family: true,
            font_size: true,
            text_center_offset: true,
            gestures: true,
            revision: true,
            is_current: true
          }
        }
      }
    });
    if (!text_data) return null;

    // variants whose strokes are still an unedited copy from another font
    const copied = await db
      .select({ id: text_gesture_variants.id })
      .from(text_gesture_variants)
      .where(and(eq(text_gesture_variants.text_gesture_id, text_data.id), isCopiedVariant));
    const copiedIds = new Set(copied.map((row) => row.id));
    const variants = text_data.variants.map((variant) => ({
      ...variant,
      is_copied: copiedIds.has(variant.id)
    }));

    // one lesson category per language, matched by text_key
    const categories = await db
      .select({
        id: lesson_categories.id,
        name: lesson_categories.name,
        lang_id: lesson_categories.lang_id
      })
      .from(gesture_text_key_lesson_category_join)
      .innerJoin(
        lesson_categories,
        eq(gesture_text_key_lesson_category_join.lesson_category_id, lesson_categories.id)
      )
      .where(eq(gesture_text_key_lesson_category_join.gesture_text_key, text_data.text_key));

    // the lessons that link this gesture (at most one per language)
    const lessons = await db
      .select({ id: text_lessons.id, text: text_lessons.text, lang_id: text_lessons.lang_id })
      .from(lesson_gestures)
      .innerJoin(text_lessons, eq(lesson_gestures.text_lesson_id, text_lessons.id))
      .where(eq(lesson_gestures.text_gesture_id, text_data.id))
      .orderBy(text_lessons.lang_id);

    return {
      ...text_data,
      variants: sortGestureVariants(variants, text_data.script_id),
      categories,
      lessons
    };
  });
});

const loader$ = createServerFn({ method: 'GET' })
  .middleware([adminServerFnMiddleware])
  .validator(z.object({ rawId: z.string().min(1) }))
  .handler(({ data }) =>
    runLoaderEffect(
      Effect.gen(function* () {
        const parsed = z.coerce.number().int().positive().safeParse(data.rawId);
        if (!parsed.success) {
          return { text_data: null, id: null };
        }
        const id = parsed.data;
        const text_data = yield* getTextGestureForEdit(id);
        return { text_data, id };
      })
    )
  );

const AGENT_VIEW = /^(list|history|review|chat:[\w-]{1,64})$/;

const isAgentView = (value: string): value is AgentPanelView => AGENT_VIEW.test(value);

type EditSearch = {
  /** The agent panel beside the editor: list | history | review | chat:<id> */
  agent?: AgentPanelView;
  /** The font variant to edit; without it (or without such a variant) the current one */
  font?: FontFamily;
};

const parseEditSearch = (search: { agent?: unknown; font?: unknown }): EditSearch => {
  const agent = String(search.agent);
  return {
    agent: isAgentView(agent) ? agent : undefined,
    font: parseFontFamily(String(search.font))
  };
};

export const Route = createFileRoute('/(auth)/_auth/gestures/edit/$id')({
  validateSearch: parseEditSearch,
  loader: async ({ params }) => {
    const { text_data, id } = await loader$({ data: { rawId: params.id } });
    if (!text_data) throw notFound();
    return { text_data, id };
  },
  head: ({ loaderData }) =>
    routeHeadFromPageMeta({
      title: loaderData?.text_data
        ? `${loaderData.text_data.text} - Edit Text Gesture`
        : 'Edit Text Gesture',
      description: loaderData?.text_data ? `${loaderData.text_data.text} - Edit Text Gesture` : null
    }),
  component: GesturesEditRoute
});

function GesturesEditRoute() {
  const { text_data, id } = Route.useLoaderData();
  const { agent, font } = Route.useSearch();

  return <GestureEditClient key={id} text_data={text_data} font={font} agent={agent} />;
}
