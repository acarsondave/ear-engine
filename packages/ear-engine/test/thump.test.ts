import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyThumped, targetFromName } from '../src/index.js';

const FS = 11025;
const AM = [45, 52, 57, 60, 64];

/** An Am strum with one more sound at `note`, `level` dB against a string, losing `fade` dB each tenth of a second; heard over `sec` seconds. */
function strum(sec: number, note: number, level: number, fade: number, capo = 0) {
  const hz = (m: number) => 440 * 2 ** ((m + capo - 69) / 12);
  const seg = Float32Array.from({ length: Math.round(sec * FS) }, (_, i) => {
    let v = 10 ** ((level - fade * (i / FS / 0.1)) / 20) * Math.sin((2 * Math.PI * hz(note) * i) / FS);
    for (const m of AM) for (let k = 1; k <= 6; k++) v += Math.sin((2 * Math.PI * k * hz(m) * i) / FS + m * k) / k ** 2;
    return v / 10;
  });
  return { seg, fs: FS, tuneCents: 0 };
}

/** The strum's first `sec` seconds, against the 0.25 s that start a fifth of a second in. */
function verdict(note: number, level: number, fade: number, capo = 0, named?: number) {
  const whole = strum(0.5, note, level, fade, capo);
  const cut = (from: number, to: number) => ({ ...whole, seg: whole.seg.slice(Math.round(from * FS), Math.round(to * FS)) });
  const suspects = named === undefined ? [] : [{ string: 1, midi: 45, kind: 'wrong-note' as const, altMidi: named + capo, confidence: 0.9 }];
  return onlyThumped(cut(0, 0.17), cut(0.2, 0.45), targetFromName('Am', { capo }), suspects);
}

for (const capo of [0, 2]) {
  test(`a note that dies with the attack was the thump, capo ${capo}`, () => assert.equal(verdict(53, 0, 20, capo), true));

  test(`a wrong note that rings on was played, capo ${capo}`, () => {
    for (const note of [53, 58, 47, 66]) assert.equal(verdict(note, 0, 2, capo), false, `${note}`);
  });

  test(`a high note that dies was a string stopped early, capo ${capo}`, () => {
    for (const note of [66, 70, 75]) assert.equal(verdict(note, -6, 20, capo), false, `${note}`);
  });

  test(`a named wrong finger is never put down to another string's overtone, capo ${capo}`, () => {
    // The high E is also the third overtone of the A on the G string.
    assert.equal(verdict(76, 0, 2, capo), true);
    assert.equal(verdict(76, 0, 2, capo, 76), false);
  });

  test(`a faint note that rings on counts only when it was named as a wrong finger, capo ${capo}`, () => {
    assert.equal(verdict(47, -32, 1, capo), true);
    assert.equal(verdict(47, -32, 1, capo, 47), false);
    assert.equal(verdict(47, -32, 1, capo, 68), true);
  });
}

test('without both sounds, or without a shape, it vouches for nothing', () => {
  const [s, none, am] = [strum(0.2, 53, 0, 20), { seg: new Float32Array(0), fs: FS, tuneCents: 0 }, targetFromName('Am')];
  assert.equal(onlyThumped(none, s, am), false);
  assert.equal(onlyThumped(s, none, am), false);
  assert.equal(onlyThumped(s, s, { voicing: undefined }), false);
});
