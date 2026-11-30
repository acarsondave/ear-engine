// scratch: parameter sweeps. DEV SPLIT ONLY unless --heldout is given (reserved for confirming a frozen choice).
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, notesToEvents, DEFAULT_DECODE_PARAMS, type DecodeParams, type ModelOutput, type PitchedNoteEvent } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { addGroup, emptyGroup, scoreExcerpt, summarise } from './gs-eval.js';

const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; out: ModelOutput }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split)) data.push({ e, out: await cachedModelOutput(e, loadAudio22k(e).audio, rt) });

function run(label: string, p: Partial<DecodeParams>) {
  let g = emptyGroup();
  const t0 = Date.now();
  for (const { e, out } of data) {
    const ev = notesToEvents(decodeNotes(out, { ...DEFAULT_DECODE_PARAMS, ...p }), out.nFrames).filter((x): x is PitchedNoteEvent => x.kind === 'note');
    g = addGroup(g, scoreExcerpt(e, { notes: ev.map((n) => ({ onset: n.onset, offset: n.offset!, midi: n.midi })) }));
  }
  const s = summarise(g);
  console.log(label.padEnd(44), `P ${s.noteP} R ${s.noteR} F1 ${s.noteF1} offF1 ${s.noteOffF1} est ${s.estNotes}  (${Date.now() - t0}ms)`);
}
run('default', {});
for (const mn of [3, 5, 7, 9]) run(`minNoteLen ${mn}`, { minNoteLen: mn });
for (const t of [0.3, 0.4, 0.6, 0.7]) run(`onsetThreshold ${t}`, { onsetThreshold: t });
for (const t of [0.2, 0.4, 0.5]) run(`frameThreshold ${t}`, { frameThreshold: t });
for (const t of [3, 6, 20]) run(`energyTol ${t}`, { energyTol: t });
run('melodia off', { melodiaTrick: false });
run('inferOnsets off', { inferOnsets: false });
run('freq 80-1400', { minFreqHz: 80, maxFreqHz: 1400 });
