import { Effect } from 'effect';
import { and, eq, notExists, or } from 'drizzle-orm';
import { PROJECT_S3_ALIAS, WORD_IMAGE_SIZE } from '~/constants';
import { image_assets, text_lesson_words, word_image_jobs } from '~/db/schema';
import { dbRun, dbTransaction } from '~/effect/database';
import { DatabaseError } from '~/effect/errors';
import { ImageProcessor } from '~/effect/image';
import { reportSwallowedEffect } from '~/effect/posthog_error';
import { ObjectStorage } from '~/effect/storage';
import { buildWordImageDescription } from '~/effect/word_image_prompt';

/** The files and `image_assets` rows of generated word pictures. */

/** `image_assets.description` is a `varchar(150)`. */
const IMAGE_DESCRIPTION_MAX_LENGTH = 150;

/** "meaning (word)", cut to what the column takes: the picture is paid for before it is saved. */
export const wordImageDescription = (input: { word: string; textEn: string }): string =>
  Array.from(buildWordImageDescription(input)).slice(0, IMAGE_DESCRIPTION_MAX_LENGTH).join('');

/** Resize, upload and record a generated picture. A file without its row is removed again. */
export const saveGeneratedImageBuffer = Effect.fn('image_jobs.save_image')(function* (input: {
  buffer: Buffer;
  word: string;
  textEn: string;
}) {
  const images = yield* ImageProcessor;
  const storage = yield* ObjectStorage;
  const description = wordImageDescription(input);
  const resized = yield* images.resizeImage(
    input.buffer,
    WORD_IMAGE_SIZE,
    WORD_IMAGE_SIZE,
    undefined,
    { trimTransparent: true }
  );
  const s3_key = `${PROJECT_S3_ALIAS}/image_assets/${crypto.randomUUID()}.webp` as const;
  const insert = dbRun('image_jobs.insert_asset', (client) =>
    client
      .insert(image_assets)
      .values({ description, width: WORD_IMAGE_SIZE, height: WORD_IMAGE_SIZE, s3_key })
      .returning({ id: image_assets.id })
  ).pipe(
    Effect.flatMap(([row]) =>
      row
        ? Effect.succeed(row.id)
        : Effect.fail(
            DatabaseError.make({
              operation: 'image_jobs.insert_asset',
              cause: new Error('Insert returned no row')
            })
          )
    )
  );
  const id = yield* storage.uploadAssetFile(s3_key, resized).pipe(
    // the same key and bytes again: safe, and cheaper than generating the picture again
    Effect.retry({ times: 2 }),
    Effect.andThen(insert),
    Effect.tapError(() => storage.deleteAssetFile(s3_key).pipe(Effect.ignore))
  );
  return { id, s3_key };
});

/** Delete a picture and its file, unless a word or an image job still uses it. */
export const deleteImageAssetIfUnreferenced = Effect.fn('image_jobs.delete_unreferenced')(
  function* (assetId: number) {
    const s3Key = yield* dbTransaction('image_jobs.delete_unreferenced', async (tx) => {
      // Locked first: whoever is taking the picture now is done before the check below looks, and
      // nobody can take it until the delete is over.
      const [asset] = await tx
        .select({ id: image_assets.id })
        .from(image_assets)
        .where(eq(image_assets.id, assetId))
        .for('update');
      if (!asset) return null;
      const [deleted] = await tx
        .delete(image_assets)
        .where(
          and(
            eq(image_assets.id, assetId),
            notExists(
              tx
                .select({ id: text_lesson_words.id })
                .from(text_lesson_words)
                .where(eq(text_lesson_words.image_id, assetId))
            ),
            notExists(
              tx
                .select({ id: word_image_jobs.id })
                .from(word_image_jobs)
                .where(
                  or(
                    eq(word_image_jobs.image_asset_id, assetId),
                    eq(word_image_jobs.replaced_image_id, assetId)
                  )
                )
            )
          )
        )
        .returning({ s3_key: image_assets.s3_key });
      return deleted?.s3_key ?? null;
    });
    if (s3Key === null) return { deleted: false };
    const storage = yield* ObjectStorage;
    yield* storage
      .deleteAssetFile(s3Key)
      .pipe(
        Effect.catch((error) =>
          reportSwallowedEffect(error, 'image_jobs.delete_file', { s3_key: s3Key })
        )
      );
    return { deleted: true };
  }
);

/** Clean up pictures nobody wants any more. Best-effort: what they belonged to is settled already. */
export const discardImageAssets = (assetIds: readonly number[]) =>
  Effect.forEach(
    new Set(assetIds),
    (assetId) =>
      deleteImageAssetIfUnreferenced(assetId).pipe(
        Effect.catch((error) =>
          reportSwallowedEffect(error, 'image_jobs.discard_asset', { asset_id: assetId })
        )
      ),
    { concurrency: 4, discard: true }
  );
