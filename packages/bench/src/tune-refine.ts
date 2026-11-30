// scratch: post-processing experiments. DEV only unless --heldout.
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, detectOnsetsFlux, modelFramesToTime, DEFAULT_DECODE_PARAMS, type DecodeParams, type FluxOptions, type ModelOutput } from 'ear-engine';
import { refineNotes, type RefineOptions } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { addGroup, emptyGroup, scoreExcerpt, summarise } from './gs-eval.js';

const FLUX: FluxOptions = JSON.parse(process.env.FLUX ?? '{"bandsPerOctave":24,"maxFilterBands":1,"delta":4,"timeShiftSec":-0.01}');
const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; out: ModelOutput; flux: number[] }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split)) {
  const { audio } = loadAudio22k(e);
  data.push({ e, out: await cachedModelOutput(e, audio, rt), flux: detectOnsetsFlux(audio, 22050, FLUX).onsets.map((o) => o.time) });
}
function run(label: string, p: Partial<DecodeParams>, r: RefineOptions) {
  let g = emptyGroup();
  for (const { e, out, flux } of data) {
    const t = modelFramesToTime(out.nFrames);
    const raw = refineNotes(decodeNotes(out, { ...DEFAULT_DECODE_PARAMS, ...p }), out, flux, r);
    g = addGroup(g, scoreExcerpt(e, { notes: raw.map((n) => ({ onset: t[n.startFrame]!, offset: t[Math.min(n.endFrame, out.nFrames - 1)]!, midi: n.midi })) }));
  }
  const s = summarise(g);
  console.log(label.padEnd(60), `P ${s.noteP} R ${s.noteR} F1 ${s.noteF1} offF1 ${s.noteOffF1} onsF1 ${s.onsetF1} est ${s.estNotes}`);
  return s;
}
run('default', {}, {});
run('melodia off', { melodiaTrick: false }, {});
for (const weak of [0.2, 0.3, 0.4]) for (const keep of [false, true]) for (const tol of [0.03, 0.05, 0.08])
  run(`gate weak ${weak} keepNoOnset ${keep} tol ${tol} (melodia ${keep ? 'on' : 'off'})`, { onsetThreshold: weak, melodiaTrick: keep }, { gate: { onsetStrong: 0.5, onsetWeak: weak, fluxTolSec: tol, keepNoOnset: keep } });
