import { Effect, Exit, Layer } from 'effect';
import { describe, expect, it } from '@effect/vitest';
import { PROJECT_S3_ALIAS } from '~/constants';
import { isAgentImageKey, MAX_STORED_IMAGE_BYTES } from '~/agents/image_attachments';
import type { AgentUIMessage, ImageAttachmentData } from '~/agents/ui_message';
import { StorageError } from '~/effect/errors';
import { ObjectStorage } from '~/effect/storage';
import {
  deleteImagesQuietly,
  loadImageBytes,
  markImagesSent,
  uploadAgentImage,
  validateIncomingImages
} from './image_attachments';

const KEY_A = `${PROJECT_S3_ALIAS}/agent_chat_images/AbCdEfGhIjKlMnOpQrStU.webp`;
const KEY_B = `${PROJECT_S3_ALIAS}/agent_chat_images/zyxwvutsrqponmlkjihgf.webp`;

const image = (key: string, id = key.slice(-10)): ImageAttachmentData => ({
  id,
  key,
  name: `${id}.png`,
  mediaType: 'image/webp',
  size: 1000,
  width: 100,
  height: 100
});

const message = (id: string, images: ImageAttachmentData[]): AgentUIMessage => ({
  id,
  role: 'user',
  parts: [
    ...images.map((data) => ({ type: 'data-image_attachment' as const, data })),
    { type: 'text', text: 'hi' }
  ]
});

const storageFail = (operation: string) =>
  Effect.fail(StorageError.make({ operation, cause: new Error('s3 down') }));

/** An in-memory bucket with the agent-image methods (and a log of what was called). */
function fakeStorage(objects: Map<string, Uint8Array>, calls: string[] = []) {
  return Layer.succeed(ObjectStorage)({
    uploadAssetFile: () => storageFail('uploadAssetFile'),
    deleteAssetFile: () => storageFail('deleteAssetFile'),
    getAudioAssetUploadUrl: () => storageFail('getAudioAssetUploadUrl'),
    putAgentImage: (key, bytes) =>
      Effect.sync(() => {
        calls.push(`put ${key}`);
        objects.set(key, bytes);
      }),
    headAgentImage: (key) => Effect.succeed(objects.has(key)),
    getAgentImageBytes: (key) =>
      key === KEY_B ? storageFail('getAgentImageBytes') : Effect.succeed(objects.get(key) ?? null),
    tagAgentImagesSent: (keys) =>
      Effect.sync(() => {
        calls.push(`tag ${keys.join(',')}`);
      }),
    deleteAgentImages: () => storageFail('deleteAgentImages'),
    deletePendingAgentImage: () => Effect.succeed(false),
    signAgentImageUrl: () => Effect.succeed('https://example.com/signed')
  });
}

const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 9]);

describe('agent image server steps', () => {
  it.effect('stores a WebP upload under a fresh chat image key', () =>
    Effect.gen(function* () {
      const objects = new Map<string, Uint8Array>();
      const result = yield* uploadAgentImage(new Blob([webpBytes], { type: 'image/webp' })).pipe(
        Effect.provide(fakeStorage(objects))
      );
      expect(isAgentImageKey(result.key)).toBe(true);
      expect(result.key.endsWith('.webp')).toBe(true);
      expect(result).toMatchObject({ mediaType: 'image/webp', size: webpBytes.byteLength });
      expect(objects.has(result.key)).toBe(true);
    })
  );

  it.effect('refuses uploads that are not WebP/JPEG, mislabelled or too large', () =>
    Effect.gen(function* () {
      const layer = fakeStorage(new Map());
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const asPng = yield* Effect.exit(
        uploadAgentImage(new Blob([png], { type: 'image/webp' })).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(asPng)).toBe(true);
      const mislabelled = yield* Effect.exit(
        uploadAgentImage(new Blob([webpBytes], { type: 'image/jpeg' })).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(mislabelled)).toBe(true);
      const huge = new Uint8Array(MAX_STORED_IMAGE_BYTES + 1);
      huge.set(webpBytes);
      const tooLarge = yield* Effect.exit(
        uploadAgentImage(new Blob([huge], { type: 'image/webp' })).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(tooLarge)).toBe(true);
    })
  );

  it.effect('accepts uploaded images and refuses ones that were never uploaded', () =>
    Effect.gen(function* () {
      const layer = fakeStorage(new Map([[KEY_A, webpBytes]]));
      yield* validateIncomingImages(message('u1', [image(KEY_A)]), []).pipe(Effect.provide(layer));
      const missing = yield* Effect.exit(
        validateIncomingImages(message('u2', [image(KEY_B)]), []).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(missing)).toBe(true);
      // the chat-wide cap counts the history's images
      const history = Array.from({ length: 20 }, (_, i) =>
        message(`h${i}`, [image(`${PROJECT_S3_ALIAS}/agent_chat_images/history-image-${i}.webp`)])
      );
      const full = yield* Effect.exit(
        validateIncomingImages(message('u3', [image(KEY_A)]), history).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(full)).toBe(true);
    })
  );

  it.effect('retags the accepted message’s images, each once', () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      yield* markImagesSent(message('u1', [image(KEY_A), image(KEY_A, 'again')])).pipe(
        Effect.provide(fakeStorage(new Map(), calls))
      );
      expect(calls).toEqual([`tag ${KEY_A}`]);
    })
  );

  it.effect('reads every image of the conversation, leaving out failed reads', () =>
    Effect.gen(function* () {
      const bytes = yield* loadImageBytes([
        message('u1', [image(KEY_A)]),
        message('u2', [image(KEY_B)])
      ]).pipe(Effect.provide(fakeStorage(new Map([[KEY_A, webpBytes]]))));
      expect([...bytes.keys()]).toEqual([KEY_A]);
      expect(bytes.get(KEY_A)).toBe(webpBytes);
    })
  );

  it.effect('never fails the request when deleting images fails', () =>
    Effect.gen(function* () {
      yield* deleteImagesQuietly([KEY_A, 'not/a/chat/image.webp']).pipe(
        Effect.provide(fakeStorage(new Map()))
      );
    })
  );
});
