/*
 * Accuracy eval of the stroke scorer (`gesture_scoring.ts`) on a DB dump: every glyph's strokes
 * drawn correctly and wrongly (`gesture_scoring_eval.ts`), plus every stored learner attempt
 * re-scored. Run it before and after changing the scorer to see what moved.
 *
 * Reads the JSON dump written by `import_data.ts`. Run from this folder:
 *   bun eval_gesture_scoring.ts [--prod|--preview] [--save NAME] [--against NAME] [--examples]
 *   bun eval_gesture_scoring.ts --prod --fixture     # refresh the vitest fixture glyphs
 *
 * --save NAME     write the run to out/scoring_eval_NAME.json
 * --against NAME  compare with a saved run: per-case changes, and learner attempts whose verdict
 *                 flipped (by vector id, with glyph and stroke) — look at those before shipping
 *
 * Learner attempts are re-scored with the default tolerance: the `min_tolerance` a phone sent with
 * the attempt is not stored, so small-screen attempts can score slightly differently than live.
 */
import chalk from 'chalk';
import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { make_dir } from '~/tools/kry.server';
import { GESTURE_PASS_THRESHOLD, scoreGlyphStroke } from '~/tools/stroke_data/gesture_scoring';
import { evaluateScorer, type EvalGlyph } from '~/tools/stroke_data/gesture_scoring_eval';
import type { GesturePoints } from '~/tools/stroke_data/types';

const args = process.argv.slice(2);
const mode = args.includes('--prod') ? 'PROD' : args.includes('--preview') ? 'PREVIEW' : 'LOCAL';
const flagValue = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const saveName = flagValue('--save');
const againstName = flagValue('--against');
const showExamples = args.includes('--examples');

const DATA_FILE = {
  PROD: 'db_data_prod.json',
  PREVIEW: 'db_data_preview.json',
  LOCAL: 'db_data.json'
}[mode];
const OUT_DIR = fileURLToPath(new URL('./out/', import.meta.url));
const FIXTURE_FILE = fileURLToPath(
  new URL('../../tools/stroke_data/fixtures/gesture_scoring_glyphs.json', import.meta.url)
);

/**
 * Glyphs kept as the vitest fixture: look-alike neighbour strokes (ఊ औ ऐ), retraces over earlier
 * ink (ನ ಘ ಚ ಛ फ రి త్ర ಕ್ಷ ಯ), loops and curls (ऋ ॠ ఉ ಝ ఋ), headlines, and each script.
 */
const FIXTURE_GLYPH_IDS = [
  2, 3, 4, 5, 16, 17, 18, 19, 22, 24, 26, 27, 28, 29, 31, 41, 53, 55, 57, 59, 66, 75, 81, 99, 101,
  103, 112, 113, 132, 133, 134, 135, 136, 138, 147, 155, 162, 163, 168
];

const DumpSchema = z.object({
  text_gestures: z.array(
    z.object({
      id: z.number(),
      text: z.string(),
      script_id: z.number(),
      gestures: z.array(z.object({ points: z.array(z.tuple([z.number(), z.number()])) })).nullable()
    })
  ),
  user_gesture_recordings: z.array(
    z.object({ id: z.number(), text: z.string(), script_id: z.number() })
  ),
  user_gesture_recording_vectors: z.array(
    z.object({
      id: z.number(),
      user_gesture_recording_id: z.number(),
      index: z.number(),
      recorded_vector: z.array(z.number()),
      drawn_vector: z.array(z.number())
    })
  )
});
type Dump = z.infer<typeof DumpSchema>;

const SavedRunSchema = z.object({
  cases: z.record(z.string(), z.object({ kind: z.string(), n: z.number(), wrong: z.number() })),
  frr: z.number(),
  far: z.number(),
  attempts: z.record(z.string(), z.number())
});
type SavedRun = z.infer<typeof SavedRunSchema>;

const unflatten = (flat: number[]): GesturePoints[] => {
  const points: GesturePoints[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) points.push([flat[i], flat[i + 1]]);
  return points;
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** Score every stored attempt against the glyph as it was when it was practised */
const rescoreAttempts = (dump: Dump) => {
  const recordings = new Map(dump.user_gesture_recordings.map((r) => [r.id, r]));
  const currentGlyphs = new Map(
    dump.text_gestures.map((g) => [
      `${g.text}|${g.script_id}`,
      (g.gestures ?? []).map((s) => s.points)
    ])
  );
  const byRecording = new Map<number, Dump['user_gesture_recording_vectors']>();
  for (const v of dump.user_gesture_recording_vectors) {
    const group = byRecording.get(v.user_gesture_recording_id);
    if (group) group.push(v);
    else byRecording.set(v.user_gesture_recording_id, [v]);
  }
  const out = new Map<number, { score: number; glyph: string; stroke: number }>();
  for (const [recordingId, vectors] of byRecording) {
    const recording = recordings.get(recordingId);
    if (!recording) continue;
    const strokes = [...(currentGlyphs.get(`${recording.text}|${recording.script_id}`) ?? [])];
    for (const v of vectors) strokes[v.index] = unflatten(v.recorded_vector);
    const glyphStrokes = Array.from(strokes, (s) => s ?? []);
    for (const v of vectors) {
      const { score } = scoreGlyphStroke(unflatten(v.drawn_vector), glyphStrokes, v.index);
      out.set(v.id, { score, glyph: recording.text, stroke: v.index });
    }
  }
  return out;
};

const main = async () => {
  const dump = DumpSchema.parse(JSON.parse(await readFile(`${OUT_DIR}${DATA_FILE}`, 'utf8')));
  const glyphs: EvalGlyph[] = dump.text_gestures
    .filter((g) => g.gestures?.length)
    .map((g) => ({
      id: g.id,
      text: g.text,
      strokes: (g.gestures ?? []).map((s) => s.points)
    }));

  if (args.includes('--fixture')) {
    const round = (x: number) => Math.round(x * 10) / 10;
    const picked = glyphs
      .filter((g) => FIXTURE_GLYPH_IDS.includes(Number(g.id)))
      .map((g) => ({
        ...g,
        strokes: g.strokes.map((s) => s.map(([x, y]) => [round(x), round(y)]))
      }));
    await writeFile(FIXTURE_FILE, `${JSON.stringify(picked)}\n`);
    console.log(`Wrote ${picked.length} glyphs to ${FIXTURE_FILE}`);
    return;
  }

  const heading = (s: string) => console.log(`\n${chalk.bold.cyan(s)}`);
  const t0 = performance.now();
  const result = evaluateScorer(glyphs);
  heading(
    `Synthetic drawings: ${result.glyphs} glyphs, ${result.strokes} strokes ` +
      `(${((performance.now() - t0) / 1000).toFixed(1)}s, ${mode} dump)`
  );
  console.table(
    [...result.cases]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, s]) => ({
        case: name,
        drawn: s.n,
        skipped: s.skipped,
        [s.kind === 'pos' ? 'rejected' : 'accepted']:
          `${s.wrong} (${pct(s.wrong / Math.max(1, s.n))})`
      }))
  );
  console.log(
    `False rejects (pos): ${chalk.bold(pct(result.frr))}   ` +
      `False accepts (neg): ${chalk.bold(pct(result.far))}   (edge:* not counted)`
  );
  if (showExamples) {
    for (const [name, s] of result.cases) {
      if (!s.examples.length) continue;
      console.log(
        chalk.dim(name),
        s.examples.map((e) => `${e.glyph}#${e.id}/s${e.stroke}=${e.score}`).join('  ')
      );
    }
  }

  const attempts = rescoreAttempts(dump);
  const scores = [...attempts.values()].map((a) => a.score);
  heading(`Learner attempts: ${scores.length}`);
  console.log(
    `pass rate ${pct(scores.filter((s) => s >= GESTURE_PASS_THRESHOLD).length / Math.max(1, scores.length))}, ` +
      `within ±0.05 of the threshold ${pct(scores.filter((s) => Math.abs(s - GESTURE_PASS_THRESHOLD) < 0.05).length / Math.max(1, scores.length))}`
  );

  const run: SavedRun = {
    cases: Object.fromEntries(
      [...result.cases].map(([k, s]) => [k, { kind: s.kind, n: s.n, wrong: s.wrong }])
    ),
    frr: result.frr,
    far: result.far,
    attempts: Object.fromEntries([...attempts].map(([id, a]) => [id, +a.score.toFixed(4)]))
  };

  if (againstName) {
    const base = SavedRunSchema.parse(
      JSON.parse(await readFile(`${OUT_DIR}scoring_eval_${againstName}.json`, 'utf8'))
    );
    heading(`Against "${againstName}"`);
    console.log(`FRR ${pct(base.frr)} → ${pct(run.frr)}   FAR ${pct(base.far)} → ${pct(run.far)}`);
    for (const [name, now] of Object.entries(run.cases)) {
      const before = base.cases[name];
      if (before && before.wrong === now.wrong && before.n === now.n) continue;
      const worse = before ? now.wrong > before.wrong : now.wrong > 0;
      const line = `${name}: ${before ? `${before.wrong}/${before.n}` : '—'} → ${now.wrong}/${now.n}`;
      console.log(worse ? chalk.red(line) : chalk.green(line));
    }
    const toFail: string[] = [];
    const toPass: string[] = [];
    for (const [id, a] of attempts) {
      const before = base.attempts[id];
      if (before === undefined) continue;
      const was = before >= GESTURE_PASS_THRESHOLD;
      if (was === a.score >= GESTURE_PASS_THRESHOLD) continue;
      const label = `vector ${id} ${a.glyph} s${a.stroke}: ${before.toFixed(3)} → ${a.score.toFixed(3)}`;
      (was ? toFail : toPass).push(label);
    }
    console.log(
      `Learner attempts: ${chalk.red(`${toFail.length} pass → fail`)}, ` +
        `${chalk.green(`${toPass.length} fail → pass`)}`
    );
    for (const l of toFail) console.log(chalk.red(`  ${l}`));
    for (const l of toPass) console.log(chalk.green(`  ${l}`));
  }

  if (saveName) {
    await make_dir(OUT_DIR);
    const file = `${OUT_DIR}scoring_eval_${saveName}.json`;
    await writeFile(file, JSON.stringify(run));
    console.log(`\nSaved to ${file}`);
  }
};

main().catch((e) => {
  console.error(chalk.red(e instanceof Error ? e.message : e));
  process.exit(1);
});
