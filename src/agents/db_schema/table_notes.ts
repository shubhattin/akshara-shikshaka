import { GestureSchema } from '~/tools/stroke_data/schemas';
import { zodTypeText } from './zod_type_text';

/**
 * Meaning the DDL cannot carry. `describe_schema.test.ts` fails when a table in
 * `src/db/schema.ts` has neither a note here nor an entry in `HIDDEN_TABLES` — add one with
 * every new table.
 */
export const TABLE_NOTES = new Map<string, string>([
  [
    'text_gestures',
    'One akṣara (text) in one script (script_id). Its strokes are in text_gesture_variants, one row per font; it is live for learners when one of them is current, else a draft. text_key = the akṣara in a script-neutral key, shared by the same akṣara across scripts and by its text_lessons. Its category and order come from the lesson with its key in each language (see gesture_text_key_lesson_category_join). agent_notes = admin notes on how to draw it, in any font.'
  ],
  [
    'text_gesture_variants',
    'How a gesture (text_gesture_id) is written in one font (font_family): ordered strokes in gestures. At most one row per gesture and font. font_family/font_size/text_center_offset = how the reference glyph is drawn behind the strokes on the 400×400 canvas. is_current = the variant learners practice, at most one per gesture; a gesture with no current variant is a draft that learners do not see. A variant with no drawn strokes was added but not drawn yet. revision = how many times this variant was saved (see text_gesture_revisions).'
  ],
  [
    'gesture_text_key_lesson_category_join',
    "Groups gestures by lesson category: which lesson_categories row each text_key (its gestures in every script) belongs to. At most one category per key per language (lang_id = the category's language). Follows the category of the key's lesson in that language, or set by hand for keys with no lesson. Gesture order in a category = that lesson's text_lessons.order (keys with no lesson are unordered)"
  ],
  [
    'text_lessons',
    'A lesson for one akṣara/text in one language (lang_id); text is written in base_word_script_id. Optional audio and category; order = position inside its category. revision = goes up by one every time its words or audio are saved'
  ],
  ['lesson_gestures', 'Lesson ↔ gesture links (lessons share the gestures of their text_key)'],
  [
    'lesson_categories',
    'Lesson and gesture groups per language (e.g. Svara, Vyanjana); sort by order'
  ],
  [
    'text_lesson_words',
    'Example words of a lesson, ordered by order, with their short English meaning (text_en) and optional picture and pronunciation audio'
  ],
  ['image_assets', 'Pictures (mostly AI generated) for lesson words; s3_key in the CDN bucket'],
  [
    'audio_assets',
    'Pronunciation audio (AI generated or recorded) for words and lessons; s3_key in the CDN bucket'
  ],
  [
    'user_gesture_recordings',
    'One practice attempt: a learner writing text in script_id. completed = finished every stroke. user_id = Better Auth user id, null for guests. text_gesture_variant_id + gesture_revision = the font variant and its revision (text_gesture_revisions.revision_no) practised and scored against; null for older attempts (or once the variant is deleted)'
  ],
  [
    'user_gesture_recording_vectors',
    'Per-stroke result of a practice attempt: index = stroke index, recorded_accuracy 0–1, recorded/drawn vectors are the compared feature vectors (not drawable points)'
  ],
  [
    'text_gesture_revisions',
    "Every saved version of a gesture's font variant (text_gesture_variant_id; text_gesture_id = its gesture): revision_no is counted per variant and matches text_gesture_variants.revision when it was saved (the highest is the saved one). font_family = the font it was saved in; versions from before variants existed may differ from their variant's font. source = initial (state before history was kept) | manual (saved in the editor) | agent (a Gesture Creator proposal applied; chat_id) | revert (an older version restored; reverted_from = that revision's id) | font (only the glyph font / size changed, by the bulk font tools) | copy (strokes copied from another font by \"+ Add font\", not yet adjusted for this glyph; such a variant is not trusted as a base or donor until saved again)"
  ],
  [
    'agent_chats',
    'One admin agent chat. agent_kind = general | gesture_creator | word_creator. focus_gesture_id = the one gesture a focused Gesture Creator chat works on (null for free chats), focus_font_family = in which font; batch runs are focused chats. focus_lesson_id = the one lesson a focused Word Creator chat finds words for (null otherwise); a chat is focused on a gesture or a lesson, never both. Their messages (agent_messages) are not described here: do not query them'
  ],
  [
    'agent_chat_gestures',
    'Every gesture a chat mentioned or proposed. last_proposal_at = when the chat last proposed strokes for it; applied_at = when one of those proposals was saved to the gesture'
  ],
  [
    'agent_chat_lessons',
    'Every lesson a chat mentioned or proposed words for. last_proposal_at = when the chat last proposed words for it; applied_at = when one of those proposals was saved to the lesson'
  ],
  [
    'agent_batches',
    "A mass run. kind = gesture (one focused Gesture Creator chat per gesture, its agent_batch_items) | word (one focused Word Creator chat per lesson, its word_batch_items) | image (one generated picture per lesson word, no chat, its word_image_jobs by batch_id); the other kinds' items are always empty. font_family, reference and reuse_config are only for gesture batches; word_config only for word batches; image_config only for image batches. auto_accept = a word batch's recommended words, or an image batch's pictures, were saved without a review. prompt = the first message of every run (empty for image batches); font_family = the font every run draws (null for old batches that mixed fonts); reference = none | saved (each run was shown the gesture's strokes saved in that font to critique); reuse_config = optional JSON settings for base-stroke reuse, zero-LLM sign transfer, and donor preferences; budget_usd = no run starts past this total cost; cancelled_at = the batch was cancelled"
  ],
  [
    'agent_batch_items',
    "One gesture of a batch in one font (font_family), its run and its review. status = queued | running | proposed (waits for review) | no_proposal | failed | applied | rejected | superseded (the gesture was saved another way in this font) | cancelled. based_on_revision = the text_gesture_variants.revision the proposal replaces (set when the run starts, reset when a newer chat proposal arrives; null when the gesture had no variant in this font); applied_revision = the revision it was saved as. reviewed_by (Better Auth user id) / reviewed_at = who accepted or rejected it, or saved the gesture another way (superseded), and when. cost = USD the run cost; error = why it failed or ended without a proposal; chat_id = the run's chat (null for sign-transfer items, whose tool_call_id is sign-transfer:<id> and cost 0)"
  ],
  [
    'word_batch_items',
    "One lesson (text_lesson_id) of a word batch, its run and its review. status = queued | running | proposed (waits for review) | no_proposal | failed | applied (words saved to the lesson) | rejected | superseded (the lesson's words were saved from another proposal) | cancelled. based_on_revision = the text_lessons.revision the proposal was made for; applied_revision = the lesson's revision once the words were saved; applied_word_ids = the text_lesson_words rows written then. reviewed_by (Better Auth user id) / reviewed_at = who accepted or rejected it, and when. cost = USD the run cost; error = why it failed or ended without a proposal; chat_id = the run's chat (null when no agent ran: tool_call_id is then sankhya-seed or plaque-fallback, and cost 0). Pictures made for its words: word_image_jobs by word_batch_item_id"
  ],
  [
    'openai_batches',
    "One batch of up to 40 pictures sent to OpenAI's Batch API (half price, done within 24 hours); its word_image_jobs (by openai_batch_local_id = id) may be from several agent_batches. status = submitting (not accepted by OpenAI yet) | validating | in_progress | finalizing | completed | failed | expired | cancelling | cancelled; a final one is only stored once its results are saved. openai_batch_id = OpenAI's id. request_count / completed_count / failed_count = pictures asked for, made, and refused; next_poll_at = when it is checked next; error = why it failed as a whole"
  ],
  [
    'word_image_jobs',
    'One picture generated for one lesson word (word_id), and its review. Exactly one origin: batch_id (an image batch), word_batch_item_id (a word a word batch proposed; word_id is null until that word is saved), or neither (queued for a single word). status = staged (waits to be sent with the next openai_batches) | queued (instant, waits for a slot) | submitted (at OpenAI) | processing | ready_for_review | applied (the picture was saved to the word) | rejected | failed | cancelled. transport = openai_batch (half price, slow) | instant. word_snapshot / text_en_snapshot / prompt_snapshot = what the picture was asked for. image_asset_id = the picture made (null once rejected); replaced_image_id = the picture the word had before; initial_image_id = the image_assets.id the word had when the job was started (not a foreign key; may be deleted by now). auto_apply = saved to the word without a review. cost = USD, 0 when the picture was copied from the same word in another lesson; error = why it failed or was not applied. reviewed_by = Better Auth user id'
  ]
]);

/** Tables the agent does not need to know about (chat messages are large and not data). */
export const HIDDEN_TABLES = new Set(['agent_messages']);

/** `table.column` → type of the JSON stored in it. */
export const JSONB_COLUMN_TYPES = new Map<string, string>([
  [
    'text_gesture_variants.gestures',
    `${zodTypeText(GestureSchema.array())} — points are raw [x, y] on a 400×400 canvas, width in canvas px, duration in ms. Never select this column to show strokes; embed a gesture preview instead`
  ],
  ['text_gesture_variants.text_center_offset', '[dx, dy] canvas px offset of the reference glyph'],
  [
    'text_gesture_revisions.gestures',
    'Same as text_gesture_variants.gestures, as saved in that version. Never select it to show strokes'
  ],
  ['text_gesture_revisions.text_center_offset', 'Same as text_gesture_variants.text_center_offset'],
  [
    'agent_batches.reuse_config',
    '{ reuse_base: boolean, sign_transfer: boolean, preferred_donor_bases?: Record<scriptId, baseText>, sign_donors?: Record<`${scriptId}:${sign}`, donorGestureId | null> } — part-reuse settings chosen when starting the batch (null on legacy batches)'
  ],
  [
    'agent_batches.word_config',
    "{ apply_mode: 'append' | 'replace', reuse_cross_lesson_media: boolean, create_plaque_if_empty: boolean, image_mode: 'none' | 'on_proposal', image_transport?: 'openai_batch' | 'instant' } — how a word batch saves its words; image_mode on_proposal = pictures of the recommended words are generated as soon as they are proposed, through image_transport (missing on older batches = openai_batch) (null on the other kinds)"
  ],
  [
    'agent_batches.image_config',
    "{ transport: 'openai_batch' | 'instant', reuse_cross_lesson_images: boolean, skip_plaques: boolean, lang_id?: number | null } — how an image batch makes its pictures (null on the other kinds)"
  ],
  [
    'word_batch_items.proposal',
    '{ ok, lesson_id, lesson_text, summary, no_words_reason?, words: { word, text_en, recommended, note?, is_letter_plaque?, already_in_lesson, in_dict, cross_lesson_match, warnings }[], errors, warnings } — the proposed words, best first'
  ],
  ['word_batch_items.applied_word_ids', 'number[] — text_lesson_words.id'],
  [
    'agent_batch_items.proposal',
    "{ gesture_id, uuid, text, script_id, font_family, font_size, text_center_offset, gestures (same shape as text_gesture_variants.gestures), summary } — the proposed gesture. proposal->>'summary' is the agent's summary; never select proposal->'gestures' to show strokes"
  ]
]);
