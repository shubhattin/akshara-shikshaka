import { Effect } from 'effect';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { agent_chat_gestures, agent_chats, agent_messages, text_gestures } from '~/db/schema';
import { dbRun, dbTransaction, type DbTransaction } from '~/effect/database';
import { BadRequestError, NotFoundError } from '~/effect/errors';
import type { AgentKind } from '~/agents/agent_kinds';
import type { AgentModelId } from '~/agents/models';
import type { AgentUIMessage } from '~/agents/ui_message';
import { collectImageKeys, isAgentImageKey, keysNoLongerUsed } from '~/agents/image_attachments';
import { followNewChatProposal } from './batch_settle';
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

export const createAgentChat = Effect.fn('agents.create_chat')(function* (input: {
  id: string;
  model: AgentModelId;
  agent_kind: AgentKind;
  user_id: string;
  focus_gesture_id?: number | null;
  title?: string;
}) {
  const focus = input.focus_gesture_id ?? null;
  if (focus !== null && input.agent_kind !== 'gesture_creator') {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'Only Gesture Creator chats can focus on a gesture' })
    );
  }
  const chat = yield* dbTransaction('agents.insert_chat', async (tx) => {
    if (focus !== null) {
      const [gesture] = await tx
        .select({ id: text_gestures.id })
        .from(text_gestures)
        .where(eq(text_gestures.id, focus))
        .limit(1);
      if (!gesture) return null;
    }
    const [inserted] = await tx
      .insert(agent_chats)
      .values({ ...input, focus_gesture_id: focus })
      .returning();
    if (focus !== null) {
      await tx
        .insert(agent_chat_gestures)
        .values({ chat_id: inserted!.id, text_gesture_id: focus })
        .onConflictDoNothing();
    }
    return inserted!;
  });
  if (!chat) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture', message: 'Gesture not found' })
    );
  }
  return chat;
});

/** Sidebar rows: every chat, newest first, with its focus gesture (if any). */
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
        focus_text: text_gestures.text,
        focus_text_key: text_gestures.text_key,
        focus_script_id: text_gestures.script_id,
        // null for free chats (no focus gesture joined)
        focus_strokes: sql<
          number | null
        >`case when ${text_gestures.id} is null then null else ${savedStrokeCount} end`
      })
      .from(agent_chats)
      .leftJoin(text_gestures, eq(text_gestures.id, agent_chats.focus_gesture_id))
      .orderBy(desc(agent_chats.updated_at))
      .limit(500)
  );
});

/**
 * Chats about one gesture: those focused on it and the free chats that mentioned or proposed
 * it, newest first, with when a proposal from each was last applied.
 */
export const listChatsForGesture = Effect.fn('agents.list_chats_for_gesture')(function* (
  gestureId: number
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
        last_proposal_at: agent_chat_gestures.last_proposal_at,
        applied_at: agent_chat_gestures.applied_at
      })
      .from(agent_chat_gestures)
      .innerJoin(agent_chats, eq(agent_chats.id, agent_chat_gestures.chat_id))
      .where(eq(agent_chat_gestures.text_gesture_id, gestureId))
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
