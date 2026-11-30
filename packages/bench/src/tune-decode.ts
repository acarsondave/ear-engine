// scratch: seeded random search of decoder + partial-suppression params. DEV only unless --heldout (then prints the frozen config's score).
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, modelFramesToTime, DEFAULT_DECODE_PARAMS, refineNotes, type DecodeParams, type ModelOutput, type RefineOptions } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { addGroup, emptyGroup, scoreExcerpt, summarise } from './gs-eval.js';

const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; out: ModelOutput }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split)) data.push({ e, out: await cachedModelOutput(e, loadAudio22k(e).audio, rt) });

interface Cfg { p: Partial<DecodeParams>; r: RefineOptions }
function evaluate(c: Cfg) {
  let g = emptyGroup();
  for (const { e, out } of data) {
    const t = modelFramesToTime(out.nFrames);
    const raw = refineNotes(decodeNotes(out, { ...DEFAULT_DECODE_PARAMS, ...c.p }), out, null, c.r);
    g = addGroup(g, scoreExcerpt(e, { notes: raw.map((n) => ({ onset: t[n.startFrame]!, offset: t[Math.min(n.endFrame, out.nFrames - 1)]!, midi: n.midi })) }));
  }
  return summarise(g);
}
const show = (l: string, c: Cfg) => { const s = evaluate(c); console.log(l.padEnd(10), `P ${s.noteP} R ${s.noteR} F1 ${s.noteF1} offF1 ${s.noteOffF1} onsF1 ${s.onsetF1} est ${s.estNotes}`, JSON.stringify(c)); return s; };

if (process.argv.includes('--heldout')) {
  const frozen = JSON.parse(process.env.CFG!) as Cfg;
  show('default', { p: {}, r: {} });
  show('frozen', frozen);
  process.exit(0);
}
// seeded RNG
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]!;
show('default', { p: {}, r: {} });
let best: { cfg: Cfg; score: number } | null = null;
for (let i = 0; i < 120; i++) {
  const p: Partial<DecodeParams> = {
    onsetThreshold: pick([0.4, 0.5, 0.6, 0.7]), frameThreshold: pick([0.25, 0.3, 0.35, 0.4]),
    minNoteLen: pick([5, 7, 9, 11]), energyTol: pick([3, 5, 8, 11]), melodiaTrick: pick([false, false, true]),
  };
  const s = evaluate({ p, r: {} });
  const sc = (s.noteF1 + s.noteOffF1) / 2;
  if (!best || sc > best.score) { best = { cfg: { p, r: {} }, score: sc }; console.log(i, sc.toFixed(4), `F1 ${s.noteF1} offF1 ${s.noteOffF1}`, JSON.stringify(p)); }
}
const base = best!.cfg;
console.log('--- partial suppression on best decode');
const parts: Array<[string, RefineOptions]> = [];
for (const ratio of [0.5, 0.8, 1.0, 1.3, 2]) for (const iv of [[12], [12, 24], [12, 19, 24]]) for (const tol of [2, 6]) for (const mo of [0.3, 0.6])
  parts.push([`harm r${ratio} iv${iv} tol${tol} ov${mo}`, { harmonics: { intervals: iv, ratio, onsetTolFrames: tol, minOverlap: mo } }]);
for (const ratio of [0.5, 0.8, 1.0]) for (const iv of [[12], [12, 24]]) parts.push([`sub r${ratio} iv${iv}`, { subharmonics: { intervals: iv, ratio, onsetTolFrames: 4, minOverlap: 0.5 } }]);
let bestR: { r: RefineOptions; score: number } = { r: {}, score: best!.score };
for (const [l, r] of parts) {
  const s = evaluate({ p: base.p, r });
  const sc = (s.noteF1 + s.noteOffF1) / 2;
  if (sc > bestR.score) { bestR = { r, score: sc }; console.log(l, sc.toFixed(4), `F1 ${s.noteF1} offF1 ${s.noteOffF1}`); }
}
// combine best harm + best sub
show('final dev', { p: base.p, r: bestR.r });
