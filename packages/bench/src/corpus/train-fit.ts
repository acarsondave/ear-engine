/** Fit the voicing-mode logistic pair on old synthetic dev items + corpus training strums. Writes JSON to `--out`; docs/corpus-m4.md has the command and where the weights go. */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERIFY_MODELS, type VerifyModels } from 'ear-engine';
import { SPECS, cachedItems, synthItems } from '../verify-corpus.js';
import { fitLogistic, rowsFor } from '../verify-eval.js';
import { collect, rowsOf, type TrainStrum } from './train.js';

const arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : d; };
export async function fitVoicing(train: TrainStrum[]): Promise<VerifyModels> {
  const l2 = Number(arg('l2', '1')), pos = Number(arg('pos', '6')), near = Number(arg('near', '6')), oldW = Number(arg('oldw', '1'));
  const synth = cachedItems('synth', 'dev', {}, '', () => synthItems(SPECS.dev, {}));
  const old = oldW > 0 ? rowsFor(synth, 'voicing', pos, near).map((r) => ({ x: r.x, yI: r.yIdentity, yA: r.yAccept, w: r.w * oldW })) : [];
  const nw = rowsOf(train, pos, near).map((r) => ({ x: r.x, yI: r.yIdentity, yA: r.yAccept, w: r.w }));
  console.log('rows old', old.length, 'corpus', nw.length);
  const rows = [...old, ...nw];
  const accept = fitLogistic(rows.map((r) => ({ x: r.x, y: r.yA, w: r.w })), l2);
  const identity = fitLogistic(rows.map((r) => ({ x: r.x, y: r.yI, w: r.w })), l2);
  const models: VerifyModels = { voicing: { accept, identity }, pc: VERIFY_MODELS.pc };
  const out = arg('out', join(tmpdir(), 'models.json'));
  writeFileSync(out, JSON.stringify(models));
  console.log('wrote', out);
  return models;
}
void readFileSync;

if (process.argv[1]?.endsWith('train-fit.js')) {
  const bases = arg('bases', '101,102').split(',').map(Number), reps = Number(arg('reps', '2'));
  const all: TrainStrum[] = [];
  for (const b of bases) all.push(...await collect(b, reps));
  console.log('train strums', all.length);
  if (process.argv[2] === 'fit') await fitVoicing(all);
}
