import { Effect } from 'effect';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  lesson_categories,
  gesture_text_key_lesson_category_join,
  text_gesture_variants,
  text_gestures,
  text_lessons
} from '~/db/schema';
import { dbRun } from '~/effect/database';
import { BadRequestError, ConflictError, NotFoundError } from '~/effect/errors';
import { transliterateTexts } from '~/lib/transliterateTexts.server';
import type { FontFamily } from '~/state/font_families';
import {
  fontAllowedForScript,
  fontLabel,
  parseFontFamily,
  pickDisplayVariant,
  sortGestureVariants
} from '~/state/font_scripts';
import { DEFAULT_GESTURE_CATEGORY_LANG_ID, get_script_from_id } from '~/state/lang_list';
import type { Gesture } from '~/tools/stroke_data/types';
import { baseTexts } from '~/agents/gesture_creator/base_strokes';
import type { HarnessBaseGesture } from '~/agents/gesture_creator/harness';
import { proposed_gesture_schema, type ProposedGesture } from '~/agents/gesture_creator/schemas';
import { saveGestureVariant } from '~/api/routers/text_gestures';
import { findAgentChat, loadAgentMessages } from './chat_store';
import {
  glyphForNewVariant,
  loadVariantSummaries,
  summarizeVariants,
  type VariantSummary
} from './gesture_variants';
import { isTrustedVariant, savedStrokeCount } from './stroke_count';

/** Gestures for the composer's `@` picker: every one, with a romanized form for search. */
export const listMentionableGestures = Effect.fn('agents.list_mentionable_gestures')(function* () {
  const listRows = dbRun('agents.list_mentionable_gestures', (client) =>
    client
      .select({
        id: text_gestures.id,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        category_id: lesson_categories.id,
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
  const [rows, variants] = yield* Effect.all([listRows, loadVariantSummaries()], {
    concurrency: 2
  });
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
  return rows.map((row, index) => ({
    ...row,
    /** Strokes of the font it is shown in */
    strokes: summarizeVariants(variants.get(row.id) ?? [], row.script_id).strokes,
    roman: roman[index]!
  }));
});

/** Rows of a gesture's own data (its category in the default language) with all its variants. */
const loadGesturesWithVariants = Effect.fn('agents.load_gestures')(function* (
  ids: readonly number[]
) {
  if (ids.length === 0) return [];
  const [gestures, variants] = yield* Effect.all(
    [
      dbRun('agents.load_gestures', (client) =>
        client
          .select({
            id: text_gestures.id,
            uuid: text_gestures.uuid,
            text: text_gestures.text,
            script_id: text_gestures.script_id,
            text_key: text_gestures.text_key,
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
          .where(inArray(text_gestures.id, [...ids]))
      ),
      dbRun('agents.load_gesture_variants', (client) =>
        client
          .select({
            id: text_gesture_variants.id,
            text_gesture_id: text_gesture_variants.text_gesture_id,
            font_family: text_gesture_variants.font_family,
            font_size: text_gesture_variants.font_size,
            text_center_offset: text_gesture_variants.text_center_offset,
            gestures: text_gesture_variants.gestures,
            revision: text_gesture_variants.revision,
            is_current: text_gesture_variants.is_current
          })
          .from(text_gesture_variants)
          .where(inArray(text_gesture_variants.text_gesture_id, [...ids]))
      )
    ],
    { concurrency: 2 }
  );
  return gestures.map((gesture) => ({
    gesture,
    variants: sortGestureVariants(
      variants.filter((variant) => variant.text_gesture_id === gesture.id),
      gesture.script_id
    )
  }));
});

type LoadedGesture = Effect.Success<ReturnType<typeof loadGesturesWithVariants>>[number];

/** A gesture in one of its fonts, with everything the harness and the apply dialog need. */
export type GestureForAgent = LoadedGesture['gesture'] & {
  /** False when the gesture has no variant in this font yet: the glyph is where it would start */
  variant_exists: boolean;
  variant_id: number | null;
  /** Learners practice this font */
  is_current: boolean;
  font_family: FontFamily;
  font_size: number;
  text_center_offset: [number, number];
  gestures: Gesture[];
  /** The variant's saved version; 0 when it does not exist yet */
  revision: number;
  /** No font of the gesture is current: learners do not see it */
  is_draft: boolean;
  /** Every font it has, in the order of its script's fonts */
  variants: VariantSummary[];
};

/** The gesture in `fontFamily`, or in the font it is shown in when none is asked. */
const gestureInFont = Effect.fn('agents.gesture_in_font')(function* (
  { gesture, variants }: LoadedGesture,
  fontFamily: FontFamily | null | undefined
) {
  const shown = pickDisplayVariant(variants, gesture.script_id);
  if (!shown) {
    return yield* Effect.fail(
      NotFoundError.make({
        resource: 'text_gesture_variant',
        message: `${gesture.text} (#${gesture.id}) has no font variant`
      })
    );
  }
  const base = {
    ...gesture,
    is_draft: !variants.some((variant) => variant.is_current),
    variants: variants.map((variant) => ({
      id: variant.id,
      font_family: variant.font_family,
      is_current: variant.is_current,
      strokes: variant.gestures.filter((stroke) => stroke.points.length > 0).length,
      revision: variant.revision
    }))
  };
  const variant = fontFamily
    ? variants.find((candidate) => candidate.font_family === fontFamily)
    : shown;
  if (variant) {
    const found: GestureForAgent = {
      ...base,
      variant_exists: true,
      variant_id: variant.id,
      is_current: variant.is_current,
      font_family: variant.font_family,
      font_size: variant.font_size,
      text_center_offset: variant.text_center_offset,
      gestures: variant.gestures,
      revision: variant.revision
    };
    return found;
  }
  if (!fontFamily || !fontAllowedForScript(fontFamily, gesture.script_id)) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: `${fontLabel(fontFamily ?? '')} is not one of the fonts of ${gesture.text}'s script`
      })
    );
  }
  const virtual: GestureForAgent = {
    ...base,
    ...(yield* glyphForNewVariant({
      text: gesture.text,
      script_id: gesture.script_id,
      font_family: fontFamily,
      shown
    })),
    variant_exists: false,
    variant_id: null,
    is_current: false,
    gestures: [],
    revision: 0
  };
  return virtual;
});

/**
 * One gesture in `fontFamily`, or without one in the font it is shown in (`pickDisplayVariant`).
 * A font its script allows but the gesture does not have yet comes back without strokes and with
 * the glyph a new variant would start with (`variant_exists: false`); nothing is created.
 */
export const getGestureForAgent = Effect.fn('agents.get_gesture')(function* (
  id: number,
  fontFamily?: FontFamily | null
) {
  const [loaded] = yield* loadGesturesWithVariants([id]);
  if (!loaded) {
    return yield* Effect.fail(
      NotFoundError.make({ resource: 'text_gesture', message: 'Gesture not found' })
    );
  }
  return yield* gestureInFont(loaded, fontFamily);
});

/** Like `getGestureForAgent` for several gestures; the ones that no longer exist are left out. */
export const getGesturesForAgent = Effect.fn('agents.get_gestures')(function* (
  ids: readonly number[],
  fontFamily?: FontFamily | null
) {
  const loaded = yield* loadGesturesWithVariants(ids);
  return yield* Effect.forEach(loaded, (gesture) => gestureInFont(gesture, fontFamily));
});

/** The saved version a gesture's variant is at, or null while it does not exist. */
export const savedRevision = (gesture: Pick<GestureForAgent, 'variant_exists' | 'revision'>) =>
  gesture.variant_exists ? gesture.revision : null;

/** A drawn variant of an akṣara another one may build on. */
type BaseVariant = {
  id: number;
  gesture_id: number;
  text: string;
  font_family: FontFamily;
  is_current: boolean;
};

/**
 * The strokes to build on: of the longest of `texts` that is drawn in the gesture's own font
 * (same-font only so strokes never bleed across different typeface shapes).
 */
export function pickBaseVariant<T extends BaseVariant>(
  drawn: readonly T[],
  texts: readonly string[],
  gesture: { script_id: number; font_family: string }
): T | null {
  const sameFont = drawn.filter((variant) => variant.font_family === gesture.font_family);
  for (const candidate of texts) {
    const match = sameFont.find((variant) => variant.text.normalize('NFC') === candidate);
    if (match) return match;
  }
  return null;
}

/**
 * The base akṣara a gesture builds on: the same script's gesture for its text without the
 * trailing vowel sign, anusvāra, visarga or nukta (का → क, క్షి → క్ష), longest first, with saved
 * strokes in the gesture's own font (never an unedited copy or another font).
 */
export const findBaseGesture = Effect.fn('agents.find_base_gesture')(function* (gesture: {
  id: number;
  text: string;
  script_id: number;
  font_family: string;
}) {
  const texts = baseTexts(gesture.text);
  if (texts.length === 0) return null;
  const fontFamily = parseFontFamily(gesture.font_family);
  if (!fontFamily) return null;
  const drawn = yield* dbRun('agents.find_base_gesture', (client) =>
    client
      .select({
        id: text_gesture_variants.id,
        gesture_id: text_gestures.id,
        uuid: text_gestures.uuid,
        text: text_gestures.text,
        script_id: text_gestures.script_id,
        font_family: text_gesture_variants.font_family,
        font_size: text_gesture_variants.font_size,
        text_center_offset: text_gesture_variants.text_center_offset,
        gestures: text_gesture_variants.gestures,
        is_current: text_gesture_variants.is_current
      })
      .from(text_gestures)
      .innerJoin(text_gesture_variants, eq(text_gesture_variants.text_gesture_id, text_gestures.id))
      .where(
        and(
          eq(text_gestures.script_id, gesture.script_id),
          eq(text_gesture_variants.font_family, fontFamily),
          inArray(text_gestures.text, texts),
          ne(text_gestures.id, gesture.id),
          sql`${savedStrokeCount} > 0`,
          isTrustedVariant
        )
      )
  );
  const picked = pickBaseVariant(drawn, texts, gesture);
  if (!picked) return null;
  const { gesture_id, is_current: _current, ...base } = picked;
  const found: HarnessBaseGesture = { ...base, id: gesture_id };
  return found;
});

/**
 * How many of these gestures will build on a base akṣara with saved strokes (for the batch
 * dialog), and the bases still missing strokes. With a font, only bases drawn in it count.
 */
export const countGesturesWithBase = Effect.fn('agents.count_gestures_with_base')(function* (
  ids: readonly number[],
  fontFamily?: FontFamily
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
            .innerJoin(
              text_gesture_variants,
              eq(text_gesture_variants.text_gesture_id, text_gestures.id)
            )
            .where(
              and(
                inArray(text_gestures.text, allTexts),
                fontFamily ? eq(text_gesture_variants.font_family, fontFamily) : undefined,
                sql`${savedStrokeCount} > 0`,
                isTrustedVariant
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
  /**
   * The saved version of the proposal's font the admin compared it with; null when the gesture
   * had no variant in that font (applying creates it).
   */
  expectedRevision: number | null;
  /** Show the gesture to learners in this font if it is still a draft */
  setCurrentIfNone?: boolean;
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
  // A focused chat's proposals are for its gesture and font only (checked again on apply).
  if (chat.focus_gesture_id !== null && proposal.gesture_id !== chat.focus_gesture_id) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That proposal is not for this chat’s gesture' })
    );
  }
  if (chat.focus_font_family !== null && proposal.font_family !== chat.focus_font_family) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'That proposal is not for this chat’s font' })
    );
  }
  return yield* saveProposal({
    proposal,
    chatId: input.chatId,
    toolCallId: input.toolCallId,
    userId: input.userId,
    replaceExisting: input.replaceExisting,
    expectedRevision: input.expectedRevision,
    setCurrentIfNone: input.setCurrentIfNone
  });
});

const sameGlyph = (
  a: Pick<GestureForAgent, 'font_size' | 'text_center_offset'>,
  b: Pick<ProposedGesture, 'font_size' | 'text_center_offset'>
) =>
  a.font_size === b.font_size &&
  a.text_center_offset[0] === b.text_center_offset[0] &&
  a.text_center_offset[1] === b.text_center_offset[1];

/**
 * Save a proposal's strokes to its gesture's variant in the font they were drawn in, as the agent
 * drew them. A variant that exists must still have the glyph they were drawn over (they would no
 * longer fit), and its strokes are only replaced when the admin agreed to. One that does not exist
 * yet is created with the proposal's own glyph.
 */
export const saveProposal = Effect.fn('agents.save_proposal')(function* (input: {
  proposal: ProposedGesture;
  chatId: string | null;
  toolCallId: string | null;
  userId: string;
  replaceExisting: boolean;
  /** The variant's version the proposal replaces; null to create the variant */
  expectedRevision: number | null;
  setCurrentIfNone?: boolean;
  batchItemId?: number;
}) {
  const { proposal } = input;
  const fontFamily = parseFontFamily(proposal.font_family);
  if (!fontFamily) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: `${fontLabel(proposal.font_family)} is no longer a gesture font. Ask the agent to retrace it.`
      })
    );
  }
  const current = yield* getGestureForAgent(proposal.gesture_id, fontFamily);
  if (current.uuid !== proposal.uuid) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'The gesture was replaced since the proposal' })
    );
  }
  if (current.variant_exists) {
    if (input.expectedRevision === null) {
      return yield* Effect.fail(
        ConflictError.make({
          message: `${current.text} got a ${fontLabel(fontFamily)} variant meanwhile (now v${current.revision}). Compare it before applying.`
        })
      );
    }
    if (!sameGlyph(current, proposal)) {
      return yield* Effect.fail(
        BadRequestError.make({
          message:
            'The glyph size or position changed since this was drawn. Ask the agent to retrace it.'
        })
      );
    }
    const hasSaved = current.gestures.some((g) => g.points.length > 0);
    if (hasSaved && !input.replaceExisting) {
      return yield* Effect.fail(
        BadRequestError.make({
          message: 'This gesture already has strokes; confirm replacing them'
        })
      );
    }
  }
  const saved = yield* saveGestureVariant({
    id: current.id,
    uuid: current.uuid,
    gestures: proposal.gestures,
    fontFamily,
    fontSize: proposal.font_size,
    textCenterOffset: proposal.text_center_offset,
    // a version that is gone (its variant was deleted) fails there instead of coming back
    expectedRevision: input.expectedRevision,
    setCurrentIfNone: input.setCurrentIfNone,
    provenance: {
      source: 'agent',
      userId: input.userId,
      chatId: input.chatId,
      toolCallId: input.toolCallId,
      batchItemId: input.batchItemId
    }
  });
  return {
    applied: true as const,
    gesture_id: current.id,
    font_family: fontFamily,
    revision: saved.revision,
    /** The proposal added this font to the gesture */
    created: saved.created
  };
});
