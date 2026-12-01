import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALTERNATE_SHAPES, spellChord, targetFromName, voicingFromFrets, GUITAR_SHAPES } from '../src/index.js';

test('ALTERNATE_SHAPES: every sounding string is a chord tone (documented list only)', () => {
  const OPEN = [40, 45, 50, 55, 59, 64];
  for (const [name, grips] of Object.entries(ALTERNATE_SHAPES)) {
    const pcs = spellChord(name).pcs;
    for (const g of grips) g.forEach((f, i) => { if (f >= 0) assert.ok(pcs.includes((OPEN[i]! + f) % 12), `${name} ${g.join('')} string ${i}`); });
  }
  assert.deepEqual(Object.keys(ALTERNATE_SHAPES).sort(), ['A', 'Am', 'C', 'D', 'G']);
});

test('targetFromName: alternates are opt-in, shifted by the capo, never repeat the shown shape', () => {
  assert.equal(targetFromName('G').alternatives, undefined);
  const t = targetFromName('G', { alternates: true, frets: [3, 2, 0, 0, 0, 3] });
  assert.equal(t.alternatives!.length, 3);
  assert.ok(!t.alternatives!.some((a) => a.voicing.join() === t.voicing!.join()));
  const c = targetFromName('G', { alternates: true, capo: 2, frets: [3, 2, 0, 0, 0, 3] });
  assert.deepEqual(c.alternatives![0]!.voicing, voicingFromFrets([3, -1, 0, 0, 0, 3], 2));
  assert.equal(targetFromName('Em', { alternates: true }).alternatives, undefined);
  assert.ok(GUITAR_SHAPES.G);
});
