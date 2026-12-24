/** Dev-only sweep of StrumListener options with models refit per setting; pool = Daily Fret's 9 chords. */
import type { StrumListenerOptions, VerifyModels } from 'ear-engine';
import { SPECS, gsItems, synthItems } from './verify-corpus.js';
import { fitLogistic, PC_VOCAB, rowsFor, scoreEngine } from './verify-eval.js';

const DF9 = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
const pool = PC_VOCAB.filter((t) => DF9.includes(t.name));
const variants: Array<[string, Partial<StrumListenerOptions>]> = JSON.parse(process.argv[2] ?? '[["base",{}]]');
for (const [name, lis] of variants) {
  const synth = synthItems({ ...SPECS.dev, guitars: 8 }, lis);
  const gs = gsItems('dev', lis, JSON.stringify(lis)).filter((i) => i.pure);
  const rows = [...rowsFor(synth, 'pc', 6, 6), ...rowsFor(gs, 'pc', 6, 6)];
  const mk = (k: 'yAccept' | 'yIdentity'): number[] => fitLogistic(rows.map((r) => ({ x: r.x, y: r[k], w: r.w })));
  const m = mk('yAccept'), id = mk('yIdentity');
  const models = { pc: { accept: m, identity: id }, voicing: { accept: m, identity: id } } as VerifyModels;
  const res = (items: typeof gs): string => { const s = scoreEngine(items.filter((i) => i.dfName), 'pc', models, { pool }, DF9); return `acc ${s.accept} unc ${s.unclear} faFar ${s.faFar} faSup ${s.faSup} lat ${s.latMedMs}`; };
  console.log(name, '| synth', res(synth), '| gs', res(gs));
}
