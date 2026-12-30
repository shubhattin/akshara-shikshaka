import type { Canvas, SKRSContext2D } from '@napi-rs/canvas';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { PROJECT_S3_ALIAS, WORD_IMAGE_SIZE } from '~/constants';
import { image_assets } from '~/db/schema';
import type { FontFamily } from '~/state/font_families';
import { dbRun } from './database';
import { DatabaseError, ImageProcessingError } from './errors';
import { ImageProcessor } from './image';
import { ObjectStorage } from './storage';
import { buildWordImageDescription } from './word_image_prompt';

/**
 * The picture of a letter-name word (`कॣ-कारः`, "the letter kḹ"): the akṣara on a gilded palm-leaf
 * plaque with a lotus at each corner. Drawn rather than generated, as image models misspell the
 * rare akṣaras these words are for. The same input always gives the same bytes.
 */

const SIZE = WORD_IMAGE_SIZE * 2;
const CENTER = SIZE / 2;
const DEFAULT_FONT: FontFamily = 'Noto_Serif_Devanagari';

const INK = '#1c2559';
const OUTLINE = '#3b2314';
const PETAL_OUTLINE = '#7a1740';
const LEAF_OUTLINE = '#1f4a2a';

type Box = { x: number; y: number; width: number; height: number; radius: number };

const centeredBox = (width: number, height: number, radius: number): Box => ({
  x: CENTER - width / 2,
  y: CENTER - height / 2,
  width,
  height,
  radius
});

/** Gilded frame, the leaf set in it, and the fine line drawn on the leaf. */
const FRAME = centeredBox(880, 758, 64);
const LEAF = centeredBox(792, 670, 36);
const LEAF_LINE = centeredBox(756, 634, 24);
/** What the akṣara's ink may fill: inside the line, clear of the corner lotuses. */
const GLYPH_MAX_WIDTH = 540;
const GLYPH_MAX_HEIGHT = 480;
/** The size glyphs are measured at. Ink boxes scale with the font size, so one is enough. */
const MEASURE_FONT_SIZE = 400;

type Ctx = SKRSContext2D;

/** Run `draw` with its transforms, clips and styles undone afterwards. */
function scoped(ctx: Ctx, draw: () => void) {
  ctx.save();
  draw();
  ctx.restore();
}

function verticalGradient(ctx: Ctx, from: number, to: number, colors: readonly string[]) {
  const gradient = ctx.createLinearGradient(0, from, 0, to);
  colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
  return gradient;
}

function boxPath(ctx: Ctx, { x, y, width, height, radius }: Box) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

function strokeBox(ctx: Ctx, box: Box, color: string, lineWidth: number) {
  boxPath(ctx, box);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function drawFrame(ctx: Ctx) {
  boxPath(ctx, FRAME);
  ctx.fillStyle = verticalGradient(ctx, FRAME.y, FRAME.y + FRAME.height, [
    '#f9dc85',
    '#e9b23f',
    '#f3cb62',
    '#c98a24'
  ]);
  ctx.fill();
  // light from above on the gilding
  strokeBox(ctx, centeredBox(858, 736, 54), 'rgba(255, 247, 205, 0.85)', 5);
  strokeBox(ctx, centeredBox(818, 696, 44), 'rgba(140, 84, 20, 0.45)', 4);
  strokeBox(ctx, FRAME, OUTLINE, 8);
}

/** Grain of the palm leaf: long, slightly waving fibres. */
function drawGrain(ctx: Ctx) {
  const left = LEAF.x;
  const right = LEAF.x + LEAF.width;
  ctx.lineWidth = 2.5;
  for (let index = 1; index < 24; index++) {
    const y = LEAF.y + (LEAF.height * index) / 24;
    const wave = 7 * Math.sin(index * 2.4);
    // broken at a different place each time, as a brush would leave it
    const start = left + LEAF.width * (0.5 + 0.5 * Math.sin(index * 5.1)) * 0.35;
    const end = right - LEAF.width * (0.5 + 0.5 * Math.sin(index * 3.7)) * 0.35;
    ctx.strokeStyle = `rgba(150, 98, 32, ${(0.13 + 0.07 * Math.sin(index * 1.9)).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(start, y);
    ctx.bezierCurveTo(start + 200, y + wave, end - 200, y - wave, end, y + wave / 2);
    ctx.stroke();
  }
}

function drawLeafPanel(ctx: Ctx) {
  scoped(ctx, () => {
    boxPath(ctx, LEAF);
    ctx.clip();
    ctx.fillStyle = verticalGradient(ctx, LEAF.y, LEAF.y + LEAF.height, [
      '#fff6da',
      '#fdebbd',
      '#f6d68f'
    ]);
    ctx.fillRect(LEAF.x, LEAF.y, LEAF.width, LEAF.height);
    drawGrain(ctx);
    // paler in the middle, so the ink stands out
    const glow = ctx.createRadialGradient(CENTER, CENTER, 60, CENTER, CENTER, 430);
    glow.addColorStop(0, 'rgba(255, 252, 238, 0.85)');
    glow.addColorStop(1, 'rgba(255, 252, 238, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(LEAF.x, LEAF.y, LEAF.width, LEAF.height);
    // the frame's shadow on the leaf
    strokeBox(ctx, LEAF, 'rgba(120, 72, 20, 0.22)', 26);
  });
  strokeBox(ctx, LEAF, OUTLINE, 6);
  strokeBox(ctx, LEAF_LINE, '#a8741f', 3.5);
}

type Petal = { angle: number; length: number; width: number };
type PetalPaint = { base: string; middle: string; tip: string; outline: string; vein: string };

const PINK: PetalPaint = {
  base: '#fff0f3',
  middle: '#f7a8c0',
  tip: '#d9346f',
  outline: PETAL_OUTLINE,
  vein: 'rgba(170, 30, 85, 0.35)'
};
const DEEP_PINK: PetalPaint = {
  ...PINK,
  base: '#fbd0dc',
  middle: '#ee7fa3',
  tip: '#c02460'
};
const GREEN: PetalPaint = {
  base: '#3f8f45',
  middle: '#5fb257',
  tip: '#a5d66f',
  outline: LEAF_OUTLINE,
  vein: 'rgba(24, 74, 38, 0.6)'
};
const GOLD: PetalPaint = {
  base: '#d99a2b',
  middle: '#f2c450',
  tip: '#fdeaa4',
  outline: OUTLINE,
  vein: 'rgba(120, 72, 20, 0.45)'
};
const CRIMSON: PetalPaint = {
  base: '#8f1237',
  middle: '#cf2450',
  tip: '#f27a8e',
  outline: PETAL_OUTLINE,
  vein: 'rgba(255, 255, 255, 0)'
};

/** A pointed petal (or leaf) growing up from the origin, turned by `angle` degrees. */
function drawPetal(ctx: Ctx, { angle, length, width }: Petal, paint: PetalPaint) {
  scoped(ctx, () => {
    ctx.rotate((angle * Math.PI) / 180);
    const half = width / 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-half * 0.9, -length * 0.12, -half * 1.55, -length * 0.62, 0, -length);
    ctx.bezierCurveTo(half * 1.55, -length * 0.62, half * 0.9, -length * 0.12, 0, 0);
    ctx.closePath();
    ctx.fillStyle = verticalGradient(ctx, 0, -length, [paint.base, paint.middle, paint.tip]);
    ctx.fill();
    ctx.strokeStyle = paint.outline;
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.strokeStyle = paint.vein;
    ctx.lineWidth = 2;
    for (const side of [-1, 0, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * half * 0.18, -length * 0.22);
      ctx.quadraticCurveTo(side * half * 0.62, -length * 0.5, side * half * 0.2, -length * 0.82);
      ctx.stroke();
    }
  });
}

function drawDot(ctx: Ctx, x: number, y: number, radius: number, fill: string, lineWidth: number) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

/** The gold heart of a lotus: a fan of stamens. */
function drawStamens(ctx: Ctx) {
  for (let angle = -50; angle <= 50; angle += 12.5) {
    const radians = (angle * Math.PI) / 180;
    const length = 78 - Math.abs(angle) * 0.2;
    const x = Math.sin(radians) * length;
    const y = -Math.cos(radians) * length;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.lineTo(x, y);
    ctx.strokeStyle = '#d18a16';
    ctx.lineWidth = 5;
    ctx.stroke();
    drawDot(ctx, x, y, 6, '#ffd84f', 2);
  }
}

const symmetric = (angle: number, length: number, width: number): Petal[] => [
  { angle: -angle, length, width },
  { angle, length, width }
];

const LOTUS_LEAVES = [...symmetric(112, 128, 54), ...symmetric(84, 150, 52)];
/** Outermost first: each petal lies over the ones before it. */
const LOTUS_BACK = [
  ...symmetric(66, 128, 56),
  ...symmetric(42, 142, 62),
  ...symmetric(20, 150, 62),
  { angle: 0, length: 156, width: 62 }
];
const LOTUS_FRONT = [
  ...symmetric(74, 98, 50),
  ...symmetric(40, 92, 56),
  { angle: 0, length: 74, width: 62 }
];

/** An open lotus seen from the side, growing up from the origin between its leaves. */
function drawLotus(ctx: Ctx) {
  for (const leaf of LOTUS_LEAVES) drawPetal(ctx, leaf, GREEN);
  for (const petal of LOTUS_BACK) drawPetal(ctx, petal, DEEP_PINK);
  drawStamens(ctx);
  for (const petal of LOTUS_FRONT) drawPetal(ctx, petal, PINK);
  drawDot(ctx, 0, 2, 11, '#f2c450', 3.5);
}

/** A gold bud with a crimson heart, for the middle of the frame's top and bottom. */
function drawFinial(ctx: Ctx) {
  for (const leaf of symmetric(76, 96, 34)) drawPetal(ctx, leaf, GREEN);
  for (const petal of [...symmetric(48, 82, 38), ...symmetric(22, 94, 40)]) {
    drawPetal(ctx, petal, GOLD);
  }
  drawPetal(ctx, { angle: 0, length: 102, width: 44 }, GOLD);
  drawPetal(ctx, { angle: 0, length: 66, width: 30 }, CRIMSON);
  drawDot(ctx, 0, 0, 11, '#f9dc85', 3.5);
}

/** Draw in all four quarters of the canvas what `draw` draws in the top left one. */
function mirrored(ctx: Ctx, draw: () => void) {
  for (const scaleX of [1, -1]) {
    for (const scaleY of [1, -1]) {
      scoped(ctx, () => {
        ctx.translate(CENTER, CENTER);
        ctx.scale(scaleX, scaleY);
        ctx.translate(-CENTER, -CENTER);
        draw();
      });
    }
  }
}

function drawOrnaments(ctx: Ctx) {
  for (const turn of [0, Math.PI]) {
    scoped(ctx, () => {
      ctx.translate(CENTER, CENTER);
      ctx.rotate(turn);
      ctx.translate(0, -FRAME.height / 2 + 30);
      drawFinial(ctx);
    });
  }
  mirrored(ctx, () => {
    ctx.translate(FRAME.x + 82, FRAME.y + 82);
    ctx.rotate(-Math.PI / 4);
    drawLotus(ctx);
  });
}

/** The akṣara as large as its room allows, its ink (not its advance box) centered. */
function drawAkshara(ctx: Ctx, akshara: string, fontFamily: FontFamily) {
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const measure = (fontSize: number) => {
    ctx.font = `${fontSize}px ${fontFamily}`;
    const metrics = ctx.measureText(akshara);
    return {
      left: metrics.actualBoundingBoxLeft,
      ascent: metrics.actualBoundingBoxAscent,
      width: metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight,
      height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
    };
  };
  const reference = measure(MEASURE_FONT_SIZE);
  if (!(reference.width > 0 && reference.height > 0)) {
    throw new Error(`"${akshara}" has no ink in ${fontFamily}`);
  }
  const scale = Math.min(GLYPH_MAX_WIDTH / reference.width, GLYPH_MAX_HEIGHT / reference.height);
  const ink = measure(Math.floor(MEASURE_FONT_SIZE * scale));
  ctx.fillStyle = INK;
  ctx.fillText(akshara, CENTER - ink.width / 2 + ink.left, CENTER - ink.height / 2 + ink.ascent);
}

function drawPlaque(canvas: Canvas, akshara: string, fontFamily: FontFamily) {
  const ctx = canvas.getContext('2d');
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  drawFrame(ctx);
  drawLeafPanel(ctx);
  drawOrnaments(ctx);
  drawAkshara(ctx, akshara, fontFamily);
}

/** The plaque of an akṣara: a transparent PNG at twice the size of a word image. */
export const renderLetterPlaquePng = Effect.fn('renderLetterPlaquePng')(function* (
  akshara: string,
  options: { fontFamily?: FontFamily } = {}
) {
  return yield* Effect.tryPromise({
    try: async () => {
      const text = akshara.trim().normalize('NFC');
      if (text === '') throw new Error('No akṣara to draw');
      // loaded on first use, as `ImageProcessor` does: a native library slows every cold start
      const [{ createCanvas }, { serverCanvasEnv }] = await Promise.all([
        import('@napi-rs/canvas'),
        import('~/agents/gesture_creator/server_canvas.server')
      ]);
      const fontFamily = options.fontFamily ?? DEFAULT_FONT;
      await serverCanvasEnv.loadGlyphFont(fontFamily);
      const canvas = createCanvas(SIZE, SIZE);
      drawPlaque(canvas, text, fontFamily);
      return canvas.toBuffer('image/png');
    },
    catch: (cause) => ImageProcessingError.make({ operation: 'renderLetterPlaquePng', cause })
  });
});

/**
 * The image asset of a letter-name word: the one with its exact description when there is one,
 * else a newly drawn plaque. The font only matters for a new one.
 */
export const createOrReuseLetterPlaqueAsset = Effect.fn('createOrReuseLetterPlaqueAsset')(
  function* (input: { word: string; akshara: string; textEn: string; fontFamily?: FontFamily }) {
    const images = yield* ImageProcessor;
    const storage = yield* ObjectStorage;

    const description = buildWordImageDescription({ word: input.word, textEn: input.textEn });
    const existing = yield* dbRun('find_letter_plaque_asset', (db) =>
      db
        .select({ id: image_assets.id, s3_key: image_assets.s3_key })
        .from(image_assets)
        .where(eq(image_assets.description, description))
        .orderBy(image_assets.id)
        .limit(1)
    );
    if (existing[0]) return { ...existing[0], reused: true };

    const png = yield* renderLetterPlaquePng(input.akshara, { fontFamily: input.fontFamily });
    const webp = yield* images.resizeImage(png, WORD_IMAGE_SIZE, WORD_IMAGE_SIZE, undefined, {
      trimTransparent: true
    });

    const s3_key = `${PROJECT_S3_ALIAS}/image_assets/${crypto.randomUUID()}.webp` as const;
    const insert = dbRun('insert_letter_plaque_asset', (db) =>
      db
        .insert(image_assets)
        .values({ description, width: WORD_IMAGE_SIZE, height: WORD_IMAGE_SIZE, s3_key })
        .returning({ id: image_assets.id })
    ).pipe(
      Effect.flatMap(([row]) =>
        row
          ? Effect.succeed(row.id)
          : Effect.fail(
              DatabaseError.make({
                operation: 'insert_letter_plaque_asset',
                cause: new Error('Insert returned no row')
              })
            )
      )
    );
    const id = yield* storage.uploadAssetFile(s3_key, webp).pipe(
      Effect.andThen(insert),
      // nothing points to the file: remove it, and report the first failure rather than this one
      Effect.tapError(() => storage.deleteAssetFile(s3_key).pipe(Effect.ignore))
    );
    return { id, s3_key, reused: false };
  }
);
