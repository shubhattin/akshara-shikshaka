import { Effect } from 'effect';
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  agent_chat_gestures,
  agent_chat_lessons,
  agent_chats,
  agent_messages,
  lesson_categories,
  text_gesture_variants,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, NotFoundError } from '~/effect/errors';
import type { AgentKind } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import type { AgentUIMessage } from '~/agents/ui_message';
import { collectImageKeys, isAgentImageKey, keysNoLongerUsed } from '~/agents/image_attachments';
import type { FontFamily } from '~/state/font_families';
import {
  fontAllowedForScript,
  fontForScript,
  fontLabel,
  pickDisplayVariant
} from '~/state/font_scripts';
import { followNewChatProposal } from './batch_settle';
import { followNewWordChatProposal } from './word_batch_settle';
import { chatGestureLinks, type ChatGestureLink } from './chat_gestures';
import { savedStrokeCount } from './stroke_count';
import { STALE_RUN_MS } from '~/agents/batch';
import { deleteImagesQuietly } from './image_attachments';

/** Messages carrying at least one attached image (jsonb containment on `parts`). */
const hasImageParts = sql`${agent_messages.parts} @> '[{"type":"data-image_attachment"}]'::jsonb`;

/** The S3 keys of a message's attached images, read in SQL so the rest of `parts` stays put. */
const imageKeysOfParts = sql<
  string[]
>`array(select k #>> '{}' from jsonb_path_query(${agent_messages.parts}, '$[*] ? (@.type == "data-image_attachment").data.key') as k)`;

/**
 * Image keys used by the messages `where` selects. Read before those messages are deleted, so
 * their images can be deleted from S3 once the rows are gone.
 */
export async function selectImageKeys(
  tx: DbTransaction,
  where: SQL | undefined
): Promise<string[]> {
  const rows = await tx
    .select({ keys: imageKeysOfParts })
    .from(agent_messages)
    .where(and(where, hasImageParts));
  const keys = new Set<string>();
  for (const row of rows) {
    for (const key of row.keys ?? []) if (isAgentImageKey(key)) keys.add(key);
  }
  return [...keys];
}

/**
 * Record the gestures a chat mentioned or proposed. Links only grow (a retried turn keeps its
 * old ones); gestures deleted since are skipped.
 */
async function linkChatGestures(tx: DbTransaction, chatId: string, links: ChatGestureLink[]) {
  if (links.length === 0) return;
  const existing = await tx
    .select({ id: text_gestures.id })
    .from(text_gestures)
    .where(
      inArray(
        text_gestures.id,
        links.map((link) => link.gesture_id)
      )
    );
  const known = new Set(existing.map((row) => row.id));
  const rows = links.filter((link) => known.has(link.gesture_id));
  if (rows.length === 0) return;
  await tx
    .insert(agent_chat_gestures)
    .values(
      rows.map((link) => ({
        chat_id: chatId,
        text_gesture_id: link.gesture_id,
        last_proposal_at: link.proposed ? new Date() : null
      }))
    )
    .onConflictDoUpdate({
      target: [agent_chat_gestures.chat_id, agent_chat_gestures.text_gesture_id],
      // a turn with a new proposal moves it; one without keeps the last
      set: {
        last_proposal_at: sql`coalesce(excluded.last_proposal_at, ${agent_chat_gestures.last_proposal_at})`
      }
    });
}

/**
 * Chats are shared: every admin sees and continues every chat (`user_id` records who started
 * it). Access is checked by the admin-only routes, not here.
 */
const chatById = (id: string) => eq(agent_chats.id, id);

/** The font a new focused chat works in: the one asked for, else the one the gesture is shown in. */
async function resolveFocusFont(
  tx: DbTransaction,
  focus: { gestureId: number; fontFamily: FontFamily | null | undefined }
) {
  const [gesture] = await tx
    .select({ script_id: text_gestures.script_id })
    .from(text_gestures)
    .where(eq(text_gestures.id, focus.gestureId))
    .limit(1);
  if (!gesture) return { ok: false as const, reason: 'missing' as const };
  if (focus.fontFamily) {
    // its variant may not exist yet: applying the chat's proposal creates it
    return fontAllowedForScript(focus.fontFamily, gesture.script_id)
      ? { ok: true as const, font: focus.fontFamily }
      : { ok: false as const, reason: 'font' as const };
  }
  const variants = await tx
    .select({
      id: text_gesture_variants.id,
      font_family: text_gesture_variants.font_family,
      is_current: text_gesture_variants.is_current
    })
    .from(text_gesture_variants)
    .where(eq(text_gesture_variants.text_gesture_id, focus.gestureId));
  const shown = pickDisplayVariant(variants, gesture.script_id);
  return { ok: true as const, font: shown?.font_family ?? fontForScript(gesture.script_id) };
}

type NewChatFocus = {
  agent_kind: AgentKind;
  focus_gesture_id?: number | null;
  focus_font_family?: FontFamily | null;
  focus_lesson_id?: number | null;
};

/** Why a chat cannot be focused this way, if it cannot. */
export function chatFocusError(input: NewChatFocus): string | null {
  const gesture = input.focus_gesture_id ?? null;
  const lesson = input.focus_lesson_id ?? null;
  if (gesture !== null && lesson !== null) {
    return 'A chat can focus on a gesture or a lesson, not both';
  }
  if (gesture !== null && input.agent_kind !== 'gesture_creator') {
    return 'Only Gesture Creator chats can focus on a gesture';
  }
  if (gesture === null && input.focus_font_family) {
    return 'Only a chat focused on a gesture has a font';
  }
  if (lesson !== null && input.agent_kind !== 'word_creator') {
    return 'Only Word Creator chats can focus on a lesson';
  }
  return null;
}

export const createAgentChat = Effect.fn('agents.create_chat')(function* (input: {
  id: string;
  model: AgentModelId;
  agent_kind: AgentKind;
  user_id: string;
  focus_gesture_id?: number | null;
  /** The font a focused chat draws; the gesture's shown font when left out */
  focus_font_family?: FontFamily | null;
  /** The one lesson a focused Word Creator chat finds words for */
  focus_lesson_id?: number | null;
  title?: string;
}) {
  const focus = input.focus_gesture_id ?? null;
  const focusLesson = input.focus_lesson_id ?? null;
  const refused = chatFocusError(input);
  if (refused) return yield* Effect.fail(BadRequestError.make({ message: refused }));
  const outcome = yield* dbTransaction('agents.insert_chat', async (tx) => {
    let focusFont: FontFamily | null = null;
    if (focus !== null) {
      const resolved = await resolveFocusFont(tx, {
        gestureId: focus,
        fontFamily: input.focus_font_family
      });
      if (!resolved.ok) return resolved;
      focusFont = resolved.font;
    }
    if (focusLesson !== null) {
      const [lesson] = await tx
        .select({ id: text_lessons.id })
        .from(text_lessons)
        .where(eq(text_lessons.id, focusLesson))
        .limit(1);
      if (!lesson) return { ok: false as const, reason: 'missing_lesson' as const };
    }
    const [inserted] = await tx
      .insert(agent_chats)
      .values({
        ...input,
        focus_gesture_id: focus,
        focus_font_family: focusFont,
        focus_lesson_id: focusLesson
      })
      .returning();
    if (focus !== null) {
      await tx
        .insert(agent_chat_gestures)
        .values({ chat_id: inserted!.id, text_gesture_id: focus })
        .onConflictDoNothing();
    }
    if (focusLesson !== null) {
      await tx
        .insert(agent_chat_lessons)
        .values({ chat_id: inserted!.id, text_lesson_id: focusLesson })
        .onConflictDoNothing();
    }
    return { ok: true as const, chat: inserted! };
  });
  if (outcome.ok) return outcome.chat;
  if (outcome.reason === 'missing_lesson') {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_lesson', message: 'Lesson not found' })
    );
  }
  return yield* Effect.fail(
    outcome.reason === 'missing'
      ? NotFoundError.make({ resource: 'text_gesture', message: 'Gesture not found' })
      : BadRequestError.make({
          message: `${fontLabel(input.focus_font_family ?? '')} is not one of the fonts of this gesture's script`
        })
  );
});

/** Sidebar rows: every chat, newest first, with its focus gesture or lesson (if any). */
export const listAgentChats = Effect.fn('agents.list_chats')(function* () {
  return yield* dbRun('agents.list_chats', (client) =>
    client
      .select({
        id: agent_chats.id,
        title: agent_chats.title,
        agent_kind: agent_chats.agent_kind,
        updated_at: agent_chats.updated_at,
        streaming: liveStreaming,
        user_id: agent_chats.user_id,
        focus_gesture_id: agent_chats.focus_gesture_id,
        focus_font_family: agent_chats.focus_font_family,
        focus_text: text_gestures.text,
        focus_text_key: text_gestures.text_key,
        focus_script_id: text_gestures.script_id,
        // saved in the chat's font (0 before its variant exists); null for free chats
        focus_strokes: sql<
          number | null
        >`case when ${text_gestures.id} is null then null else ${savedStrokeCount} end`,
        focus_lesson_id: agent_chats.focus_lesson_id,
        focus_lesson_text: text_lessons.text,
        focus_lesson_lang_id: text_lessons.lang_id,
        focus_lesson_category: lesson_categories.name
      })
      .from(agent_chats)
      .leftJoin(text_gestures, eq(text_gestures.id, agent_chats.focus_gesture_id))
      .leftJoin(
        text_gesture_variants,
        and(
          eq(text_gesture_variants.text_gesture_id, agent_chats.focus_gesture_id),
          eq(text_gesture_variants.font_family, agent_chats.focus_font_family)
        )
      )
      .leftJoin(text_lessons, eq(text_lessons.id, agent_chats.focus_lesson_id))
      .leftJoin(lesson_categories, eq(lesson_categories.id, text_lessons.category_id))
      .orderBy(desc(agent_chats.updated_at))
      .limit(500)
  );
});

/**
 * Chats about one gesture: those focused on it and the free chats that mentioned or proposed
 * it, newest first, with when a proposal from each was last applied. With a font, only the focused
 * chats working in it (free chats can be about any font, so they all stay).
 */
export const listChatsForGesture = Effect.fn('agents.list_chats_for_gesture')(function* (
  gestureId: number,
  fontFamily?: FontFamily
) {
  return yield* dbRun('agents.list_chats_for_gesture', (client) =>
    client
      .select({
        id: agent_chats.id,
        title: agent_chats.title,
        agent_kind: agent_chats.agent_kind,
        updated_at: agent_chats.updated_at,
        streaming: liveStreaming,
        user_id: agent_chats.user_id,
        focused: sql<boolean>`${agent_chats.focus_gesture_id} is not null`.mapWith(Boolean),
        focus_font_family: agent_chats.focus_font_family,
        last_proposal_at: agent_chat_gestures.last_proposal_at,
        applied_at: agent_chat_gestures.applied_at
      })
      .from(agent_chat_gestures)
      .innerJoin(agent_chats, eq(agent_chats.id, agent_chat_gestures.chat_id))
      .where(
        and(
          eq(agent_chat_gestures.text_gesture_id, gestureId),
          fontFamily
            ? or(
                isNull(agent_chats.focus_gesture_id),
                eq(agent_chats.focus_font_family, fontFamily)
              )
            : undefined
        )
      )
      .orderBy(desc(agent_chats.updated_at))
      .limit(200)
  );
});

export const findAgentChat = Effect.fn('agents.find_chat')(function* (id: string) {
  const [chat] = yield* dbRun('agents.find_chat', (client) =>
    client.select().from(agent_chats).where(chatById(id)).limit(1)
  );
  if (!chat) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'agent_chat', message: 'Chat not found' })
    );
  }
  return chat;
});

export const loadAgentMessages = Effect.fn('agents.load_messages')(function* (chatId: string) {
  const rows = yield* dbRun('agents.load_messages', (client) =>
    client
      .select({
        id: agent_messages.id,
        role: agent_messages.role,
        parts: agent_messages.parts,
        metadata: agent_messages.metadata
      })
      .from(agent_messages)
      .where(eq(agent_messages.chat_id, chatId))
      // a turn saved concurrently by another admin can share a position: oldest first
      .orderBy(asc(agent_messages.position), asc(agent_messages.created_at))
  );
  return rows.map((row): AgentUIMessage => ({
    id: row.id,
    role: row.role,
    parts: row.parts,
    metadata: row.metadata ?? undefined
  }));
});

/**
 * Make the stored conversation equal `messages`: upsert each, and drop rows a retry replaced
 * (a regenerated reply gets a new id).
 */
export const saveAgentMessages = Effect.fn('agents.save_messages')(function* (input: {
  chatId: string;
  messages: AgentUIMessage[];
  model: AgentModelId;
  title?: string;
  /**
   * Stored messages this turn replaced (a retried reply, an empty cancelled one). Only these are
   * deleted: chats are shared, so rows another admin's turn added meanwhile must stay.
   */
  replacedIds?: string[];
}) {
  const removedImages = yield* dbTransaction('agents.save_messages', async (tx) => {
    // Message ids come from the client: ignore any that belong to another chat instead of
    // overwriting that chat's rows via the id-keyed upsert below.
    const incomingIds = input.messages.map((message) => message.id);
    const owned =
      incomingIds.length > 0
        ? await tx
            .select({ id: agent_messages.id, chat_id: agent_messages.chat_id })
            .from(agent_messages)
            .where(inArray(agent_messages.id, incomingIds))
        : [];
    const foreignIds = new Set(
      owned.filter((row) => row.chat_id !== input.chatId).map((row) => row.id)
    );
    const messages = input.messages.filter((message) => !foreignIds.has(message.id));
    let removedImages: string[] = [];
    if (messages.length > 0) {
      const replaced = (input.replacedIds ?? []).filter(
        (id) => !messages.some((message) => message.id === id)
      );
      // Images of the rows rewritten or dropped here; those no saved message still uses go.
      const rewritten = [...messages.map((message) => message.id), ...replaced];
      removedImages = keysNoLongerUsed(
        await selectImageKeys(
          tx,
          and(eq(agent_messages.chat_id, input.chatId), inArray(agent_messages.id, rewritten))
        ),
        messages
      );
      await tx
        .insert(agent_messages)
        .values(
          messages.map((message, position) => ({
            id: message.id,
            chat_id: input.chatId,
            role: message.role,
            parts: message.parts,
            metadata: message.metadata ?? null,
            position
          }))
        )
        .onConflictDoUpdate({
          target: agent_messages.id,
          set: {
            parts: sql`excluded.parts`,
            metadata: sql`excluded.metadata`,
            position: sql`excluded.position`
          }
        });
      if (replaced.length > 0) {
        await tx
          .delete(agent_messages)
          .where(
            and(eq(agent_messages.chat_id, input.chatId), inArray(agent_messages.id, replaced))
          );
      }
    }
    await linkChatGestures(tx, input.chatId, chatGestureLinks(messages));
    await followNewChatProposal(tx, { chatId: input.chatId, newest: messages.at(-1) });
    await followNewWordChatProposal(tx, { chatId: input.chatId, messages });
    await tx
      .update(agent_chats)
      .set({
        model: input.model,
        updated_at: new Date(),
        title: input.title || undefined
      })
      .where(eq(agent_chats.id, input.chatId));
    return removedImages;
  });
  yield* deleteImagesQuietly(removedImages);
});

export const renameAgentChat = Effect.fn('agents.rename_chat')(function* (input: {
  id: string;
  title: string;
}) {
  yield* dbRun('agents.rename_chat', (client) =>
    client.update(agent_chats).set({ title: input.title }).where(chatById(input.id)).returning()
  );
});

/**
 * Mark a chat as (not) streaming — set when a reply starts, cleared when it lands or fails.
 * A new reply also clears any stop request left from the last one.
 */
/** `isChatStreaming` in SQL, for lists (the sidebar stops pulsing for a killed reply). */
export const liveStreaming =
  sql<boolean>`(${agent_chats.streaming} and ${agent_chats.streaming_started_at} > now() - make_interval(secs => ${STALE_RUN_MS / 1000}))`.mapWith(
    Boolean
  );

/**
 * Whether a reply is really still streaming: a function killed mid-reply (timeout, crash) never
 * clears the flag, so one started longer ago than any function may run is over.
 */
export const isChatStreaming = (chat: { streaming: boolean; streaming_started_at: Date | null }) =>
  chat.streaming &&
  // rows stuck before the start time was recorded have none
  chat.streaming_started_at !== null &&
  Date.now() - chat.streaming_started_at.getTime() < STALE_RUN_MS;

export const setChatStreaming = Effect.fn('agents.set_streaming')(function* (
  id: string,
  streaming: boolean
) {
  yield* dbRun('agents.set_streaming', (client) =>
    client
      .update(agent_chats)
      .set(
        streaming
          ? { streaming, streaming_started_at: sql`now()`, stop_requested_at: null }
          : { streaming, streaming_started_at: null }
      )
      .where(eq(agent_chats.id, id))
      .returning()
  );
});

/** Ask the reply streaming for this chat to stop (it may run on another server instance). */
export const requestChatStop = Effect.fn('agents.request_stop')(function* (id: string) {
  yield* dbRun('agents.request_stop', (client) =>
    client
      .update(agent_chats)
      .set({ stop_requested_at: sql`now()` })
      .where(and(chatById(id), eq(agent_chats.streaming, true)))
      .returning()
  );
});

export const isChatStopRequested = Effect.fn('agents.is_stop_requested')(function* (id: string) {
  const [chat] = yield* dbRun('agents.is_stop_requested', (client) =>
    client
      .select({ stop_requested_at: agent_chats.stop_requested_at })
      .from(agent_chats)
      .where(eq(agent_chats.id, id))
      .limit(1)
  );
  return chat?.stop_requested_at != null;
});

export const deleteAgentChat = Effect.fn('agents.delete_chat')(function* (id: string) {
  const imageKeys = yield* dbTransaction('agents.delete_chat', async (tx) => {
    const keys = await selectImageKeys(tx, eq(agent_messages.chat_id, id));
    await tx.delete(agent_chats).where(chatById(id)).returning();
    return keys;
  });
  // Only once the rows are gone: a failed delete keeps the chat and its images.
  yield* deleteImagesQuietly(imageKeys);
});

/**
 * After a failed save: if the chat is gone (deleted mid-reply), delete the new message's images.
 * The chat's stored images went with it, but these were already marked sent, so they'd never
 * expire. When the chat can't be looked up, the images are kept.
 */
export const deleteImagesOfVanishedChat = Effect.fn('agents.delete_vanished_chat_images')(
  function* (chatId: string, incoming: AgentUIMessage) {
    const keys = collectImageKeys([incoming]);
    if (keys.length === 0) return;
    const gone = yield* findAgentChat(chatId).pipe(
      Effect.as(false),
      Effect.catchTag('NotFoundError', () => Effect.succeed(true)),
      Effect.catch(() => Effect.succeed(false))
    );
    if (gone) yield* deleteImagesQuietly(keys);
  }
);
