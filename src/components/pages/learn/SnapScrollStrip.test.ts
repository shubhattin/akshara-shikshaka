// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnapScrollItem, SnapScrollStrip } from './SnapScrollStrip';
import {
  arrowStepSize,
  COAST_TIME,
  glideDuration,
  MAX_VELOCITY,
  nearestIndex,
  projectCoast,
  releaseVelocity,
  revealTarget,
  visibleItemCount,
  type ArrowStep
} from './snap_scroll';

describe('snap maths', () => {
  it('finds the nearest snap position, the first of equals', () => {
    expect(nearestIndex([0, 100, 200], 49)).toBe(0);
    expect(nearestIndex([0, 100, 200], 51)).toBe(1);
    expect(nearestIndex([0, 100, 200], 900)).toBe(2);
    // the last items all snap at the furthest scroll position
    expect(nearestIndex([0, 100, 150, 150, 150], 150)).toBe(2);
  });

  it('counts whole visible items, despite rounded widths', () => {
    expect(visibleItemCount(492, 92, 100)).toBe(5);
    expect(visibleItemCount(491.6, 92, 100)).toBe(5);
    expect(visibleItemCount(480, 92, 100)).toBe(4);
    expect(visibleItemCount(50, 92, 100)).toBe(1);
  });

  it('steps by a page less one item, or by one item', () => {
    expect(arrowStepSize('page', 8)).toBe(7);
    expect(arrowStepSize('page', 1)).toBe(1);
    expect(arrowStepSize('item', 8)).toBe(1);
  });

  it('centres an item out of view, within the ends, and leaves one in view alone', () => {
    const strip = { itemWidth: 92, viewportWidth: 492, maxScroll: 2000 };
    expect(revealTarget({ ...strip, itemStart: 400, scrollLeft: 0 })).toBeNull();
    expect(revealTarget({ ...strip, itemStart: 500, scrollLeft: 0 })).toBe(300);
    expect(revealTarget({ ...strip, itemStart: 0, scrollLeft: 800 })).toBe(0);
    expect(revealTarget({ ...strip, itemStart: 2400, scrollLeft: 0 })).toBe(2000);
  });
});

describe('drag release', () => {
  it('measures only the last stretch of the drag', () => {
    const samples = [
      { x: 0, time: 0 },
      { x: 500, time: 100 },
      { x: 540, time: 120 },
      { x: 580, time: 140 }
    ];
    expect(releaseVelocity(samples, 140)).toBe(2);
  });

  it('has no speed after the pointer was held still', () => {
    const samples = [
      { x: 0, time: 0 },
      { x: 90, time: 30 },
      { x: 90, time: 400 }
    ];
    expect(releaseVelocity(samples, 400)).toBe(0);
    expect(releaseVelocity([], 0)).toBe(0);
  });

  it('caps the speed both ways', () => {
    const flick = (x: number) => [
      { x: 0, time: 0 },
      { x, time: 10 }
    ];
    expect(releaseVelocity(flick(1000), 10)).toBe(MAX_VELOCITY);
    expect(releaseVelocity(flick(-1000), 10)).toBe(-MAX_VELOCITY);
  });

  it('coasts against the pointer and stays within the strip', () => {
    expect(projectCoast(500, -1, 2000)).toBe(500 + COAST_TIME);
    expect(projectCoast(500, MAX_VELOCITY, 2000)).toBe(0);
    expect(projectCoast(1900, -MAX_VELOCITY, 2000)).toBe(2000);
  });

  it('glides longer for further targets, within limits', () => {
    expect(glideDuration(0)).toBe(240);
    expect(glideDuration(-200)).toBe(glideDuration(200));
    expect(glideDuration(200)).toBeGreaterThan(glideDuration(50));
    expect(glideDuration(50_000)).toBe(900);
  });
});

describe('SnapScrollStrip', () => {
  const ITEM = 92;
  const PITCH = 100;
  /** Five items fit. */
  const VIEWPORT = 492;
  let reducedMotion = false;

  // jsdom has no layout: items of a fixed width in a row, moved by the list's scrollLeft
  beforeEach(() => {
    reducedMotion = false;
    vi.useFakeTimers({
      toFake: [
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'setTimeout',
        'clearTimeout'
      ]
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(VIEWPORT);
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return Math.max(VIEWPORT, this.children.length * PITCH - (PITCH - ITEM));
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        const list = this.parentElement;
        if (this.getAttribute('role') !== 'listitem' || !list)
          return new DOMRect(0, 0, VIEWPORT, 50);
        return new DOMRect([...list.children].indexOf(this) * PITCH - list.scrollLeft, 0, ITEM, 50);
      }
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const strip = (
    count: number,
    { active, arrowStep, onPick }: { active?: number; arrowStep?: ArrowStep; onPick?: () => void }
  ) =>
    createElement(
      SnapScrollStrip,
      { label: 'Lessons', arrowStep },
      Array.from({ length: count }, (_, i) =>
        createElement(
          SnapScrollItem,
          { key: i, active: i === active },
          createElement('button', { type: 'button', onClick: onPick }, `item ${i}`)
        )
      )
    );
  const open = (count: number, options: Parameters<typeof strip>[1] = {}) => {
    const view = render(strip(count, options));
    return {
      list: screen.getByRole('list'),
      update: (next: Parameters<typeof strip>[1]) => view.rerender(strip(count, next)),
      unmount: view.unmount
    };
  };
  const settle = (ms = 1500) => act(() => vi.advanceTimersByTime(ms));
  const arrow = (name: 'back' | 'forward') =>
    screen.queryByRole<HTMLButtonElement>('button', { name: `Lessons: scroll ${name}` });

  /** jsdom has no PointerEvent; the time and pointer type are what the strip reads besides. */
  const pointer = (
    target: EventTarget,
    type: string,
    x: number,
    time: number,
    { pointerType = 'mouse', buttons = 1 } = {}
  ) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, buttons });
    Object.defineProperties(event, {
      pointerType: { value: pointerType },
      pointerId: { value: 1 },
      timeStamp: { value: time }
    });
    act(() => {
      target.dispatchEvent(event);
    });
  };
  /** A slow drag, with a pause before the release: it has no speed to coast on. */
  const drag = (target: Element, distance: number, pointerType?: string) => {
    pointer(target, 'pointerdown', 300, 0, { pointerType });
    pointer(target, 'pointermove', 300 + distance / 2, 100, { pointerType });
    pointer(target, 'pointermove', 300 + distance, 200, { pointerType });
    pointer(target, 'pointerup', 300 + distance, 500, { pointerType, buttons: 0 });
  };

  it('has no arrows and centres its items when they all fit', () => {
    open(5);
    expect(arrow('back')).toBeNull();
    expect(arrow('forward')).toBeNull();
    expect(screen.getByRole('region', { name: 'Lessons' }).dataset.overflow).toBe('false');
    // auto margins, which take no space once the items overflow
    const items = screen.getAllByRole('listitem');
    expect(items[0].className).toContain('first:ml-auto');
    expect(items[4].className).toContain('last:mr-auto');
  });

  it('has arrows when items overflow, disabled at the ends', () => {
    const { list } = open(20);
    expect(arrow('back')?.disabled).toBe(true);
    expect(arrow('forward')?.disabled).toBe(false);
    list.scrollLeft = 1500;
    fireEvent.scroll(list);
    expect(arrow('back')?.disabled).toBe(false);
    expect(arrow('forward')?.disabled).toBe(true);
  });

  it('steps by a page, adding up quick presses, or by one item', () => {
    const { list, update } = open(20, { arrowStep: 'page' });
    fireEvent.click(arrow('forward')!);
    settle();
    expect(list.scrollLeft).toBe(400);
    fireEvent.click(arrow('forward')!);
    settle(50);
    fireEvent.click(arrow('forward')!);
    settle();
    expect(list.scrollLeft).toBe(1200);
    update({ arrowStep: 'item' });
    fireEvent.scroll(list);
    fireEvent.click(arrow('back')!);
    settle();
    expect(list.scrollLeft).toBe(1100);
  });

  it('scrolls to an active item only when it is out of view', () => {
    const { list, update } = open(20, { active: 10 });
    settle();
    expect(list.scrollLeft).toBe(800);
    update({ active: 12 });
    settle();
    expect(list.scrollLeft).toBe(800);
    update({ active: 0 });
    settle();
    expect(list.scrollLeft).toBe(0);
  });

  it('jumps without animation for reduced motion', () => {
    reducedMotion = true;
    expect(open(20, { active: 10 }).list.scrollLeft).toBe(800);
  });

  it('lets a click through, with a pointer that barely moves', () => {
    const onPick = vi.fn();
    const { list } = open(20, { onPick });
    const button = screen.getByRole('button', { name: 'item 2' });
    drag(button, 5);
    fireEvent.click(button);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(list.scrollLeft).toBe(0);
    expect(list.setPointerCapture).not.toHaveBeenCalled();
  });

  it('follows a mouse drag, drops its click, and settles on an item', () => {
    const onPick = vi.fn();
    const { list } = open(20, { onPick });
    const button = screen.getByRole('button', { name: 'item 2' });
    pointer(button, 'pointerdown', 300, 0);
    pointer(button, 'pointermove', 170, 200);
    expect(list.scrollLeft).toBe(130);
    expect(list.style.scrollSnapType).toBe('none');
    expect(list.setPointerCapture).toHaveBeenCalledTimes(1);
    pointer(button, 'pointerup', 170, 500, { buttons: 0 });
    fireEvent.click(button);
    expect(onPick).not.toHaveBeenCalled();
    settle();
    expect(list.scrollLeft).toBe(100);
    expect(list.style.scrollSnapType).toBe('');
    // only the drag's own click is dropped
    fireEvent.click(button);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('coasts on after a flick', () => {
    const { list } = open(20);
    pointer(list, 'pointerdown', 300, 0);
    pointer(list, 'pointermove', 280, 10);
    pointer(list, 'pointermove', 260, 20);
    pointer(list, 'pointerup', 260, 20, { buttons: 0 });
    settle();
    // 40 px dragged at 2 px/ms
    expect(list.scrollLeft).toBe(Math.round((40 + 2 * COAST_TIME) / PITCH) * PITCH);
  });

  it('leaves touch and pen to the browser', () => {
    const { list } = open(20);
    drag(list, -200, 'touch');
    drag(list, -200, 'pen');
    expect(list.scrollLeft).toBe(0);
    expect(list.style.scrollSnapType).toBe('');
  });

  it('stops a glide when the user takes over, but not for a vertical wheel', () => {
    const { list } = open(20, { arrowStep: 'page' });
    fireEvent.click(arrow('forward')!);
    settle(100);
    fireEvent.wheel(list, { deltaY: 100 });
    expect(list.style.scrollSnapType).toBe('none');
    fireEvent.wheel(list, { deltaX: 100 });
    expect(list.style.scrollSnapType).toBe('');
    const left = list.scrollLeft;
    settle();
    expect(left).toBeLessThan(400);
    expect(list.scrollLeft).toBe(left);
  });

  it('stops moving once unmounted', () => {
    const { list, unmount } = open(20, { arrowStep: 'page' });
    fireEvent.click(arrow('forward')!);
    settle(50);
    unmount();
    const left = list.scrollLeft;
    settle();
    expect(list.scrollLeft).toBe(left);
  });
});
