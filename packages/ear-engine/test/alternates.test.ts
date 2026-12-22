import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALTERNATE_SHAPES, ChordVerifier, spellChord, targetFromName, voicingFromFrets, GUITAR_SHAPES } from '../src/index.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

test('ALTERNATE_SHAPES: every sounding string is a chord tone (documented list only)', () => {
  const OPEN = [40, 45, 50, 55, 59, 64];
  for (const [name, grips] of Object.entries(ALTERNATE_SHAPES)) {
    const pcs = spellChord(name).pcs;
    for (const g of grips) { const on = g.flatMap((f, i) => (f >= 0 ? [i] : [])); assert.equal(on.at(-1)! - on[0]! + 1, on.length, `${name} ${g.join(',')} leaves an inner string unchecked`); }
    for (const g of grips) g.forEach((f, i) => { if (f >= 0) assert.ok(pcs.includes((OPEN[i]! + f) % 12), `${name} ${g.join('')} string ${i}`); });
  }
  assert.deepEqual(Object.keys(ALTERNATE_SHAPES).sort(), ['A', 'Am', 'C', 'D', 'G']);
});

test('targetFromName: alternates are opt-in, shifted by the capo, never repeat the shown shape', () => {
  assert.equal(targetFromName('G').alternatives, undefined);
  const t = targetFromName('G', { alternates: true, frets: [3, 2, 0, 0, 0, 3] });
  assert.equal(t.alternatives!.length, 1);
  assert.ok(!t.alternatives!.some((a) => a.voicing.join() === t.voicing!.join()));
  const c = targetFromName('G', { alternates: true, capo: 2, frets: [3, 2, 0, 0, 0, 3] });
  assert.deepEqual(c.alternatives![0]!.voicing, voicingFromFrets([3, 2, 0, 0, 3, 3], 2));
  assert.equal(targetFromName('Em', { alternates: true }).alternatives, undefined);
  assert.ok(GUITAR_SHAPES.G);
});

test('G with alternates on: a wrong fret on the A string never counts, muting that string still does', () => {
  const SR = 44100;
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const counts = (frets: number[]): boolean => {
    const parts = voicingFromFrets(frets).map((m, i) => concat(new Float32Array(Math.round(i * 0.012 * SR)), pluck(440 * 2 ** ((m - 69) / 12), 1.2, SR, 21 + m, 0.9985).x));
    const len = Math.max(...parts.map((p) => p.length));
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('G', { alternates: true }), pool });
    const x = concat(noise(0.4, SR, 0.002, 5), mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((s) => s * 0.5));
    return [...chunks(x, 1024)].flatMap((c) => v.push(c)).some((e) => e.type === 'verdict' && e.verdict === 'accept');
  };
  for (const wrong of [[3, 1, 0, 0, 0, 3], [3, 3, 0, 0, 0, 3]]) assert.ok(!counts(wrong), `${wrong.join(',')} counted as G`);
  for (const right of [[3, 2, 0, 0, 0, 3], [3, -1, 0, 0, 0, 3], [3, 2, 0, 0, 3, 3]]) assert.ok(counts(right), `${right.join(',')} did not count as G`);
});
