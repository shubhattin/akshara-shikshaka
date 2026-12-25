import { fitImageSize, type AgentImageMediaType } from '~/agents/image_attachments';

/** WebP (JPEG where the browser can't encode WebP) at this quality. */
const ENCODE_QUALITY = 0.85;

export type EncodedImage = {
  blob: Blob;
  mediaType: AgentImageMediaType;
  width: number;
  height: number;
};

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, ENCODE_QUALITY));

/**
 * Resize a picked image in the browser (see `fitImageSize`) and re-encode it as WebP, or JPEG
 * where WebP encoding is missing (some Safari versions). Phone photos keep their orientation;
 * re-encoding drops EXIF/GPS; an animated GIF keeps its first frame. Throws when the browser
 * cannot decode the file (e.g. HEIC outside Safari).
 */
export async function resizeImageFile(file: Blob): Promise<EncodedImage> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { width, height } = fitImageSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);

    const webp = await toBlob(canvas, 'image/webp');
    if (webp && webp.type === 'image/webp') {
      return { blob: webp, mediaType: 'image/webp', width, height };
    }
    // JPEG has no alpha: transparent areas would turn black, so paint white under them.
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    const jpeg = await toBlob(canvas, 'image/jpeg');
    if (!jpeg || jpeg.type !== 'image/jpeg') throw new Error('Could not encode the image');
    return { blob: jpeg, mediaType: 'image/jpeg', width, height };
  } finally {
    bitmap.close();
  }
}
