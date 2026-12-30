import type { CSSProperties, ReactNode } from 'react';
import { Grid2x2Icon, MoonIcon, SunIcon } from 'lucide-react';
import { WORD_IMAGE_SIZE } from '~/constants';
import { useStoredValue } from '~/hooks/use_stored_value';
import { cn } from '~/lib/utils';

/**
 * What a transparent picture lies on: a quiet checkerboard, or plain white or black, to see that its
 * colours hold up on lessons in both themes. The choice is kept per browser.
 */

const SURFACES = [
  { value: 'checker', label: 'Checkerboard', Icon: Grid2x2Icon },
  { value: 'light', label: 'Light surface', Icon: SunIcon },
  { value: 'dark', label: 'Dark surface', Icon: MoonIcon }
] as const;
export type Surface = (typeof SURFACES)[number]['value'];

const SURFACE_KEY = 'agent_image_surface';

export function useSurface() {
  const [stored, store] = useStoredValue(SURFACE_KEY);
  const surface: Surface = SURFACES.find(({ value }) => value === stored)?.value ?? 'checker';
  return [surface, (next: Surface) => store(next)] as const;
}

/** Two squares of half-transparent grey: as quiet on the dark card as on the light one. */
const TILE =
  "%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='%23808080' fill-opacity='.13'%3E%3Cpath d='M0 0h8v8H0zM8 8h8v8H8z'/%3E%3C/svg%3E";
const CHECKER: CSSProperties = {
  backgroundImage: `url("data:image/svg+xml,${TILE}")`,
  backgroundSize: '16px 16px'
};
const SMALL_CHECKER: CSSProperties = { ...CHECKER, backgroundSize: '8px 8px' };

const FILL = {
  checker: 'bg-card text-foreground',
  light: 'bg-white text-zinc-900',
  dark: 'bg-zinc-950 text-zinc-100'
} satisfies Record<Surface, string>;

export function SurfaceFrame({
  surface,
  small = false,
  className,
  children
}: {
  surface: Surface;
  /** A thumbnail: finer squares */
  small?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const checker = small ? SMALL_CHECKER : CHECKER;
  return (
    <div
      style={surface === 'checker' ? checker : undefined}
      className={cn('grid place-items-center overflow-hidden', FILL[surface], className)}
    >
      {children}
    </div>
  );
}

const imageUrl = (s3Key: string) => `${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${s3Key}`;

/** A picture of a word, filling its square frame. */
export function WordImage({
  s3Key,
  alt,
  eager = false,
  className
}: {
  s3Key: string;
  alt: string;
  /** On show at once: not worth waiting for a scroll */
  eager?: boolean;
  className?: string;
}) {
  return (
    <img
      src={imageUrl(s3Key)}
      alt={alt}
      width={WORD_IMAGE_SIZE}
      height={WORD_IMAGE_SIZE}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      className={cn('size-full object-contain', className)}
    />
  );
}

export function SurfaceToggle({
  surface,
  onChange
}: {
  surface: Surface;
  onChange: (surface: Surface) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Surface behind the images"
      className="flex items-center gap-0.5 rounded-lg bg-muted p-[3px]"
    >
      {SURFACES.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={surface === value}
          onClick={() => onChange(value)}
          className={cn(
            'grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
            surface === value && 'bg-background text-foreground shadow-sm dark:bg-input/50'
          )}
        >
          <Icon className="size-3.5" aria-hidden />
        </button>
      ))}
    </div>
  );
}
