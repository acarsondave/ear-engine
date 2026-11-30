// scratch: contour bias/interpolation experiments on matched notes. DEV unless --heldout.
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, modelFramesToTime, DEFAULT_DECODE_PARAMS, refineNotes, refinedContour, type ModelOutput, type RawNote } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { matchNotes, median } from './metrics.js';
const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; out: ModelOutput }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split)) data.push({ e, out: await cachedModelOutput(e, loadAudio22k(e).audio, rt) });
const P = { ...DEFAULT_DECODE_PARAMS, onsetThreshold: 0.6, minNoteLen: 7, energyTol: 3, melodiaTrick: false };
type Agg = (c: Float32Array | number[]) => number;
const mean: Agg = (c) => { let s = 0; for (const v of c) s += v; return s / c.length; };
const med: Agg = (c) => median(Array.from(c))!;
const midMed: Agg = (c) => { const a = Array.from(c); const k = Math.min(3, Math.floor(a.length / 4)); return median(a.slice(k, a.length - k))!; };
const variants: Array<[string, (o: ModelOutput, n: RawNote) => Float32Array, Agg]> = [];
for (const interp of [false, true]) for (const [an, agg] of [['mean', mean], ['median', med], ['midMedian', midMed]] as const)
  variants.push([`${interp ? 'parabolic' : 'bins'} + ${an}`, (o, n) => refinedContour(o, n, { biasCents: 0, interpolate: interp }), agg]);
const errs: number[][] = variants.map(() => []);
for (const { e, out } of data) {
  const t = modelFramesToTime(out.nFrames);
  const raw = refineNotes(decodeNotes(out, P), out, null, {});
  const m = matchNotes(e.notes, raw.map((n) => ({ onset: t[n.startFrame]!, offset: t[n.endFrame]!, midi: n.midi })));
  for (const [ri, ej] of m.pairs) variants.forEach(([, f, agg], k) => errs[k]!.push(raw[ej]!.midi * 100 + agg(f(out, raw[ej]!)) - e.notes[ri]!.midi * 100));
}
const abs = (x: number[]) => x.map(Math.abs);
const bias = errs.map((x) => median(x)!);
variants.forEach(([l], k) => {
  const x = errs[k]!;
  const corrected = x.map((v) => v - bias[k]!);
  console.log(l.padEnd(24), `n ${x.length} median err ${bias[k]!.toFixed(1)}c  median|err| ${median(abs(x))!.toFixed(1)}c  | after removing median bias: median|err| ${median(abs(corrected))!.toFixed(1)}c  p90|err| ${[...abs(corrected)].sort((a, b) => a - b)[Math.floor(0.9 * x.length)]!.toFixed(1)}c`);
});
