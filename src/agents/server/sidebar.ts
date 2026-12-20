import { Effect } from 'effect';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  agent_batch_items,
  agent_batches,
  agent_chat_gestures,
  agent_chats,
  gesture_text_key_lesson_category_join,
  lesson_categories,
  text_gesture_revisions,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun } from '~/effect/database';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID } from '~/state/lang_list';
import { liveStreaming } from './chat_store';
import { savedStrokeCount } from './stroke_count';

/**
 * The sidebar's Gestures tab: every gesture with focused chats or batch runs (a run's chat may
 * be deleted while its proposal waits), with its lesson category and lesson order (default
 * language), whether a proposal is waiting (from a batch or an unapplied chat run newer than
 * the latest saved revision), and the batches it ran in.
 */
export const listSidebarGestures = Effect.fn('agents.sidebar_gestures')(function* () {
  const [gestures, categories, batchItems] = yield* Effect.all(
    [
      dbRun('agents.sidebar_gestures', (client) => {
        const focused = client
          .select({
            gesture_id: agent_chats.focus_gesture_id,
            chats: sql<number>`count(*)::int`.as('chats'),
            latest_activity: sql<Date>`max(${agent_chats.updated_at})`.as('latest_activity'),
            streaming: sql<boolean>`bool_or(${liveStreaming})`.as('streaming')
          })
          .from(agent_chats)
          .where(sql`${agent_chats.focus_gesture_id} is not null`)
          .groupBy(agent_chats.focus_gesture_id)
          .as('focused');
        const chatProposals = client
          .select({
            gesture_id: agent_chat_gestures.text_gesture_id,
            latest_unapplied_proposal:
              sql<Date | null>`max(${agent_chat_gestures.last_proposal_at}) filter (
              where ${agent_chat_gestures.last_proposal_at} is not null
                and (${agent_chat_gestures.applied_at} is null or ${agent_chat_gestures.last_proposal_at} > ${agent_chat_gestures.applied_at})
            )`.as('latest_unapplied_proposal')
          })
          .from(agent_chat_gestures)
          .groupBy(agent_chat_gestures.text_gesture_id)
          .as('chat_proposals');
        // Compare against revision created_at (timestamptz), never text_gestures.updated_at
        // (which is timezone-less and also bumped by agent_notes edits).
        const latestRevision = client
          .select({
            gesture_id: text_gesture_revisions.text_gesture_id,
            last_saved_at: sql<Date | null>`max(${text_gesture_revisions.created_at})`.as(
              'last_saved_at'
            )
          })
          .from(text_gesture_revisions)
          .groupBy(text_gesture_revisions.text_gesture_id)
          .as('latest_revision');
        const batched = client
          .select({
            gesture_id: agent_batch_items.text_gesture_id,
            latest_run:
              sql<Date>`max(coalesce(${agent_batch_items.finished_at}, ${agent_batch_items.created_at}))`.as(
                'latest_run'
              )
          })
          .from(agent_batch_items)
          .groupBy(agent_batch_items.text_gesture_id)
          .as('batched');
        return client
          .select({
            id: text_gestures.id,
            text: text_gestures.text,
            text_key: text_gestures.text_key,
            script_id: text_gestures.script_id,
            revision: text_gestures.revision,
            updated_at: text_gestures.updated_at,
            strokes: savedStrokeCount,
            category_id: gesture_text_key_lesson_category_join.lesson_category_id,
            // Correlated min() avoids duplicate rows when two lessons share a text_key.
            lesson_order: sql<number | null>`(
              select min(${text_lessons.order}) from ${text_lessons}
              where ${text_lessons.text_key} = ${text_gestures.text_key}
                and ${text_lessons.lang_id} = ${DEFAULT_GESTURE_CATEGORY_LANG_ID}
                and ${text_lessons.category_id} = ${gesture_text_key_lesson_category_join.lesson_category_id}
            )`,
            chats: sql<number>`coalesce(${focused.chats}, 0)`,
            latest_activity: sql<Date>`coalesce(${focused.latest_activity}, ${batched.latest_run})`,
            streaming: sql<boolean>`coalesce(${focused.streaming}, false)`,
            has_pending_chat_proposal: sql<boolean>`(
              ${chatProposals.latest_unapplied_proposal} is not null
              and (${latestRevision.last_saved_at} is null or ${chatProposals.latest_unapplied_proposal} > ${latestRevision.last_saved_at})
            )`.mapWith(Boolean)
          })
          .from(text_gestures)
          .leftJoin(focused, eq(focused.gesture_id, text_gestures.id))
          .leftJoin(chatProposals, eq(chatProposals.gesture_id, text_gestures.id))
          .leftJoin(latestRevision, eq(latestRevision.gesture_id, text_gestures.id))
          .leftJoin(batched, eq(batched.gesture_id, text_gestures.id))
          .leftJoin(
            gesture_text_key_lesson_category_join,
            and(
              eq(gesture_text_key_lesson_category_join.gesture_text_key, text_gestures.text_key),
              eq(gesture_text_key_lesson_category_join.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
            )
          )
          .where(sql`${focused.gesture_id} is not null or ${batched.gesture_id} is not null`);
      }),
      dbRun('agents.sidebar_categories', (client) =>
        client
          .select({
            id: lesson_categories.id,
            name: lesson_categories.name,
            order: lesson_categories.order
          })
          .from(lesson_categories)
          .where(eq(lesson_categories.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID))
          .orderBy(asc(lesson_categories.order))
      ),
      dbRun('agents.sidebar_batch_items', (client) =>
        client
          .select({
            gesture_id: agent_batch_items.text_gesture_id,
            batch_id: agent_batch_items.batch_id,
            status: agent_batch_items.status,
            chat_id: agent_batch_items.chat_id,
            /** Strokes of a proposal waiting for review (the sidebar shows saved → proposed) */
            proposed_strokes: sql<number | null>`case when ${agent_batch_items.status} = 'proposed'
              then jsonb_array_length(${agent_batch_items.proposal} -> 'gestures') end`,
            batch_title: agent_batches.title,
            batch_created_at: agent_batches.created_at
          })
          .from(agent_batch_items)
          .innerJoin(agent_batches, eq(agent_batches.id, agent_batch_items.batch_id))
          .orderBy(desc(agent_batches.id))
          .limit(5000)
      )
    ],
    { concurrency: 'unbounded' }
  );

  const batchesBy = new Map<number, Omit<(typeof batchItems)[number], 'gesture_id'>[]>();
  for (const { gesture_id, ...item } of batchItems) {
    batchesBy.set(gesture_id, [...(batchesBy.get(gesture_id) ?? []), item]);
  }
  return {
    categories,
    gestures: gestures.map((gesture) => ({
      ...gesture,
      latest_activity: new Date(gesture.latest_activity),
      streaming: !!gesture.streaming,
      has_pending_chat_proposal: !!gesture.has_pending_chat_proposal,
      /** Batches it ran in, newest first */
      batches: batchesBy.get(gesture.id) ?? []
    }))
  };
});
