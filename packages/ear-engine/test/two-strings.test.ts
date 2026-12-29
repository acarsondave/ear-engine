import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyTwoStrings, targetFromName } from '../src/index.js';

const FS = 11025;

/** Strings at `notes` ringing together, their overtones fading as a plucked string's do; `faint` is a string nobody touched. */
function sound(notes: number[], capo: number, faint = 0): { seg: Float32Array; fs: number; tuneCents: number } {
  const wave = (note: number, k: number, i: number) => Math.sin((2 * Math.PI * k * 440 * 2 ** ((note + capo - 69) / 12) * i) / FS + note * k);
  const seg = Float32Array.from({ length: 2000 }, (_, i) => {
    let v = faint ? 0.03 * wave(faint, 1, i) : 0;
    for (const note of notes) for (let k = 1; k <= 8; k++) v += wave(note, k, i) / k ** 2;
    return v / 10;
  });
  return { seg, fs: FS, tuneCents: 0 };
}

for (const capo of [0, 2, 5]) {
  const two = (chord: string, notes: number[], struck = true, faint = 0) => onlyTwoStrings(sound(notes, capo, faint), targetFromName(chord, { capo }), struck);

  test(`two strings are no chord when one of its notes is missing, capo ${capo}`, () => {
    for (const [chord, pair, faint] of [['G', [50, 59], 55], ['G', [50, 55], 59], ['Em', [45, 59], 55]] as const) {
      assert.equal(two(chord, [...pair], false, faint), true, `${chord} from ${pair}`);
      assert.equal(two(chord, [...pair], true, faint), true, `${chord} from ${pair}, struck`);
    }
  });

  test(`a chord with strings muted is still that chord, capo ${capo}`, () => {
    for (const notes of [[43, 47, 50, 55, 59, 67], [43, 50, 55, 59, 67], [47, 50, 55, 59], [43, 47, 50]]) assert.equal(two('G', notes), false, `G from ${notes}`);
    // The G string is the F shape's only A. Five strings still ring.
    assert.equal(two('F', [41, 48, 53, 60, 65], false), false);
  });

  test(`two strings are no chord when they make its notes as overtones, capo ${capo}`, () => {
    // Low E's overtones are the B and the high E. A real B string adds an F sharp that low E hardly has.
    assert.equal(two('Em', [40, 55]), true);
    assert.equal(two('Em', [40, 55, 59]), false);
    assert.equal(two('Em', [40, 55, 59, 64]), false);
    // The ring has lost those overtones, so there it says nothing.
    assert.equal(two('Em', [40, 55], false), false);
    // Nor when two strings can't make the rest: a rough attack may hide a string that was played.
    assert.equal(two('Em', [40, 55, 49.5, 61.5]), false);
  });
}

test('no sound or no shape says nothing', () => {
  assert.equal(onlyTwoStrings({ seg: new Float32Array(0), fs: 0, tuneCents: 0 }, targetFromName('G'), true), false);
  assert.equal(onlyTwoStrings(sound([50, 59], 0), { voicing: undefined }, true), false);
  assert.equal(onlyTwoStrings({ seg: new Float32Array(2000), fs: FS, tuneCents: 0 }, targetFromName('G'), true), true);
});
