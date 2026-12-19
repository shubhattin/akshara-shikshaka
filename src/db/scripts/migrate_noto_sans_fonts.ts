/*
 * One-off migration: every gesture glyph moves to its script's Noto Sans font, keeping the size
 * and place a person tuned it to.
 *
 * Fonts differ in size: Noto Sans Devanagari at size 15 is larger than Adobe Devanagari at 15. So
 * for each (old font, script) pair the ratio of glyph sizes (ink box, √(w·h)) is measured over all
 * its gestures, and its median scales each gesture's own `font_size`. Then `text_center_offset`
 * moves the new glyph so its ink box centre lands where the old glyph's was. Strokes are not
 * touched; they keep sitting roughly on the glyph.
 *
 * Covers `text_gestures` and `text_gesture_revisions` (so restoring an old version stays in a
 * font that exists). The old fonts are read from their files here only; the app no longer has
 * them.
 *
 * Each gesture gets a new 'font' version (its revision goes up), so an editor opened before the
 * migration gets a conflict instead of saving the old font back. Writes check that each row is
 * still as planned; if anything was saved meanwhile, nothing is written and it can be re-run.
 *
 * Production order: run this (--prod --apply) and deploy right after; then run it again as a
 * dry run to catch gestures the old code added or changed in between (apply if any), and only
 * then apply migration 0024 and remove the old font files.
 *
 * Run from this folder (the mode flag must come first):
 *   bun migrate_noto_sans_fonts.ts                  # local: dry run, prints the plan
 *   bun migrate_noto_sans_fonts.ts --apply          # local: back up, then write in one transaction
 *   bun migrate_noto_sans_fonts.ts --prod --apply   # prod
 */
import chalk from 'chalk';
import { and, eq, sql } from 'drizzle-orm';
import { writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { dbMode, make_dir, take_input } from '~/tools/kry.server';
import { rasterizeGlyph, type GlyphSource } from '~/agents/gesture_creator/glyph_raster';
import type { CanvasEnv } from '~/agents/gesture_creator/canvas_env';
import { fontForScript } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import type { FontFamily } from '~/state/font_families';
import { text_gesture_revisions, text_gestures } from '../schema';
import { dbClient_ext as db, queryClient } from './client';

const shouldApply = process.argv.includes('--apply');
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Woff2 file of any font a gesture may still be stored in (old ones included). */
function fontFile(family: string): string {
  if (['Nirmala_UI', 'Adobe_Devanagari', 'Adobe_Telugu'].includes(family))
    return `${ROOT}src/fonts/regular/woff2/${family}.woff2`;
  const m = /^Noto_(Sans|Serif)_(\w+)$/.exec(family);
  if (!m) throw new Error(`No font file known for ${family}`);
  const kind = m[1]!.toLowerCase();
  const subset = m[2] === 'Odia' ? 'oriya' : m[2]!.toLowerCase();
  return `${ROOT}node_modules/@fontsource-variable/noto-${kind}-${subset}/files/noto-${kind}-${subset}-${subset}-wght-normal.woff2`;
}

const registered = new Set<string>();
const env: CanvasEnv = {
  // SAFETY: @napi-rs/canvas implements the 2D surface rasterizeGlyph uses (as in server_canvas)
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- Skia canvas standing in for the DOM type
  createCanvas: (w, h) => createCanvas(w, h) as unknown as HTMLCanvasElement,
  createPath: () => {
    throw new Error('not used');
  },
  async loadGlyphFont(family) {
    if (registered.has(family)) return;
    if (!GlobalFonts.registerFromPath(fontFile(family), family))
      throw new Error(`Could not load ${family}`);
    registered.add(family);
  },
  labelFamily: 'sans-serif'
};

type Glyph = GlyphSource & { font_family: string; text_center_offset: [number, number] };
type InkBox = { x0: number; y0: number; x1: number; y1: number } | null;

/** Ink bounding box of the glyph as placed on the 400×400 canvas, in canvas units. */
async function inkBox(glyph: Glyph): Promise<InkBox> {
  const mask = await rasterizeGlyph(glyph, env);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let y = 0; y < mask.height; y++)
    for (let x = 0; x < mask.width; x++)
      if (mask.data[y * mask.width + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const s = mask.scale;
  return { x0: x0 / s, y0: y0 / s, x1: (x1 + 1) / s, y1: (y1 + 1) / s };
}
const size = (b: NonNullable<InkBox>) => Math.sqrt((b.x1 - b.x0) * (b.y1 - b.y0));
const centre = (b: NonNullable<InkBox>): [number, number] => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};

type Row = {
  table: 'text_gestures' | 'text_gesture_revisions';
  id: number;
  gesture_id: number;
  text: string;
  script_id: number;
  font_family: string;
  font_size: number;
  text_center_offset: [number, number];
  /** The gesture's revision when read (`text_gestures` rows): a save since aborts the write */
  revision?: number;
};
type Plan = Row & {
  to: { font_family: FontFamily; font_size: number; text_center_offset: [number, number] };
  /** New ink box size / old one, and how far the centres still differ (canvas units) */
  sizeRatio: number | null;
  centreError: number | null;
};

async function loadRows(): Promise<Row[]> {
  const gestures = await db
    .select({
      id: text_gestures.id,
      text: text_gestures.text,
      script_id: text_gestures.script_id,
      font_family: text_gestures.font_family,
      font_size: text_gestures.font_size,
      text_center_offset: text_gestures.text_center_offset,
      revision: text_gestures.revision
    })
    .from(text_gestures);
  const byId = new Map(gestures.map((g) => [g.id, g]));
  const revisions = await db
    .select({
      id: text_gesture_revisions.id,
      gesture_id: text_gesture_revisions.text_gesture_id,
      font_family: text_gesture_revisions.font_family,
      font_size: text_gesture_revisions.font_size,
      text_center_offset: text_gesture_revisions.text_center_offset
    })
    .from(text_gesture_revisions);
  return [
    ...gestures.map((g) => ({ ...g, table: 'text_gestures' as const, gesture_id: g.id })),
    ...revisions.flatMap((r) => {
      const g = byId.get(r.gesture_id);
      return g
        ? [
            {
              ...r,
              table: 'text_gesture_revisions' as const,
              text: g.text,
              script_id: g.script_id,
              revision: undefined
            }
          ]
        : [];
    })
  ];
}

/** Median old/new glyph size of each (old font, script) pair, over gestures and their revisions. */
async function measureRatios(rows: Row[]) {
  const samples = new Map<string, number[]>();
  for (const row of rows) {
    const target = fontForScript(row.script_id);
    if (!target || row.font_family === target) continue;
    const old = await inkBox(row);
    const now = await inkBox({ ...row, font_family: target });
    if (!old || !now) continue;
    const key = `${row.script_id}|${row.font_family}`;
    samples.set(key, [...(samples.get(key) ?? []), size(old) / size(now)]);
  }
  const ratios = new Map<string, { ratio: number; n: number; spread: [number, number] }>();
  for (const [key, xs] of samples) {
    const sorted = [...xs].sort((a, b) => a - b);
    ratios.set(key, {
      ratio: median(xs),
      n: xs.length,
      spread: [sorted[Math.floor(xs.length * 0.1)]!, sorted[Math.floor(xs.length * 0.9)]!]
    });
  }
  return ratios;
}

async function planRow(row: Row, ratio: number, target: FontFamily): Promise<Plan> {
  const font_size = Math.max(1, Math.round(row.font_size * ratio));
  const old = await inkBox(row);
  const placed = { ...row, font_family: target, font_size };
  const now = await inkBox(placed);
  if (!old || !now)
    return {
      ...row,
      to: { font_family: target, font_size, text_center_offset: row.text_center_offset },
      sizeRatio: null,
      centreError: null
    };
  const [ox, oy] = centre(old);
  const [nx, ny] = centre(now);
  const text_center_offset: [number, number] = [
    Math.round(row.text_center_offset[0] + ox - nx),
    Math.round(row.text_center_offset[1] + oy - ny)
  ];
  const moved = await inkBox({ ...placed, text_center_offset });
  const [mx, my] = centre(moved!);
  return {
    ...row,
    to: { font_family: target, font_size, text_center_offset },
    sizeRatio: size(moved!) / size(old),
    centreError: Math.hypot(mx - ox, my - oy)
  };
}

async function main() {
  console.log(chalk.bold(`Noto Sans font migration — ${dbMode}${shouldApply ? '' : ' (dry run)'}`));
  const rows = (await loadRows()).filter((r) => {
    const target = fontForScript(r.script_id);
    return target !== null && r.font_family !== target;
  });
  const skipped = (await loadRows()).filter((r) => fontForScript(r.script_id) === null);
  if (skipped.length)
    console.log(
      chalk.yellow(`  ${skipped.length} rows of scripts without a font: left as they are`)
    );
  if (rows.length === 0) return console.log(chalk.green('Nothing to migrate.'));

  const ratios = await measureRatios(rows);
  /** A pair with no glyph to measure: the script's typical ratio, else all fonts', else 1 */
  const fallbackRatio = (scriptId: number) => {
    const own = median(
      [...ratios].filter(([k]) => k.startsWith(`${scriptId}|`)).map(([, v]) => v.ratio)
    );
    const all = median([...ratios.values()].map((v) => v.ratio));
    return Number.isFinite(own) ? own : Number.isFinite(all) ? all : 1;
  };
  console.log(chalk.bold('Size ratios (old glyph / Noto Sans glyph at the same font_size):'));
  for (const [key, v] of [...ratios].sort()) {
    const [sid, font] = key.split('|');
    console.log(
      `  ${get_script_from_id(Number(sid)).padEnd(11)} ${font!.padEnd(22)} n=${String(v.n).padStart(3)}  ×${v.ratio.toFixed(3)}  (p10–p90 ${v.spread[0].toFixed(2)}–${v.spread[1].toFixed(2)})  15 → ${Math.round(15 * v.ratio)}`
    );
  }

  const plans: Plan[] = [];
  for (const row of rows) {
    const target = fontForScript(row.script_id)!;
    // a font that cannot write the script (rendered with a fallback) sizes like the script's others
    const own = ratios.get(`${row.script_id}|${row.font_family}`)?.ratio;
    plans.push(await planRow(row, own ?? fallbackRatio(row.script_id), target));
  }

  const byTable = new Map<string, number>();
  for (const p of plans) byTable.set(p.table, (byTable.get(p.table) ?? 0) + 1);
  for (const [table, n] of byTable) console.log(`  ${table}: ${n} rows`);
  const placed = plans.filter((p) => p.sizeRatio !== null);
  if (placed.length > 0) {
    const sizes = placed.map((p) => p.sizeRatio!).sort((a, b) => a - b);
    const errors = placed.map((p) => p.centreError!);
    console.log(
      `Fit after migration (${placed.length} rows): size new/old median ${median(sizes).toFixed(3)}, ` +
        `p10–p90 ${sizes[Math.floor(sizes.length * 0.1)]!.toFixed(2)}–${sizes[Math.floor(sizes.length * 0.9)]!.toFixed(2)}; ` +
        `centre off by median ${median(errors).toFixed(1)}, max ${Math.max(...errors).toFixed(1)} canvas units (of 400)`
    );
  }
  const worst = [...placed]
    .filter((p) => p.table === 'text_gestures')
    .sort((a, b) => Math.abs(Math.log(b.sizeRatio!)) - Math.abs(Math.log(a.sizeRatio!)))
    .slice(0, 8);
  console.log('Largest size changes (gestures):');
  for (const p of worst)
    console.log(
      `  #${p.id} ${p.text} ${p.font_family} ${p.font_size} → ${p.to.font_size}, glyph ×${p.sizeRatio!.toFixed(2)}`
    );
  for (const p of plans.filter((p) => p.sizeRatio === null))
    console.log(
      chalk.yellow(
        `  #${p.gesture_id} ${p.text} (${p.table}): no ink to measure, only the font changes`
      )
    );

  const outDir = fileURLToPath(new URL('./out/noto_sans_font_migration/', import.meta.url));
  await make_dir(outDir);
  const planFile = `${outDir}plan_${dbMode.toLowerCase()}.json`;
  await writeFile(planFile, JSON.stringify(plans, null, 1));
  console.log(`Plan: ${planFile}`);
  if (!shouldApply) return console.log(chalk.yellow('Dry run: pass --apply to write.'));

  const backup = `${outDir}backup_${dbMode.toLowerCase()}_${Date.now()}.json`;
  await writeFile(
    backup,
    JSON.stringify(
      plans.map(({ table, id, font_family, font_size, text_center_offset }) => ({
        table,
        id,
        font_family,
        font_size,
        text_center_offset
      }))
    )
  );
  console.log(`Backup of the ${plans.length} original values: ${backup}`);
  if (dbMode === 'PROD') {
    const answer = await take_input(`Write ${plans.length} rows to PROD? (yes/no) `);
    if (answer.trim() !== 'yes') return console.log('Aborted.');
  }
  const now = new Date();
  // Each write checks its row is still as planned (a save meanwhile aborts everything: re-run).
  // A gesture's revision goes up with a 'font' version, so an editor opened before conflicts
  // instead of saving the old font back.
  await db.transaction(async (tx) => {
    for (const p of plans) {
      if (p.table === 'text_gestures') {
        const [row] = await tx
          .update(text_gestures)
          // updated_at moves so cached previews of the gesture refetch
          .set({ ...p.to, revision: sql`${text_gestures.revision} + 1`, updated_at: now })
          .where(and(eq(text_gestures.id, p.id), eq(text_gestures.revision, p.revision!)))
          .returning({ revision: text_gestures.revision, gestures: text_gestures.gestures });
        if (!row) throw new Error(`Gesture #${p.id} was saved since the plan was made; re-run`);
        await tx.insert(text_gesture_revisions).values({
          text_gesture_id: p.id,
          revision_no: row.revision,
          gestures: row.gestures,
          ...p.to,
          source: 'font',
          created_at: now
        });
      } else {
        const [row] = await tx
          .update(text_gesture_revisions)
          .set(p.to)
          .where(
            and(
              eq(text_gesture_revisions.id, p.id),
              // the stored name may be an old font outside `FontFamily`
              sql`${text_gesture_revisions.font_family} = ${p.font_family}`,
              eq(text_gesture_revisions.font_size, p.font_size)
            )
          )
          .returning({ id: text_gesture_revisions.id });
        if (!row) throw new Error(`Revision #${p.id} changed since the plan was made; re-run`);
      }
    }
  });
  const left = (await loadRows()).filter((r) => {
    const target = fontForScript(r.script_id);
    return target !== null && r.font_family !== target;
  }).length;
  console.log((left === 0 ? chalk.green : chalk.red)(`Verify: ${left} rows left in another font`));
  if (left > 0) process.exitCode = 1;
}

await main().finally(() => queryClient.end());
