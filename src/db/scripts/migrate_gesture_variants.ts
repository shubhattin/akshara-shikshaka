/*
 * One-off migration: a gesture's strokes and glyph move from `text_gestures` to one
 * `text_gesture_variants` row per font, so a gesture can have several fonts.
 *
 * Every gesture gets one variant holding what it had, current (shown to learners) when it has
 * drawn strokes and a draft otherwise. Its revisions, batch items and focused chats are linked to
 * that variant / its font, then the moved columns are dropped from `text_gestures`.
 *
 * Run it BEFORE `migration:push`: pushing the new schema first drops the old columns with their
 * strokes. Afterwards push must find nothing to change. It can be run again safely: once the old
 * columns are gone it only verifies.
 *
 * Run from the repo root (the mode flag must come first):
 *   bun src/db/scripts/migrate_gesture_variants.ts                  # local: dry run, read only
 *   bun src/db/scripts/migrate_gesture_variants.ts --apply          # local: back up, then write
 *   bun src/db/scripts/migrate_gesture_variants.ts --prod --apply   # prod
 */
import chalk from 'chalk';
import { sql, type SQL } from 'drizzle-orm';
import { writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { dbMode, make_dir, take_input } from '~/tools/kry.server';
import { dbClient_ext as db, queryClient } from './client';

const shouldApply = process.argv.includes('--apply');

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Conn = typeof db | Tx;

/** Tables the migration writes, in the order they are locked and backed up. */
const TABLES = [
  'text_gestures',
  'text_gesture_revisions',
  'agent_chats',
  'agent_batches',
  'agent_batch_items'
] as const;

/** Columns that move from `text_gestures` to `text_gesture_variants`. */
const MOVED_COLUMNS = [
  'gestures',
  'font_family',
  'font_size',
  'text_center_offset',
  'revision'
] as const;

/** Does this `gestures` value hold a stroke with at least one point? (as `savedStrokeCount`) */
const isDrawn = (gestures: SQL) => sql`exists (
  select 1 from jsonb_array_elements(${gestures}) as s
  where jsonb_array_length(coalesce(s -> 'points', '[]'::jsonb)) > 0
)`;

/** One row of named counts. */
async function counts<K extends string>(conn: Conn, queries: Record<K, SQL>) {
  const entries = Object.entries<SQL>(queries);
  const columns = entries.map(([name, query]) => sql`(${query})::int as ${sql.identifier(name)}`);
  const [row] = await conn.execute(sql`select ${sql.join(columns, sql`, `)}`);
  return z.record(z.string(), z.number()).parse(row);
}

async function columnExists(conn: Conn, table: string, column: string) {
  const { n } = await counts(conn, {
    n: sql`select count(*) from information_schema.columns
      where table_schema = current_schema() and table_name = ${table} and column_name = ${column}`
  });
  return n > 0;
}

const printCounts = (rows: Record<string, number>) => {
  for (const [name, n] of Object.entries(rows)) console.log(`  ${name.padEnd(44)} ${n}`);
};

/** What the old tables hold and how it will be split; read only. */
const plan = (conn: Conn) =>
  counts(conn, {
    gestures: sql`select count(*) from text_gestures`,
    'gestures → current variant (drawn)': sql`select count(*) from text_gestures where ${isDrawn(sql`gestures`)}`,
    'gestures → draft (no drawn strokes)': sql`select count(*) from text_gestures where not ${isDrawn(sql`gestures`)}`,
    revisions: sql`select count(*) from text_gesture_revisions`,
    'revisions saved in another font than now': sql`
      select count(*) from text_gesture_revisions r
      join text_gestures g on g.id = r.text_gesture_id where r.font_family <> g.font_family`,
    batches: sql`select count(*) from agent_batches`,
    'batch items': sql`select count(*) from agent_batch_items`,
    'batch items proposed in another font than now': sql`
      select count(*) from agent_batch_items i
      join text_gestures g on g.id = i.text_gesture_id
      where i.proposal ->> 'font_family' <> g.font_family`,
    // these are based on a version of the gesture's font, not of a variant in theirs
    '  … and still waiting for review': sql`
      select count(*) from agent_batch_items i
      join text_gestures g on g.id = i.text_gesture_id
      where i.status = 'proposed' and i.proposal ->> 'font_family' <> g.font_family`,
    chats: sql`select count(*) from agent_chats`,
    'chats focused on a gesture': sql`select count(*) from agent_chats where focus_gesture_id is not null`
  });

/** Every table as it is now, as Postgres renders it (so timestamps keep their exact value). */
async function backup(tx: Tx) {
  const dump: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const rows = await tx.execute(
      sql`select to_jsonb(t) as row from ${sql.identifier(table)} as t order by t.id`
    );
    dump[table] = rows.map((r) => r.row);
  }
  const outDir = fileURLToPath(new URL('./out/gesture_variants_migration/', import.meta.url));
  await make_dir(outDir);
  const file = `${outDir}backup_${dbMode.toLowerCase()}_${Date.now()}.json`;
  await writeFile(file, JSON.stringify(dump));
  const sizes = Object.entries(dump).map(([table, rows]) => `${table} ${rows.length}`);
  console.log(`Backup (${sizes.join(', ')}): ${file}`);
}

/** The new table, one variant per gesture. */
async function createVariants(tx: Tx) {
  await tx.execute(sql`
    create table if not exists text_gesture_variants (
      id serial primary key,
      text_gesture_id integer not null
        constraint text_gesture_variants_text_gesture_id_text_gestures_id_fk
        references text_gestures (id) on delete cascade,
      font_family text not null,
      font_size smallint not null default 15,
      text_center_offset jsonb not null default '[0,0]'::jsonb,
      gestures jsonb not null default '[]'::jsonb,
      revision integer not null default 1,
      is_current boolean not null default false,
      created_at timestamp not null default now(),
      updated_at timestamp not null,
      constraint text_gesture_variants_gesture_font_unique unique (text_gesture_id, font_family)
    )`);
  await tx.execute(sql`
    create index if not exists text_gesture_variants_gesture_id_idx
    on text_gesture_variants (text_gesture_id)`);
  await tx.execute(sql`
    create unique index if not exists text_gesture_variants_one_current_idx
    on text_gesture_variants (text_gesture_id) where is_current = true`);

  // a schema pushed too early leaves the table empty; rows would mean a half-done migration
  const { existing } = await counts(tx, {
    existing: sql`select count(*) from text_gesture_variants`
  });
  if (existing > 0) {
    throw new Error(`text_gesture_variants already holds ${existing} rows; nothing was changed`);
  }
  await tx.execute(sql`
    insert into text_gesture_variants (
      text_gesture_id, font_family, font_size, text_center_offset, gestures, revision,
      is_current, created_at, updated_at
    )
    select id, font_family, font_size, text_center_offset, gestures, revision,
      ${isDrawn(sql`gestures`)}, created_at, updated_at
    from text_gestures order by id`);
}

/**
 * Every version goes to its gesture's one variant, whatever font it was saved in: until now a
 * gesture's font was switched in place, under one numbering.
 */
async function linkRevisions(tx: Tx) {
  await tx.execute(
    sql`alter table text_gesture_revisions add column text_gesture_variant_id integer`
  );
  await tx.execute(sql`
    update text_gesture_revisions r set text_gesture_variant_id = v.id
    from text_gesture_variants v where v.text_gesture_id = r.text_gesture_id`);
  await tx.execute(sql`
    alter table text_gesture_revisions
      alter column text_gesture_variant_id set not null,
      add constraint text_gesture_revisions_variant_id_fk
        foreign key (text_gesture_variant_id) references text_gesture_variants (id) on delete cascade,
      drop constraint text_gesture_revisions_gesture_revision_unique,
      add constraint text_gesture_revisions_variant_revision_unique
        unique (text_gesture_variant_id, revision_no)`);
  await tx.execute(sql`
    create index text_gesture_revisions_gesture_id_idx on text_gesture_revisions (text_gesture_id)`);
}

/** Batch items take the font they proposed; a batch takes its items' font when they share one. */
async function linkBatches(tx: Tx) {
  await tx.execute(sql`alter table agent_batches add column font_family text`);
  await tx.execute(sql`alter table agent_batch_items add column font_family text`);
  await tx.execute(sql`
    update agent_batch_items i
    set font_family = coalesce(i.proposal ->> 'font_family', v.font_family)
    from text_gesture_variants v where v.text_gesture_id = i.text_gesture_id`);
  await tx.execute(sql`alter table agent_batch_items alter column font_family set not null`);
  await tx.execute(sql`
    create index agent_batch_items_gesture_font_idx
    on agent_batch_items (text_gesture_id, font_family)`);
  await tx.execute(sql`
    update agent_batches b set font_family = f.font_family
    from (
      select batch_id, min(font_family) as font_family from agent_batch_items
      group by batch_id having count(distinct font_family) = 1
    ) f
    where f.batch_id = b.id`);
}

/** Focused chats take the font of the batch run they belong to, else the gesture's. */
async function linkChats(tx: Tx) {
  await tx.execute(sql`alter table agent_chats add column focus_font_family text`);
  await tx.execute(sql`
    update agent_chats c
    set focus_font_family = coalesce(
      (
        select i.font_family from agent_batch_items i
        where i.chat_id = c.id and i.text_gesture_id = c.focus_gesture_id
        order by i.id desc limit 1
      ),
      (select v.font_family from text_gesture_variants v where v.text_gesture_id = c.focus_gesture_id)
    )
    where c.focus_gesture_id is not null`);
  await tx.execute(sql`
    alter table agent_chats add constraint agent_chats_focus_font_requires_gesture
    check (focus_font_family is null or focus_gesture_id is not null)`);
}

/** Drops the moved columns, once every value in them is confirmed to be in the new table. */
async function dropMovedColumns(tx: Tx) {
  const same = MOVED_COLUMNS.map((c) => sql`g.${sql.identifier(c)} = v.${sql.identifier(c)}`);
  const { lost } = await counts(tx, {
    lost: sql`select count(*) from text_gestures g
      left join text_gesture_variants v on v.text_gesture_id = g.id
      where (${sql.join(same, sql` and `)}) is not true`
  });
  if (lost > 0) throw new Error(`${lost} gestures were not copied exactly; nothing was changed`);
  const drops = MOVED_COLUMNS.map((column) => sql`drop column ${sql.identifier(column)}`);
  await tx.execute(sql`alter table text_gestures ${sql.join(drops, sql`, `)}`);
}

async function apply() {
  await db.transaction(async (tx) => {
    // no save may land between the backup and the copy
    const tables = TABLES.map((table) => sql.identifier(table));
    await tx.execute(sql`lock table ${sql.join(tables, sql`, `)} in access exclusive mode`);
    await backup(tx);
    await createVariants(tx);
    await linkRevisions(tx);
    await linkBatches(tx);
    await linkChats(tx);
    await dropMovedColumns(tx);
  });
}

/** Row counts after the migration, and the problems that must all be zero. */
async function verify() {
  const totals = await counts(db, {
    gestures: sql`select count(*) from text_gestures`,
    variants: sql`select count(*) from text_gesture_variants`,
    'current variants': sql`select count(*) from text_gesture_variants where is_current`,
    'draft gestures': sql`
      select count(*) from text_gestures g where not exists (
        select 1 from text_gesture_variants v where v.text_gesture_id = g.id and v.is_current)`,
    revisions: sql`select count(*) from text_gesture_revisions`,
    batches: sql`select count(*) from agent_batches`,
    'batches with one font': sql`select count(*) from agent_batches where font_family is not null`,
    'batch items': sql`select count(*) from agent_batch_items`,
    chats: sql`select count(*) from agent_chats`,
    'chats with a focus font': sql`select count(*) from agent_chats where focus_font_family is not null`
  });
  const problems = await counts(db, {
    'gestures without a variant': sql`
      select count(*) from text_gestures g where not exists (
        select 1 from text_gesture_variants v where v.text_gesture_id = g.id)`,
    'revisions without a variant': sql`
      select count(*) from text_gesture_revisions where text_gesture_variant_id is null`,
    "revisions on another gesture's variant": sql`
      select count(*) from text_gesture_revisions r
      join text_gesture_variants v on v.id = r.text_gesture_variant_id
      where v.text_gesture_id <> r.text_gesture_id`,
    'batch items without a font': sql`
      select count(*) from agent_batch_items where font_family is null`,
    'focused chats without a font': sql`
      select count(*) from agent_chats
      where focus_gesture_id is not null and focus_font_family is null`,
    'gestures with several current variants': sql`
      select count(*) from (
        select 1 from text_gesture_variants where is_current
        group by text_gesture_id having count(*) > 1) d`
  });
  return { totals, problems };
}

/** Prints the state after the migration; `before` also checks that no row went missing. */
async function report(before?: Record<string, number>) {
  const { totals, problems } = await verify();
  console.log(chalk.bold('After:'));
  printCounts(totals);
  if (before) {
    problems['variants missing or extra'] = Math.abs(before.gestures - totals.variants);
    problems['drawn gestures not current, or drafts that are'] = Math.abs(
      before['gestures → current variant (drawn)'] - totals['current variants']
    );
    for (const table of ['gestures', 'revisions', 'batches', 'batch items', 'chats'])
      problems[`${table} missing or extra`] = Math.abs(before[table] - totals[table]);
  }
  const ok = Object.values(problems).every((n) => n === 0);
  console.log((ok ? chalk.green : chalk.red).bold('Problems (all must be 0):'));
  printCounts(problems);
  if (!ok) process.exitCode = 1;
}

async function main() {
  // only the first argument selects the database: never write to local by a misplaced flag
  if (dbMode === 'LOCAL' && process.argv.some((a) => a === '--prod' || a === '--preview')) {
    throw new Error('Pass --prod / --preview as the first argument');
  }
  console.log(chalk.bold(`Gesture variants — ${dbMode}${shouldApply ? '' : ' (dry run)'}`));
  if (!(await columnExists(db, 'text_gestures', 'font_family'))) {
    console.log(chalk.green('Already migrated.'));
    return await report();
  }
  const before = await plan(db);
  console.log(chalk.bold('Before:'));
  printCounts(before);
  if (!shouldApply) {
    console.log(chalk.yellow('Dry run: pass --apply to write.'));
    return;
  }
  if (dbMode !== 'LOCAL') {
    const answer = await take_input(`Migrate ${before.gestures} gestures on ${dbMode}? (yes/no) `);
    if (answer.trim() !== 'yes') return console.log('Aborted.');
  }
  await apply();
  await report(before);
}

await main().finally(() => queryClient.end());
