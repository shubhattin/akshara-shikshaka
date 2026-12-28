import { Effect, Exit, Layer } from 'effect';
import { describe, expect, it } from '@effect/vitest';
import sharp from 'sharp';
import { AiProvider } from '~/effect/ai';
import { ObjectStorage } from '~/effect/storage';
import { Database } from '~/effect/database';
import { ImageProcessor } from '~/effect/image';
import { BackgroundWork } from '~/effect/background';
import { StorageError, AiProviderError, DatabaseError } from '~/effect/errors';
import {
  buildWordImageDescription,
  buildWordImagePrompt,
  WORD_IMAGE_ART_DIRECTION
} from '~/effect/word_image_prompt';
import { makeUploadImageAsset } from './image_assets';
import { uploadAudioAsset } from './audio_assets';

const AiTest = Layer.succeed(AiProvider)({
  openaiModel: () => {
    throw new Error('not used in this test');
  },
  gatewayModel: () => {
    throw new Error('not used in this test');
  },
  transcriptionModel: () => {
    throw new Error('not used in this test');
  },
  generateSpeech: () =>
    Effect.succeed({
      fileBuffer: Buffer.from('audio'),
      fileType: 'opus'
    }),
  generateImage: () => Effect.succeed({ base64: Buffer.from('png').toString('base64') }),
  embedText: () => Effect.succeed([0.1, 0.2])
});

const ImageTest = Layer.succeed(ImageProcessor)({
  resizeImage: () => Effect.succeed(Buffer.from('webp'))
});

const DatabaseUnused = Layer.succeed(Database)({
  run: (operation) => Effect.fail(DatabaseError.make({ operation, cause: new Error('db unused') })),
  transaction: (operation) =>
    Effect.fail(DatabaseError.make({ operation, cause: new Error('db unused') }))
});

/** The agent chat image methods, unused by these workflows. */
const agentImagesUnused = {
  putAgentImage: () => Effect.void,
  headAgentImage: () => Effect.succeed(false),
  getAgentImageBytes: () => Effect.succeed(null),
  tagAgentImagesSent: () => Effect.void,
  deleteAgentImages: () => Effect.void,
  deletePendingAgentImage: () => Effect.succeed(false),
  signAgentImageUrl: () => Effect.succeed('https://example.com/image')
};

describe('image upload workflow', () => {
  it.effect('builds a 1-step transparent watercolor prompt and deterministic metadata', () =>
    Effect.gen(function* () {
      const ai = yield* AiProvider;
      const image_calls: Array<{
        prompt: string;
        background?: string;
        outputFormat?: string;
      }> = [];
      const uploaded_keys: string[] = [];
      const trim_flags: Array<boolean | undefined> = [];

      const AiSpy = Layer.succeed(AiProvider)({
        ...ai,
        generateImage: (input) => {
          image_calls.push({
            prompt: input.prompt,
            background: input.background,
            outputFormat: input.outputFormat
          });
          return ai.generateImage(input);
        }
      });
      const ImageSpy = Layer.succeed(ImageProcessor)({
        resizeImage: (_buf, _w, _h, _webp, options) => {
          trim_flags.push(options?.trimTransparent);
          return Effect.succeed(Buffer.from('webp'));
        }
      });
      const StorageSpy = Layer.succeed(ObjectStorage)({
        uploadAssetFile: (key) => {
          uploaded_keys.push(key);
          return Effect.fail(
            StorageError.make({ operation: 'uploadAssetFile', key, cause: new Error('fail') })
          );
        },
        deleteAssetFile: () => Effect.succeed({}),
        getAudioAssetUploadUrl: () => Effect.succeed('https://example.com/upload'),
        ...agentImagesUnused
      });

      yield* makeUploadImageAsset({
        lang_id: 2,
        word_script_id: 1,
        word: 'अजः',
        text_en: 'goat'
      }).pipe(
        Effect.provide(AiSpy),
        Effect.provide(StorageSpy),
        Effect.provide(ImageSpy),
        Effect.provide(DatabaseUnused),
        Effect.provide(BackgroundWork.Test)
      );

      expect(uploaded_keys[0]).toMatch(/^001_akshara\/image_assets\/[0-9a-f-]+\.webp$/);
      expect(trim_flags).toEqual([true]);
      expect(image_calls).toHaveLength(1);
      expect(image_calls[0]?.background).toBe('transparent');
      expect(image_calls[0]?.outputFormat).toBe('png');
      expect(image_calls[0]?.prompt).toContain('अजः');
      expect(image_calls[0]?.prompt).toContain('goat');
      expect(image_calls[0]?.prompt).toContain(WORD_IMAGE_ART_DIRECTION);
    }).pipe(Effect.provide(AiTest))
  );

  it('builds deterministic search descriptions and scene prompts without an LLM call', () => {
    expect(buildWordImageDescription({ word: 'ॠ-कारः', textEn: 'the letter ṝ' })).toBe(
      'the letter ṝ (ॠ-कारः)'
    );
    expect(buildWordImageDescription({ word: 'एषणिका', textEn: "goldsmith's scale" })).toBe(
      "goldsmith's scale (एषणिका)"
    );
    expect(buildWordImageDescription({ word: 'अग्निः', textEn: '   ' })).toBe('अग्निः');
    const prompt = buildWordImagePrompt({
      word: 'उदरम्',
      textEn: 'belly, stomach',
      lang: 'Sanskrit',
      wordScript: 'Devanagari'
    });
    expect(prompt).toContain('never a pregnancy pose');
    expect(prompt).toContain('gilded wooden palm-leaf plaque');
    expect(prompt).not.toContain('reciting aloud');
  });

  it.effect('trims outer transparent margin to maximize icon space utilization', () =>
    Effect.gen(function* () {
      const images = yield* ImageProcessor;
      // 200x200 transparent PNG with a tiny 40x40 red square centered (80px empty margin on each side)
      const paddedPng = yield* Effect.promise(async () => {
        const square = await sharp({
          create: {
            width: 40,
            height: 40,
            channels: 4,
            background: { r: 220, g: 50, b: 30, alpha: 1 }
          }
        })
          .png()
          .toBuffer();
        return sharp({
          create: {
            width: 200,
            height: 200,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 }
          }
        })
          .composite([{ input: square, left: 80, top: 80 }])
          .png()
          .toBuffer();
      });

      const out = yield* images.resizeImage(paddedPng, 512, 512, undefined, {
        trimTransparent: true
      });
      const { meta, raw } = yield* Effect.promise(async () => ({
        meta: await sharp(out).metadata(),
        raw: await sharp(out).ensureAlpha().raw().toBuffer()
      }));
      expect(meta.width).toBe(512);
      expect(meta.height).toBe(512);
      expect(meta.hasAlpha).toBe(true);

      // After trimming & fitting into ~94% (pad=15px), pixel at (30, 30) should be opaque red, not transparent.
      const idx = (30 * 512 + 30) * 4;
      expect(raw[idx + 3]).toBeGreaterThan(200);
      // Corner pixel (0, 0) stays transparent.
      expect(raw[3]).toBe(0);
    }).pipe(Effect.provide(ImageProcessor.Live))
  );

  it.effect('returns image_upload_failed when S3 upload fails', () =>
    Effect.gen(function* () {
      const StorageFailUpload = Layer.succeed(ObjectStorage)({
        uploadAssetFile: () =>
          Effect.fail(
            StorageError.make({
              operation: 'uploadAssetFile',
              key: 'x',
              cause: new Error('upload fail')
            })
          ),
        deleteAssetFile: () => Effect.succeed({}),
        getAudioAssetUploadUrl: () => Effect.succeed('https://example.com/upload'),
        ...agentImagesUnused
      });

      const result = yield* makeUploadImageAsset({
        lang_id: 1,
        word_script_id: 1,
        word: 'राम',
        text_en: 'Rama'
      }).pipe(
        Effect.provide(AiTest),
        Effect.provide(StorageFailUpload),
        Effect.provide(ImageTest),
        Effect.provide(DatabaseUnused),
        Effect.provide(BackgroundWork.Test)
      );

      expect(result).toEqual({
        success: false,
        err_code: 'image_upload_failed'
      });
    })
  );

  it.effect('cleans up S3 when DB insert fails after upload', () =>
    Effect.gen(function* () {
      let deletedS3 = false;

      const StorageWithDeleteTrack = Layer.succeed(ObjectStorage)({
        uploadAssetFile: () => Effect.succeed({}),
        deleteAssetFile: () =>
          Effect.sync(() => {
            deletedS3 = true;
            return {};
          }),
        getAudioAssetUploadUrl: () => Effect.succeed('https://example.com/upload'),
        ...agentImagesUnused
      });

      const DatabaseFailInsert = Layer.succeed(Database)({
        run: (operation) =>
          Effect.fail(DatabaseError.make({ operation, cause: new Error('insert failed') })),
        transaction: (operation) =>
          Effect.fail(DatabaseError.make({ operation, cause: new Error('insert failed') }))
      });

      const exit = yield* Effect.exit(
        makeUploadImageAsset({
          lang_id: 1,
          word_script_id: 1,
          word: 'राम',
          text_en: 'Rama'
        }).pipe(
          Effect.provide(AiTest),
          Effect.provide(StorageWithDeleteTrack),
          Effect.provide(ImageTest),
          Effect.provide(DatabaseFailInsert),
          Effect.provide(BackgroundWork.Test)
        )
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(deletedS3).toBe(true);
    })
  );
});

describe('audio upload workflow', () => {
  it.effect('fails when AI speech generation fails', () =>
    Effect.gen(function* () {
      const AiFail = Layer.succeed(AiProvider)({
        openaiModel: () => {
          throw new Error('not used in this test');
        },
        gatewayModel: () => {
          throw new Error('not used in this test');
        },
        transcriptionModel: () => {
          throw new Error('not used in this test');
        },
        generateSpeech: () =>
          Effect.fail(
            AiProviderError.make({
              operation: 'generateSpeech',
              provider: 'openai',
              cause: new Error('tts fail')
            })
          ),
        generateImage: () => Effect.die('unused'),
        embedText: () => Effect.die('unused')
      });

      const StorageTest = Layer.succeed(ObjectStorage)({
        uploadAssetFile: () => Effect.succeed({}),
        deleteAssetFile: () => Effect.succeed({}),
        getAudioAssetUploadUrl: () => Effect.succeed('https://example.com/upload'),
        ...agentImagesUnused
      });

      const exit = yield* Effect.exit(
        uploadAudioAsset({
          text: 'राम',
          text_key: 'raama',
          voice: 'alloy',
          voice_language: 'Sanskrit'
        }).pipe(Effect.provide(AiFail), Effect.provide(StorageTest), Effect.provide(DatabaseUnused))
      );
      expect(Exit.isFailure(exit)).toBe(true);
    })
  );

  it.effect('cleans up S3 when audio DB insert fails', () =>
    Effect.gen(function* () {
      let deletedS3 = false;

      const StorageWithDeleteTrack = Layer.succeed(ObjectStorage)({
        uploadAssetFile: () => Effect.succeed({}),
        deleteAssetFile: () =>
          Effect.sync(() => {
            deletedS3 = true;
            return {};
          }),
        getAudioAssetUploadUrl: () => Effect.succeed('https://example.com/upload'),
        ...agentImagesUnused
      });

      const DatabaseFailInsert = Layer.succeed(Database)({
        run: (operation) =>
          Effect.fail(DatabaseError.make({ operation, cause: new Error('insert failed') })),
        transaction: (operation) =>
          Effect.fail(DatabaseError.make({ operation, cause: new Error('insert failed') }))
      });

      const exit = yield* Effect.exit(
        uploadAudioAsset({
          text: 'राम',
          text_key: 'raama',
          voice: 'alloy',
          voice_language: 'Sanskrit',
          lang_id: 1
        }).pipe(
          Effect.provide(AiTest),
          Effect.provide(StorageWithDeleteTrack),
          Effect.provide(DatabaseFailInsert)
        )
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(deletedS3).toBe(true);
    })
  );
});
