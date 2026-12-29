/** Scrolling behind `SnapScrollStrip`: the plain maths first, then the DOM side that uses it. */

export type ArrowStep = 'page' | 'item';
export type StepDirection = -1 | 1;
export type PointerSample = { x: number; time: number };

/** Mouse travel, in px, that turns a press into a drag. Up to this, it stays a click. */
export const DRAG_THRESHOLD = 6;
/** Only this last stretch of a drag, in ms, counts towards its release speed. */
export const VELOCITY_WINDOW = 90;
/** Fastest release speed counted, in px/ms, so a wild flick stays within a few pages. */
export const MAX_VELOCITY = 4;
/** How long, in ms, the release speed carries on: 300 ms is a plain coast, with a 1.2x livelier feel. */
export const COAST_TIME = 300 * 1.2;
const MIN_GLIDE_TIME = 240;
const MAX_GLIDE_TIME = 900;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Index of the position closest to `left`; the first one of equals. */
export const nearestIndex = (positions: readonly number[], left: number): number => {
  let nearest = 0;
  for (let i = 1; i < positions.length; i++) {
    if (Math.abs(positions[i] - left) < Math.abs(positions[nearest] - left)) nearest = i;
  }
  return nearest;
};

/** How many whole items fit side by side. `pitch` is the distance from one item's start to the next's. */
export const visibleItemCount = (viewportWidth: number, itemWidth: number, pitch: number) => {
  if (pitch <= 0) return 1;
  // widths are fractions of the viewport, so allow for rounding
  return Math.max(1, Math.floor((viewportWidth + (pitch - itemWidth) + 1) / pitch));
};

/** Items an arrow moves by: one, or a page that keeps the last item in view for context. */
export const arrowStepSize = (step: ArrowStep, visibleCount: number) =>
  step === 'page' ? Math.max(1, visibleCount - 1) : 1;

/**
 * Where to scroll so an item shows in the middle, with its neighbours on both sides.
 * `null` when it is already in view. `itemStart` is measured from the start of the content.
 */
export const revealTarget = ({
  itemStart,
  itemWidth,
  scrollLeft,
  viewportWidth,
  maxScroll
}: {
  itemStart: number;
  itemWidth: number;
  scrollLeft: number;
  viewportWidth: number;
  maxScroll: number;
}): number | null => {
  const inView =
    itemStart >= scrollLeft - 1 && itemStart + itemWidth <= scrollLeft + viewportWidth + 1;
  if (inView) return null;
  return clamp(itemStart - (viewportWidth - itemWidth) / 2, 0, maxScroll);
};

/** Pointer speed in px/ms at `now`. A pointer held still before release has none. */
export const releaseVelocity = (samples: readonly PointerSample[], now: number): number => {
  const recent = samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW);
  const first = recent[0];
  const last = recent.at(-1);
  if (!first || !last || last.time <= first.time) return 0;
  return clamp((last.x - first.x) / (last.time - first.time), -MAX_VELOCITY, MAX_VELOCITY);
};

/** Where a released drag would come to rest. The content moves against the scroll position. */
export const projectCoast = (scrollLeft: number, pointerVelocity: number, maxScroll: number) =>
  clamp(scrollLeft - pointerVelocity * COAST_TIME, 0, maxScroll);

export const glideDuration = (distance: number) =>
  clamp(180 + Math.abs(distance) * 1.7, MIN_GLIDE_TIME, MAX_GLIDE_TIME);

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

type Drag = {
  pointerId: number;
  startX: number;
  startScroll: number;
  samples: PointerSample[];
  /** Past the threshold: the strip follows the pointer and the click to come is dropped. */
  active: boolean;
  /** The press stopped a moving strip, which has to settle again even without a drag. */
  interrupted: boolean;
};

export type StripScroller = {
  /** Adds the listeners; returns their clean-up, which also stops any movement. */
  attach: () => () => void;
  step: (direction: StepDirection, step: ArrowStep) => void;
  /** Scrolls the strip, never the page, to show one of its items if it is out of view. */
  reveal: (item: Element) => void;
};

/** What of a strip is out of view. Everything `fits`, or it is scrolled to the `start`, `middle` or `end`. */
export type ScrollEdge = 'fits' | 'start' | 'middle' | 'end';

export const readScrollEdge = (viewport: HTMLElement): ScrollEdge => {
  const maxScroll = viewport.scrollWidth - viewport.clientWidth;
  if (maxScroll <= 1) return 'fits';
  if (viewport.scrollLeft <= 1) return 'start';
  return viewport.scrollLeft < maxScroll - 1 ? 'middle' : 'end';
};

/** Calls back whenever `readScrollEdge` may have changed. Returns the clean-up. */
export const watchScrollEdge = (viewport: HTMLElement, onChange: () => void) => {
  const resizes = new ResizeObserver(onChange);
  resizes.observe(viewport);
  // items added or removed do not resize the viewport
  const children = new MutationObserver(onChange);
  children.observe(viewport, { childList: true });
  viewport.addEventListener('scroll', onChange, { passive: true });
  return () => {
    resizes.disconnect();
    children.disconnect();
    viewport.removeEventListener('scroll', onChange);
  };
};

/** Scrolls a snapping strip, whose children are its items. */
export const createStripScroller = (viewport: HTMLElement): StripScroller => {
  let glide: { item: Element; frame: number } | null = null;
  let drag: Drag | null = null;
  let suppressClick = false;
  let suppressTimer = 0;

  const maxScroll = () => Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  const padding = () => {
    const style = getComputedStyle(viewport);
    return {
      left: Number.parseFloat(style.paddingLeft) || 0,
      right: Number.parseFloat(style.paddingRight) || 0
    };
  };
  const innerWidth = () => {
    const { left, right } = padding();
    return viewport.clientWidth - left - right;
  };

  /** The items' starts, measured from the start of the content */
  const itemStarts = (items: Element[]) => {
    const origin = viewport.getBoundingClientRect().left + padding().left - viewport.scrollLeft;
    return items.map((item) => item.getBoundingClientRect().left - origin);
  };
  /** Scroll positions at which the items snap; the last items share the furthest one */
  const snapPositions = (items: Element[]) => {
    const max = maxScroll();
    return itemStarts(items).map((start) => clamp(start, 0, max));
  };

  // a mandatory snap would pull every step of a drag or a glide back to an item
  const pauseSnap = () => {
    viewport.style.scrollSnapType = 'none';
  };
  const resumeSnap = () => {
    viewport.style.removeProperty('scroll-snap-type');
  };

  const haltGlide = () => {
    if (!glide) return false;
    cancelAnimationFrame(glide.frame);
    glide = null;
    return true;
  };

  const yieldToUser = () => {
    if (haltGlide()) resumeSnap();
  };

  const glideTo = (item: Element) => {
    haltGlide();
    // measured anew on each frame, as the strip may be resized on the way (e.g. the arrows appear)
    const target = () => snapPositions([item])[0];
    const from = viewport.scrollLeft;
    const distance = target() - from;
    if (Math.abs(distance) < 1 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      viewport.scrollLeft = target();
      resumeSnap();
      return;
    }
    pauseSnap();
    const startTime = performance.now();
    const duration = glideDuration(distance);
    const tick = (now: number) => {
      // the items were replaced on the way
      if (!item.isConnected) return yieldToUser();
      const progress = clamp((now - startTime) / duration, 0, 1);
      viewport.scrollLeft = from + (target() - from) * easeOutCubic(progress);
      if (progress < 1) {
        glide = { item, frame: requestAnimationFrame(tick) };
      } else {
        glide = null;
        resumeSnap();
      }
    };
    glide = { item, frame: requestAnimationFrame(tick) };
  };

  const glideToNearest = (left: number) => {
    const items = [...viewport.children];
    if (items.length === 0) return resumeSnap();
    glideTo(items[nearestIndex(snapPositions(items), left)]);
  };

  /** Where the strip is headed, so quick presses add up instead of restarting from midway */
  const restingLeft = () =>
    glide?.item.isConnected ? snapPositions([glide.item])[0] : viewport.scrollLeft;

  const step: StripScroller['step'] = (direction, arrowStep) => {
    const items = [...viewport.children];
    if (items.length === 0) return;
    const positions = snapPositions(items);
    const starts = itemStarts(items);
    const itemWidth = items[0].getBoundingClientRect().width;
    const pitch = starts.length > 1 ? starts[1] - starts[0] : itemWidth;
    const size = arrowStepSize(arrowStep, visibleItemCount(innerWidth(), itemWidth, pitch));
    const current = nearestIndex(positions, restingLeft());
    glideTo(items[clamp(current + direction * size, 0, items.length - 1)]);
  };

  const reveal: StripScroller['reveal'] = (item) => {
    if (drag?.active) return;
    const left = revealTarget({
      itemStart: itemStarts([item])[0],
      itemWidth: item.getBoundingClientRect().width,
      scrollLeft: restingLeft(),
      viewportWidth: innerWidth(),
      maxScroll: maxScroll()
    });
    if (left !== null) glideToNearest(left);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    // the button was let go where we could not see it
    if ((event.buttons & 1) === 0) return endDrag(event);
    drag.samples = drag.samples.filter((s) => event.timeStamp - s.time <= VELOCITY_WINDOW);
    drag.samples.push({ x: event.clientX, time: event.timeStamp });
    const moved = event.clientX - drag.startX;
    if (!drag.active) {
      if (Math.abs(moved) <= DRAG_THRESHOLD) return;
      drag.active = true;
      pauseSnap();
      // not on pointerdown: capturing there would take plain clicks away from the buttons inside
      viewport.setPointerCapture(event.pointerId);
      viewport.dataset.dragging = '';
    }
    viewport.scrollLeft = drag.startScroll - moved;
  };

  const stopTracking = () => {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    delete viewport.dataset.dragging;
    drag = null;
  };

  // hoisted, as `onPointerMove` and `stopTracking` need it too
  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { active, interrupted, samples } = drag;
    stopTracking();
    if (!active) {
      if (interrupted) glideToNearest(viewport.scrollLeft);
      return;
    }
    suppressClick = true;
    // the click, if there is one, comes right after pointerup: do not hold on for a later one
    suppressTimer = window.setTimeout(() => {
      suppressClick = false;
    });
    const velocity = releaseVelocity(
      [...samples, { x: event.clientX, time: event.timeStamp }],
      event.timeStamp
    );
    glideToNearest(projectCoast(viewport.scrollLeft, velocity, maxScroll()));
  }

  const onPointerDown = (event: PointerEvent) => {
    // touch and pen scroll natively
    if (event.pointerType !== 'mouse' || event.button !== 0 || maxScroll() <= 1) return;
    stopTracking();
    suppressClick = false;
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScroll: viewport.scrollLeft,
      samples: [{ x: event.clientX, time: event.timeStamp }],
      active: false,
      interrupted: haltGlide()
    };
    // on the window, as a quick drag can leave the strip before the pointer is captured
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  };

  const onClickCapture = (event: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const onWheel = (event: WheelEvent) => {
    // a vertical wheel scrolls the page, not the strip
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) yieldToUser();
  };
  // the browser's own dragging of images and links would cancel ours
  const onDragStart = (event: DragEvent) => event.preventDefault();

  const attach = () => {
    // native listeners: React's would also see events from popovers opened inside the strip
    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('click', onClickCapture, { capture: true });
    viewport.addEventListener('dragstart', onDragStart);
    viewport.addEventListener('touchstart', yieldToUser, { passive: true });
    viewport.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('click', onClickCapture, { capture: true });
      viewport.removeEventListener('dragstart', onDragStart);
      viewport.removeEventListener('touchstart', yieldToUser);
      viewport.removeEventListener('wheel', onWheel);
      window.clearTimeout(suppressTimer);
      suppressClick = false;
      stopTracking();
      haltGlide();
      resumeSnap();
    };
  };

  return { attach, step, reveal };
};
