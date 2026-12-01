/** Dev-only leave-one-player-out check of the pool-mode verifier on GuitarSet (models fit on synth + the other dev players). */
import type { VerifyModels, VerifyOptions } from 'ear-engine';
import { SPECS, cachedItems, gsItems, synthItems } from './verify-corpus.js';
import { fitLogistic, PC_VOCAB, rowsFor, scoreEngine } from './verify-eval.js';

const DF9 = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
const pool = PC_VOCAB.filter((t) => DF9.includes(t.name));
const synth = cachedItems('synth', 'dev', {}, '', () => synthItems(SPECS.dev));
const gs = cachedItems('gs', 'dev', {}, '', () => gsItems('dev')).filter((i) => i.pure);
const cfgs: Array<[string, number, number, number, VerifyOptions]> = JSON.parse(process.argv[2] ?? '[["base",6,6,0.01,{}]]');
for (const [name, pos, near, l2, vo] of cfgs) {
  const out: string[] = [];
  let hit = 0, n = 0, fa = 0, nfa = 0;
  for (const p of [0, 1, 2]) {
    const train = [...rowsFor(synth, 'pc', pos, near), ...rowsFor(gs.filter((i) => i.guitar !== p), 'pc', pos, near)];
    const mk = (k: 'yAccept' | 'yIdentity'): number[] => fitLogistic(train.map((r) => ({ x: r.x, y: r[k], w: r.w })), l2);
    const a = mk('yAccept'), id = mk('yIdentity');
    const models = { pc: { accept: a, identity: id }, voicing: { accept: a, identity: id } } as VerifyModels;
    const s = scoreEngine(gs.filter((i) => i.guitar === p && i.dfName), 'pc', models, { pool, ...vo }, DF9);
    out.push(`p${p} acc ${s.accept} fa ${s.faFar}`);
    hit += s.accept * s.nPos; n += s.nPos; fa += s.faFar * s.nFar; nfa += s.nFar;
  }
  console.log(name, out.join(' | '), '| pooled acc', (hit / n).toFixed(3), 'fa', (fa / nfa).toFixed(4));
}
