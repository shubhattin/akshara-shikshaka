import type { UIMessage } from 'ai';
import type {
  DraftEditData,
  DraftImageData,
  InspectGlyphInput,
  InspectGlyphOutput,
  ProposeGestureInput,
  ProposeGestureOutput,
  SavedViewData,
  SuggestGestureNoteInput,
  SuggestGestureNoteOutput,
  TraceStrokesInput,
  TraceStrokesOutput
} from './gesture_creator/schemas';
import type { AgentModelId } from './models';
import type {
  FindDictWordsInput,
  FindDictWordsOutput,
  LookupDictWordInput,
  LookupDictWordOutput,
  ProposeLessonWordsInput,
  ProposeLessonWordsOutput
} from './word_creator/schemas';

/**
 * Wire types shared by the server tools and the chat UI. Kept free of runtime imports so the
 * client never pulls server code in.
 */

export type SqlQueryInput = {
  /** Few-word label shown on the collapsed tool row, e.g. "Gestures per script". */
  purpose: string;
  query: string;
};

/** Cell as JSON text for the model: dates ISO, bigints and JSON values as text. */
export type SqlCell = string | number | boolean | null;

export type SqlQueryOutput = {
  columns: string[];
  rows: SqlCell[][];
  row_count: number;
  /** More rows (or bytes) existed than were returned. */
  truncated: boolean;
  duration_ms: number;
};

export type WebSearchInput = { query: string };

export type WebSearchOutput = {
  summary: string;
  sources: { url: string; title?: string }[];
  /** USD charged for the search call (counted in the reply's cost) */
  cost?: number;
};

export type AgentUITools = {
  sql_query: { input: SqlQueryInput; output: SqlQueryOutput };
  web_search: { input: WebSearchInput; output: WebSearchOutput };
  // Gesture Creator, run on the server against the rendered glyph
  inspect_glyph: { input: InspectGlyphInput; output: InspectGlyphOutput };
  trace_strokes: { input: TraceStrokesInput; output: TraceStrokesOutput };
  propose_gesture: { input: ProposeGestureInput; output: ProposeGestureOutput };
  suggest_gesture_note: { input: SuggestGestureNoteInput; output: SuggestGestureNoteOutput };
  // Word Creator
  find_dict_words: { input: FindDictWordsInput; output: FindDictWordsOutput };
  lookup_dict_word: { input: LookupDictWordInput; output: LookupDictWordOutput };
  propose_lesson_words: { input: ProposeLessonWordsInput; output: ProposeLessonWordsOutput };
};

export type AgentMessageMetadata = {
  model?: AgentModelId;
  /**
   * USD actually charged for this reply (every model step plus web searches), as reported by
   * the provider (Vercel AI Gateway), or estimated from tokens when it reports none.
   */
  cost?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    reasoningTokens?: number;
  };
};

/**
 * A gesture the admin mentioned with `@` in a user message. The client sends the reference;
 * the server fills `context` (the gesture described for the model) once, when the message is
 * first received, so history stays byte-stable for prompt caching.
 */
export type GestureRefData = {
  id: number;
  text: string;
  script_id: number;
  context?: string;
};

/**
 * A lesson the admin mentioned in a user message. Like a gesture's, its `context` (the lesson, its
 * words then and the dictionary's candidates) is filled by the server once, on first receipt.
 */
export type LessonRefData = {
  id: number;
  text: string;
  lang_id: number;
  base_word_script_id: number;
  category_name?: string | null;
  context?: string;
};

/**
 * A plain-text file (or a large paste) attached to a user message. Stored as sent, inside the
 * message's parts; the model reads it as an `<attached_file>` block built from these fields, so
 * the same text goes out on every turn (prompt caching stays byte-stable).
 */
export type TextAttachmentData = {
  id: string;
  name: string;
  media_type: string;
  content: string;
  /** Size in bytes (the file's, or the paste's UTF-8 length) */
  size: number;
  source?: 'file' | 'paste';
};

/**
 * An image the admin attached to a user message. Only this metadata is stored (inside the
 * message's parts); the bytes live in S3 under `key` and are read back for the model each turn.
 */
export type ImageAttachmentData = {
  /** Client id for the chip */
  id: string;
  /** `<alias>/agent_chat_images/<id>.webp|jpg` (see `isAgentImageKey`) */
  key: string;
  /** Original file name, or `pasted-image-N.webp` */
  name: string;
  mediaType: 'image/webp' | 'image/jpeg';
  /** Stored bytes (after resizing) */
  size: number;
  /** Post-resize pixel size */
  width: number;
  height: number;
};

export type AgentDataTypes = {
  gesture_ref: GestureRefData;
  lesson_ref: LessonRefData;
  /** A text file (or large paste) the admin attached to their message */
  text_attachment: TextAttachmentData;
  /** An image the admin attached to their message (bytes in S3) */
  image_attachment: ImageAttachmentData;
  /** The admin's edit of a Gesture Creator draft (see `draft_edit_schema`) */
  draft_edit: DraftEditData;
  /** The edited draft with its marked areas, drawn by the server for the model */
  draft_image: DraftImageData;
  /** Saved strokes the admin showed the agent (critique, or a sibling script's order) */
  saved_view: SavedViewData;
};

export type AgentUIMessage = UIMessage<AgentMessageMetadata, AgentDataTypes, AgentUITools>;
