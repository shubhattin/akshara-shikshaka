import { relations, sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  timestamp,
  uuid,
  serial,
  jsonb,
  index,
  smallint,
  integer,
  primaryKey,
  unique,
  uniqueIndex,
  varchar,
  pgEnum,
  foreignKey,
  real,
  boolean,
  check
} from 'drizzle-orm/pg-core';
import { DEFAULT_FONT_SIZE, type FontFamily } from '~/state/font_families';
import type { Gesture } from '~/tools/stroke_data/types';
import type { AgentModelId } from '~/agents/models';
import type { AgentKind } from '~/agents/agent_kinds';
import type { AgentMessageMetadata, AgentUIMessage } from '~/agents/ui_message';
import type { RevisionSource } from '~/agents/gesture_review';
import type { BatchItemStatus, BatchReference, BatchReuseConfig } from '~/agents/batch';
import type { ProposedGesture } from '~/agents/gesture_creator/schemas';
import type {
  ImageBatchConfig,
  ImageTransport,
  OpenAiBatchStatus,
  WordImageJobStatus
} from '~/agents/image_batch';
import type { BatchKind, WordBatchConfig } from '~/agents/word_batch';
import type { ProposeLessonWordsOutput } from '~/agents/word_creator/schemas';
import type { OPENAI_BATCH_IMAGE_MODEL } from '~/effect/openai_batch';

/** One akṣara of one script. Its strokes and glyph live in `text_gesture_variants`, one per font. */
export const text_gestures = pgTable(
  'text_gestures',
  {
    id: serial().primaryKey(),
    uuid: uuid().notNull().defaultRandom(),
    text: text().notNull(),
    text_key: text().notNull(),
    // for searching across multiple scripts for the same akshara
    created_at: timestamp().notNull().defaultNow(),
    updated_at: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
    script_id: smallint().notNull(),
    // no order of its own: a gesture takes the order of its key's lesson in each language
    /** Admin-kept notes the Gesture Creator reads in chats focused on this gesture. */
    agent_notes: text().notNull().default('')
  },
  (table) => [
    index('text_gestures_text_key_idx').on(table.text_key),
    unique('text_gestures_text_script_id_unique').on(table.text, table.script_id)
  ]
);

/** How a gesture is written in one font: its strokes and the glyph drawn behind them. */
export const text_gesture_variants = pgTable(
  'text_gesture_variants',
  {
    id: serial().primaryKey(),
    text_gesture_id: integer()
      .notNull()
      .references(() => text_gestures.id, { onDelete: 'cascade' }),
    /** One of the script's gesture fonts (`fontsForScript`); no default, as it depends on the script. */
    font_family: text().notNull().$type<FontFamily>(),
    font_size: smallint().notNull().default(DEFAULT_FONT_SIZE),
    text_center_offset: jsonb().$type<[number, number]>().notNull().default([0, 0]),
    gestures: jsonb().$type<Gesture[]>().notNull().default([]),
    /** Bumped on every save; writers pass the revision they saw, so no save silently overwrites another. */
    revision: integer().notNull().default(1),
    /**
     * The variant learners practice, at most one per gesture. A gesture with none is a draft:
     * `/learn` shows it as if it did not exist. The current variant can't be deleted.
     */
    is_current: boolean().notNull().default(false),
    created_at: timestamp().notNull().defaultNow(),
    updated_at: timestamp()
      .notNull()
      .$onUpdate(() => new Date())
  },
  (table) => [
    unique('text_gesture_variants_gesture_font_unique').on(
      table.text_gesture_id,
      table.font_family
    ),
    index('text_gesture_variants_gesture_id_idx').on(table.text_gesture_id),
    uniqueIndex('text_gesture_variants_one_current_idx')
      .on(table.text_gesture_id)
      .where(sql`${table.is_current} = true`)
  ]
);

/** Every saved version of a variant's strokes and glyph, newest `revision_no` = the saved one. */
export const text_gesture_revisions = pgTable(
  'text_gesture_revisions',
  {
    id: serial().primaryKey(),
    text_gesture_id: integer()
      .notNull()
      .references(() => text_gestures.id, { onDelete: 'cascade' }),
    /** The variant this is a version of; versions are numbered per variant. */
    text_gesture_variant_id: integer().notNull(),
    /** `text_gesture_variants.revision` this version was saved as. */
    revision_no: integer().notNull(),
    gestures: jsonb().$type<Gesture[]>().notNull(),
    font_family: text().notNull().$type<FontFamily>(),
    font_size: smallint().notNull(),
    text_center_offset: jsonb().$type<[number, number]>().notNull(),
    source: text().notNull().$type<RevisionSource>(),
    /** The chat whose proposal was applied (`source = 'agent'`). */
    chat_id: text().references(() => agent_chats.id, { onDelete: 'set null' }),
    tool_call_id: text(),
    /** The revision restored (`source = 'revert'`). */
    reverted_from: integer(),
    /** Better Auth user id; null for the backfilled initial versions. */
    user_id: text(),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    // named by hand: the generated name is over Postgres's 63 characters, so every push would
    // find a differently named (truncated) constraint and recreate it
    foreignKey({
      name: 'text_gesture_revisions_variant_id_fk',
      columns: [table.text_gesture_variant_id],
      foreignColumns: [text_gesture_variants.id]
    }).onDelete('cascade'),
    unique('text_gesture_revisions_variant_revision_unique').on(
      table.text_gesture_variant_id,
      table.revision_no
    ),
    index('text_gesture_revisions_gesture_id_idx').on(table.text_gesture_id),
    index('text_gesture_revisions_chat_id_idx').on(table.chat_id)
  ]
);

export const text_lessons = pgTable(
  'text_lessons',
  {
    id: serial().primaryKey(),
    uuid: uuid().notNull().defaultRandom(),
    lang_id: smallint().notNull(),
    base_word_script_id: smallint().notNull(),
    // ^ script in which the words are stored, used for transliteration
    // it is the script used for writing those words
    text: text().notNull(),
    // ^ will be in the base_word_script_id script
    text_key: text().notNull(),
    created_at: timestamp().notNull().defaultNow(),
    updated_at: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
    audio_id: integer().references(() => audio_assets.id, { onDelete: 'set null' }),
    // optional audio for the lesson, eg :- when no words for the "text",
    category_id: integer().references(() => lesson_categories.id, { onDelete: 'set null' }),
    order: smallint(),
    // order is "nullable" for text lessons
    // and should be handled accordingly in the UI and backend
    /** Bumped on every save of its words / audio; savers pass the revision they saw (see `updateTextLesson`). */
    revision: integer().notNull().default(1)
  },
  (table) => [
    index('text_lessons_text_key_idx').on(table.text_key),
    unique('text_lessons_text_lang_id_unique').on(table.text, table.lang_id)
  ]
);

// A text lesson will have multiple gestures connected to it. But as other text lessons can alsp access the same gestures
// So we need to join table for the M2M relationship between text_gestures and text_lessons

// for many-to-many relationship between text_gestures and text_lessons
export const lesson_gestures = pgTable(
  'lesson_gestures',
  {
    text_gesture_id: integer()
      .notNull()
      .references(() => text_gestures.id, { onDelete: 'cascade' }),
    text_lesson_id: integer()
      .notNull()
      .references(() => text_lessons.id, { onDelete: 'cascade' })
  },
  (table) => [primaryKey({ columns: [table.text_gesture_id, table.text_lesson_id] })]
);

export const lesson_categories = pgTable('lesson_categories', {
  id: serial().primaryKey(),
  name: text().notNull(),
  lang_id: smallint().notNull(),
  order: smallint().notNull(), // order is not nullable for lesson categories
  created_at: timestamp().notNull().defaultNow(),
  updated_at: timestamp()
    .notNull()
    .$onUpdate(() => new Date())
});

// Gestures are grouped by the lesson categories, matched by `text_key` (same key for every
// script). A key is in at most one category per language; `lang_id` mirrors the category's
// language so the database enforces that. When the key has a lesson in that language, this row
// follows the lesson's category (none when the lesson is uncategorized) and the gestures take
// the lesson's order; keys without a lesson are placed here directly and stay unordered.
export const gesture_text_key_lesson_category_join = pgTable(
  'gesture_text_key_lesson_category_join',
  {
    id: serial().primaryKey(),
    gesture_text_key: text().notNull(),
    lesson_category_id: integer().notNull(),
    lang_id: smallint().notNull()
  },
  (table) => [
    foreignKey({
      name: 'gtk_lc_join_category_fk',
      columns: [table.lesson_category_id],
      foreignColumns: [lesson_categories.id]
    }).onDelete('cascade'),
    unique('gesture_text_key_lesson_category_join_key_lang_unique').on(
      table.gesture_text_key,
      table.lang_id
    ),
    index('gesture_text_key_lesson_category_join_category_idx').on(table.lesson_category_id)
  ]
);

export const text_lesson_words = pgTable('text_lesson_words', {
  id: serial().primaryKey(),
  text_lesson_id: integer()
    .notNull()
    .references(() => text_lessons.id, { onDelete: 'cascade' }),
  // ^ auto delete on text lessons deletion
  word: text().notNull(),
  text_en: text().notNull(),
  // ^ short English meaning of the word, a few comma separated ones only when needed
  order: smallint().notNull(),
  created_at: timestamp().notNull().defaultNow(),
  updated_at: timestamp()
    .notNull()
    .$onUpdate(() => new Date()),
  image_id: integer().references(() => image_assets.id, { onDelete: 'set null' }),
  audio_id: integer().references(() => audio_assets.id, { onDelete: 'set null' })
});

export const image_assets = pgTable('image_assets', {
  id: serial().primaryKey(),
  description: varchar('description', { length: 150 }).notNull().default(''),
  width: smallint().notNull().default(256),
  height: smallint().notNull().default(256),
  s3_key: text().notNull(),
  created_at: timestamp().notNull().defaultNow(),
  updated_at: timestamp()
    .notNull()
    .$onUpdate(() => new Date())
});

export const image_asset_type_enum = pgEnum('image_asset_type_enum', ['ai_generated', 'recorded']);
export const audio_assets = pgTable(
  'audio_assets',
  {
    id: serial().primaryKey(),
    description: varchar('description', { length: 150 }).notNull().default(''),
    lang_id: smallint(), // optional language id for the audio like for words and pronunciation specific to a language
    s3_key: text().notNull(),
    type: image_asset_type_enum().notNull().default('ai_generated'),
    created_at: timestamp().notNull().defaultNow(),
    updated_at: timestamp()
      .notNull()
      .$onUpdate(() => new Date())
  },
  (table) => [index('audio_assets_type_idx').on(table.type)]
);

export const user_gesture_recordings = pgTable(
  'user_gesture_recordings',
  {
    id: serial().primaryKey(),
    text: text().notNull(),
    script_id: smallint().notNull(),
    completed: boolean().notNull().default(false),
    user_id: text(),
    /**
     * The font variant the attempt was practised (and scored) against; null for attempts recorded
     * before this was kept, or once that variant is deleted.
     */
    text_gesture_variant_id: integer(),
    /** That variant's `revision` (a `text_gesture_revisions.revision_no`) when it was practised. */
    gesture_revision: integer(),
    created_at: timestamp().notNull().defaultNow()
  },
  (table) => [
    // named by hand: the generated name is over Postgres's 63 characters
    foreignKey({
      name: 'user_gesture_recordings_variant_id_fk',
      columns: [table.text_gesture_variant_id],
      foreignColumns: [text_gesture_variants.id]
    }).onDelete('set null'),
    // deleting a variant nulls its recordings' reference: look them up without a scan
    index('user_gesture_recordings_variant_id_idx').on(table.text_gesture_variant_id),
    index('user_gesture_recordings_script_created_at_idx').on(table.script_id, table.created_at),
    index('user_gesture_recordings_text_script_created_at_idx').on(
      table.text,
      table.script_id,
      table.created_at
    ),
    index('user_gesture_recordings_completed_created_at_idx').on(table.completed, table.created_at),
    index('user_gesture_recordings_user_id_created_at_idx').on(table.user_id, table.created_at)
  ]
);

export const user_gesture_recording_vectors = pgTable(
  'user_gesture_recording_vectors',
  {
    id: serial().primaryKey(),
    user_gesture_recording_id: integer().notNull(),
    index: smallint().notNull(),
    recorded_vector: real().array().notNull(),
    drawn_vector: real().array().notNull(),
    recorded_accuracy: real().notNull(),
    match_label: boolean()
  },
  (table) => [
    foreignKey({
      name: 'user_gesture_recording_points_id_fk',
      columns: [table.user_gesture_recording_id],
      foreignColumns: [user_gesture_recordings.id]
    }).onDelete('cascade'),
    index('user_gesture_recording_vectors_recording_id_idx').on(table.user_gesture_recording_id)
  ]
);

/** One admin agent conversation (`/admin/agents/$chatId`). */
export const agent_chats = pgTable(
  'agent_chats',
  {
    /** Same id `useChat` uses on the client. */
    id: text().primaryKey(),
    /** Model of the latest turn; can change mid-chat. */
    model: text().notNull().$type<AgentModelId>(),
    /** Which agent the chat talks to; fixed when the chat is created. */
    agent_kind: text().notNull().default('general').$type<AgentKind>(),
    /**
     * A focused chat works on this one gesture only (Gesture Creator); fixed when the chat is
     * created. Null for free chats.
     */
    focus_gesture_id: integer().references(() => text_gestures.id, { onDelete: 'cascade' }),
    /** The font of the focused gesture the chat works on (its variant may not exist yet). */
    focus_font_family: text().$type<FontFamily>(),
    /**
     * A focused chat works on the words of this one lesson only (Word Creator); fixed when the
     * chat is created. Null for free chats.
     */
    focus_lesson_id: integer().references(() => text_lessons.id, { onDelete: 'cascade' }),
    title: text().notNull().default(''),
    /** Better Auth user id of the admin who started the chat. */
    user_id: text().notNull(),
    /** True while a reply is streaming for this chat (possibly in the background). */
    streaming: boolean().notNull().default(false),
    /**
     * When the streaming reply started. A function killed mid-reply never clears `streaming`;
     * one older than the longest function run is treated as over.
     */
    streaming_started_at: timestamp({ withTimezone: true }),
    /** Set by an explicit Stop; the streaming reply (on whichever instance) polls it and aborts. */
    stop_requested_at: timestamp({ withTimezone: true }),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Bumped on every turn; sorts the sidebar. */
    updated_at: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('agent_chats_updated_at_idx').on(table.updated_at),
    index('agent_chats_focus_gesture_id_idx').on(table.focus_gesture_id),
    index('agent_chats_focus_lesson_id_idx').on(table.focus_lesson_id),
    check(
      'agent_chats_focus_only_creator',
      sql`${table.focus_gesture_id} is null or ${table.agent_kind} = 'gesture_creator'`
    ),
    check(
      'agent_chats_focus_font_requires_gesture',
      sql`${table.focus_font_family} is null or ${table.focus_gesture_id} is not null`
    ),
    check(
      'agent_chats_focus_lesson_only_word_creator',
      sql`${table.focus_lesson_id} is null or ${table.agent_kind} = 'word_creator'`
    ),
    check(
      'agent_chats_at_most_one_focus',
      sql`${table.focus_gesture_id} is null or ${table.focus_lesson_id} is null`
    )
  ]
);

/**
 * Full UI messages: text, reasoning, and every tool call with its input and output. Gesture
 * previews are stored as ids only (see `~/agents/gesture_embed`).
 */
export const agent_messages = pgTable(
  'agent_messages',
  {
    id: text().primaryKey(),
    chat_id: text()
      .notNull()
      .references(() => agent_chats.id, { onDelete: 'cascade' }),
    role: text().notNull().$type<AgentUIMessage['role']>(),
    /** `UIMessage.parts`, stored as-is (validated against the tools before every turn). */
    parts: jsonb().notNull().$type<AgentUIMessage['parts']>(),
    metadata: jsonb().$type<AgentMessageMetadata>(),
    /** Order within the chat. */
    position: integer().notNull(),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (table) => [index('agent_messages_chat_id_position_idx').on(table.chat_id, table.position)]
);

/** Every gesture a chat mentioned or proposed (free and focused chats alike). */
export const agent_chat_gestures = pgTable(
  'agent_chat_gestures',
  {
    chat_id: text()
      .notNull()
      .references(() => agent_chats.id, { onDelete: 'cascade' }),
    text_gesture_id: integer()
      .notNull()
      .references(() => text_gestures.id, { onDelete: 'cascade' }),
    first_seen_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    last_proposal_at: timestamp({ withTimezone: true }),
    applied_at: timestamp({ withTimezone: true })
  },
  (table) => [
    primaryKey({ columns: [table.chat_id, table.text_gesture_id] }),
    index('agent_chat_gestures_gesture_idx').on(table.text_gesture_id)
  ]
);

/** Every lesson a chat mentioned or proposed words for (free and focused chats alike). */
export const agent_chat_lessons = pgTable(
  'agent_chat_lessons',
  {
    chat_id: text()
      .notNull()
      .references(() => agent_chats.id, { onDelete: 'cascade' }),
    text_lesson_id: integer()
      .notNull()
      .references(() => text_lessons.id, { onDelete: 'cascade' }),
    first_seen_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    last_proposal_at: timestamp({ withTimezone: true }),
    applied_at: timestamp({ withTimezone: true })
  },
  (table) => [
    primaryKey({ columns: [table.chat_id, table.text_lesson_id] }),
    index('agent_chat_lessons_lesson_idx').on(table.text_lesson_id)
  ]
);

/**
 * A mass run, queued through QStash: one focused chat of a creator agent per gesture
 * (`agent_batch_items`) or per lesson (`word_batch_items`), or one generated picture per lesson word
 * (`word_image_jobs`), depending on `kind`.
 */
export const agent_batches = pgTable('agent_batches', {
  id: serial().primaryKey(),
  /** Which items the batch has; every query of one kind filters by it. */
  kind: text().notNull().default('gesture').$type<BatchKind>(),
  title: text().notNull().default(''),
  /** Better Auth user id of the admin who started it. */
  user_id: text().notNull(),
  /** The agents' model, or the image model of an image batch. */
  model: text().notNull().$type<AgentModelId | typeof OPENAI_BATCH_IMAGE_MODEL>(),
  /** The first message of every run's chat; empty for image batches (each job has its own). */
  prompt: text().notNull(),
  reference: text().notNull().default('none').$type<BatchReference>(),
  /** The font every run draws; null only for older batches whose items mixed fonts. */
  font_family: text().$type<FontFamily>(),
  /** Optional part-reuse settings (base reuse, sign transfer, donor preferences). */
  reuse_config: jsonb().$type<BatchReuseConfig>(),
  /**
   * Word batches: a run's recommended words are saved to the lesson without a review. Image
   * batches: so is each picture to its word.
   */
  auto_accept: boolean().notNull().default(false),
  /** Word batches: how accepted words are saved; null for the other kinds. */
  word_config: jsonb().$type<WordBatchConfig>(),
  /** Image batches: how the pictures are made; null for the other kinds. */
  image_config: jsonb().$type<ImageBatchConfig>(),
  parallelism: smallint().notNull(),
  /** No run starts once the batch has cost this much (USD). */
  budget_usd: real(),
  /** Runs not started yet are skipped; running ones are asked to stop. */
  cancelled_at: timestamp({ withTimezone: true }),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow()
});

/** One gesture (in one font) of a batch: its run, its proposal (kept even if the chat is deleted), its review. */
export const agent_batch_items = pgTable(
  'agent_batch_items',
  {
    id: serial().primaryKey(),
    batch_id: integer()
      .notNull()
      .references(() => agent_batches.id, { onDelete: 'cascade' }),
    text_gesture_id: integer()
      .notNull()
      .references(() => text_gestures.id, { onDelete: 'cascade' }),
    /** The font the run draws: the proposal is saved to the gesture's variant in it. */
    font_family: text().notNull().$type<FontFamily>(),
    status: text().notNull().default('queued').$type<BatchItemStatus>(),
    /** The run's focused chat (reused when a run is retried). */
    chat_id: text().references(() => agent_chats.id, { onDelete: 'set null' }),
    /** The `propose_gesture` call the proposal came from. */
    tool_call_id: text(),
    proposal: jsonb().$type<ProposedGesture>(),
    /**
     * `text_gesture_variants.revision` when the run started: the version the proposal replaces.
     * Null when the gesture had no variant in this font: the proposal creates it.
     */
    based_on_revision: integer(),
    /** The revision the proposal was saved as (applied). */
    applied_revision: integer(),
    /** USD the run's replies cost (the provider's charged amount). */
    cost: real().notNull().default(0),
    /** Why the run failed or ended without a proposal (the agent's last words). */
    error: text(),
    /** Run attempts (QStash retries and manual re-runs). */
    attempts: smallint().notNull().default(0),
    qstash_message_id: text(),
    started_at: timestamp({ withTimezone: true }),
    finished_at: timestamp({ withTimezone: true }),
    reviewed_by: text(),
    reviewed_at: timestamp({ withTimezone: true }),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    unique('agent_batch_items_batch_gesture_unique').on(table.batch_id, table.text_gesture_id),
    index('agent_batch_items_gesture_idx').on(table.text_gesture_id),
    index('agent_batch_items_gesture_font_idx').on(table.text_gesture_id, table.font_family),
    index('agent_batch_items_status_idx').on(table.batch_id, table.status)
  ]
);

/** One lesson of a word batch: its run, its proposal (kept even if the chat is deleted), its review. */
export const word_batch_items = pgTable(
  'word_batch_items',
  {
    id: serial().primaryKey(),
    batch_id: integer()
      .notNull()
      .references(() => agent_batches.id, { onDelete: 'cascade' }),
    text_lesson_id: integer()
      .notNull()
      .references(() => text_lessons.id, { onDelete: 'cascade' }),
    status: text().notNull().default('queued').$type<BatchItemStatus>(),
    /** The run's focused chat (reused when a run is retried); null for proposals made without one. */
    chat_id: text().references(() => agent_chats.id, { onDelete: 'set null' }),
    /** The `propose_lesson_words` call the proposal came from, or how it was made without an agent. */
    tool_call_id: text(),
    proposal: jsonb().$type<ProposeLessonWordsOutput>(),
    /** `text_lessons.revision` the proposal was made for; saving it is refused once that moved on. */
    based_on_revision: integer(),
    /** `text_lessons.revision` once the words were saved (applied). */
    applied_revision: integer(),
    /** The `text_lesson_words` rows written when the words were saved. */
    applied_word_ids: jsonb().$type<number[]>(),
    /** USD the run's replies cost (the provider's charged amount). */
    cost: real().notNull().default(0),
    /** Why the run failed or ended without a proposal (the agent's last words). */
    error: text(),
    /** Run attempts (QStash retries and manual re-runs). */
    attempts: smallint().notNull().default(0),
    qstash_message_id: text(),
    started_at: timestamp({ withTimezone: true }),
    finished_at: timestamp({ withTimezone: true }),
    reviewed_by: text(),
    reviewed_at: timestamp({ withTimezone: true }),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    unique('word_batch_items_batch_lesson_unique').on(table.batch_id, table.text_lesson_id),
    index('word_batch_items_lesson_idx').on(table.text_lesson_id),
    index('word_batch_items_batch_status_idx').on(table.batch_id, table.status)
  ]
);

/**
 * One batch sent to OpenAI's Batch API: up to 40 of the staged `word_image_jobs`, of any image or
 * word batch. The row is written before the batch is sent, so none is ever paid for unrecorded.
 */
export const openai_batches = pgTable(
  'openai_batches',
  {
    /** Ours; OpenAI keeps it as the batch's `akshara_local_batch_id` metadata. */
    id: text().primaryKey(),
    /** OpenAI's; null until it accepted the batch. */
    openai_batch_id: text().unique(),
    input_file_id: text(),
    output_file_id: text(),
    error_file_id: text(),
    /** OpenAI's status. A final one is stored only once the batch's results are saved. */
    status: text().notNull().default('submitting').$type<OpenAiBatchStatus>(),
    request_count: integer().notNull().default(0),
    completed_count: integer().notNull().default(0),
    failed_count: integer().notNull().default(0),
    /** Polls done so far. */
    poll_attempt: smallint().notNull().default(0),
    /** When the next poll is due; one long overdue was lost, and is scheduled again. */
    next_poll_at: timestamp({ withTimezone: true }),
    error: text(),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    finished_at: timestamp({ withTimezone: true })
  },
  (table) => [index('openai_batches_status_idx').on(table.status)]
);

/**
 * One picture to generate for one word: of an image batch (`batch_id`), of a word batch's proposal
 * (`word_batch_item_id`, whose word may not be saved yet), or of a single word (neither).
 */
export const word_image_jobs = pgTable(
  'word_image_jobs',
  {
    id: serial().primaryKey(),
    /** The image batch; null for the others. */
    batch_id: integer().references(() => agent_batches.id, { onDelete: 'cascade' }),
    /** The word batch item whose proposal the word is from. */
    word_batch_item_id: integer().references(() => word_batch_items.id, { onDelete: 'set null' }),
    /** That proposal's `word_batch_items.tool_call_id`: the item may hold a newer one by now. */
    proposal_tool_call_id: text(),
    text_lesson_id: integer().references(() => text_lessons.id, { onDelete: 'set null' }),
    /** Null while the word is only proposed, or once it is deleted. */
    word_id: integer().references(() => text_lesson_words.id, { onDelete: 'set null' }),
    lang_id: smallint().notNull(),
    word_script_id: smallint().notNull(),
    /** The word when the job was made (NFC, trimmed). */
    word_snapshot: text().notNull(),
    text_en_snapshot: text().notNull(),
    prompt_snapshot: text().notNull(),
    /** The picture made (or reused); null again once it is rejected. */
    image_asset_id: integer().references(() => image_assets.id, { onDelete: 'set null' }),
    /** The picture the word had before this one was applied, to go back to. */
    replaced_image_id: integer().references(() => image_assets.id, { onDelete: 'set null' }),
    /**
     * The picture the word had when the job was (re)started or given its word: another one by the
     * time this one is done was chosen meanwhile, and is not replaced without a review. No foreign
     * key: only compared.
     */
    initial_image_id: integer(),
    transport: text().notNull().default('openai_batch').$type<ImageTransport>(),
    openai_batch_local_id: text().references(() => openai_batches.id, { onDelete: 'set null' }),
    /** Save the picture to the word without a review. */
    auto_apply: boolean().notNull().default(false),
    status: text().notNull().default('staged').$type<WordImageJobStatus>(),
    /** Instant generation attempts (QStash retries). */
    attempts: smallint().notNull().default(0),
    qstash_message_id: text(),
    /** USD all pictures generated for this job cost, roughly; 0 for a reused one. */
    cost: real().notNull().default(0),
    error_code: text(),
    /** Why it failed, or why a finished picture was not applied. */
    error: text(),
    started_at: timestamp({ withTimezone: true }),
    finished_at: timestamp({ withTimezone: true }),
    reviewed_by: text(),
    reviewed_at: timestamp({ withTimezone: true }),
    created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date())
  },
  (table) => [
    index('word_image_jobs_batch_status_idx').on(table.batch_id, table.status),
    index('word_image_jobs_word_batch_item_idx').on(table.word_batch_item_id),
    index('word_image_jobs_openai_batch_idx').on(table.openai_batch_local_id),
    index('word_image_jobs_word_idx').on(table.word_id),
    index('word_image_jobs_status_idx').on(table.status),
    // at most one picture on its way per word (`ACTIVE_IMAGE_JOB_STATUSES`)
    uniqueIndex('word_image_jobs_one_active_word_idx')
      .on(table.word_id)
      .where(
        sql`${table.word_id} is not null and ${table.status} in ('staged', 'queued', 'submitted', 'processing')`
      ),
    uniqueIndex('word_image_jobs_one_active_proposal_word_idx')
      .on(table.word_batch_item_id, table.word_snapshot)
      .where(
        sql`${table.word_batch_item_id} is not null and ${table.word_id} is null and ${table.status} in ('staged', 'queued', 'submitted', 'processing')`
      )
  ]
);

// relations

export const lesssonGesturesRelations = relations(lesson_gestures, ({ one }) => ({
  text_gesture: one(text_gestures, {
    fields: [lesson_gestures.text_gesture_id],
    references: [text_gestures.id]
  }),
  text_lesson: one(text_lessons, {
    fields: [lesson_gestures.text_lesson_id],
    references: [text_lessons.id]
  })
}));

export const gestureTextKeyLessonCategoryJoinRelations = relations(
  gesture_text_key_lesson_category_join,
  ({ one }) => ({
    category: one(lesson_categories, {
      fields: [gesture_text_key_lesson_category_join.lesson_category_id],
      references: [lesson_categories.id]
    })
  })
);

export const textGesturesRelations = relations(text_gestures, ({ many, one: _one }) => ({
  lessons: many(lesson_gestures), // via join table
  variants: many(text_gesture_variants),
  revisions: many(text_gesture_revisions),
  chats: many(agent_chat_gestures)
}));

export const textGestureVariantsRelations = relations(text_gesture_variants, ({ one, many }) => ({
  gesture: one(text_gestures, {
    fields: [text_gesture_variants.text_gesture_id],
    references: [text_gestures.id]
  }),
  revisions: many(text_gesture_revisions)
}));

export const textGestureRevisionsRelations = relations(text_gesture_revisions, ({ one }) => ({
  gesture: one(text_gestures, {
    fields: [text_gesture_revisions.text_gesture_id],
    references: [text_gestures.id]
  }),
  variant: one(text_gesture_variants, {
    fields: [text_gesture_revisions.text_gesture_variant_id],
    references: [text_gesture_variants.id]
  })
}));

export const lessonCategoriesRelations = relations(lesson_categories, ({ many }) => ({
  lessons: many(text_lessons),
  gesture_text_keys: many(gesture_text_key_lesson_category_join)
}));

export const textLessonsRelations = relations(text_lessons, ({ many, one }) => ({
  gestures: many(lesson_gestures), // via join table
  words: many(text_lesson_words),
  chats: many(agent_chat_lessons),
  optional_audio: one(audio_assets, {
    fields: [text_lessons.audio_id],
    references: [audio_assets.id]
  }),
  category: one(lesson_categories, {
    fields: [text_lessons.category_id],
    references: [lesson_categories.id]
  })
}));

export const textLessonWordsRelations = relations(text_lesson_words, ({ one }) => ({
  image: one(image_assets, {
    fields: [text_lesson_words.image_id],
    references: [image_assets.id]
  }),
  audio: one(audio_assets, {
    fields: [text_lesson_words.audio_id],
    references: [audio_assets.id]
  }),
  lesson: one(text_lessons, {
    fields: [text_lesson_words.text_lesson_id],
    references: [text_lessons.id]
  })
}));

export const imageAssetsRelations = relations(image_assets, ({ many }) => ({
  words: many(text_lesson_words)
}));

export const audioAssetsRelations = relations(audio_assets, ({ many }) => ({
  words: many(text_lesson_words),
  optional_lessons: many(text_lessons)
}));

export const userGestureRecordingsRelations = relations(
  user_gesture_recordings,
  ({ many, one }) => ({
    vectors: many(user_gesture_recording_vectors),
    variant: one(text_gesture_variants, {
      fields: [user_gesture_recordings.text_gesture_variant_id],
      references: [text_gesture_variants.id]
    })
  })
);

export const userGestureRecordingVectorsRelations = relations(
  user_gesture_recording_vectors,
  ({ one }) => ({
    recording: one(user_gesture_recordings, {
      fields: [user_gesture_recording_vectors.user_gesture_recording_id],
      references: [user_gesture_recordings.id]
    })
  })
);

export const agentChatsRelations = relations(agent_chats, ({ many, one }) => ({
  messages: many(agent_messages),
  gestures: many(agent_chat_gestures),
  lessons: many(agent_chat_lessons),
  focus_gesture: one(text_gestures, {
    fields: [agent_chats.focus_gesture_id],
    references: [text_gestures.id]
  }),
  focus_lesson: one(text_lessons, {
    fields: [agent_chats.focus_lesson_id],
    references: [text_lessons.id]
  })
}));

export const agentChatGesturesRelations = relations(agent_chat_gestures, ({ one }) => ({
  chat: one(agent_chats, {
    fields: [agent_chat_gestures.chat_id],
    references: [agent_chats.id]
  }),
  gesture: one(text_gestures, {
    fields: [agent_chat_gestures.text_gesture_id],
    references: [text_gestures.id]
  })
}));

export const agentChatLessonsRelations = relations(agent_chat_lessons, ({ one }) => ({
  chat: one(agent_chats, {
    fields: [agent_chat_lessons.chat_id],
    references: [agent_chats.id]
  }),
  lesson: one(text_lessons, {
    fields: [agent_chat_lessons.text_lesson_id],
    references: [text_lessons.id]
  })
}));

export const agentMessagesRelations = relations(agent_messages, ({ one }) => ({
  chat: one(agent_chats, {
    fields: [agent_messages.chat_id],
    references: [agent_chats.id]
  })
}));

export const agentBatchesRelations = relations(agent_batches, ({ many }) => ({
  word_items: many(word_batch_items),
  image_jobs: many(word_image_jobs)
}));

export const openaiBatchesRelations = relations(openai_batches, ({ many }) => ({
  jobs: many(word_image_jobs)
}));

export const wordImageJobsRelations = relations(word_image_jobs, ({ one }) => ({
  batch: one(agent_batches, {
    fields: [word_image_jobs.batch_id],
    references: [agent_batches.id]
  }),
  word_batch_item: one(word_batch_items, {
    fields: [word_image_jobs.word_batch_item_id],
    references: [word_batch_items.id]
  }),
  openai_batch: one(openai_batches, {
    fields: [word_image_jobs.openai_batch_local_id],
    references: [openai_batches.id]
  }),
  lesson: one(text_lessons, {
    fields: [word_image_jobs.text_lesson_id],
    references: [text_lessons.id]
  }),
  word: one(text_lesson_words, {
    fields: [word_image_jobs.word_id],
    references: [text_lesson_words.id]
  }),
  image: one(image_assets, {
    fields: [word_image_jobs.image_asset_id],
    references: [image_assets.id],
    relationName: 'image'
  }),
  replaced_image: one(image_assets, {
    fields: [word_image_jobs.replaced_image_id],
    references: [image_assets.id],
    relationName: 'replaced_image'
  })
}));

export const wordBatchItemsRelations = relations(word_batch_items, ({ one, many }) => ({
  image_jobs: many(word_image_jobs),
  batch: one(agent_batches, {
    fields: [word_batch_items.batch_id],
    references: [agent_batches.id]
  }),
  lesson: one(text_lessons, {
    fields: [word_batch_items.text_lesson_id],
    references: [text_lessons.id]
  }),
  chat: one(agent_chats, {
    fields: [word_batch_items.chat_id],
    references: [agent_chats.id]
  })
}));
