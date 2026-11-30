// scratch: chord recognizer sweeps. DEV only unless --heldout.
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, modelFramesToTime, refineNotes, GUITAR_PROFILE, DEFAULT_DECODE_PARAMS, chromaFromNotes, recognizeChords, type ChordOptions, type ChromaOptions, type ModelOutput, type PitchedNoteEvent } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput, type Excerpt } from './data.js';
import { addChord, emptyChord, scoreChords, summariseChord } from './chord-eval.js';
const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const kind = process.env.KIND ?? 'comp';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const data: { e: Excerpt; notes: Pick<PitchedNoteEvent, 'onset' | 'offset' | 'midi' | 'confidence'>[] }[] = [];
for (const e of ds.excerpts.filter((x) => x.split === split && x.kind === kind)) {
  const out: ModelOutput = await cachedModelOutput(e, loadAudio22k(e).audio, rt);
  const t = modelFramesToTime(out.nFrames);
  const raw = refineNotes(decodeNotes(out, { ...DEFAULT_DECODE_PARAMS, ...GUITAR_PROFILE.decode }), out, null, GUITAR_PROFILE.refine);
  data.push({ e, notes: raw.map((n) => ({ onset: t[n.startFrame]!, offset: t[Math.min(n.endFrame, out.nFrames - 1)]!, midi: n.midi, confidence: n.amplitude })) });
}
function run(label: string, c: ChordOptions, ch: ChromaOptions = {}) {
  let s = emptyChord();
  for (const d of data) s = addChord(s, scoreChords(d.e, recognizeChords(chromaFromNotes(d.notes, d.e.durationSec, ch), c).events));
  const m = summariseChord(s);
  console.log(label.padEnd(50), JSON.stringify(m));
}
if (process.env.CFG) { const c = JSON.parse(process.env.CFG); run('frozen', c.c, c.ch); process.exit(0); }
run('default', {});
const base = { temperature: 0.1, compress: 0.3, bassBonus: 0.1 };
for (const a of [0, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) run(`abstainBelow ${a}`, { ...base, abstainBelow: a }, { windowSec: 1 });
