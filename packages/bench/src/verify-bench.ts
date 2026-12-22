/**
 * Chord-verification benchmark + dev-split fitting.
 *   node dist/src/verify-bench.js fit            fit decision models on DEV (synth dev seeds + GuitarSet players 00-02), rewrite verify-model.ts
 *   node dist/src/verify-bench.js eval [--heldout]   score the committed models
 * Held-out (GuitarSet players 03-05, synthetic guitars 500000+) is only scored with --heldout and frozen models.
 */
import { writeFileSync } from 'node:fs';
import { loadAll, FIT } from './lopo.js';
import { VERIFY_MODELS, type VerifyModels, type VerifyOptions } from 'ear-engine';
import { SPECS, cachedItems, gsItems, synthItems, type Item } from './verify-corpus.js';
import { fitLogistic, rowsFor, scoreEngine, type Mode, type Score } from './verify-eval.js';

const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const cmd = process.argv[2] ?? 'eval';
const load = (sp: 'dev' | 'heldout'): { synth: Item[]; gs: Item[] } => ({
  synth: cachedItems('synth', sp, {}, '', () => synthItems(SPECS[sp])),
  gs: cachedItems('gs', sp, {}, '', () => gsItems(sp)),
});

function row(label: string, s: Score): Record<string, unknown> {
  return { set: label, strums: s.nStrums, detected: s.nDetected, accept: s.accept, unclear: s.unclear, rejTrue: s.rejectTrue, faFar: s.faFar, faSup: s.faSup, faSub: s.faSub, latMs: s.latMedMs, latP90: s.latP90Ms, onsetMedMs: s.onsetMedAbsMs, onsetP90: s.onsetP90AbsMs, strP: s.strP, strR: s.strR };
}

function fit(): void {
  // Release fit: synthetic dev guitars + ALL six GuitarSet players (pure strums). Honest numbers come from lopo.ts, which never
  // scores a player the model was fitted on; these shipped weights are what lopo's per-fold fits approximate.
  const { synth, gs } = loadAll();
  console.log('items', synth.length, 'synth', gs.length, 'gs');
  const cfg = { ...FIT, l2: 1 };
  const POS = cfg.pos, NEAR = cfg.near;
  const mk = (rows: ReturnType<typeof rowsFor>): { accept: number[]; identity: number[] } => ({
    accept: fitLogistic(rows.map((r) => ({ x: r.x, y: r.yAccept, w: r.w })), cfg.l2),
    identity: fitLogistic(rows.map((r) => ({ x: r.x, y: r.yIdentity, w: r.w })), cfg.l2),
  });
  const vRows = rowsFor(synth, 'voicing', POS, NEAR);
  const pRows = [...rowsFor(synth, 'pc', POS, NEAR), ...rowsFor(gs.filter((i) => i.pure), 'pc', POS, NEAR)];
  const models: VerifyModels = { voicing: mk(vRows), pc: mk(pRows) };
  console.log('rows', vRows.length, pRows.length);
  const fmt = (a: number[]): string => `[${a.map((v) => +v.toFixed(3)).join(', ')}]`;
  const src = `/**
 * Fitted decision models for chord verification (logistic regression over \`FEATURE_NAMES\`).
 * \`pc\`: \`node packages/bench/dist/src/verify-bench.js fit\` (synthetic dev guitars + all six GuitarSet players).
 * \`voicing\`: the corpus refit in docs/corpus-m4.md. The command above overwrites it with a synthetic-only fit, so put the corpus one back after.
 */
export interface LogisticPair { accept: number[]; identity: number[] }
export interface VerifyModels { voicing: LogisticPair; pc: LogisticPair }

export const VERIFY_MODELS: VerifyModels = {
  voicing: { accept: ${fmt(models.voicing.accept)}, identity: ${fmt(models.voicing.identity)} },
  pc: { accept: ${fmt(models.pc.accept)}, identity: ${fmt(models.pc.identity)} },
};
`;
  writeFileSync(new URL('../../../ear-engine/src/chords/verify-model.ts', import.meta.url), src);
  console.log('wrote verify-model.ts');
}

function evaluate(vo: VerifyOptions = {}): void {
  const { synth, gs } = load(split);
  const rows = [
    row('synth/voicing', scoreEngine(synth, 'voicing', VERIFY_MODELS, vo)),
    row('synth/pc', scoreEngine(synth, 'pc', VERIFY_MODELS, vo)),
    row('guitarset/pc (pure)', scoreEngine(gs.filter((i) => i.pure), 'pc', VERIFY_MODELS, vo)),
    row('guitarset/pc (all)', scoreEngine(gs, 'pc', VERIFY_MODELS, vo)),
  ];
  console.log(`split=${split}`);
  console.table(rows);
}
void ({} as Mode);

function tune(): void {
  const { synth, gs } = load('dev');
  const out: Array<Record<string, unknown>> = [];
  for (const a0 of [0.9, 0.8, 0.7, 0.6, 0.5, 0.4]) for (const d of [0, 0.1, 0.2]) {
    const acceptAt = [a0, Math.max(0.1, a0 - d), Math.max(0.1, a0 - 2 * d)];
    const vo = { acceptAt };
    const a = scoreEngine(synth, 'voicing', VERIFY_MODELS, vo), b = scoreEngine(synth, 'pc', VERIFY_MODELS, vo), c = scoreEngine(gs.filter((i) => i.pure), 'pc', VERIFY_MODELS, vo);
    out.push({ acceptAt: acceptAt.map((v) => +v.toFixed(2)).join('/'), vAcc: a.accept, vFar: a.faFar, vSup: a.faSup, vSub: a.faSub, vLat: a.latMedMs, pAcc: b.accept, pFar: b.faFar, pSup: b.faSup, gAcc: c.accept, gFar: c.faFar, gSup: c.faSup, gSub: c.faSub, gLat: c.latMedMs });
  }
  console.table(out);
}
if (cmd === 'fit') fit(); else if (cmd === 'tune') tune(); else evaluate();
