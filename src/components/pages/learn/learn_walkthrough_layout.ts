export type WalkthroughPlacement = 'bottom' | 'top' | 'left' | 'right';

export type WalkthroughStep = {
  id: string;
  target: string;
  title: string;
  description: string;
  placement?: WalkthroughPlacement;
  padding?: number;
  /** Pill/circle targets get a fully rounded spotlight cutout. */
  rounded?: 'md' | 'xl' | 'full';
};

export type Rect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

export type SpotlightRect = Rect & {
  right: number;
  bottom: number;
  centerX: number;
  centerY: number;
  radius: number;
};

export type PopoverLayout = {
  left: number;
  top: number;
  placement: WalkthroughPlacement;
  /** Offset in px along the card edge where the arrow points at the target center. */
  arrowOffset: number;
};

export const LEARN_WALKTHROUGH_STEPS: readonly WalkthroughStep[] = [
  {
    id: 'script',
    target: '[data-tour="script"]',
    title: 'Display script',
    description: 'Switch between Devanagari, Telugu, Kannada, and other Indic scripts.',
    placement: 'bottom',
    padding: 5,
    rounded: 'full'
  },
  {
    id: 'chapter',
    target: '[data-tour="chapter"]',
    title: 'Chapters',
    description: 'Pick a chapter or step through them with ‹ ›.',
    placement: 'bottom',
    padding: 5,
    rounded: 'xl'
  },
  {
    id: 'lessons-chart',
    target: '[data-tour="lessons-chart"]',
    title: 'Lessons chart',
    description: 'View every akṣara in this chapter at once and jump straight to any one.',
    placement: 'bottom',
    padding: 5,
    rounded: 'xl'
  },
  {
    id: 'lessons-strip',
    target: '[data-tour="lessons-strip"]',
    title: 'Lessons',
    description: 'Select any varṇa in the current chapter or scroll across the strip.',
    placement: 'bottom',
    padding: 4,
    rounded: 'xl'
  },
  {
    id: 'varna-audio',
    target: '[data-tour="varna-audio"]',
    title: 'Pronunciation',
    description: 'Tap to hear how this varṇa is pronounced.',
    placement: 'bottom',
    padding: 5,
    rounded: 'full'
  },
  {
    id: 'word-audio',
    target: '[data-tour="word-audio"]',
    title: 'Word audio',
    description: 'Tap the speaker icon to hear an example word using this varṇa.',
    placement: 'bottom',
    padding: 6,
    rounded: 'full'
  },
  {
    id: 'canvas-play',
    target: '[data-tour="canvas-play"]',
    title: 'Watch strokes',
    description: 'Replay the stroke animation to see how this varṇa is written.',
    placement: 'top',
    padding: 6,
    rounded: 'full'
  },
  {
    id: 'canvas-practice',
    target: '[data-tour="canvas-practice"]',
    title: 'Practice writing',
    description: 'Tap here to trace and practice drawing this varṇa on the canvas.',
    placement: 'top',
    padding: 6,
    rounded: 'full'
  }
];

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const computeSpotlightRect = (
  rect: Rect,
  padding = 6,
  rounded: WalkthroughStep['rounded'] = 'xl'
): SpotlightRect => {
  const left = Math.max(4, rect.left - padding);
  const top = Math.max(4, rect.top - padding);
  const width = rect.width + padding * 2;
  const height = rect.height + padding * 2;
  const radius =
    rounded === 'full' ? Math.round(Math.min(width, height) / 2) : rounded === 'md' ? 10 : 14;
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    centerX: rect.left + rect.width / 2,
    centerY: rect.top + rect.height / 2,
    radius
  };
};

const VIEWPORT_MARGIN = 12;
const CARD_GAP = 14;
const ARROW_EDGE_INSET = 20;

const fitsPlacement = (
  placement: WalkthroughPlacement,
  spot: SpotlightRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number }
): boolean => {
  if (placement === 'bottom') {
    return spot.bottom + CARD_GAP + card.height + VIEWPORT_MARGIN <= viewport.height;
  }
  if (placement === 'top') {
    return spot.top - CARD_GAP - card.height >= VIEWPORT_MARGIN;
  }
  if (placement === 'right') {
    return spot.right + CARD_GAP + card.width + VIEWPORT_MARGIN <= viewport.width;
  }
  return spot.left - CARD_GAP - card.width >= VIEWPORT_MARGIN;
};

const pickPlacement = (
  preferred: WalkthroughPlacement,
  spot: SpotlightRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number }
): WalkthroughPlacement => {
  const order: WalkthroughPlacement[] = [preferred, 'bottom', 'top', 'right', 'left'];
  for (const candidate of order) {
    if (fitsPlacement(candidate, spot, card, viewport)) return candidate;
  }
  const spaceBelow = viewport.height - spot.bottom;
  const spaceAbove = spot.top;
  return spaceBelow >= spaceAbove ? 'bottom' : 'top';
};

export const computePopoverLayout = (
  spot: SpotlightRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: WalkthroughPlacement = 'bottom'
): PopoverLayout => {
  const placement = pickPlacement(preferred, spot, card, viewport);
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - card.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - card.height - VIEWPORT_MARGIN);

  if (placement === 'bottom' || placement === 'top') {
    const rawTop =
      placement === 'bottom' ? spot.bottom + CARD_GAP : spot.top - CARD_GAP - card.height;
    const left = clamp(spot.centerX - card.width / 2, VIEWPORT_MARGIN, maxLeft);
    const top = clamp(rawTop, VIEWPORT_MARGIN, maxTop);
    const arrowOffset = clamp(spot.centerX - left, ARROW_EDGE_INSET, card.width - ARROW_EDGE_INSET);
    return { left, top, placement, arrowOffset };
  }

  const rawLeft = placement === 'right' ? spot.right + CARD_GAP : spot.left - CARD_GAP - card.width;
  const left = clamp(rawLeft, VIEWPORT_MARGIN, maxLeft);
  const top = clamp(spot.centerY - card.height / 2, VIEWPORT_MARGIN, maxTop);
  const arrowOffset = clamp(spot.centerY - top, ARROW_EDGE_INSET, card.height - ARROW_EDGE_INSET);
  return { left, top, placement, arrowOffset };
};
