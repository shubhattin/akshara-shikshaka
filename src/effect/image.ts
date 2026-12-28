import { Context, Effect, Layer } from 'effect';
import type sharp from 'sharp';
import { ImageProcessingError } from './errors';

export type ResizeImageOptions = {
  /**
   * Trim uniform outer transparent pixels before fitting into the target box (with ~3% padding),
   * so small icon cards maximize subject size without wasted transparent margin.
   */
  readonly trimTransparent?: boolean;
};

export class ImageProcessor extends Context.Service<
  ImageProcessor,
  {
    readonly resizeImage: (
      inputPng: Buffer | string,
      width: number,
      height: number,
      webp_options?: sharp.WebpOptions,
      options?: ResizeImageOptions
    ) => Effect.Effect<Buffer, ImageProcessingError>;
  }
>()('ImageProcessor') {
  static readonly Live = Layer.succeed(ImageProcessor)({
    resizeImage: (inputPng, width, height, webp_options, options) =>
      Effect.tryPromise({
        try: async () => {
          // loaded on first use: its native library would slow every cold start
          const { default: sharp } = await import('sharp');
          const webpConfig: sharp.WebpOptions = {
            quality: 80,
            effort: 5,
            alphaQuality: options?.trimTransparent ? 85 : 80,
            lossless: false,
            nearLossless: false,
            smartSubsample: true,
            ...webp_options
          };

          if (options?.trimTransparent) {
            const padX = Math.round(width * 0.03);
            const padY = Math.round(height * 0.03);
            const innerWidth = Math.max(1, width - padX * 2);
            const innerHeight = Math.max(1, height - padY * 2);
            const transparent = { r: 0, g: 0, b: 0, alpha: 0 };

            // Fall back to untrimmed input if the image is completely uniform.
            let source: Buffer | string = inputPng;
            try {
              const trimmed = await sharp(inputPng).trim({ threshold: 10 }).toBuffer();
              const meta = await sharp(trimmed).metadata();
              if ((meta.width ?? 0) > 0 && (meta.height ?? 0) > 0) {
                source = trimmed;
              }
            } catch {
              source = inputPng;
            }

            return sharp(source)
              .resize({
                width: innerWidth,
                height: innerHeight,
                fit: 'contain',
                position: 'centre',
                background: transparent,
                kernel: sharp.kernel.lanczos3,
                fastShrinkOnLoad: true
              })
              .extend({
                top: padY,
                bottom: height - innerHeight - padY,
                left: padX,
                right: width - innerWidth - padX,
                background: transparent
              })
              .webp(webpConfig)
              .toBuffer();
          }

          return sharp(inputPng)
            .resize({
              width,
              height,
              fit: 'cover',
              position: 'centre',
              kernel: sharp.kernel.lanczos3,
              withoutEnlargement: true,
              fastShrinkOnLoad: true
            })
            .webp(webpConfig)
            .toBuffer();
        },
        catch: (cause) => ImageProcessingError.make({ operation: 'resizeImage', cause })
      }).pipe(Effect.annotateLogs({ category: 'image', operation: 'resizeImage' }))
  });
}
