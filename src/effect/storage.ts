import { Context, Effect, Layer, Redacted } from 'effect';
import type { PutObjectCommandInput } from '@aws-sdk/client-s3';
import ms from 'ms';
import { z } from 'zod';
import type { PROJECT_S3_ALIAS } from '~/constants';
import { isAgentImageKey, type AgentImageMediaType } from '~/agents/image_attachments';
import { AppConfig } from './config';
import { StorageError } from './errors';

/** What browsers record in: Chrome and Firefox WebM or Ogg, Safari MP4, and WAV everywhere. */
export const AUDIO_UPLOAD_FORMATS = ['webm', 'wav', 'm4a', 'ogg'] as const;
export type AudioUploadFormat = (typeof AUDIO_UPLOAD_FORMATS)[number];

/**
 * The `Content-Type` a recording is uploaded with. Not looked up by extension: that gives
 * `video/webm` for WebM.
 */
export const AUDIO_FORMAT_CONTENT_TYPE = {
  webm: 'audio/webm',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg'
} as const satisfies Readonly<Record<AudioUploadFormat, string>>;

export type AssetLocation =
  | `${typeof PROJECT_S3_ALIAS}/image_assets/${string}.webp`
  | `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.webm`
  | `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.opus`
  | `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.wav`
  | `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.m4a`
  | `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.ogg`;

const tryStorage = <A>(operation: string, key: string | undefined, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => StorageError.make({ operation, key, cause })
  }).pipe(Effect.annotateLogs({ category: 'storage', operation, key }));

/** S3 answered "no such object" (HeadObject: `NotFound`, GetObject / tagging: `NoSuchKey`). */
const missing_object_schema = z.union([
  z.object({ name: z.enum(['NotFound', 'NoSuchKey']) }),
  z.object({ $metadata: z.object({ httpStatusCode: z.literal(404) }) })
]);

/** A chat image key, or a failure: the agent-image methods never touch other assets. */
const checkAgentImageKey = (operation: string, key: string) =>
  isAgentImageKey(key)
    ? Effect.void
    : Effect.fail(
        StorageError.make({ operation, key, cause: new Error('Not an agent chat image key') })
      );

/** DeleteObjects takes at most this many keys per call. */
const DELETE_BATCH = 1000;

/** Chat image bytes are immutable (a new upload gets a new key), so they cache safely. */
const IMAGE_CACHE_BYTES = 50 * 1024 * 1024;

/** A small in-process LRU of chat image bytes, capped by total size. */
function createImageByteCache(maxBytes: number) {
  const entries = new Map<string, Uint8Array>();
  let total = 0;
  return {
    get: (key: string) => {
      const bytes = entries.get(key);
      if (!bytes) return undefined;
      // most recently used last
      entries.delete(key);
      entries.set(key, bytes);
      return bytes;
    },
    set: (key: string, bytes: Uint8Array) => {
      if (bytes.byteLength > maxBytes) return;
      const old = entries.get(key);
      if (old) {
        entries.delete(key);
        total -= old.byteLength;
      }
      entries.set(key, bytes);
      total += bytes.byteLength;
      for (const [oldest, value] of entries) {
        if (total <= maxBytes) break;
        entries.delete(oldest);
        total -= value.byteLength;
      }
    },
    delete: (key: string) => {
      const old = entries.get(key);
      if (!old) return;
      entries.delete(key);
      total -= old.byteLength;
    }
  };
}

export class ObjectStorage extends Context.Service<
  ObjectStorage,
  {
    readonly uploadAssetFile: (
      key: AssetLocation,
      fileBuffer: Buffer
    ) => Effect.Effect<unknown, StorageError>;
    readonly deleteAssetFile: (key: string) => Effect.Effect<unknown, StorageError>;
    /**
     * A signed PUT URL (2 min) for a recording. The browser should send `contentType`: S3 stores
     * the one it gets, and the signature does not cover it.
     */
    readonly getAudioAssetUploadUrl: (
      key: `${typeof PROJECT_S3_ALIAS}/audio_assets/${string}.${AudioUploadFormat}`,
      contentType?: string
    ) => Effect.Effect<string, StorageError>;
    /** Store an agent chat image, tagged `state=pending` until its message is sent. */
    readonly putAgentImage: (
      key: string,
      bytes: Uint8Array,
      mediaType: AgentImageMediaType
    ) => Effect.Effect<void, StorageError>;
    /** Does the agent chat image exist? */
    readonly headAgentImage: (key: string) => Effect.Effect<boolean, StorageError>;
    /** The agent chat image's bytes (null when the object is gone). */
    readonly getAgentImageBytes: (key: string) => Effect.Effect<Uint8Array | null, StorageError>;
    /** Retag images `state=sent` (idempotent), so the pending lifecycle rule keeps them. */
    readonly tagAgentImagesSent: (keys: readonly string[]) => Effect.Effect<void, StorageError>;
    /** Delete agent chat images (DeleteObjects, up to 1000 per call). */
    readonly deleteAgentImages: (keys: readonly string[]) => Effect.Effect<void, StorageError>;
    /** Delete an image only while it is still `state=pending` (never a sent one). */
    readonly deletePendingAgentImage: (key: string) => Effect.Effect<boolean, StorageError>;
    /** A short-lived (10 min) signed GET URL for showing the image in the browser. */
    readonly signAgentImageUrl: (key: string) => Effect.Effect<string, StorageError>;
  }
>()('ObjectStorage') {
  static readonly Live = Layer.effect(ObjectStorage)(
    Effect.gen(function* () {
      const config = yield* AppConfig;
      // The SDK and its client are loaded by the first storage call: most requests make none, and
      // every tRPC cold start would pay for them.
      const loadS3 = async () => {
        const sdk = await import('./s3_sdk');
        const s3 = new sdk.S3Client({
          region: config.awsRegion,
          credentials: {
            accessKeyId: config.awsAccessKeyId,
            secretAccessKey: Redacted.value(config.awsSecretAccessKey)
          }
        });
        return { ...sdk, s3 };
      };
      let loadedS3: ReturnType<typeof loadS3> | undefined;
      const getS3 = () => (loadedS3 ??= loadS3());
      const bucket = config.awsS3BucketName;
      const imageCache = createImageByteCache(IMAGE_CACHE_BYTES);

      const tagSent = (key: string) =>
        checkAgentImageKey('tagAgentImagesSent', key).pipe(
          Effect.andThen(
            tryStorage('tagAgentImagesSent', key, async () => {
              const { s3, PutObjectTaggingCommand } = await getS3();
              return s3.send(
                new PutObjectTaggingCommand({
                  Bucket: bucket,
                  Key: key,
                  Tagging: { TagSet: [{ Key: 'state', Value: 'sent' }] }
                })
              );
            })
          )
        );

      return {
        uploadAssetFile: (key, fileBuffer) =>
          tryStorage('uploadAssetFile', key, async () => {
            const { s3, PutObjectCommand, StorageClass, mime } = await getS3();
            const uploadParams: PutObjectCommandInput = {
              Bucket: bucket,
              Key: key,
              Body: fileBuffer,
              ContentType: mime.lookup(key) || 'application/octet-stream',
              StorageClass: StorageClass.STANDARD
            };
            return s3.send(new PutObjectCommand(uploadParams));
          }),
        deleteAssetFile: (key) =>
          tryStorage('deleteAssetFile', key, async () => {
            const { s3, DeleteObjectCommand } = await getS3();
            return s3.send(
              new DeleteObjectCommand({
                Bucket: bucket,
                Key: key
              })
            );
          }),
        getAudioAssetUploadUrl: (key, contentType) =>
          tryStorage('getAudioAssetUploadUrl', key, async () => {
            const { s3, getSignedUrl, PutObjectCommand, StorageClass, mime } = await getS3();
            const command = new PutObjectCommand({
              Bucket: bucket,
              Key: key,
              ContentType: contentType ?? (mime.lookup(key) || 'application/octet-stream'),
              StorageClass: StorageClass.STANDARD
            });
            return getSignedUrl(s3, command, {
              // a slow phone may take a while to start sending
              expiresIn: ms('2mins') / 1000
            });
          }),
        putAgentImage: (key, bytes, mediaType) =>
          checkAgentImageKey('putAgentImage', key).pipe(
            Effect.andThen(
              tryStorage('putAgentImage', key, async () => {
                const { s3, PutObjectCommand, StorageClass } = await getS3();
                return s3.send(
                  new PutObjectCommand({
                    Bucket: bucket,
                    Key: key,
                    Body: bytes,
                    ContentType: mediaType,
                    CacheControl: 'private, max-age=31536000, immutable',
                    Tagging: 'state=pending',
                    StorageClass: StorageClass.STANDARD
                  })
                );
              })
            ),
            Effect.asVoid
          ),
        headAgentImage: (key) =>
          checkAgentImageKey('headAgentImage', key).pipe(
            Effect.andThen(
              tryStorage('headAgentImage', key, async () => {
                const { s3, HeadObjectCommand } = await getS3();
                try {
                  await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
                  return true;
                } catch (error) {
                  if (missing_object_schema.safeParse(error).success) return false;
                  throw error;
                }
              })
            )
          ),
        getAgentImageBytes: (key) =>
          checkAgentImageKey('getAgentImageBytes', key).pipe(
            Effect.andThen(
              tryStorage('getAgentImageBytes', key, async () => {
                const cached = imageCache.get(key);
                if (cached) return cached;
                const { s3, GetObjectCommand } = await getS3();
                try {
                  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
                  if (!object.Body) return null;
                  const bytes = await object.Body.transformToByteArray();
                  imageCache.set(key, bytes);
                  return bytes;
                } catch (error) {
                  if (missing_object_schema.safeParse(error).success) return null;
                  throw error;
                }
              })
            )
          ),
        tagAgentImagesSent: (keys) =>
          Effect.forEach([...new Set(keys)], tagSent, { concurrency: 8, discard: true }),
        deleteAgentImages: (keys) =>
          Effect.gen(function* () {
            const unique = [...new Set(keys)];
            for (const key of unique) yield* checkAgentImageKey('deleteAgentImages', key);
            for (const key of unique) imageCache.delete(key);
            for (let start = 0; start < unique.length; start += DELETE_BATCH) {
              const batch = unique.slice(start, start + DELETE_BATCH);
              const result = yield* tryStorage('deleteAgentImages', batch[0], async () => {
                const { s3, DeleteObjectsCommand } = await getS3();
                return s3.send(
                  new DeleteObjectsCommand({
                    Bucket: bucket,
                    Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true }
                  })
                );
              });
              if (result.Errors && result.Errors.length > 0) {
                return yield* Effect.fail(
                  StorageError.make({
                    operation: 'deleteAgentImages',
                    key: result.Errors[0]?.Key,
                    cause: result.Errors
                  })
                );
              }
            }
          }),
        deletePendingAgentImage: (key) =>
          checkAgentImageKey('deletePendingAgentImage', key).pipe(
            Effect.andThen(
              tryStorage('deletePendingAgentImage', key, async () => {
                const { s3, DeleteObjectCommand, GetObjectTaggingCommand } = await getS3();
                let tags;
                try {
                  tags = await s3.send(new GetObjectTaggingCommand({ Bucket: bucket, Key: key }));
                } catch (error) {
                  if (missing_object_schema.safeParse(error).success) return false;
                  throw error;
                }
                const pending = tags.TagSet?.some(
                  (tag) => tag.Key === 'state' && tag.Value === 'pending'
                );
                if (!pending) return false;
                await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
                imageCache.delete(key);
                return true;
              })
            )
          ),
        signAgentImageUrl: (key) =>
          checkAgentImageKey('signAgentImageUrl', key).pipe(
            Effect.andThen(
              tryStorage('signAgentImageUrl', key, async () => {
                const { s3, getSignedUrl, GetObjectCommand } = await getS3();
                return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
                  expiresIn: ms('10mins') / 1000
                });
              })
            )
          )
      };
    })
  );
}
