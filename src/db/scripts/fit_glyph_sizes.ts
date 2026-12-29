/*
 * Shrink glyphs that run off the 400×400 gesture canvas. At their script's size, wide akṣaras
 * (most Malayalam vowel-sign letters like കൈ കോ, some Kannada ಘೋ, Bengali ঞো, Telugu ఝూ) touch
 * or pass the canvas edge, so learners and the Gesture Creator see them cut off.
 *
 * Every font variant without strokes whose glyph comes within `GLYPH_EDGE_PAD` of an edge gets the
 * largest `font_size` that keeps it inside (`fitGlyphFontSize`, as new gestures get). Variants
 * with strokes are only reported: their strokes are drawn on the glyph as it is.
 *
 * Run from this folder (`--prod` must come first):
 *   bun fit_glyph_sizes.ts                   # local, dry run
 *   bun fit_glyph_sizes.ts --apply           # local, write
 *   bun fit_glyph_sizes.ts --prod            # prod, dry run
 *   bun fit_glyph_sizes.ts --prod --apply    # prod, write (asks first)
 *
 * Each resized variant gets a new 'font' version (its revision goes up), so an editor or a chat
 * opened before conflicts instead of saving the old size back. A row saved since it was read is
 * skipped. Before writing, the old sizes are saved to `out/fit_glyph_sizes_<mode>_<time>.json`.
 */
import chalk from 'chalk';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { writeFile } from 'fs/promises';
import { fitGlyphFontSize, GLYPH_EDGE_PAD } from '~/agents/gesture_creator/glyph_raster';
import type { FontFamily } from '~/state/font_families';
import { fontLabel } from '~/state/font_scripts';
import { get_script_from_id } from '~/state/lang_list';
import { dbMode, make_dir, take_input } from '~/tools/kry.server';
import { text_gesture_revisions, text_gesture_variants, text_gestures } from '../schema';
import { dbClient_ext as db, queryClient } from './client';
import { scriptCanvasEnv } from './glyph_canvas';

const apply = process.argv.includes('--apply');
const OUT_DIR = new URL('./out/', import.meta.url).pathname;

type Plan = {
  gesture_id: number;
  variant_id: number;
  text: string;
  script: string;
  revision: number;
  font_family: FontFamily;
  text_center_offset: [number, number];
  from: number;
  to: number;
};

const main = async () => {
  console.log(
    chalk.bold(`Fitting glyph sizes in the ${dbMode} database`) +
      (apply ? '' : chalk.yellow(' (dry run)'))
  );
  const rows = await db
    .select({
      gesture_id: text_gestures.id,
      variant_id: text_gesture_variants.id,
      text: text_gestures.text,
      script_id: text_gestures.script_id,
      font_family: text_gesture_variants.font_family,
      font_size: text_gesture_variants.font_size,
      text_center_offset: text_gesture_variants.text_center_offset,
      revision: text_gesture_variants.revision,
      strokes: sql<number>`jsonb_array_length(${text_gesture_variants.gestures})`.mapWith(Number)
    })
    .from(text_gesture_variants)
    .innerJoin(text_gestures, eq(text_gestures.id, text_gesture_variants.text_gesture_id))
    .orderBy(text_gestures.script_id, text_gestures.id, text_gesture_variants.id);

  const plans: Plan[] = [];
  const withStrokes: string[] = [];
  const perScript = new Map<string, { variants: number; resized: number; sizes: Set<string> }>();
  for (const row of rows) {
    const script = get_script_from_id(row.script_id);
    const stats = perScript.get(script) ?? { variants: 0, resized: 0, sizes: new Set() };
    perScript.set(script, stats);
    stats.variants++;
    const to = await fitGlyphFontSize(row, scriptCanvasEnv);
    if (to === row.font_size) continue;
    if (row.strokes > 0) {
      withStrokes.push(
        `${row.text} (${fontLabel(row.font_family)}, id ${row.gesture_id}, ${row.font_size} → ${to})`
      );
      continue;
    }
    stats.resized++;
    stats.sizes.add(`${row.font_size}→${to}`);
    plans.push({
      gesture_id: row.gesture_id,
      variant_id: row.variant_id,
      text: row.text,
      script,
      revision: row.revision,
      font_family: row.font_family,
      text_center_offset: row.text_center_offset,
      from: row.font_size,
      to
    });
  }

  console.log(chalk.bold(`\nGlyphs within ${GLYPH_EDGE_PAD} units of the canvas edge, resized`));
  console.table(
    [...perScript].map(([script, s]) => ({
      script,
      variants: s.variants,
      resized: s.resized,
      sizes: [...s.sizes].sort().join(' ')
    }))
  );
  for (const script of perScript.keys()) {
    const list = plans.filter((p) => p.script === script);
    if (list.length === 0) continue;
    const shown = list.slice(0, 40).map((p) => `${p.text} ${p.from}→${p.to}`);
    console.log(
      `${script}: ${shown.join(', ')}${list.length > 40 ? ` … +${list.length - 40}` : ''}`
    );
  }
  if (withStrokes.length > 0) {
    console.log(
      chalk.yellow(`\nWith strokes, left as they are (resize in the editor):\n`) +
        withStrokes.join('\n')
    );
  }
  if (plans.length === 0 || !apply) {
    if (plans.length > 0) console.log(chalk.yellow('\nDry run. Re-run with --apply to write.'));
    return;
  }
  if (dbMode !== 'LOCAL') {
    const answer = await take_input(`Write ${plans.length} rows to ${dbMode}? (yes/no) `);
    if (!['yes', 'y'].includes(answer.trim())) return;
  }

  await make_dir(OUT_DIR);
  const backup = `${OUT_DIR}fit_glyph_sizes_${dbMode.toLowerCase()}_${Date.now()}.json`;
  await writeFile(backup, JSON.stringify(plans, null, 2));
  console.log(chalk.green('✓ Backup written to'), backup);

  const written: number[] = [];
  const skipped: string[] = [];
  await db.transaction(async (tx) => {
    const now = new Date();
    for (const p of plans) {
      const [row] = await tx
        .update(text_gesture_variants)
        .set({
          font_size: p.to,
          revision: sql`${text_gesture_variants.revision} + 1`,
          updated_at: now
        })
        .where(
          and(
            eq(text_gesture_variants.id, p.variant_id),
            eq(text_gesture_variants.revision, p.revision),
            sql`jsonb_array_length(${text_gesture_variants.gestures}) = 0`
          )
        )
        .returning({ revision: text_gesture_variants.revision });
      if (!row) {
        skipped.push(`${p.text} (${fontLabel(p.font_family)}, id ${p.gesture_id})`);
        continue;
      }
      await tx.insert(text_gesture_revisions).values({
        text_gesture_id: p.gesture_id,
        text_gesture_variant_id: p.variant_id,
        revision_no: row.revision,
        gestures: [],
        font_family: p.font_family,
        font_size: p.to,
        text_center_offset: p.text_center_offset,
        source: 'font'
      });
      written.push(p.gesture_id);
    }
    // the gesture's updated_at moves so cached previews of it refetch
    if (written.length > 0) {
      await tx
        .update(text_gestures)
        .set({ updated_at: now })
        .where(inArray(text_gestures.id, written));
    }
  });
  console.log(chalk.green(`\n✓ Resized ${written.length} glyphs.`));
  if (skipped.length > 0) {
    console.log(chalk.yellow(`Saved since they were read, skipped: ${skipped.join(', ')}`));
  }
};

main().finally(() => queryClient.end());
