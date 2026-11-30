// scratch: onset detector sweeps. DEV only unless --heldout.
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, detectOnsetsFlux, EnergyOnsetDetector, DEFAULT_DECODE_PARAMS, modelFramesToTime, type FluxOptions } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { clusterTimes, addCounts, matchTimes, median, prf, zeroCounts } from './metrics.js';
import { refOnsets } from './gs-eval.js';

const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; audio: Float32Array; bp: number[] }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split)) {
  const { audio } = loadAudio22k(e);
  const out = await cachedModelOutput(e, audio, rt);
  const t = modelFramesToTime(out.nFrames);
  data.push({ e, audio, bp: decodeNotes(out, DEFAULT_DECODE_PARAMS).map((n) => t[n.startFrame]!) });
}
function score(label: string, f: (d: (typeof data)[0]) => number[]) {
  let c = zeroCounts(); const err: number[] = [];
  for (const d of data) {
    const ref = refOnsets(d.e), est = clusterTimes(f(d), 0.03);
    c = addCounts(c, matchTimes(ref, est, 0.05));
    // signed error of nearest est within 50ms
    for (const r of ref) { let best: number | null = null; for (const e of est) if (Math.abs(e - r) <= 0.05 && (best === null || Math.abs(e - r) < Math.abs(best - r))) best = e; if (best !== null) err.push((best - r) * 1000); }
  }
  const m = prf(c);
  console.log(label.padEnd(46), `P ${m.precision.toFixed(3)} R ${m.recall.toFixed(3)} F1 ${m.f1.toFixed(3)}  medErr ${median(err)?.toFixed(1)}ms`);
}
score('basic-pitch note onsets (default decode)', (d) => d.bp);
const flux = (o: FluxOptions) => (d: (typeof data)[0]) => detectOnsetsFlux(d.audio, 22050, o).onsets.map((x) => x.time);
const base: FluxOptions = {};
for (const [l, o] of [
  ['flux 12/oct mf3 delta3', {}], ['12/oct mf1 delta3', { maxFilterBands: 1 }], ['24/oct mf1 delta4', { bandsPerOctave: 24, maxFilterBands: 1, delta: 4 }],
  ['12/oct mf3 delta2', { delta: 2 }], ['12/oct mf3 delta5', { delta: 5 }], ['peak .05 pre .2', { peakHalfSec: 0.05, meanPreSec: 0.2 }],
  ['peak .05 pre .2 delta2', { peakHalfSec: 0.05, meanPreSec: 0.2, delta: 2 }], ['peak .05 pre .2 delta4', { peakHalfSec: 0.05, meanPreSec: 0.2, delta: 4 }],
] as Array<[string, FluxOptions]>) score(l, flux({ ...base, ...o }));
