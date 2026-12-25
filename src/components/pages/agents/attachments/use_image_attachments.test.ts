import { describe, expect, test } from 'vitest';
import { imageUploadFormData } from './use_image_attachments';

const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 9]);
const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

describe('imageUploadFormData', () => {
  test('names the multipart upload to match the re-encoded image type', () => {
    const webpForm = imageUploadFormData({
      blob: new Blob([webpBytes], { type: 'image/webp' }),
      mediaType: 'image/webp',
      width: 100,
      height: 100
    });
    const webpFile = webpForm.get('image');
    expect(webpFile).toBeInstanceOf(File);
    if (webpFile instanceof File) {
      expect(webpFile.name).toBe('image.webp');
      expect(webpFile.type).toBe('image/webp');
    }

    const jpegForm = imageUploadFormData({
      blob: new Blob([jpegBytes], { type: 'image/jpeg' }),
      mediaType: 'image/jpeg',
      width: 100,
      height: 100
    });
    const jpegFile = jpegForm.get('image');
    expect(jpegFile).toBeInstanceOf(File);
    if (jpegFile instanceof File) {
      expect(jpegFile.name).toBe('image.jpg');
      expect(jpegFile.type).toBe('image/jpeg');
    }
  });
});
