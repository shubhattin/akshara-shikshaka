import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import sharp from 'sharp';
import { recordingDatabase } from '~/agents/server/fake_database';
import { WORD_IMAGE_SIZE } from '~/constants';
import { Database } from './database';
import { DatabaseError, ImageProcessingError, StorageError } from './errors';
import { ImageProcessor } from './image';
import { createOrReuseLetterPlaqueAsset, renderLetterPlaquePng } from './letter_plaque';
import { ObjectStorage } from './storage';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SIZE = WORD_IMAGE_SIZE * 2;

const pixelsOf = (image: Buffer) =>
  Effect.promise(async () => {
    const { data, info } = await sharp(image)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      width: info.width,
      height: info.height,
      at: (x: number, y: number) => [
        ...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)
      ]
    };
  });

/** Bounding box of the akṣara: the pixels of its exact ink, #1c2559. */
const inkOf = (pixels: {
  width: number;
  height: number;
  at: (x: number, y: number) => number[];
}) => {
  const ink = { count: 0, left: pixels.width, right: 0, top: pixels.height, bottom: 0 };
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) {
      const [r, g, b, a] = pixels.at(x, y);
      if (r !== 0x1c || g !== 0x25 || b !== 0x59 || a !== 255) continue;
      ink.count++;
      ink.left = Math.min(ink.left, x);
      ink.right = Math.max(ink.right, x);
      ink.top = Math.min(ink.top, y);
      ink.bottom = Math.max(ink.bottom, y);
    }
  }
  return ink;
};

describe('renderLetterPlaquePng', () => {
  it.effect.each(['कॣ', 'ङॄ', 'ॡ', 'ॠ', 'क्ष', 'अ'])('draws %s on a transparent plaque', (akshara) =>
    Effect.gen(function* () {
      const png = yield* renderLetterPlaquePng(akshara);
      expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      expect(png.byteLength).toBeGreaterThan(50_000);

      const pixels = yield* pixelsOf(png);
      expect([pixels.width, pixels.height]).toEqual([SIZE, SIZE]);
      const last = SIZE - 1;
      for (const [x, y] of [
        [0, 0],
        [last, 0],
        [0, last],
        [last, last]
      ] as const) {
        expect(pixels.at(x, y)[3]).toBe(0);
      }

      const ink = inkOf(pixels);
      expect(ink.count).toBeGreaterThan(20_000);
      // centered (within 1%: font metrics are a little larger than the ink), and as large as the leaf allows without touching its line
      expect(Math.abs((ink.left + ink.right) / 2 - SIZE / 2)).toBeLessThan(SIZE * 0.01);
      expect(Math.abs((ink.top + ink.bottom) / 2 - SIZE / 2)).toBeLessThan(SIZE * 0.01);
      const [width, height] = [ink.right - ink.left, ink.bottom - ink.top];
      expect(width).toBeLessThanOrEqual(542);
      expect(height).toBeLessThanOrEqual(482);
      expect(width > 520 || height > 460).toBe(true);
    })
  );

  it.effect('gives the same bytes every time, for either Unicode form', () =>
    Effect.gen(function* () {
      const first = yield* renderLetterPlaquePng('कॣ');
      const again = yield* renderLetterPlaquePng(' कॣ '.normalize('NFD'));
      expect(again.equals(first)).toBe(true);
      const other = yield* renderLetterPlaquePng('कॢ');
      expect(other.equals(first)).toBe(false);
    })
  );

  it.effect('draws in the font asked for', () =>
    Effect.gen(function* () {
      const serif = yield* renderLetterPlaquePng('अ');
      const sans = yield* renderLetterPlaquePng('अ', { fontFamily: 'Noto_Sans_Devanagari' });
      expect(sans.equals(serif)).toBe(false);
    })
  );

  it.effect('refuses a blank akṣara', () =>
    Effect.gen(function* () {
      const error = yield* renderLetterPlaquePng('  ').pipe(Effect.flip);
      expect(error).toBeInstanceOf(ImageProcessingError);
    })
  );
});

describe('createOrReuseLetterPlaqueAsset', () => {
  const INPUT = { word: 'कॣ-कारः', akshara: 'कॣ', textEn: 'the letter kḹ' };
  const DESCRIPTION = 'the letter kḹ (कॣ-कारः)';
  const KEY = /^001_akshara\/image_assets\/[0-9a-f-]{36}\.webp$/;

  /** Storage and image doubles recording what they are asked. */
  const recordingServices = (options: { uploadFails?: boolean; deleteFails?: boolean } = {}) => {
    const uploaded: { key: string; bytes: string }[] = [];
    const deleted: string[] = [];
    const resized: { png: boolean; size: number[]; trim?: boolean }[] = [];
    const failed = (operation: string, key: string) =>
      Effect.fail(StorageError.make({ operation, key, cause: new Error('S3 is down') }));
    const layer = Layer.mergeAll(
      Layer.succeed(ImageProcessor)({
        resizeImage: (input, width, height, _webp, resize) =>
          Effect.sync(() => {
            resized.push({
              png: Buffer.isBuffer(input) && input.subarray(0, 8).equals(PNG_SIGNATURE),
              size: [width, height],
              trim: resize?.trimTransparent
            });
            return Buffer.from('webp');
          })
      }),
      Layer.succeed(ObjectStorage)({
        uploadAssetFile: (key, bytes) => {
          uploaded.push({ key, bytes: bytes.toString() });
          return options.uploadFails ? failed('uploadAssetFile', key) : Effect.succeed({});
        },
        deleteAssetFile: (key) => {
          deleted.push(key);
          return options.deleteFails ? failed('deleteAssetFile', key) : Effect.succeed({});
        },
        getAudioAssetUploadUrl: () => Effect.die('unused'),
        putAgentImage: () => Effect.die('unused'),
        headAgentImage: () => Effect.die('unused'),
        getAgentImageBytes: () => Effect.die('unused'),
        tagAgentImagesSent: () => Effect.die('unused'),
        deleteAgentImages: () => Effect.die('unused'),
        deletePendingAgentImage: () => Effect.die('unused'),
        signAgentImageUrl: () => Effect.die('unused')
      })
    );
    return { layer, uploaded, deleted, resized };
  };

  it.effect('reuses the asset with the same description', () => {
    const services = recordingServices();
    const database = recordingDatabase({
      find_letter_plaque_asset: [[41, '001_akshara/image_assets/old.webp']]
    });
    return Effect.gen(function* () {
      const asset = yield* createOrReuseLetterPlaqueAsset(INPUT);
      expect(asset).toEqual({
        id: 41,
        s3_key: '001_akshara/image_assets/old.webp',
        reused: true
      });
      expect(database.queries.map((query) => query.operation)).toEqual([
        'find_letter_plaque_asset'
      ]);
      expect(database.queries[0]?.params).toContain(DESCRIPTION);
      expect(services.resized).toEqual([]);
      expect(services.uploaded).toEqual([]);
    }).pipe(Effect.provide(Layer.merge(services.layer, database.layer)));
  });

  it.effect('draws, uploads and saves a new one', () => {
    const services = recordingServices();
    const database = recordingDatabase({ insert_letter_plaque_asset: [[42]] });
    return Effect.gen(function* () {
      const asset = yield* createOrReuseLetterPlaqueAsset(INPUT);
      expect(asset).toEqual({ id: 42, s3_key: expect.stringMatching(KEY), reused: false });
      expect(services.resized).toEqual([
        { png: true, size: [WORD_IMAGE_SIZE, WORD_IMAGE_SIZE], trim: true }
      ]);
      expect(services.uploaded).toEqual([{ key: asset.s3_key, bytes: 'webp' }]);
      expect(services.deleted).toEqual([]);
      const insert = database.queries.find(
        (query) => query.operation === 'insert_letter_plaque_asset'
      );
      expect(insert?.params).toEqual(
        expect.arrayContaining([DESCRIPTION, WORD_IMAGE_SIZE, WORD_IMAGE_SIZE, asset.s3_key])
      );
    }).pipe(Effect.provide(Layer.merge(services.layer, database.layer)));
  });

  it.effect('removes the file when saving fails, and reports that failure', () => {
    // the clean-up failing too must not hide why there is no asset
    const services = recordingServices({ deleteFails: true });
    const database = recordingDatabase();
    const failingInsert = Layer.effect(Database)(
      Effect.gen(function* () {
        const found = yield* Database;
        return {
          ...found,
          run: (operation, run) =>
            operation === 'insert_letter_plaque_asset'
              ? Effect.fail(DatabaseError.make({ operation, cause: new Error('db is down') }))
              : found.run(operation, run)
        };
      })
    ).pipe(Layer.provide(database.layer));
    return Effect.gen(function* () {
      const error = yield* createOrReuseLetterPlaqueAsset(INPUT).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: 'DatabaseError',
        operation: 'insert_letter_plaque_asset'
      });
      expect(services.uploaded).toHaveLength(1);
      expect(services.deleted).toEqual(services.uploaded.map(({ key }) => key));
    }).pipe(Effect.provide(Layer.merge(services.layer, failingInsert)));
  });

  it.effect('removes the file when the insert gives no row', () => {
    const services = recordingServices();
    return Effect.gen(function* () {
      const error = yield* createOrReuseLetterPlaqueAsset(INPUT).pipe(Effect.flip);
      expect(error).toBeInstanceOf(DatabaseError);
      expect(services.deleted).toEqual(services.uploaded.map(({ key }) => key));
    }).pipe(Effect.provide(Layer.merge(services.layer, recordingDatabase().layer)));
  });

  it.effect('saves nothing when the upload fails', () => {
    const services = recordingServices({ uploadFails: true });
    const database = recordingDatabase();
    return Effect.gen(function* () {
      const error = yield* createOrReuseLetterPlaqueAsset(INPUT).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: 'StorageError', operation: 'uploadAssetFile' });
      expect(database.queries.map((query) => query.operation)).toEqual([
        'find_letter_plaque_asset'
      ]);
      expect(services.deleted).toHaveLength(1);
    }).pipe(Effect.provide(Layer.merge(services.layer, database.layer)));
  });
});
