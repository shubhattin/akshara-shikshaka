import { cn } from '~/lib/utils';

/** The key that does what the button around it does, shown small next to its label. */
export function KeyHint({ children, className }: { children: string; className?: string }) {
  return (
    <kbd
      aria-hidden
      className={cn(
        'ml-1 rounded border border-border bg-muted px-1 font-mono text-[10px] leading-4 text-muted-foreground',
        className
      )}
    >
      {children}
    </kbd>
  );
}
