'use client';

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps
} from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';
import {
  createStripScroller,
  readScrollEdge,
  watchScrollEdge,
  type ArrowStep,
  type ScrollEdge,
  type StepDirection,
  type StripScroller
} from './snap_scroll';

const StripContext = createContext<StripScroller | null>(null);

type Props = Omit<ComponentProps<'div'>, 'aria-label'> & {
  /** What the strip lists, e.g. "Lessons". */
  label: string;
  /** How far the arrows go: a page less one item, or a single item. */
  arrowStep?: ArrowStep;
  arrowClassName?: string;
};

/**
 * A horizontal strip of `SnapScrollItem`s: scrolled natively, always resting on whole items, and also
 * dragged with a mouse. Items that all fit are centred, without arrows.
 *
 * Set how many items show at once in `className`, with `--strip-visible` (and the space between them
 * with `--strip-gap`): `[--strip-visible:2] sm:[--strip-visible:3]`. The items share the width evenly,
 * so none is cut in half at rest, and keep that width when there are fewer.
 */
export function SnapScrollStrip({
  label,
  arrowStep = 'item',
  arrowClassName,
  className,
  children,
  ...props
}: Props) {
  // state rather than a ref, so that items wait for it before they ask to be shown
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const scroller = useMemo(() => (viewport ? createStripScroller(viewport) : null), [viewport]);
  const subscribe = useCallback(
    (onChange: () => void) => (viewport ? watchScrollEdge(viewport, onChange) : () => {}),
    [viewport]
  );
  const edge = useSyncExternalStore<ScrollEdge>(
    subscribe,
    () => (viewport ? readScrollEdge(viewport) : 'fits'),
    () => 'fits'
  );
  const hasOverflow = edge !== 'fits';
  const canScrollPrev = edge === 'middle' || edge === 'end';
  const canScrollNext = edge === 'middle' || edge === 'start';

  useEffect(() => scroller?.attach(), [scroller]);

  const arrow = (direction: StepDirection) => {
    const Icon = direction === -1 ? ChevronLeft : ChevronRight;
    return (
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={`${label}: ${direction === -1 ? 'scroll back' : 'scroll forward'}`}
        disabled={direction === -1 ? !canScrollPrev : !canScrollNext}
        onClick={() => scroller?.step(direction, arrowStep)}
        // phones swipe instead, and need the width
        className={cn('hidden size-8 rounded-full sm:inline-flex', arrowClassName)}
      >
        <Icon />
      </Button>
    );
  };

  return (
    <div
      role="region"
      aria-label={label}
      data-overflow={hasOverflow}
      className={cn(
        'flex w-full min-w-0 items-center gap-2 select-none [--strip-gap:0.5rem]',
        className
      )}
      {...props}
    >
      {hasOverflow ? arrow(-1) : null}
      <div
        ref={setViewport}
        role="list"
        data-fade-start={canScrollPrev || undefined}
        data-fade-end={canScrollNext || undefined}
        className={cn(
          'flex min-w-0 flex-1 snap-x snap-mandatory [scrollbar-width:none] gap-(--strip-gap) overflow-x-auto overflow-y-hidden overscroll-x-contain [&::-webkit-scrollbar]:hidden',
          // room for focus rings and shadows, which scrolling would cut off; less than the gap, so
          // that no neighbour shows in it
          '-mx-1 -my-1.5 scroll-px-1 px-1 py-1.5',
          hasOverflow && 'cursor-grab data-dragging:cursor-grabbing',
          // phones have no arrows: an edge fades when there is more behind it
          '[--strip-fade-end:#000] [--strip-fade-start:#000] data-fade-end:[--strip-fade-end:rgb(0_0_0/0.25)] data-fade-start:[--strip-fade-start:rgb(0_0_0/0.25)]',
          'max-sm:mask-[linear-gradient(to_right,var(--strip-fade-start),#000_1.25rem,#000_calc(100%-1.25rem),var(--strip-fade-end))]'
        )}
      >
        <StripContext value={scroller}>{children}</StripContext>
      </div>
      {hasOverflow ? arrow(1) : null}
    </div>
  );
}

type ItemProps = ComponentProps<'div'> & {
  /** The strip scrolls to an item that becomes active, or appears as active, out of view. */
  active?: boolean;
};

export function SnapScrollItem({ active = false, className, ...props }: ItemProps) {
  const scroller = use(StripContext);
  const itemRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (active && itemRef.current) scroller?.reveal(itemRef.current);
  }, [active, scroller]);

  return (
    <div
      ref={itemRef}
      role="listitem"
      className={cn(
        'min-w-0 shrink-0 grow-0 basis-[calc((100%-(var(--strip-visible)-1)*var(--strip-gap))/var(--strip-visible))] snap-start snap-normal',
        // centres items that all fit; on overflow auto margins are 0, so none gets out of reach
        'first:ml-auto last:mr-auto',
        className
      )}
      {...props}
    />
  );
}
