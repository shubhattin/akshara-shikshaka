import { Effect } from 'effect';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  lesson_categories,
  gesture_text_key_lesson_category_join,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun } from '~/effect/database';
import { BadRequestError, NotFoundError } from '~/effect/errors';
import { transliterateTexts } from '~/lib/transliterateTexts.server';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID, get_script_from_id } from '~/state/lang_list';
import { baseTexts } from '~/agents/gesture_creator/base_strokes';
import type { HarnessBaseGesture } from '~/agents/gesture_creator/harness';
import { proposed_gesture_schema, type ProposedGesture } from '~/agents/gesture_creator/schemas';
import { editTextGestureData } from '~/api/routers/text_gestures';
import { findAgentChat, loadAgentMessages } from './chat_store';
import { savedStrokeCount } from './stroke_count';

/** Gestures for the composer's `@` picker: every one, with a romanized form for search. */
export const listMentionableGestures = Effect.fn('agents.list_mentionable_gestures')(function* () {
  const rows = yield* dbRun('agents.list_mentionable_gestures', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        category_id: lesson_categories.id,
        category: lesson_categories.name,
        strokes: savedStrokeCount
      })
      .from(text_gestures)
      // agents see the categories of the default language
      .leftJoin(
        gesture_text_key_lesson_category_join,
        and(
          eq(gesture_text_key_lesson_category_join.gesture_text_key, text_gestures.text_key),
          eq(gesture_text_key_lesson_category_join.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
        )
      )
      .leftJoin(
        lesson_categories,
        eq(lesson_categories.id, gesture_text_key_lesson_category_join.lesson_category_id)
      )
      // a gesture's order in its category is its lesson's
      .leftJoin(
        text_lessons,
        and(
          eq(text_lessons.text_key, text_gestures.text_key),
          eq(text_lessons.category_id, gesture_text_key_lesson_category_join.lesson_category_id)
        )
      )
      .orderBy(
        asc(text_gestures.script_id),
        asc(lesson_categories.order),
        sql`${text_lessons.order} ASC NULLS LAST`,
        asc(text_gestures.id)
      )
  );
  // Romanize per script in one batch each, so "ka" finds क, క and ಕ.
  const byScript = new Map<number, number[]>();
  rows.forEach((row, index) =>
    byScript.set(row.script_id, [...(byScript.get(row.script_id) ?? []), index])
  );
  const roman = Array.from({ length: rows.length }, () => '');
  yield* Effect.forEach(
    [...byScript],
    ([scriptId, indexes]) =>
      Effect.promise(async () => {
        const script = get_script_from_id(scriptId);
        if (!script) return;
        const out = await transliterateTexts(
          indexes.map((i) => rows[i]!.text),
          script,
          'Normal'
        );
        indexes.forEach((i, k) => (roman[i] = out[k] ?? ''));
      }),
    { concurrency: 'unbounded' }
  );
  return rows.map((row, index) => ({ ...row, roman: roman[index]! }));
});

/** One gesture with everything the harness and the apply dialog need. */
export const getGestureForAgent = Effect.fn('agents.get_gesture')(function* (id: number) {
  const [row] = yield* dbRun('agents.get_gesture', (client) =>
    client
      .select({
        id: text_gestures.id,
        uuid: text_gestures.uuid,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        font_family: text_gestures.font_family,
        font_size: text_gestures.font_size,
        text_center_offset: text_gestures.text_center_offset,
        gestures: text_gestures.gestures,
        text_key: text_gestures.text_key,
        revision: text_gestures.revision,
        review_status: text_gestures.review_status,
        review_note: text_gestures.review_note,
        agent_notes: text_gestures.agent_notes,
        updated_at: text_gestures.updated_at,
        category: lesson_categories.name
      })
      .from(text_gestures)
      // agents see the categories of the default language
      .leftJoin(
        gesture_text_key_lesson_category_join,
        and(
          eq(gesture_text_key_lesson_category_join.gesture_text_key, text_gestures.text_key),
          eq(gesture_text_key_lesson_category_join.lang_id, DEFAULT_GESTURE_CATEGORY_LANG_ID)
        )
      )
      .leftJoin(
        lesson_categories,
        eq(lesson_categories.id, gesture_text_key_lesson_category_join.lesson_category_id)
      )
      .where(eq(text_gestures.id, id))
      .limit(1)
  );
  if (!row) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture', message: 'Gesture not found' })
    );
  }
  return row;
});

/**
 * The base akṣara a gesture builds on: the same script's gesture for its text without the
 * trailing vowel sign, anusvāra, visarga or nukta (का → क, క్షి → క్ష), longest first, with saved
 * strokes. Approved ones come first; ones marked needs work are never used.
 */
export const findBaseGesture = Effect.fn('agents.find_base_gesture')(function* (gesture: {
  id: number;
  text: string;
  script_id: number;
}) {
  const texts = baseTexts(gesture.text);
  if (texts.length === 0) return null;
  const rows = yield* dbRun('agents.find_base_gesture', (client) =>
    client
      .select({
        id: text_gestures.id,
        uuid: text_gestures.uuid,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        font_family: text_gestures.font_family,
        font_size: text_gestures.font_size,
        text_center_offset: text_gestures.text_center_offset,
        gestures: text_gestures.gestures,
        review_status: text_gestures.review_status
      })
      .from(text_gestures)
      .where(
        and(
          eq(text_gestures.script_id, gesture.script_id),
          inArray(text_gestures.text, texts),
          ne(text_gestures.review_status, 'needs_work'),
          ne(text_gestures.id, gesture.id)
        )
      )
  );
  const usable = rows
    .filter((row) => row.gestures.some((g) => g.points.length > 0))
    .sort(
      (a, b) =>
        texts.indexOf(a.text) - texts.indexOf(b.text) ||
        Number(b.review_status === 'approved') - Number(a.review_status === 'approved') ||
        a.id - b.id
    );
  const base: HarnessBaseGesture | null = usable[0] ?? null;
  return base;
});

/**
 * How many of these gestures will build on a base akṣara with saved strokes (for the batch
 * dialog), and the bases still missing strokes.
 */
export const countGesturesWithBase = Effect.fn('agents.count_gestures_with_base')(function* (
  ids: readonly number[]
) {
  const none: string[] = [];
  if (ids.length === 0) return { with_base: 0, needs_base: 0, missing: none };
  const gestures = yield* dbRun('agents.count_gestures_with_base.gestures', (client) =>
    client
      .select({ text: text_gestures.text, script_id: text_gestures.script_id })
      .from(text_gestures)
      .where(inArray(text_gestures.id, [...ids]))
  );
  const wanted = gestures.map((g) => ({ ...g, texts: baseTexts(g.text) }));
  const allTexts = [...new Set(wanted.flatMap((g) => g.texts))];
  const bases =
    allTexts.length === 0
      ? []
      : yield* dbRun('agents.count_gestures_with_base.bases', (client) =>
          client
            .select({ text: text_gestures.text, script_id: text_gestures.script_id })
            .from(text_gestures)
            .where(
              and(
                inArray(text_gestures.text, allTexts),
                ne(text_gestures.review_status, 'needs_work'),
                sql`${savedStrokeCount} > 0`
              )
            )
        );
  const ready = new Set(bases.map((b) => `${b.script_id}|${b.text}`));
  const needing = wanted.filter((g) => g.texts.length > 0);
  const withBase = needing.filter((g) => g.texts.some((t) => ready.has(`${g.script_id}|${t}`)));
  const missing = new Set(needing.filter((g) => !withBase.includes(g)).map((g) => g.texts.at(-1)!));
  return { with_base: withBase.length, needs_base: needing.length, missing: [...missing] };
});

/**
 * Save a proposal to its gesture. The strokes come from the stored chat (what the agent
 * proposed), never from the client; replacing saved strokes needs an explicit yes.
 */
export const applyProposedGesture = Effect.fn('agents.apply_gesture')(function* (input: {
  chatId: string;
  toolCallId: string;
  userId: string;
  replaceExisting: boolean;
  /** The saved version the admin compared the proposal with. */
  expectedRevision: number;
}) {
  const chat = yield* findAgentChat(input.chatId);
  if (chat.agent_kind !== 'gesture_creator') {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'This chat does not create gestures' })
    );
  }
  const messages = yield* loadAgentMessages(input.chatId);
  const part = messages
    .flatMap((message) => message.parts)
    .find((p) => p.type === 'tool-propose_gesture' && p.toolCallId === input.toolCallId);
  if (
    !part ||
    part.type !== 'tool-propose_gesture' ||
    part.state !== 'output-available' ||
    !part.output.ok
  ) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That proposal is not in this chat' })
    );
  }
  const parsed = proposed_gesture_schema.safeParse(part.output.proposal);
  if (!parsed.success) {
    return yield* Effect.fail(BadRequestError.make({ message: 'The proposal is malformed' }));
  }
  const proposal = parsed.data;
  // A focused chat's proposals are for its gesture only (the tools refuse others, checked again).
  if (chat.focus_gesture_id !== null && proposal.gesture_id !== chat.focus_gesture_id) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That proposal is not for this chat’s gesture' })
    );
  }
  return yield* saveProposal({
    proposal,
    chatId: input.chatId,
    toolCallId: input.toolCallId,
    userId: input.userId,
    replaceExisting: input.replaceExisting,
    expectedRevision: input.expectedRevision
  });
});

/**
 * Save a proposal's strokes to its gesture, as the agent drew them: refused when the gesture was
 * replaced or its glyph moved since (the strokes would no longer fit), and when it has strokes
 * the admin did not agree to replace.
 */
export const saveProposal = Effect.fn('agents.save_proposal')(function* (input: {
  proposal: ProposedGesture;
  chatId: string | null;
  toolCallId: string | null;
  userId: string;
  replaceExisting: boolean;
  expectedRevision: number;
  batchItemId?: number;
}) {
  const { proposal } = input;
  const current = yield* getGestureForAgent(proposal.gesture_id);
  if (current.uuid !== proposal.uuid) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'The gesture was replaced since the proposal' })
    );
  }
  const sameGlyph =
    current.font_family === proposal.font_family &&
    current.font_size === proposal.font_size &&
    current.text_center_offset[0] === proposal.text_center_offset[0] &&
    current.text_center_offset[1] === proposal.text_center_offset[1];
  if (!sameGlyph) {
    return yield* Effect.fail(
      BadRequestError.make({
        message:
          'The glyph font, size or position changed since this was drawn. Ask the agent to retrace it.'
      })
    );
  }
  const hasSaved = current.gestures.some((g) => g.points.length > 0);
  if (hasSaved && !input.replaceExisting) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'This gesture already has strokes; confirm replacing them' })
    );
  }
  const saved = yield* editTextGestureData({
    id: current.id,
    uuid: current.uuid,
    gestures: proposal.gestures,
    fontFamily: current.font_family,
    fontSize: current.font_size,
    textCenterOffset: current.text_center_offset,
    expectedRevision: input.expectedRevision,
    provenance: {
      source: 'agent',
      userId: input.userId,
      chatId: input.chatId,
      toolCallId: input.toolCallId,
      batchItemId: input.batchItemId
    }
  });
  return { applied: true as const, gesture_id: current.id, revision: saved.revision };
});
