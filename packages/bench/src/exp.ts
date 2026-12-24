/** Compact LOPO experiment runner: several configs, one line each (engine only; Daily Fret's numbers are fixed). node dist/src/exp.js */
import { lopo, loadAll, FIT, summarize, type FitConfig, type LopoOpts } from './lopo.js';

const items = loadAll(JSON.parse(process.env.LISTENER ?? '{}'));
export async function line(label: string, o: LopoOpts = {}): Promise<void> {
  const r = await lopo({ ...o, items, withDf: false, open: true });
  const p = summarize(r.engine.pure), a = summarize(r.engine.all), v = summarize(r.openVocab);
  const pl = r.engine.all.map((c) => c.accept.toFixed(2)).join(' ');
  console.log(`${label.padEnd(28)} pure ${p.acceptMean}/${p.acceptMin} fa ${p.faAllMean} lat ${p.latMedMs} | all ${a.acceptMean}/${a.acceptMin} fa ${a.faAllMean} unc ${a.unclear} lat ${a.latMedMs} [${pl}] | open ${v.acceptMean} fa ${v.faAllMean} unc ${v.unclear}`);
}
if (process.argv[1]?.endsWith('exp.js')) {
  const f = (o: Partial<FitConfig>): FitConfig => ({ ...FIT, ...o });
  const tr = (process.env.TRAIN ?? 'pure,ext').split(',') as Array<'pure' | 'ext' | 'all'>;
  for (const t of tr) await line(`${process.env.LABEL ?? ''} train ${t}`, { fit: f({ trainOn: t }) });
}
