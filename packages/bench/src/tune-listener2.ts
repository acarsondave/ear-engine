/** Listener-parameter sweep scored by LOPO (engine only; Daily Fret's numbers are fixed). usage: node dist/src/tune-listener2.js '[["name",{opts}],...]' */
import type { StrumListenerOptions } from 'ear-engine';
import { loadAll, lopo, noOwnOnset, summarize } from './lopo.js';

const cfgs: Array<[string, Partial<StrumListenerOptions>]> = JSON.parse(process.argv[2] ?? '[["base",{}]]');
const rows: Array<Record<string, unknown>> = [];
for (const [name, opts] of cfgs) {
  const t0 = Date.now();
  const items = loadAll(opts);
  const res = await lopo({ items, withDf: false });
  const real = items.gs.filter((i) => i.t >= 0.1);
  const pure = real.filter((i) => i.pure && i.dfName);
  const sp = summarize(res.engine.pure), sa = summarize(res.engine.all);
  rows.push({ name, noOnsetPure: +(pure.filter(noOwnOnset).length / pure.length).toFixed(3), noEvidencePure: +(pure.filter((i) => !i.via).length / pure.length).toFixed(3), noEvidenceAll: +(real.filter((i) => !i.via).length / real.length).toFixed(3), viaSustainPure: pure.filter((i) => i.via === 'sustain').length, viaCarryPure: pure.filter((i) => i.via === 'carry').length, noOnsetAll: +(real.filter(noOwnOnset).length / real.length).toFixed(3), accPure: sp.acceptMean, minPure: sp.acceptMin, faPure: sp.faAllMean, accAll: sa.acceptMean, faAll: sa.faAllMean, unclearPure: sp.unclear, lat: sp.latMedMs, sec: Math.round((Date.now() - t0) / 1000) });
}
console.table(rows);
