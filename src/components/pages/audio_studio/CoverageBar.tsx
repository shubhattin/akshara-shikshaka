import { cn } from '~/lib/utils';
import type { AudioStatus, Coverage } from './audio_studio_state';
import { STATUS_LABELS } from './ItemText';

const TONES = {
  recorded: 'bg-emerald-500',
  ai: 'bg-amber-400',
  missing: 'bg-muted-foreground/25'
} as const satisfies Record<AudioStatus, string>;

const STATUSES = ['recorded', 'ai', 'missing'] as const satisfies readonly AudioStatus[];

const number = new Intl.NumberFormat('en');

/** How much of what is listed has audio, and of which kind. */
export function CoverageBar({ coverage, scope }: { coverage: Coverage; scope: string }) {
  const { total } = coverage;
  const done = total === 0 ? 0 : Math.floor(((total - coverage.missing) / total) * 100);
  return (
    <section aria-label={`Audio coverage of ${scope}`} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
        {STATUSES.map((status) => (
          <span key={status} className="flex items-center gap-1.5">
            <span className={cn('size-2 rounded-full', TONES[status])} aria-hidden />
            {STATUS_LABELS[status]}
            <span className="font-medium text-foreground">{number.format(coverage[status])}</span>
          </span>
        ))}
        <span className="ml-auto">
          <span className="font-medium text-foreground">{done}%</span> of {number.format(total)} in{' '}
          {scope}
        </span>
      </div>
      <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-muted" aria-hidden>
        {STATUSES.map((status) =>
          coverage[status] > 0 ? (
            <div key={status} className={TONES[status]} style={{ flexGrow: coverage[status] }} />
          ) : null
        )}
      </div>
    </section>
  );
}
