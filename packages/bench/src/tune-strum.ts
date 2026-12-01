/** Dev-only: strum-onset detector sweep vs GuitarSet strum clusters. Usage: node dist/src/tune-strum.js [--heldout] */
import { clusterTimes, matchTimes, addCounts, zeroCounts, prf, median } from './metrics.js';
import { loadGuitarSet } from './data.js';
import { loadAudioNative, refStrums, runListener } from './verify-data.js';
import { StrumListener } from 'ear-engine';

const ds = loadGuitarSet()!;
const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const ex = ds.excerpts.filter((e) => e.kind === 'comp' && e.split === split);
const audio = ex.map((e) => ({ e, ...loadAudioNative(e) }));
function onsetsOnly(x: Float32Array, sr: number, o: object): number[] {
  // checkpoint at 0.0 -> cheap evidence (weak, no NNLS)
  const evs = runListener(x, sr, { checkpoints: [0.001], minWindowSec: 9, ...o });
  return evs.map((v) => v.onsetTime);
}
const grid: Array<Record<string, number>> = [];
for (const minRise of [1, 1.15, 1.3, 1.5, 1.8]) grid.push({ minRise });
const rows = [];
for (const g of grid) {
  let c = zeroCounts(); const err: number[] = [];
  for (const a of audio) {
    const ref = refStrums(a.e).map((s) => s.t);
    const est = onsetsOnly(a.x, a.sr, g);
    c = addCounts(c, matchTimes(ref, est, 0.05));
    for (const r of ref) { let b = 9; for (const t of est) if (Math.abs(t - r) < Math.abs(b)) b = t - r; if (Math.abs(b) < 0.08) err.push(b); }
  }
  const m = prf(c);
  rows.push({ ...g, P: +m.precision.toFixed(3), R: +m.recall.toFixed(3), F1: +m.f1.toFixed(3), medErrMs: Math.round(1000 * (median(err) ?? 0)) });
}
rows.sort((a, b) => b.F1 - a.F1);
console.log(split, 'excerpts', ex.length, 'ref strums', audio.reduce((n, a) => n + refStrums(a.e).length, 0));
console.table(rows.slice(0, 12));
void clusterTimes; void StrumListener;
