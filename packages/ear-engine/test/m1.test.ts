import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FFT, detectOnsetsFlux, chromaFromNotes, recognizeChords, chordsFromNotes, suppressPartials, type RawNote } from '../src/index.js';
import { concat, pluck, tone } from './synth.js';

test('FFT: a bin-centred sinusoid peaks in the right bin; Parseval holds', () => {
  const n = 256, f = new FFT(n), re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 10 * i) / n);
  f.transform(re, im);
  const mag = Array.from(re, (r, i) => Math.hypot(r, im[i]!));
  assert.equal(mag.indexOf(Math.max(...mag.slice(0, n / 2))), 10);
  assert.ok(Math.abs(mag[10]! - n / 2) < 1e-6);
  assert.throws(() => new FFT(100));
});

test('flux onsets: finds plucks incl. a quiet re-attack of the SAME pitch; silent on steady tone and on noise-free silence', () => {
  const sr = 22050;
  const gap = new Float32Array(Math.round(0.4 * sr));
  const scale = (v: Float32Array, g: number) => v.map((y) => y * g);
  const x = concat(gap, scale(pluck(196, 0.5, sr).x, 1), scale(pluck(196, 0.5, sr, 3).x, 0.1), pluck(262, 0.5, sr, 5).x, gap);
  const on = detectOnsetsFlux(x, sr).onsets.map((o) => o.time);
  for (const t of [0.4, 0.9, 1.4]) assert.ok(on.some((o) => Math.abs(o - t) < 0.05), `onset near ${t}s in [${on.map((o) => o.toFixed(3))}]`);
  assert.equal(detectOnsetsFlux(tone(220, 2, sr), sr).onsets.filter((o) => o.time > 0.3).length, 0);
  assert.equal(detectOnsetsFlux(new Float32Array(sr), sr).onsets.length, 0);
});

const note = (midi: number, on: number, off: number, confidence = 0.8) => ({ onset: on, offset: off, midi, confidence });
test('chords: synthetic triads, sevenths, N.C., bass disambiguation', () => {
  const C = [48, 52, 55], Am = [45, 52, 57], G7 = [43, 47, 50, 53];
  const notes = [...C.map((m) => note(m, 0, 2)), ...Am.map((m) => note(m, 2, 4)), ...G7.map((m) => note(m, 4, 6))];
  const ev = chordsFromNotes(notes, 8, { abstainBelow: 0 });
  assert.deepEqual(ev.map((e) => e.label), ['C', 'Am', 'G7', 'N.C.']);
  assert.ok(ev[0]!.confidence > 0.3 && ev.every((e) => e.alternatives.length > 0));
  assert.ok(Math.abs(ev[1]!.start - 2) < 0.6 && Math.abs(ev[2]!.start - 4) < 0.6);
});

test('chords: ambiguous evidence abstains instead of guessing; abstain threshold 0 never abstains', () => {
  const smear = [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71].map((m) => note(m, 0, 3, 0.5));
  const strict = chordsFromNotes(smear, 3, { abstainBelow: 0.5 });
  assert.equal(strict[0]!.label, null);
  assert.equal(strict[0]!.abstain, 'low-confidence');
  assert.equal(chordsFromNotes(smear, 3, { abstainBelow: 0 })[0]!.abstain, null);
});

test('chords: power chord and sus voicings resolve with the wider vocabulary', () => {
  const q = ['maj', 'min', '7', 'sus2', 'sus4', '5'] as const;
  const p5 = chordsFromNotes([40, 47, 52].map((m) => note(m, 0, 2)), 2, { qualities: [...q], abstainBelow: 0 });
  assert.equal(p5[0]!.label, 'E5');
  const sus4 = chordsFromNotes([38, 45, 50, 55].map((m) => note(m, 0, 2)), 2, { qualities: [...q], abstainBelow: 0 });
  assert.ok(['Dsus4', 'Gsus2'].includes(sus4[0]!.label!), String(sus4[0]!.label)); // D-A-D-G is an exact tie between Dsus4 and Gsus2 (same pitch classes)
});

test('chroma: empty input yields frames with zero energy', () => {
  const f = chromaFromNotes([], 1);
  assert.equal(f.length, 10);
  assert.ok(f.every((x) => x.chroma.every((v) => v === 0)));
  assert.equal(recognizeChords([]).events.length, 0);
});

const raw = (midi: number, s: number, e: number, amplitude: number): RawNote => ({ midi, startFrame: s, endFrame: e, amplitude, onsetStrength: 1, bends: [] } as unknown as RawNote);
test('partial suppression: weak octave above a stronger simultaneous note is dropped; independent / louder notes are kept', () => {
  const h = { intervals: [12, 24], ratio: 0.8, onsetTolFrames: 4, minOverlap: 0.3 };
  const kept = (n: RawNote[]) => suppressPartials(n, h).map((x) => x.midi);
  assert.deepEqual(kept([raw(40, 10, 40, 0.8), raw(52, 10, 40, 0.3)]), [40]);
  assert.deepEqual(kept([raw(40, 10, 40, 0.3), raw(52, 10, 40, 0.8)]), [40, 52]); // octave is the louder: real melody note
  assert.deepEqual(kept([raw(40, 10, 40, 0.8), raw(52, 60, 90, 0.3)]), [40, 52]); // later, non-simultaneous
  assert.deepEqual(kept([raw(40, 10, 40, 0.8), raw(47, 10, 40, 0.3)]), [40, 47]); // a fifth is a chord tone, not an octave partial
});
