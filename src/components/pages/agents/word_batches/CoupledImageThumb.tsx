import { WORD_IMAGE_JOB_STATUS_META, type WordImageJobStatus } from '~/agents/image_batch';
import { cn } from '~/lib/utils';
import type { ReadyImage } from './coupled_image';

const CHECKS = {
  light:
    'bg-white bg-[repeating-conic-gradient(#e5e5e5_0_25%,transparent_0_50%)] bg-[length:12px_12px]',
  dark: 'bg-neutral-900 bg-[repeating-conic-gradient(#2e2e2e_0_25%,transparent_0_50%)] bg-[length:12px_12px]',
  /** As the app's theme */
  theme:
    'bg-white bg-[repeating-conic-gradient(#ececec_0_25%,transparent_0_50%)] bg-[length:12px_12px] dark:bg-neutral-900 dark:bg-[repeating-conic-gradient(#2e2e2e_0_25%,transparent_0_50%)]'
} as const;

/** A transparent picture on a checkerboard. */
export function CoupledImageThumb({
  image,
  size,
  tone = 'theme',
  className
}: {
  image: ReadyImage;
  /** Pixels */
  size: number;
  tone?: keyof typeof CHECKS;
  className?: string;
}) {
  return (
    <img
      src={`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${image.image_s3_key}`}
      alt={`${image.word_snapshot}: ${image.text_en_snapshot}`}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      className={cn('object-contain', CHECKS[tone], className)}
    />
  );
}

const TONES = {
  active: 'bg-blue-500 motion-safe:animate-pulse',
  waiting: 'bg-muted-foreground/60',
  failed: 'bg-destructive'
} as const;

function toneOf(status: WordImageJobStatus): keyof typeof TONES {
  if (status === 'failed') return 'failed';
  return status === 'staged' || status === 'queued' ? 'waiting' : 'active';
}

/** Where a picture that cannot be shown stands. */
export function ImageStatusDot({ status }: { status: WordImageJobStatus }) {
  return (
    <>
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TONES[toneOf(status)])} />
      <span className="sr-only">
        Image {WORD_IMAGE_JOB_STATUS_META[status].label.toLowerCase()}
      </span>
    </>
  );
}
