import type { FilePart, TextPart } from 'ai';
import { z } from 'zod';
import { PROJECT_S3_ALIAS } from '~/constants';
import type { AgentUIMessage, ImageAttachmentData } from './ui_message';

/** Maximum images attached to a single message. */
export const MAX_IMAGE_ATTACHMENTS = 4;

/** Maximum images across a whole chat (history, queue and the message being written). */
export const MAX_CHAT_IMAGE_ATTACHMENTS = 20;

/** A picked / dropped / pasted file may be this large before it is resized in the browser. */
export const MAX_IMAGE_INPUT_BYTES = 10 * 1024 * 1024;

/** What the upload route stores at most (an image after resizing and re-encoding). */
export const MAX_STORED_IMAGE_BYTES = 1.5 * 1024 * 1024;

/** Longest edge after resizing. */
export const IMAGE_MAX_EDGE = 1568;

/** Pixel budget after resizing (~1.15 MP). */
export const IMAGE_MAX_PIXELS = 1_150_000;

/** Folder of the chat's images in the bucket (flat: no chat id). */
export const AGENT_IMAGE_PREFIX = `${PROJECT_S3_ALIAS}/agent_chat_images/`;

export type AgentImageMediaType = ImageAttachmentData['mediaType'];

const IMAGE_INPUT_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/avif'
] as const;

const IMAGE_INPUT_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.heic',
  '.heif',
  '.avif'
] as const;

const IMAGE_MIME_SET = new Set<string>(IMAGE_INPUT_MIMES);
const IMAGE_EXTENSION_SET = new Set<string>(IMAGE_INPUT_EXTENSIONS);

/** `accept` attribute for the image part of the file picker. */
export const IMAGE_FILE_ACCEPT = [...IMAGE_INPUT_MIMES, ...IMAGE_INPUT_EXTENSIONS].join(',');

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const AGENT_IMAGE_KEY_RE = new RegExp(
  `^${escapeRegExp(AGENT_IMAGE_PREFIX)}[A-Za-z0-9_-]{10,64}\\.(webp|jpg)$`
);

/** Is `key` one of the chat's images (and nothing else in the bucket)? */
export function isAgentImageKey(key: string | null | undefined): key is string {
  return key != null && AGENT_IMAGE_KEY_RE.test(key);
}

/** The file extension a stored image of this type gets. */
export const imageKeyExtension = (mediaType: AgentImageMediaType) =>
  mediaType === 'image/webp' ? 'webp' : 'jpg';

/** The S3 key for a new upload (`id`: a random, unguessable id such as a 21-char nanoid). */
export const agentImageKey = (id: string, mediaType: AgentImageMediaType) =>
  `${AGENT_IMAGE_PREFIX}${id}.${imageKeyExtension(mediaType)}`;

/** Does the key's extension match the declared type? */
export const keyMatchesMediaType = (key: string, mediaType: AgentImageMediaType) =>
  key.endsWith(`.${imageKeyExtension(mediaType)}`);

/** Where the browser shows a stored image (an admin-only redirect to a short-lived signed URL). */
export const imageDisplayUrl = (key: string) => `/api/agents/images?key=${encodeURIComponent(key)}`;

export const image_attachment_schema = z
  .object({
    id: z.string().min(1).max(64),
    key: z.string().refine(isAgentImageKey, 'Not a chat image key'),
    name: z.string().min(1).max(200),
    mediaType: z.enum(['image/webp', 'image/jpeg']),
    size: z.int().min(1).max(MAX_STORED_IMAGE_BYTES),
    width: z.int().min(1).max(IMAGE_MAX_EDGE),
    height: z.int().min(1).max(IMAGE_MAX_EDGE)
  })
  .refine((data) => keyMatchesMediaType(data.key, data.mediaType), {
    message: 'Image key and type disagree'
  });

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** Is this picked / dropped / pasted file an image the composer takes (by type or extension)? */
export function isImageFile(file: { name: string; type: string }): boolean {
  const mime = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (IMAGE_MIME_SET.has(mime)) return true;
  if (mime.startsWith('image/')) return false;
  return IMAGE_EXTENSION_SET.has(fileExtension(file.name));
}

/** Pixel size of an image. */
export type ImageSize = { width: number; height: number };

/**
 * The size an image is resized to: within `IMAGE_MAX_EDGE` on its long edge and
 * `IMAGE_MAX_PIXELS` in area, keeping the aspect ratio, never upscaled.
 */
export function fitImageSize(width: number, height: number): ImageSize {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 };
  const edgeScale = IMAGE_MAX_EDGE / Math.max(width, height);
  const areaScale = Math.sqrt(IMAGE_MAX_PIXELS / (width * height));
  const scale = Math.min(1, edgeScale, areaScale);
  if (scale === 1) return { width: Math.round(width), height: Math.round(height) };
  let fitWidth = Math.max(1, Math.floor(width * scale));
  let fitHeight = Math.max(1, Math.floor(height * scale));
  // flooring keeps both caps; clamp in case of float noise at the edge
  fitWidth = Math.min(fitWidth, IMAGE_MAX_EDGE);
  fitHeight = Math.min(fitHeight, IMAGE_MAX_EDGE);
  return { width: fitWidth, height: fitHeight };
}

/** The stored image's real type from its first bytes (WebP or JPEG; anything else is null). */
export function sniffImageType(bytes: Uint8Array): AgentImageMediaType | null {
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

export function messageImageAttachments(message: AgentUIMessage): ImageAttachmentData[] {
  return message.parts.flatMap((part) =>
    part.type === 'data-image_attachment' ? [part.data] : []
  );
}

/** Every image key the messages use, once each, in order of appearance. */
export function collectImageKeys(messages: readonly AgentUIMessage[]): string[] {
  const keys = new Set<string>();
  for (const message of messages) {
    for (const image of messageImageAttachments(message)) keys.add(image.key);
  }
  return [...keys];
}

/** How many images the messages carry. */
export function countImageAttachments(messages: readonly AgentUIMessage[]): number {
  return messages.reduce((sum, message) => sum + messageImageAttachments(message).length, 0);
}

/**
 * Check a new message's images (client and server): at most `MAX_IMAGE_ATTACHMENTS`, at most
 * `MAX_CHAT_IMAGE_ATTACHMENTS` with the `historyCount` images the chat already has, valid keys
 * of the right type, each used once.
 */
export function validateMessageImages(
  incoming: readonly ImageAttachmentData[],
  historyCount = 0
): string | null {
  if (incoming.length > MAX_IMAGE_ATTACHMENTS) {
    return `Attach at most ${MAX_IMAGE_ATTACHMENTS} images per message.`;
  }
  if (historyCount + incoming.length > MAX_CHAT_IMAGE_ATTACHMENTS) {
    return `A chat can hold at most ${MAX_CHAT_IMAGE_ATTACHMENTS} images; start a new chat to attach more.`;
  }
  const seen = new Set<string>();
  for (const image of incoming) {
    if (!isAgentImageKey(image.key) || !keyMatchesMediaType(image.key, image.mediaType)) {
      return `“${image.name}” is not a valid uploaded image.`;
    }
    if (seen.has(image.key)) return `“${image.name}” is attached twice.`;
    seen.add(image.key);
  }
  return null;
}

/** Keys used in `before` that no message in `after` still uses (safe to delete from S3). */
export function removedImageKeys(
  before: readonly AgentUIMessage[],
  after: readonly AgentUIMessage[]
): string[] {
  return keysNoLongerUsed(collectImageKeys(before), after);
}

/** `keys` that no message in `after` uses. */
export function keysNoLongerUsed(
  keys: Iterable<string>,
  after: readonly AgentUIMessage[]
): string[] {
  const still = new Set(collectImageKeys(after));
  return [...new Set(keys)].filter((key) => !still.has(key));
}

/** What the model reads when an image's bytes are gone (deleted, or S3 failed). */
export const missingImageText = (name: string) => `(Image "${name}" is no longer available.)`;

/** An attached image for the model: its stored bytes as a file part, or a note if missing. */
export function imageAttachmentToModel(
  image: ImageAttachmentData,
  bytes: ReadonlyMap<string, Uint8Array> | undefined
): FilePart | TextPart {
  const data = bytes?.get(image.key);
  if (!data) return { type: 'text', text: missingImageText(image.name) };
  return { type: 'file', mediaType: image.mediaType, data };
}

/** A non-colliding name for a pasted image (`pasted-image-1.webp`, `pasted-image-2.webp`, …). */
export function nextPastedImageName(
  existingNames: readonly string[],
  mediaType: AgentImageMediaType
): string {
  const ext = imageKeyExtension(mediaType);
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  for (let index = 1; index < 1000; index += 1) {
    const candidate = `pasted-image-${index}.${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `pasted-image-${Date.now().toString(36)}.${ext}`;
}

export function formatImageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
