/** Operating-point / fit-hyperparameter sweep under LOPO for a feature subset. usage: node dist/src/tune-op.js '<set>' '[[name, {vo}, {fit}], ...]' */
import { FEATURE_NAMES, type VerifyOptions } from 'ear-engine';
import { loadAll, lopo, summarize, FIT, type FitConfig } from './lopo.js';
import { rowsFor } from './verify-eval.js';

export const SETS: Record<string, string[]> = {
  engine: FEATURE_NAMES.slice(0, 20) as unknown as string[],
  fusion: [...FEATURE_NAMES],
  cosines: ['bias', 'cosAct', 'cosActMargin', 'cosDf', 'cosDfMargin'],
};
export function maskedRows(featureSet: string): typeof rowsFor {
  const keep = new Set([0, ...SETS[featureSet]!.map((n) => FEATURE_NAMES.indexOf(n as (typeof FEATURE_NAMES)[number]))]);
  return (it, mode, pos, near) => rowsFor(it, mode, pos, near).map((r) => ({ ...r, x: r.x.map((v, i) => (keep.has(i) ? v : 0)) }));
}
if (process.argv[1]?.endsWith('tune-op.js')) {
  const set = process.argv[2] ?? 'fusion';
  const grid: Array<[string, VerifyOptions, Partial<FitConfig>]> = JSON.parse(process.argv[3] ?? '[["default",{},{}]]');
  const items = loadAll();
  const rows: Array<Record<string, unknown>> = [];
  for (const [name, vo, fit] of grid) {
    const res = await lopo({ items, rowFn: maskedRows(set), withDf: false, vo, fit: { ...FIT, ...fit } });
    const p = summarize(res.engine.pure), a = summarize(res.engine.all);
    rows.push({ name, accPure: p.acceptMean, minPure: p.acceptMin, pooled: p.pooledAccept, faPure: p.faAllMean, faMax: p.faAllMax, lat: p.latMedMs, accAll: a.acceptMean, faAll: a.faAllMean, unclear: p.unclear });
  }
  console.table(rows);
}
