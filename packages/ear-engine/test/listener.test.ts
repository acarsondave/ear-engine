import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrumListener, type StrumEvidence } from '../src/index.js';
import { LowCut } from '../src/chords/low-cut.js';
import { chunks, concat, mix, noise, struck } from './synth.js';

const SR = 44100;
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);

function listen(x: Float32Array, l = new StrumListener({ sampleRate: SR })): StrumEvidence[] {
  return chunks(x, 512).flatMap((c) => l.push(c));
}

/** Level of one frequency in a judged window, dB. */
function level(e: StrumEvidence, f: number): number {
  let re = 0, im = 0;
  e.seg!.forEach((v, i) => {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / e.seg!.length), a = (2 * Math.PI * f * i) / e.fs!;
    re += v * w * Math.cos(a); im += v * w * Math.sin(a);
  });
  return 20 * Math.log10(Math.hypot(re, im));
}

/** `strikes` of a 100 Hz and a 400 Hz string, the low one `lows` dB louder: how much louder it still is in the last one judged. */
function lowsLeft(lows: number, strikes = 10, l = new StrumListener({ sampleRate: SR })): number {
  const strike = mix(struck(100, [lows - 12], 1, SR, 0.5), struck(400, [-12], 1, SR, 0.5));
  const last = listen(concat(...Array.from({ length: strikes }, () => [lead(0.2), strike]).flat()), l).filter((e) => !e.sustain && !e.weak).at(-1)!;
  return level(last, 100) - level(last, 400);
}

test('listener: lows that drown the rest are turned down before the chord is judged', () => {
  const left = lowsLeft(20);
  assert.ok(left < 8, `lows 20 dB over the middle are still ${left.toFixed(1)} dB over it`);
});

test('listener: ordinary lows are judged as they came', () => {
  const left = lowsLeft(-6);
  assert.ok(Math.abs(left + 6) < 1, `lows 6 dB under the middle came out at ${left.toFixed(1)} dB`);
});

test('listener: one that starts from the cut the last one reached has it on the first strum', () => {
  const first = new StrumListener({ sampleRate: SR });
  lowsLeft(20, 10, first);
  assert.ok(first.lowCutDb > 5 && first.lowCutDb < 24, `it learned ${first.lowCutDb.toFixed(1)} dB`);
  const next = new StrumListener({ sampleRate: SR, lowCutDb: first.lowCutDb });
  assert.equal(next.lowCutDb, first.lowCutDb);
  const anew = lowsLeft(20, 1), kept = lowsLeft(20, 1, next);
  assert.ok(anew > 15, `without it the lows are only ${anew.toFixed(1)} dB over the middle`);
  assert.ok(kept < 8, `with it they are still ${kept.toFixed(1)} dB over it`);
});

test('low cut: a start out of range is brought into it', () => {
  assert.deepEqual([-3, NaN, 12, 90].map((start) => new LowCut(11025, start).db), [0, 0, 12, 24]);
});

test('low cut: a sound whose lows are not too loud goes through untouched', () => {
  const cut = new LowCut(11025);
  const mag = new Float64Array(257).map((_, k) => (k * 21.5 < 180 ? 0.1 : 1));
  for (let i = 0; i < 500; i++) cut.follow(mag, 3, 21.5, 0.0116);
  for (const v of [0.3, -0.7, 0.01, 0]) assert.equal(cut.sample(v), v);
});

/** A chord struck at 0.5 s and again, softer, at 1.2 s over its own ring, with `offset` added to every sample. */
function softSecond(offset: number): number {
  const chord = (gain: number): Float32Array => mix(...[110, 164.8, 220, 277.2].map((f) => struck(f, [gain, gain - 6, gain - 12], 1.5, SR, 1)));
  const x = mix(concat(lead(0.5), chord(0)), concat(lead(1.2), chord(-7))).map((v) => v + offset);
  const second = listen(x).filter((e) => !e.sustain && Math.abs(e.onsetTime - 1.2) < 0.07).at(-1);
  assert.ok(second, 'the second strum was not heard');
  return second.rise!;
}

test('listener: a strum over a ringing chord rises, and a DC offset does not hide that', () => {
  const clean = softSecond(0), offset = softSecond(0.3);
  assert.ok(clean > 1.15, `clean rise ${clean.toFixed(3)}`);
  assert.ok(Math.abs(offset - clean) < 0.05, `rise ${offset.toFixed(3)} against ${clean.toFixed(3)} without`);
});

test('listener: a thump over a ringing chord hardly rises in the middle, a strum does', () => {
  const strum = mix(...[110, 164.8, 220, 277.2, 329.6].map((f) => struck(f, [-6, -12, -18], 2, SR, 1)));
  const thump = Float32Array.from({ length: Math.round(0.15 * SR) }, (_, i) => Math.sin((2 * Math.PI * 95 * i) / SR) * Math.exp(-i / (0.03 * SR)));
  const second = (x: Float32Array): StrumEvidence => {
    const e = listen(mix(concat(lead(0.5), strum), concat(lead(1.5), x))).find((v) => !v.sustain && Math.abs(v.onsetTime - 1.5) < 0.07);
    assert.ok(e, 'the second strike was not heard');
    return e;
  };
  const thumped = second(thump), strummed = second(strum);
  assert.ok(thumped.rise! > 2, `the thump rises ${thumped.rise!.toFixed(2)}`);
  assert.ok(thumped.midRise! < 2, `${thumped.midRise!.toFixed(2)} in the middle`);
  assert.ok(strummed.midRise! > 2, `the strum ${strummed.midRise!.toFixed(2)}`);
});

test('listener: only a strike has a rise', () => {
  const heard = listen(concat(lead(0.5), struck(220, [0, -6], 2.5, SR, 3)));
  assert.ok(heard.some((e) => e.sustain) && heard.some((e) => !e.sustain));
  for (const e of heard) assert.deepEqual([e.rise === undefined, e.midRise === undefined], [!!e.sustain, !!e.sustain]);
});

test('listener: only the first look at a strum\'s ring is marked as following a strike', () => {
  const x = concat(lead(0.6), struck(220, [0, -6], 2.5, SR, 3)), checks = listen(x).filter((e) => e.sustain);
  const before = checks.filter((e) => e.onsetTime < 0.55).length;
  assert.ok(before > 0 && checks.length > before + 1);
  assert.deepEqual(checks.map((e) => !!e.afterStrike), checks.map((_, i) => i === before));
  // listening starts mid-ring: no strike was seen
  const held = listen(struck(220, [0, -6], 2.5, SR, 3).subarray(Math.round(0.5 * SR))).filter((e) => e.sustain);
  assert.ok(held.length > 0 && held.every((e) => !e.afterStrike));
});

test('listener: a look the next strum woke is not marked as the last strum\'s ring', () => {
  for (const gap of [0.7, 0.9]) {
    const quiet = struck(220, [0, -6], gap, SR, 3).map((v, i) => (i > 0.15 * SR ? v * 0.004 : v));
    const late = listen(concat(lead(0.6), quiet, struck(330, [0, -6], 1.2, SR, 4))).filter((e) => e.sustain && e.onsetTime > 0.7 && e.onsetTime < 0.6 + gap);
    assert.equal(late.length, 1, `the next strum wakes one look (${gap} s)`);
    assert.ok(!late[0]!.afterStrike, `${gap} s`);
  }
});

test('listener: a DC offset is not a jump at the very start', () => {
  const x = mix(concat(lead(0.15), struck(220, [-20, -26], 1, SR, 3))).map((v) => v + 0.3);
  const strike = listen(x).find((e) => !e.sustain && Math.abs(e.onsetTime - 0.15) < 0.07);
  assert.ok(strike, 'the strum was not heard');
  assert.ok(strike.rise! > 2, `rise ${strike.rise}`);
});

test('listener: `before` is the sound just before the strike, and stops short of it', () => {
  const es = listen(concat(lead(0.6), struck(330, [-12], 0.8, SR, 0.5), struck(440, [-12], 1, SR, 0.5))).filter((e) => !e.sustain && e.onsetTime > 1);
  assert.ok(es.length > 0);
  for (const e of es) {
    const was = { ...e, seg: e.before! };
    assert.equal(e.before?.length, e.seg!.length);
    assert.ok(level(was, 330) > level(was, 440) + 30, 'the old string, and none of the new one');
    assert.ok(level(e, 440) > level(e, 330));
  }
});

test('listener: no `before` on a held note, or on a strike too soon after the start', () => {
  const held = listen(concat(lead(0.6), struck(330, [-12], 4, SR, 4))).filter((e) => e.sustain);
  assert.ok(held.length > 0 && held.every((e) => !e.before));
  const early = listen(concat(lead(0.2), struck(330, [-12], 1, SR, 0.5))).filter((e) => !e.sustain);
  assert.deepEqual(early.map((e) => !!e.before), [true, false, false], 'only the shortest window fits before the strike');
});
