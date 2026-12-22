import { convertToModelMessages, validateUIMessages } from 'ai';
import { describe, expect, it } from 'vitest';
import { PROJECT_S3_ALIAS } from '~/constants';
import { AGENT_DATA_SCHEMAS, dataPartToModel } from './gesture_refs';
import {
  agentImageKey,
  collectImageKeys,
  countImageAttachments,
  fitImageSize,
  IMAGE_FILE_ACCEPT,
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  imageDisplayUrl,
  isAgentImageKey,
  isImageFile,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_INPUT_BYTES,
  MAX_STORED_IMAGE_BYTES,
  messageImageAttachments,
  missingImageText,
  nextPastedImageName,
  removedImageKeys,
  sniffImageType,
  validateMessageImages
} from './image_attachments';
import type { AgentUIMessage, ImageAttachmentData } from './ui_message';

const KEY_A = `${PROJECT_S3_ALIAS}/agent_chat_images/AbCdEfGhIjKlMnOpQrStU.webp`;
const KEY_B = `${PROJECT_S3_ALIAS}/agent_chat_images/zyxwvutsrqponmlkji_-0.jpg`;

const makeImage = (overrides: Partial<ImageAttachmentData> = {}): ImageAttachmentData => ({
  id: 'img-1',
  key: KEY_A,
  name: 'glyph.png',
  mediaType: 'image/webp',
  size: 48_000,
  width: 1200,
  height: 900,
  ...overrides
});

const userMessage = (id: string, images: ImageAttachmentData[], text = 'Look'): AgentUIMessage => ({
  id,
  role: 'user',
  parts: [
    ...images.map((data) => ({ type: 'data-image_attachment' as const, data })),
    { type: 'text', text }
  ]
});

describe('image attachment limits', () => {
  it('uses the agreed caps', () => {
    expect(MAX_IMAGE_ATTACHMENTS).toBe(4);
    expect(MAX_CHAT_IMAGE_ATTACHMENTS).toBe(20);
    expect(MAX_IMAGE_INPUT_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_STORED_IMAGE_BYTES).toBe(1.5 * 1024 * 1024);
    expect(IMAGE_MAX_EDGE).toBe(1568);
    expect(IMAGE_MAX_PIXELS).toBe(1_150_000);
    expect(IMAGE_FILE_ACCEPT).toContain('image/png');
    expect(IMAGE_FILE_ACCEPT).toContain('image/gif');
  });
});

describe('fitImageSize', () => {
  it('never upscales small images', () => {
    expect(fitImageSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitImageSize(1, 1)).toEqual({ width: 1, height: 1 });
  });

  it('fits the long edge within 1568 px', () => {
    // 1568 × 392 = 614,656 px: only the edge cap applies
    expect(fitImageSize(3136, 784)).toEqual({ width: 1568, height: 392 });
    const tall = fitImageSize(500, 4000);
    expect(tall.height).toBeLessThanOrEqual(IMAGE_MAX_EDGE);
  });

  it('keeps the area within 1.15 MP and the aspect ratio', () => {
    const photo = fitImageSize(4032, 3024);
    expect(photo.width * photo.height).toBeLessThanOrEqual(IMAGE_MAX_PIXELS);
    expect(Math.max(photo.width, photo.height)).toBeLessThanOrEqual(IMAGE_MAX_EDGE);
    expect(photo.width / photo.height).toBeCloseTo(4 / 3, 2);

    const square = fitImageSize(1568, 1568);
    expect(square.width).toBe(square.height);
    expect(square.width * square.height).toBeLessThanOrEqual(IMAGE_MAX_PIXELS);
  });

  it('survives degenerate input', () => {
    expect(fitImageSize(0, 100)).toEqual({ width: 1, height: 1 });
  });
});

describe('agent image keys', () => {
  it('accepts only chat image keys of this project', () => {
    expect(isAgentImageKey(KEY_A)).toBe(true);
    expect(isAgentImageKey(KEY_B)).toBe(true);
    expect(isAgentImageKey(agentImageKey('AbCdEfGhIjKlMnOpQrStU', 'image/jpeg'))).toBe(true);
    expect(isAgentImageKey(`${PROJECT_S3_ALIAS}/image_assets/AbCdEfGhIjKlMnOpQrStU.webp`)).toBe(
      false
    );
    expect(isAgentImageKey(`002_krida/agent_chat_images/AbCdEfGhIjKlMnOpQrStU.webp`)).toBe(false);
    expect(isAgentImageKey(`${PROJECT_S3_ALIAS}/agent_chat_images/short.webp`)).toBe(false);
    expect(isAgentImageKey(`${PROJECT_S3_ALIAS}/agent_chat_images/AbCdEfGhIjKlMnOpQrStU.png`)).toBe(
      false
    );
    expect(isAgentImageKey(`${PROJECT_S3_ALIAS}/agent_chat_images/../image_assets/x.webp`)).toBe(
      false
    );
    expect(isAgentImageKey(`${KEY_A}\n`)).toBe(false);
    expect(isAgentImageKey(null)).toBe(false);
  });

  it('builds the display route URL', () => {
    expect(imageDisplayUrl(KEY_A)).toBe(`/api/agents/images?key=${encodeURIComponent(KEY_A)}`);
  });
});

describe('sniffImageType', () => {
  it('recognises WebP and JPEG by their magic bytes', () => {
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50
    ]);
    expect(sniffImageType(webp)).toBe('image/webp');
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe('image/jpeg');
  });

  it('rejects everything else', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniffImageType(png)).toBeNull();
    const gif = new TextEncoder().encode('GIF89a......');
    expect(sniffImageType(gif)).toBeNull();
    // RIFF but not WebP (a WAV file)
    expect(sniffImageType(new TextEncoder().encode('RIFF....WAVEfmt '))).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe('isImageFile', () => {
  it('takes images by type or extension', () => {
    expect(isImageFile({ name: 'shot.png', type: 'image/png' })).toBe(true);
    expect(isImageFile({ name: 'IMG_0001.HEIC', type: '' })).toBe(true);
    expect(isImageFile({ name: 'anim.gif', type: 'image/gif' })).toBe(true);
    expect(isImageFile({ name: 'vector.svg', type: 'image/svg+xml' })).toBe(false);
    expect(isImageFile({ name: 'words.csv', type: 'text/csv' })).toBe(false);
  });
});

describe('message images', () => {
  it('collects images and keys from messages', () => {
    const one = userMessage('u1', [makeImage()]);
    const two = userMessage('u2', [
      makeImage({ id: 'img-2', key: KEY_B, mediaType: 'image/jpeg' })
    ]);
    expect(messageImageAttachments(one)).toEqual([makeImage()]);
    expect(collectImageKeys([one, two, one])).toEqual([KEY_A, KEY_B]);
    expect(countImageAttachments([one, two])).toBe(2);
  });

  it('validates per-message and per-chat caps, keys and duplicates', () => {
    expect(validateMessageImages([makeImage()])).toBeNull();
    const five = Array.from({ length: 5 }, (_, i) =>
      makeImage({ id: `img-${i}`, key: agentImageKey(`abcdefghij${i}`, 'image/webp') })
    );
    expect(validateMessageImages(five)).toContain(`at most ${MAX_IMAGE_ATTACHMENTS}`);
    expect(validateMessageImages([makeImage()], MAX_CHAT_IMAGE_ATTACHMENTS)).toContain(
      'start a new chat'
    );
    expect(validateMessageImages([makeImage()], MAX_CHAT_IMAGE_ATTACHMENTS - 1)).toBeNull();
    expect(
      validateMessageImages([makeImage({ key: `${PROJECT_S3_ALIAS}/image_assets/x.webp` })])
    ).toContain('not a valid uploaded image');
    expect(validateMessageImages([makeImage({ mediaType: 'image/jpeg' })])).toContain(
      'not a valid uploaded image'
    );
    expect(validateMessageImages([makeImage(), makeImage({ id: 'img-2' })])).toContain('twice');
  });

  it('lists keys no message still uses after a rewrite', () => {
    const kept = userMessage('u1', [makeImage()]);
    const dropped = userMessage('u2', [
      makeImage({ id: 'img-2', key: KEY_B, mediaType: 'image/jpeg' })
    ]);
    expect(removedImageKeys([kept, dropped], [kept])).toEqual([KEY_B]);
    // an edited message that keeps its image keeps the key
    const edited = userMessage('u2', [makeImage()], 'Edited');
    expect(removedImageKeys([kept, dropped], [edited])).toEqual([KEY_B]);
    expect(removedImageKeys([kept], [userMessage('u9', [makeImage()])])).toEqual([]);
    expect(removedImageKeys([], [kept])).toEqual([]);
  });

  it('names pasted images without collisions', () => {
    expect(nextPastedImageName([], 'image/webp')).toBe('pasted-image-1.webp');
    expect(nextPastedImageName(['pasted-image-1.webp'], 'image/webp')).toBe('pasted-image-2.webp');
    expect(nextPastedImageName(['pasted-image-1.webp'], 'image/jpeg')).toBe('pasted-image-1.jpg');
  });
});

describe('image attachments for the model', () => {
  const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
  const toModel = (messages: AgentUIMessage[], map?: ReadonlyMap<string, Uint8Array>) =>
    convertToModelMessages<AgentUIMessage>(messages, {
      convertDataPart: (part) => dataPartToModel(part, map)
    });

  it('sends the stored bytes as a file part, in message order', async () => {
    const map = new Map([[KEY_A, bytes]]);
    const [model] = await toModel([userMessage('u1', [makeImage()], 'What is this?')], map);
    expect(model).toMatchObject({
      role: 'user',
      content: [
        { type: 'file', mediaType: 'image/webp', data: bytes },
        { type: 'text', text: 'What is this?' }
      ]
    });
  });

  it('falls back to a note when the bytes are missing', async () => {
    const [model] = await toModel([userMessage('u1', [makeImage()])], new Map());
    expect(model).toMatchObject({
      role: 'user',
      content: [
        { type: 'text', text: missingImageText('glyph.png') },
        { type: 'text', text: 'Look' }
      ]
    });
    expect(missingImageText('glyph.png')).toBe('(Image "glyph.png" is no longer available.)');
  });

  it('round-trips through storage and reads the same on every turn', async () => {
    const message = userMessage('u1', [
      makeImage(),
      makeImage({ id: 'img-2', key: KEY_B, mediaType: 'image/jpeg', name: 'scan.jpg' })
    ]);
    // JSONB keeps the values but not the key order: the stored part comes back reordered.
    const { id, key, name, mediaType, size, width, height } = makeImage();
    const stored: AgentUIMessage = {
      role: 'user',
      parts: [
        {
          data: { height, width, size, mediaType, name, key, id },
          type: 'data-image_attachment'
        },
        {
          data: {
            height,
            width,
            size,
            mediaType: 'image/jpeg',
            name: 'scan.jpg',
            key: KEY_B,
            id: 'img-2'
          },
          type: 'data-image_attachment'
        },
        { text: 'Look', type: 'text' }
      ],
      id: 'u1'
    };
    const [validated] = await validateUIMessages<AgentUIMessage>({
      messages: [stored],
      dataSchemas: AGENT_DATA_SCHEMAS
    });
    const map = new Map([
      [KEY_A, bytes],
      [KEY_B, new Uint8Array([0xff, 0xd8, 0xff, 0xdb])]
    ]);
    const first = await toModel([message], map);
    const again = await toModel([validated!], new Map(map));
    expect(again).toEqual(first);
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    expect(first[0]!.content).toHaveLength(3);
  });

  it('refuses image parts with foreign keys, mismatched types or oversize at validation', async () => {
    const validate = (data: ImageAttachmentData) =>
      validateUIMessages<AgentUIMessage>({
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'data-image_attachment', data }] }],
        dataSchemas: AGENT_DATA_SCHEMAS
      });
    await expect(validate(makeImage())).resolves.toHaveLength(1);
    await expect(
      validate(makeImage({ key: `${PROJECT_S3_ALIAS}/image_assets/AbCdEfGhIjKlMnOpQrStU.webp` }))
    ).rejects.toThrow();
    await expect(validate(makeImage({ mediaType: 'image/jpeg' }))).rejects.toThrow();
    await expect(validate(makeImage({ size: MAX_STORED_IMAGE_BYTES + 1 }))).rejects.toThrow();
    await expect(validate(makeImage({ width: IMAGE_MAX_EDGE + 1 }))).rejects.toThrow();
  });
});
