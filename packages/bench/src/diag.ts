// scratch diagnostics: where do Basic Pitch false positives / misses come from on the DEV split?
import { createNodeRuntime } from 'ear-engine/node';
import { decodeNotes, notesToEvents, DEFAULT_DECODE_PARAMS, type PitchedNoteEvent } from 'ear-engine';
import { loadGuitarSet, loadAudio22k, cachedModelOutput } from './data.js';
import { matchNotes } from './metrics.js';
const rt = await createNodeRuntime({ threads: 3 });
const ds = loadGuitarSet()!;
const fp: Record<string, number> = {}, fn: Record<string, number> = {};
const bump = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);
for (const e of ds.excerpts.filter((x) => x.split === 'dev')) {
  const { audio } = loadAudio22k(e);
  const out = await cachedModelOutput(e, audio, rt);
  const est = notesToEvents(decodeNotes(out, DEFAULT_DECODE_PARAMS), out.nFrames).map((n: PitchedNoteEvent) => ({ onset: n.onset, offset: n.offset!, midi: n.midi }));
  const m = matchNotes(e.notes, est);
  const mr = new Set(m.pairs.map((p) => p[0])), me = new Set(m.pairs.map((p) => p[1]));
  est.forEach((n, j) => {
    if (me.has(j)) return;
    const over = e.notes.filter((r) => r.onset < n.offset && r.offset > n.onset);
    const near = (iv: number[]) => over.some((r) => iv.includes(Math.round(n.midi - r.midi)));
    if (over.some((r) => Math.abs(r.midi - n.midi) < 0.5 && Math.abs(r.onset - n.onset) <= 0.15)) bump(fp, 'right pitch, onset 50-150ms off');
    else if (over.some((r) => Math.abs(r.midi - n.midi) < 0.5)) bump(fp, 'right pitch sounding, onset >150ms off (split/late/sustain)');
    else if (near([12, 24])) bump(fp, 'octave above a sounding note');
    else if (near([19, 28, 31, 34])) bump(fp, 'harmonic (12+7,..) above a sounding note');
    else if (near([-12, -24])) bump(fp, 'octave below a sounding note');
    else if (near([1, -1])) bump(fp, 'semitone from sounding note');
    else if (over.length === 0) bump(fp, 'nothing sounding (ghost/noise)'); else bump(fp, 'other pitch while notes sound');
    if (n.offset - n.onset < 0.2) bump(fp, '  (of which duration<200ms)');
  });
  e.notes.forEach((r, i) => {
    if (mr.has(i)) return;
    const dur = r.offset - r.onset;
    if (est.some((n) => Math.abs(n.midi - r.midi) < 0.5 && n.onset < r.offset && n.offset > r.onset)) bump(fn, 'pitch found but onset off/merged');
    else if (dur < 0.128) bump(fn, 'ref shorter than 128ms');
    else bump(fn, 'not detected at all');
  });
}
console.log('FP', fp); console.log('FN', fn);
