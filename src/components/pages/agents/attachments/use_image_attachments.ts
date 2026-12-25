import { useEffect, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  imageDisplayUrl,
  imageKeyExtension,
  isAgentImageKey,
  isImageFile,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_INPUT_BYTES,
  MAX_STORED_IMAGE_BYTES,
  formatImageBytes,
  nextPastedImageName
} from '~/agents/image_attachments';
import type { ImageAttachmentData } from '~/agents/ui_message';
import { resizeImageFile, type EncodedImage } from './resize_image';

/** One image in the composer, from the moment it is picked until the message goes out. */
export type ComposerImage = {
  id: string;
  name: string;
  status: 'uploading' | 'ready' | 'error';
  /** An object URL shown while uploading (revoked once the stored image shows, or on removal) */
  objectUrl: string | null;
  /** Set once uploaded */
  data: ImageAttachmentData | null;
  error: string | null;
  /** The resized image, kept for a retry while the upload failed */
  encoded: EncodedImage | null;
};

/** What the chip shows: the local copy while uploading, the stored image after. */
export const composerImageSrc = (image: ComposerImage) =>
  image.objectUrl ?? (image.data ? imageDisplayUrl(image.data.key) : null);

const upload_response_schema = z.object({
  key: z.string(),
  mediaType: z.enum(['image/webp', 'image/jpeg']),
  size: z.number()
});

const error_response_schema = z.object({ error: z.string() });

/**
 * Multipart body for `/api/agents/images`. The filename's extension matches the re-encoded
 * bytes (`image.webp` / `image.jpg`), not the user's original filename (e.g. `shot.png`): Bun's
 * `request.formData()` derives `File.type` from the filename extension rather than the part's
 * `Content-Type` header, so a mismatched extension fails the server's content-type check.
 */
export function imageUploadFormData(encoded: EncodedImage): FormData {
  const form = new FormData();
  form.append('image', encoded.blob, `image.${imageKeyExtension(encoded.mediaType)}`);
  return form;
}

async function uploadImage(encoded: EncodedImage) {
  const response = await fetch('/api/agents/images', {
    method: 'POST',
    body: imageUploadFormData(encoded)
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const failed = error_response_schema.safeParse(body);
    throw new Error(failed.success ? failed.data.error : `Upload failed (${response.status})`);
  }
  const parsed = upload_response_schema.parse(body);
  if (!isAgentImageKey(parsed.key)) throw new Error('Upload failed');
  return parsed;
}

/** Throw away uploads that will not be sent (only deleted while still pending). Best-effort. */
export function discardImageUploads(images: readonly ImageAttachmentData[]) {
  for (const image of images) {
    void fetch(imageDisplayUrl(image.key), { method: 'DELETE', keepalive: true }).catch(
      () => undefined
    );
  }
}

const TOO_MANY = `You can attach up to ${MAX_IMAGE_ATTACHMENTS} images per message.`;
const CHAT_FULL = `A chat can hold at most ${MAX_CHAT_IMAGE_ATTACHMENTS} images; start a new chat to attach more.`;

/**
 * A composer's image attachments: each picked, dropped or pasted image is resized in the
 * browser, uploaded (tagged pending until sent) and shown as a chip. `priorCount` is how many
 * images the chat already holds (sent and queued), for the per-chat cap. With `enabled` false it
 * attaches nothing.
 */
export function useImageAttachments({
  enabled,
  priorCount = 0
}: {
  enabled: boolean;
  priorCount?: number;
}) {
  const [images, setImagesState] = useState<ComposerImage[]>([]);
  // The latest list, also between renders (uploads finishing together each update it).
  const latest = useRef<ComposerImage[]>([]);
  const setImages = (next: ComposerImage[]) => {
    latest.current = next;
    setImagesState(next);
  };
  const update = (id: string, patch: Partial<ComposerImage>) => {
    const item = latest.current.find((entry) => entry.id === id);
    if (!item) return false;
    setImages(latest.current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    return true;
  };
  const revoke = (image: ComposerImage) => {
    if (image.objectUrl) URL.revokeObjectURL(image.objectUrl);
  };

  // Object URLs die with the composer.
  useEffect(
    () => () => {
      for (const image of latest.current) revoke(image);
    },
    []
  );

  const runUpload = async (id: string, encoded: EncodedImage) => {
    const item = latest.current.find((entry) => entry.id === id);
    if (!item) return;
    try {
      const name = item.name;
      const stored = await uploadImage(encoded);
      const data: ImageAttachmentData = {
        id,
        key: stored.key,
        name,
        mediaType: stored.mediaType,
        size: stored.size,
        width: encoded.width,
        height: encoded.height
      };
      const current = latest.current.find((entry) => entry.id === id);
      if (!current) {
        // removed while uploading
        discardImageUploads([data]);
        return;
      }
      revoke(current);
      update(id, {
        status: 'ready',
        data,
        error: null,
        encoded: null,
        objectUrl: null
      });
    } catch (error) {
      update(id, {
        status: 'error',
        error: error instanceof Error ? error.message : 'Upload failed'
      });
    }
  };

  const attachOne = async (file: File, pasted: boolean) => {
    const id = nanoid(12);
    const name = (file.name || 'image').slice(0, 200);
    const objectUrl = URL.createObjectURL(file);
    setImages([
      ...latest.current,
      {
        id,
        name,
        status: 'uploading',
        objectUrl,
        data: null,
        error: null,
        encoded: null
      }
    ]);
    let encoded: EncodedImage;
    try {
      encoded = await resizeImageFile(file);
    } catch {
      URL.revokeObjectURL(objectUrl);
      setImages(latest.current.filter((entry) => entry.id !== id));
      toast.error(`“${name}” could not be read as an image in this browser.`);
      return;
    }
    if (encoded.blob.size > MAX_STORED_IMAGE_BYTES) {
      URL.revokeObjectURL(objectUrl);
      setImages(latest.current.filter((entry) => entry.id !== id));
      toast.error(`“${name}” is still too large after resizing.`);
      return;
    }
    // Show the resized copy (it decodes everywhere, unlike e.g. a HEIC original).
    const resizedUrl = URL.createObjectURL(encoded.blob);
    URL.revokeObjectURL(objectUrl);
    // A pasted screenshot is named for the chat, not the clipboard's `image.png`.
    const storedName = pasted
      ? nextPastedImageName(
          latest.current.filter((entry) => entry.id !== id).map((entry) => entry.name),
          encoded.mediaType
        )
      : name;
    if (!update(id, { objectUrl: resizedUrl, encoded, name: storedName })) {
      URL.revokeObjectURL(resizedUrl);
      return;
    }
    await runUpload(id, encoded);
  };

  /** Attach images (type, size and count checked first; what doesn't fit is reported). */
  const attachImages = async (files: readonly File[], source: 'file' | 'paste' = 'file') => {
    if (!enabled || files.length === 0) return;
    const accepted: File[] = [];
    let count = latest.current.length;
    for (const file of files) {
      if (!isImageFile(file)) {
        toast.error(`“${file.name}” is not a supported image (PNG, JPEG, WebP, GIF).`);
        continue;
      }
      if (file.size > MAX_IMAGE_INPUT_BYTES) {
        toast.error(
          `“${file.name}” is too large (max ${formatImageBytes(MAX_IMAGE_INPUT_BYTES)}).`
        );
        continue;
      }
      if (count >= MAX_IMAGE_ATTACHMENTS) {
        toast.error(TOO_MANY);
        break;
      }
      if (priorCount + count >= MAX_CHAT_IMAGE_ATTACHMENTS) {
        toast.error(CHAT_FULL);
        break;
      }
      accepted.push(file);
      count += 1;
    }
    await Promise.all(accepted.map((file) => attachOne(file, source === 'paste')));
  };

  /** Remove a chip; an uploaded image that was never sent is thrown away. */
  const remove = (id: string) => {
    const item = latest.current.find((entry) => entry.id === id);
    if (!item) return;
    revoke(item);
    setImages(latest.current.filter((entry) => entry.id !== id));
    if (item.data) discardImageUploads([item.data]);
  };

  const retry = (id: string) => {
    const item = latest.current.find((entry) => entry.id === id);
    if (!item?.encoded || item.status !== 'error') return;
    update(id, { status: 'uploading', error: null });
    void runUpload(id, item.encoded);
  };

  /** Put uploaded images back (a queued message being edited); ids already here are skipped. */
  const add = (incoming: readonly ImageAttachmentData[]) => {
    const next = [...latest.current];
    const refused: ImageAttachmentData[] = [];
    for (const data of incoming) {
      if (next.some((entry) => entry.id === data.id || entry.data?.key === data.key)) continue;
      if (next.length >= MAX_IMAGE_ATTACHMENTS) {
        refused.push(data);
        continue;
      }
      next.push({
        id: data.id,
        name: data.name,
        status: 'ready',
        objectUrl: null,
        data,
        error: null,
        encoded: null
      });
    }
    if (next.length !== latest.current.length) setImages(next);
    if (refused.length > 0) {
      // they leave the composer unsent
      discardImageUploads(refused);
      toast.error(TOO_MANY);
    }
  };

  const uploading = images.some((image) => image.status === 'uploading');

  return {
    enabled,
    images,
    /** Images are still being resized or uploaded: sending waits for them. */
    uploading,
    /** Uploaded images right now (also in callbacks of an earlier render) */
    current: () => latest.current.flatMap((image) => (image.data ? [image.data] : [])),
    /** Images whose upload failed (sending waits until they are retried or removed) */
    failed: () => latest.current.filter((image) => image.status === 'error'),
    pending: () => latest.current.some((image) => image.status === 'uploading'),
    attachImages,
    remove,
    retry,
    add,
    /** The message went out: drop the chips (the uploads now belong to it). */
    clear: () => {
      for (const image of latest.current) revoke(image);
      setImages([]);
    }
  };
}

export type ImageAttachments = ReturnType<typeof useImageAttachments>;
