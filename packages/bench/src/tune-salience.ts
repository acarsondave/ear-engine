/** Dev-only sweep of NNLS salience parameters (and listener checkpoints): refit voicing models per setting, report dev scores. */
import type { StrumListenerOptions, SalienceParams, VerifyModels } from 'ear-engine';
import { SPECS, synthItems } from './verify-corpus.js';
import { fitLogistic, rowsFor, scoreEngine } from './verify-eval.js';

const base = { alpha: 0.6, beta: 0.6, power: 0.6, lambda: 0.02, partials: 10 };
const variants: Array<[string, Partial<SalienceParams>, Partial<StrumListenerOptions>]> = [
  ['tol0', { tolRel: 0 }, {}], ['tol.002', { tolRel: 0.002 }, {}], ['tol.004', { tolRel: 0.004 }, {}], ['tol.008', { tolRel: 0.008 }, {}],
];
void base;
const only = process.argv[2];
const out = [];
for (const [name, sal, lis] of variants) {
  if (only && !name.startsWith(only)) continue;
  const items = synthItems({ ...SPECS.dev, guitars: 8 }, { salience: sal, ...lis });
  const rows = rowsFor(items, 'voicing', 6, 6);
  const mk = (k: 'yAccept' | 'yIdentity'): number[] => fitLogistic(rows.map((r) => ({ x: r.x, y: r[k], w: r.w })));
  const models = { voicing: { accept: mk('yAccept'), identity: mk('yIdentity') } } as VerifyModels;
  const s = scoreEngine(items, 'voicing', models, { acceptAt: [0.6, 0.5, 0.4] });
  out.push({ name, acc: s.accept, far: s.faFar, sup: s.faSup, sub: s.faSub, lat: s.latMedMs, strP: s.strP, strR: s.strR });
  console.log(JSON.stringify(out[out.length - 1]));
}
