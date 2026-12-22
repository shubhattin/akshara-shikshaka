import { useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react';
import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import {
  LARGE_PASTE_THRESHOLD,
  MAX_TEXT_ATTACHMENT_CHARS,
  MAX_TEXT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_CHARS,
  formatAttachmentSize,
  isAllowedTextFile,
  nextPastedFileName,
  readTextAttachmentFiles
} from '~/agents/text_attachments';
import { isImageFile } from '~/agents/image_attachments';
import type { TextAttachmentData } from '~/agents/ui_message';
import { focusFieldAt, readSelection } from '~/lib/voice/insert_transcript';
import type { ImageAttachments } from './use_image_attachments';

const TOO_MANY_FILES = `You can attach up to ${MAX_TEXT_ATTACHMENTS} text files per message.`;

/**
 * Add attachments to the current ones while keeping the per-message count and size caps; what
 * doesn't fit is reported. Ids already attached are skipped (a restored queued message).
 */
export function mergeAttachments(
  current: readonly TextAttachmentData[],
  incoming: readonly TextAttachmentData[]
) {
  const next = [...current];
  const errors: string[] = [];
  let totalChars = current.reduce((sum, item) => sum + item.content.length, 0);
  for (const item of incoming) {
    if (next.some((entry) => entry.id === item.id)) continue;
    if (next.length >= MAX_TEXT_ATTACHMENTS) {
      errors.push(TOO_MANY_FILES);
      break;
    }
    if (totalChars + item.content.length > MAX_TOTAL_ATTACHMENT_CHARS) {
      errors.push(
        `Adding “${item.name}” exceeds the ${formatAttachmentSize(MAX_TOTAL_ATTACHMENT_CHARS)} total limit.`
      );
      continue;
    }
    next.push(item);
    totalChars += item.content.length;
  }
  return { next, errors };
}

/** The long paste as an attachment, or why it can't be one (null: paste it as text). */
function pasteAttachment(
  pasted: string,
  current: readonly TextAttachmentData[]
): { ok: true; attachment: TextAttachmentData } | { ok: false; error: string } | null {
  if (pasted.length <= LARGE_PASTE_THRESHOLD) return null;
  if (current.length >= MAX_TEXT_ATTACHMENTS) return { ok: false, error: TOO_MANY_FILES };
  if (pasted.length > MAX_TEXT_ATTACHMENT_CHARS) {
    return {
      ok: false,
      error: `Pasted text is ${formatAttachmentSize(pasted.length)} (max ${formatAttachmentSize(MAX_TEXT_ATTACHMENT_CHARS)} per attachment).`
    };
  }
  return {
    ok: true,
    attachment: {
      id: nanoid(12),
      name: nextPastedFileName(current),
      media_type: 'text/plain',
      content: pasted,
      size: new TextEncoder().encode(pasted).length,
      source: 'paste'
    }
  };
}

const hasDraggedFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer.types).includes('Files');

/** The clipboard's files (some browsers list a pasted screenshot only under `items`). */
function clipboardFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files);
  if (files.length > 0) return files;
  return Array.from(data.items).flatMap((item) => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
}

/**
 * A composer's text file attachments: picked, dropped or pasted files, and pastes longer than
 * `LARGE_PASTE_THRESHOLD` characters, which become a `pasted-text.txt` chip (unwrapped back into
 * the field on request). Caps are checked against the latest list, so files read at the same
 * time can't overshoot them together. With `enabled` false it attaches nothing.
 *
 * Images picked, dropped or pasted through the same controls go to `images` instead.
 */
export function useTextAttachments({
  enabled,
  text,
  setText,
  textareaRef,
  images
}: {
  enabled: boolean;
  text: string;
  setText: (text: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Where image files go (none: they are refused like other non-text files) */
  images?: ImageAttachments;
}) {
  const [attachments, setAttachmentsState] = useState<TextAttachmentData[]>([]);
  // The latest list, also between renders (reads finishing together each merge into it).
  const latest = useRef<TextAttachmentData[]>([]);
  const setAttachments = (next: TextAttachmentData[]) => {
    latest.current = next;
    setAttachmentsState(next);
  };
  const [readingFiles, setReadingFiles] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  /** Add attachments (keeping the caps); returns whether anything was refused. */
  const add = (incoming: readonly TextAttachmentData[]) => {
    const merged = mergeAttachments(latest.current, incoming);
    if (merged.next.length !== latest.current.length) setAttachments(merged.next);
    for (const message of merged.errors) toast.error(message);
    return merged.errors.length > 0;
  };

  const attachFiles = async (all: readonly File[], source: 'file' | 'paste' = 'file') => {
    if (!enabled || all.length === 0) return;
    const takesImages = images?.enabled ?? false;
    const imageFiles = takesImages ? all.filter(isImageFile) : [];
    const files = takesImages ? all.filter((file) => !isImageFile(file)) : all;
    if (imageFiles.length > 0) void images?.attachImages(imageFiles, source);
    if (files.length === 0) return;
    setReadingFiles((count) => count + 1);
    try {
      const { added, errors } = await readTextAttachmentFiles(files, latest.current, () =>
        nanoid(12)
      );
      for (const message of errors) toast.error(message);
      add(added);
    } finally {
      setReadingFiles((count) => Math.max(0, count - 1));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!enabled) return;
    const pastedFiles = clipboardFiles(event.clipboardData);
    const pastedText = event.clipboardData.getData('text/plain');
    // Files only when the clipboard holds a supported text file, or no text at all (a
    // screenshot): spreadsheet and document apps put an image of the selection next to its text
    // (that pastes as text).
    const textFiles = pastedFiles.filter(isAllowedTextFile);
    if (pastedFiles.length > 0 && (textFiles.length > 0 || pastedText.length === 0)) {
      event.preventDefault();
      // Every pasted file: text files and images together (each kind goes to its own handler).
      void attachFiles(pastedFiles, 'paste');
      return;
    }
    const pasted = pasteAttachment(pastedText, latest.current);
    if (pasted === null) return;
    event.preventDefault();
    if (!pasted.ok) {
      toast.error(pasted.error);
      return;
    }
    if (!add([pasted.attachment]))
      toast.info(`Attached the long paste as ${pasted.attachment.name}`);
  };

  /** Put a pasted chip's text back into the field at the caret (replacing any selection). */
  const unwrap = (attachment: TextAttachmentData) => {
    setAttachments(latest.current.filter((item) => item.id !== attachment.id));
    const selection = readSelection(textareaRef.current);
    const start = Math.min(selection?.start ?? text.length, text.length);
    const end = Math.min(Math.max(selection?.end ?? start, start), text.length);
    setText(`${text.slice(0, start)}${attachment.content}${text.slice(end)}`);
    focusFieldAt(() => textareaRef.current, start + attachment.content.length);
  };

  /** Drag-and-drop onto the composer, with a depth count so child elements don't flicker it. */
  const dropZone = {
    onDragEnter: (event: DragEvent) => {
      if (!enabled || !hasDraggedFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (!enabled || !hasDraggedFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (event: DragEvent) => {
      if (!enabled || !hasDraggedFiles(event)) return;
      event.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!enabled || !hasDraggedFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void attachFiles(Array.from(event.dataTransfer.files));
    }
  };

  return {
    enabled,
    /** The picker and drop zone take images too */
    acceptsImages: enabled && (images?.enabled ?? false),
    attachments,
    /** Files are still being read: sending waits for them. */
    reading: readingFiles > 0,
    dragging,
    /** The attachments right now (also in callbacks of an earlier render) */
    current: () => latest.current,
    /** Is there something to send (text or attachments), with no file still being read? */
    canSend: (draft: string) =>
      readingFiles === 0 && (draft.trim().length > 0 || attachments.length > 0),
    add,
    remove: (id: string) => setAttachments(latest.current.filter((item) => item.id !== id)),
    clear: () => setAttachments([]),
    unwrap,
    attachFiles,
    onPaste,
    dropZone
  };
}

export type TextAttachments = ReturnType<typeof useTextAttachments>;
