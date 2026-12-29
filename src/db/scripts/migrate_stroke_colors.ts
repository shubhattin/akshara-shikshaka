/*
 * One-off migration: stroke colors stored as hex → `StrokeColorId` ('blue' | 'red' | 'ink' | …).
 *
 * Every JSONB value holding strokes is walked, and any stroke object (`points` + `color`) whose
 * color is not already an id gets the closest id (see `legacyStrokeColorToId`). Covers
 * `text_gesture_variants.gestures`, `text_gesture_revisions.gestures`, `agent_batch_items.proposal` and
 * `agent_messages.parts` (proposal tool outputs).
 *
 * Run from this folder (the mode flag must come first):
 *   bun migrate_stroke_colors.ts                  # local: dry run, prints what would change
 *   bun migrate_stroke_colors.ts --apply          # local: back up, then write in one transaction
 *   bun migrate_stroke_colors.ts --prod --apply   # prod
 */
import chalk from 'chalk';
import { eq } from 'drizzle-orm';
import { writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dbMode, make_dir, take_input } from '~/tools/kry.server';
import { z } from 'zod';
import { legacyStrokeColorToId } from '~/tools/stroke_data/legacy_stroke_colors';
import { GestureSchema, StrokeColorSchema } from '~/tools/stroke_data/schemas';
import {
  agent_batch_items,
  agent_messages,
  text_gesture_revisions,
  text_gesture_variants
} from '../schema';
import { dbClient_ext as db, queryClient } from './client';

const shouldApply = process.argv.includes('--apply');
/** Any stored object that is a stroke: it has points and a color (an id or a legacy hex) */
const StoredStrokeSchema = z.looseObject({ points: z.array(z.unknown()), color: z.string() });

/** `from → to` counts over everything migrated */
const mappings = new Map<string, number>();

/** Returns a copy with every legacy stroke color replaced, or null when nothing changed */
function migrateValue<V>(value: V): V | null {
  const before = JSON.stringify(value);
  const after = JSON.stringify(value, (_key, child) => {
    const stroke = StoredStrokeSchema.safeParse(child);
    if (!stroke.success || StrokeColorSchema.safeParse(stroke.data.color).success) return child;
    const id = legacyStrokeColorToId(stroke.data.color);
    const label = `${stroke.data.color.toLowerCase()} → ${id}`;
    mappings.set(label, (mappings.get(label) ?? 0) + 1);
    return { ...stroke.data, color: id };
  });
  // SAFETY: the replacer only swaps a stroke's color string, so the JSON keeps the shape of V
  return after === before ? null : (JSON.parse(after) as V);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Update = {
  table: string;
  id: number | string;
  before: unknown;
  /** Writes the migrated value back to its row */
  write: (tx: Tx) => Promise<void>;
};

async function collect() {
  const updates: Update[] = [];
  /** `after` is the column's own value with only stroke colors replaced, so it keeps its type */
  const push = <V>(
    table: string,
    id: number | string,
    before: V,
    write: (tx: Tx, after: V) => Promise<void>
  ) => {
    const after = migrateValue(before);
    if (after !== null) updates.push({ table, id, before, write: async (tx) => write(tx, after) });
  };
  for (const row of await db
    .select({ id: text_gesture_variants.id, v: text_gesture_variants.gestures })
    .from(text_gesture_variants))
    push('text_gesture_variants', row.id, row.v, async (tx, gestures) => {
      await tx
        .update(text_gesture_variants)
        .set({ gestures })
        .where(eq(text_gesture_variants.id, row.id));
    });
  for (const row of await db
    .select({ id: text_gesture_revisions.id, v: text_gesture_revisions.gestures })
    .from(text_gesture_revisions))
    push('text_gesture_revisions', row.id, row.v, async (tx, gestures) => {
      await tx
        .update(text_gesture_revisions)
        .set({ gestures })
        .where(eq(text_gesture_revisions.id, row.id));
    });
  for (const row of await db
    .select({ id: agent_batch_items.id, v: agent_batch_items.proposal })
    .from(agent_batch_items))
    push('agent_batch_items', row.id, row.v, async (tx, proposal) => {
      await tx.update(agent_batch_items).set({ proposal }).where(eq(agent_batch_items.id, row.id));
    });
  for (const row of await db
    .select({ id: agent_messages.id, v: agent_messages.parts })
    .from(agent_messages))
    push('agent_messages', row.id, row.v, async (tx, parts) => {
      await tx.update(agent_messages).set({ parts }).where(eq(agent_messages.id, row.id));
    });
  return updates;
}

async function apply(updates: Update[]) {
  await db.transaction(async (tx) => {
    for (const u of updates) await u.write(tx);
  });
}

/** Every stored gesture parses with the strict schema, and nothing is left to migrate */
async function verify() {
  mappings.clear();
  const remaining = await collect();
  let invalid = 0;
  for (const row of await db
    .select({ v: text_gesture_variants.gestures })
    .from(text_gesture_variants))
    for (const g of row.v) if (!GestureSchema.safeParse(g).success) invalid++;
  for (const row of await db
    .select({ v: text_gesture_revisions.gestures })
    .from(text_gesture_revisions))
    for (const g of row.v) if (!GestureSchema.safeParse(g).success) invalid++;
  return { remaining: remaining.length, invalid };
}

async function main() {
  console.log(chalk.bold(`Stroke color migration — ${dbMode}${shouldApply ? '' : ' (dry run)'}`));
  const updates = await collect();
  const byTable = new Map<string, number>();
  for (const u of updates) byTable.set(u.table, (byTable.get(u.table) ?? 0) + 1);
  for (const [table, rows] of byTable) console.log(`  ${table}: ${rows} rows`);
  console.log(chalk.bold('Color mappings (strokes):'));
  for (const [label, count] of [...mappings].sort((a, b) => b[1] - a[1]))
    console.log(`  ${label.padEnd(24)} ${count}`);
  if (updates.length === 0) {
    console.log(chalk.green('Nothing to migrate.'));
    return;
  }
  if (!shouldApply) {
    console.log(chalk.yellow('Dry run: pass --apply to write.'));
    return;
  }

  const outDir = fileURLToPath(new URL('./out/stroke_color_migration/', import.meta.url));
  await make_dir(outDir);
  const backup = `${outDir}backup_${dbMode.toLowerCase()}_${Date.now()}.json`;
  await writeFile(
    backup,
    JSON.stringify(updates.map(({ table, id, before }) => ({ table, id, before })))
  );
  console.log(`Backup of the ${updates.length} original values: ${backup}`);

  if (dbMode === 'PROD') {
    const answer = await take_input(`Write ${updates.length} rows to PROD? (yes/no) `);
    if (answer.trim() !== 'yes') return console.log('Aborted.');
  }
  await apply(updates);
  const { remaining, invalid } = await verify();
  const ok = remaining === 0 && invalid === 0;
  console.log(
    (ok ? chalk.green : chalk.red)(
      `Verify: ${remaining} rows left to migrate, ${invalid} invalid strokes`
    )
  );
  if (!ok) process.exitCode = 1;
}

await main().finally(() => queryClient.end());
