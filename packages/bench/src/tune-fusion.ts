/** Feature-set ablation under LOPO: does the Daily Fret style chroma / template cosine help when fused into the logistic models? */
import { FEATURE_NAMES } from 'ear-engine';
import { loadAll, lopo, summarize, FIT, type FitConfig } from './lopo.js';
import { rowsFor } from './verify-eval.js';

const idx = (names: string[]): number[] => names.map((n) => FEATURE_NAMES.indexOf(n as (typeof FEATURE_NAMES)[number]));
const BASE = FEATURE_NAMES.slice(0, 20) as readonly string[];
const sets: Record<string, string[]> = {
  engine: [...BASE],
  '+cosAct': [...BASE, 'cosAct', 'cosActMargin'],
  '+cosDf': [...BASE, 'cosDf', 'cosDfMargin'],
  'all (fusion)': [...BASE, 'cosAct', 'cosActMargin', 'cosDf', 'cosDfMargin'],
  'DF chroma only': ['bias', 'cosDf', 'cosDfMargin'],
  'cosines only': ['bias', 'cosAct', 'cosActMargin', 'cosDf', 'cosDfMargin'],
};
const items = loadAll();
const only = process.argv[2] ? JSON.parse(process.argv[2]) as Partial<FitConfig> : {};
const rows: Array<Record<string, unknown>> = [];
for (const [name, feats] of Object.entries(sets)) {
  const keep = new Set([0, ...idx(feats)]);
  const rowFn: typeof rowsFor = (it, mode, pos, near) => rowsFor(it, mode, pos, near).map((r) => ({ ...r, x: r.x.map((v, i) => (keep.has(i) ? v : 0)) }));
  const res = await lopo({ items, rowFn, withDf: false, fit: { ...FIT, ...only } });
  const p = summarize(res.engine.pure), a = summarize(res.engine.all);
  rows.push({ features: name, accPure: p.acceptMean, minPure: p.acceptMin, pooledPure: p.pooledAccept, faPure: p.faAllMean, faPureMax: p.faAllMax, accAll: a.acceptMean, faAll: a.faAllMean, unclear: p.unclear });
}
console.table(rows);
