import type { ReactNode } from 'react';
import { InfoIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover';
import { cn } from '~/lib/utils';

/**
 * The technical details of a card (model, cost, run stats, ids) behind an ⓘ button, so the card
 * itself shows only what a reviewer acts on.
 */

export type InfoRow = { label: string; value: ReactNode } | null | false | undefined | '';

export function InfoPopover({
  label,
  rows,
  footer,
  className
}: {
  /** What the button is about, for screen readers ("Details of …") */
  label: string;
  rows: InfoRow[];
  footer?: ReactNode;
  className?: string;
}) {
  const shown = rows.filter((row): row is { label: string; value: ReactNode } => !!row);
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            title="Details"
            className={cn('relative z-10 text-muted-foreground', className)}
          />
        }
      >
        <InfoIcon />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 gap-2 text-xs">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {shown.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 truncate text-right font-medium text-foreground">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        {footer ? <div className="flex flex-wrap gap-1.5 border-t pt-2">{footer}</div> : null}
      </PopoverContent>
    </Popover>
  );
}
