import { Effect } from 'effect';
import { nanoid } from 'nanoid';
import {
  agentImageKey,
  collectImageKeys,
  isAgentImageKey,
  MAX_STORED_IMAGE_BYTES,
  messageImageAttachments,
  sniffImageType,
  validateMessageImages
} from '~/agents/image_attachments';
import type { AgentUIMessage } from '~/agents/ui_message';
import { BadRequestError } from '~/effect/errors';
import { ObjectStorage } from '~/effect/storage';

/**
 * Store an image the browser already resized (multipart `image`): only WebP or JPEG whose bytes
 * agree with the declared type, at most `MAX_STORED_IMAGE_BYTES`. It is tagged `state=pending`
 * until the message carrying it is sent.
 */
export const uploadAgentImage = Effect.fn('agents.upload_image')(function* (image: Blob) {
  if (image.size === 0) return yield* Effect.fail(BadRequestError.make({ message: 'No image' }));
  if (image.size > MAX_STORED_IMAGE_BYTES) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Image is too large' }));
  }
  const bytes = new Uint8Array(
    yield* Effect.tryPromise({
      try: () => image.arrayBuffer(),
      catch: () => BadRequestError.make({ message: 'Could not read the image' })
    })
  );
  const mediaType = sniffImageType(bytes);
  if (!mediaType) {
    return yield* Effect.fail(BadRequestError.make({ message: 'Only WebP or JPEG images' }));
  }
  const declared = image.type.split(';')[0]?.trim().toLowerCase();
  if (declared && declared !== mediaType) {
    return yield* Effect.fail(
      BadRequestError.make({ message: 'The image type does not match its contents' })
    );
  }
  const key = agentImageKey(nanoid(), mediaType);
  const storage = yield* ObjectStorage;
  yield* storage.putAgentImage(key, bytes, mediaType);
  return { key, mediaType, size: bytes.byteLength };
});

const checkKey = (key: string | null): Effect.Effect<string, BadRequestError> =>
  isAgentImageKey(key)
    ? Effect.succeed(key)
    : Effect.fail(BadRequestError.make({ message: 'Invalid image key' }));

/** Throw away an upload whose chip was removed before sending (only while still pending). */
export const discardAgentImage = Effect.fn('agents.discard_image')(function* (key: string | null) {
  const valid = yield* checkKey(key);
  const storage = yield* ObjectStorage;
  const deleted = yield* storage.deletePendingAgentImage(valid);
  return { deleted };
});

/** A short-lived signed URL to show a chat image in the browser. */
export const agentImageUrl = Effect.fn('agents.image_url')(function* (key: string | null) {
  const valid = yield* checkKey(key);
  const storage = yield* ObjectStorage;
  return yield* storage.signAgentImageUrl(valid);
});

/**
 * Check a new message's images: count per message and per chat (with its `history`), valid keys,
 * and that each was uploaded (HeadObject).
 */
export const validateIncomingImages = Effect.fn('agents.validate_incoming_images')(function* (
  incoming: AgentUIMessage,
  history: readonly AgentUIMessage[]
) {
  const images = messageImageAttachments(incoming);
  if (images.length === 0) return;
  const historyCount = history.reduce(
    (sum, message) => sum + messageImageAttachments(message).length,
    0
  );
  const error = validateMessageImages(images, historyCount);
  if (error) return yield* Effect.fail(BadRequestError.make({ message: error }));
  const storage = yield* ObjectStorage;
  const present = yield* Effect.forEach(
    images,
    (image) => storage.headAgentImage(image.key).pipe(Effect.map((exists) => ({ image, exists }))),
    { concurrency: 4 }
  );
  const missing = present.find((entry) => !entry.exists);
  if (missing) {
    return yield* Effect.fail(
      BadRequestError.make({
        message: `“${missing.image.name}” was not uploaded (or has expired); attach it again.`
      })
    );
  }
});

/** The message was accepted: keep its images (retag `state=sent`; a resend retags harmlessly). */
export const markImagesSent = Effect.fn('agents.mark_images_sent')(function* (
  message: AgentUIMessage
) {
  const keys = collectImageKeys([message]);
  if (keys.length === 0) return;
  const storage = yield* ObjectStorage;
  yield* storage.tagAgentImagesSent(keys);
});

/**
 * The bytes of every image the conversation uses, read in parallel, for `dataPartToModel`. A
 * missing or failed read is left out (the model gets a note in its place).
 */
export const loadImageBytes = Effect.fn('agents.load_image_bytes')(function* (
  messages: readonly AgentUIMessage[]
) {
  const keys = collectImageKeys(messages);
  const bytes = new Map<string, Uint8Array>();
  if (keys.length === 0) return bytes;
  const storage = yield* ObjectStorage;
  yield* Effect.forEach(
    keys,
    (key) =>
      storage.getAgentImageBytes(key).pipe(
        // One retry for a passing S3 hiccup before the model is told the image is gone.
        Effect.retry({ times: 1 }),
        Effect.map((data) => {
          if (data) bytes.set(key, data);
        }),
        Effect.catch((error) => Effect.logWarning('Could not read a chat image', { key, error }))
      ),
    { concurrency: 8, discard: true }
  );
  return bytes;
});

/** Delete images whose messages are gone. Best-effort: a failure is logged, never raised. */
export const deleteImagesQuietly = Effect.fn('agents.delete_images')(function* (
  keys: readonly string[]
) {
  const valid = keys.filter((key) => isAgentImageKey(key));
  if (valid.length === 0) return;
  const storage = yield* ObjectStorage;
  yield* storage
    .deleteAgentImages(valid)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning('Could not delete chat images', { count: valid.length, error })
      )
    );
});
