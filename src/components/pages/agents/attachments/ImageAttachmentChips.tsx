import { useState } from 'react';
import { AlertCircleIcon, ImageIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { formatImageBytes, imageDisplayUrl } from '~/agents/image_attachments';
import type { ImageAttachmentData } from '~/agents/ui_message';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Spinner } from '~/components/ui/spinner';
import { cn } from '~/lib/utils';

/** One image chip: a sent image, or one in the composer (uploading, ready or failed). */
export type ImageChip = {
  id: string;
  name: string;
  /** What the thumbnail shows (null while nothing can be shown yet) */
  src: string | null;
  status: 'uploading' | 'ready' | 'error';
  error: string | null;
  data: ImageAttachmentData | null;
};

/** Chips for a sent message's images (read-only, from the stored metadata). */
export const sentImageChips = (images: readonly ImageAttachmentData[]): ImageChip[] =>
  images.map((data) => ({
    id: data.id,
    name: data.name,
    src: imageDisplayUrl(data.key),
    status: 'ready',
    error: null,
    data
  }));

const CORNER_BUTTON =
  'absolute flex size-5 items-center justify-center rounded-full border border-border/80 bg-background/95 text-muted-foreground shadow-sm transition-colors hover:text-foreground';

/**
 * Attached images as thumbnails: click one for a larger preview. In the composer each can be
 * removed (`onRemove`), shows a spinner while it uploads and, when the upload failed, offers a
 * retry (`onRetry`).
 */
export function ImageAttachmentChips({
  images,
  onRemove,
  onRetry,
  className
}: {
  images: readonly ImageChip[];
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  className?: string;
}) {
  // By id: the chip's thumbnail moves from the local copy to the stored image once uploaded.
  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = images.find((image) => image.id === previewId) ?? null;

  if (images.length === 0) return null;

  return (
    <>
      <ul aria-label="Attached images" className={cn('flex flex-wrap gap-1.5', className)}>
        {images.map((image) => (
          <li key={image.id} className="relative">
            <button
              type="button"
              disabled={!image.src}
              onClick={() => setPreviewId(image.id)}
              title={image.error ? `${image.name}: ${image.error}` : `Preview ${image.name}`}
              aria-label={`Preview ${image.name}`}
              className={cn(
                'relative flex size-14 cursor-pointer items-center justify-center overflow-hidden rounded-lg border bg-muted/50 outline-none focus-visible:ring-2 focus-visible:ring-ring',
                image.status === 'error' ? 'border-destructive/60' : 'border-border/80'
              )}
            >
              {image.src ? (
                <img
                  src={image.src}
                  alt={image.name}
                  loading="lazy"
                  draggable={false}
                  className={cn(
                    'size-full object-cover',
                    image.status === 'ready' ? '' : 'opacity-60'
                  )}
                />
              ) : (
                <ImageIcon className="size-4 text-muted-foreground" />
              )}
              {image.status === 'uploading' ? (
                <span className="absolute inset-0 flex items-center justify-center bg-background/40">
                  <Spinner className="size-4" />
                </span>
              ) : null}
              {image.status === 'error' ? (
                <span className="absolute inset-0 flex items-center justify-center bg-destructive/15 text-destructive">
                  <AlertCircleIcon className="size-4" />
                </span>
              ) : null}
            </button>
            {onRetry && image.status === 'error' ? (
              <button
                type="button"
                aria-label={`Retry uploading ${image.name}`}
                title="Retry upload"
                onClick={() => onRetry(image.id)}
                className={cn(CORNER_BUTTON, '-bottom-1.5 -left-1.5')}
              >
                <RotateCcwIcon className="size-3" />
              </button>
            ) : null}
            {onRemove ? (
              <button
                type="button"
                aria-label={`Remove ${image.name}`}
                title="Remove"
                onClick={() => onRemove(image.id)}
                className={cn(CORNER_BUTTON, '-top-1.5 -right-1.5')}
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>

      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreviewId(null)}>
        <DialogContent className="flex max-h-[min(90dvh,60rem)] flex-col gap-0 p-0 sm:max-w-3xl">
          {preview ? (
            <>
              <DialogHeader className="border-b border-border/70 p-4 pr-10">
                <DialogTitle className="flex items-center gap-2 text-sm">
                  <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{preview.name}</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {preview.data
                    ? `${preview.data.width} × ${preview.data.height} · ${formatImageBytes(preview.data.size)}`
                    : preview.status === 'error'
                      ? (preview.error ?? 'Upload failed')
                      : 'Uploading…'}
                </DialogDescription>
              </DialogHeader>
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-4">
                {preview.src ? (
                  <img
                    src={preview.src}
                    alt={preview.name}
                    className="max-h-[70dvh] max-w-full rounded-md object-contain"
                  />
                ) : null}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
