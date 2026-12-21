import { describe, expect, it } from 'vitest';
import {
  computePopoverLayout,
  computeSpotlightRect,
  LEARN_WALKTHROUGH_STEPS
} from './learn_walkthrough_layout';

describe('learn walkthrough layout', () => {
  it('computes circular spotlight radius for rounded="full" targets', () => {
    const spot = computeSpotlightRect({ left: 100, top: 200, width: 36, height: 36 }, 6, 'full');
    expect(spot.left).toBe(94);
    expect(spot.top).toBe(194);
    expect(spot.width).toBe(48);
    expect(spot.height).toBe(48);
    expect(spot.radius).toBe(24);
    expect(spot.centerX).toBe(118);
    expect(spot.centerY).toBe(218);
  });

  it('places popover below target and centers arrow when room exists', () => {
    const spot = computeSpotlightRect({ left: 400, top: 80, width: 120, height: 40 }, 5, 'xl');
    const layout = computePopoverLayout(
      spot,
      { width: 288, height: 140 },
      { width: 1280, height: 800 },
      'bottom'
    );
    expect(layout.placement).toBe('bottom');
    expect(layout.top).toBe(spot.bottom + 14);
    expect(layout.arrowOffset).toBe(144);
  });

  it('clamps popover horizontally near viewport edge while keeping arrow aimed at target', () => {
    const spot = computeSpotlightRect({ left: 16, top: 80, width: 40, height: 40 }, 4, 'full');
    const layout = computePopoverLayout(
      spot,
      { width: 288, height: 140 },
      { width: 375, height: 667 },
      'bottom'
    );
    expect(layout.left).toBe(12);
    expect(layout.arrowOffset).toBe(spot.centerX - layout.left);
  });

  it('flips from top to bottom when target is too close to the top edge', () => {
    const spot = computeSpotlightRect({ left: 300, top: 20, width: 36, height: 36 }, 6, 'full');
    const layout = computePopoverLayout(
      spot,
      { width: 288, height: 140 },
      { width: 1024, height: 768 },
      'top'
    );
    expect(layout.placement).toBe('bottom');
  });

  it('defines unique ids and selectors for all walkthrough steps', () => {
    const ids = new Set(LEARN_WALKTHROUGH_STEPS.map((s) => s.id));
    const targets = new Set(LEARN_WALKTHROUGH_STEPS.map((s) => s.target));
    expect(ids.size).toBe(LEARN_WALKTHROUGH_STEPS.length);
    expect(targets.size).toBe(LEARN_WALKTHROUGH_STEPS.length);
  });
});
