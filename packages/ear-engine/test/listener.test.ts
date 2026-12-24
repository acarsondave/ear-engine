import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrumListener, type StrumEvidence } from '../src/index.js';
import { LowCut } from '../src/chords/low-cut.js';
import { chunks, concat, mix, noise, struck } from './synth.js';

const SR = 44100;
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);

function listen(x: Float32Array): StrumEvidence[] {
  const l = new StrumListener({ sampleRate: SR });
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

/** Ten strikes of a 100 Hz and a 400 Hz string, the low one `lows` dB louder: how much louder it still is in the last one judged. */
function lowsLeft(lows: number): number {
  const strike = mix(struck(100, [lows - 12], 1, SR, 0.5), struck(400, [-12], 1, SR, 0.5));
  const last = listen(concat(...Array.from({ length: 10 }, () => [lead(0.2), strike]).flat())).filter((e) => !e.sustain && !e.weak).at(-1)!;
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

test('low cut: a sound whose lows are not too loud goes through untouched', () => {
  const cut = new LowCut(11025);
  const mag = new Float64Array(257).map((_, k) => (k * 21.5 < 180 ? 0.1 : 1));
  for (let i = 0; i < 500; i++) cut.follow(mag, 3, 21.5, 0.0116);
  for (const v of [0.3, -0.7, 0.01, 0]) assert.equal(cut.sample(v), v);
});

/** A chord struck at 0.5 s and again, softer, at 1.2 s over its own ring, with `under` added to every sample. */
function softSecond(under: (t: number) => number): number {
  const chord = (gain: number): Float32Array => mix(...[110, 164.8, 220, 277.2].map((f) => struck(f, [gain, gain - 6, gain - 12], 1.5, SR, 1)));
  const x = mix(concat(lead(0.5), chord(0)), concat(lead(1.2), chord(-7))).map((v, i) => v + under(i / SR));
  const second = listen(x).filter((e) => !e.sustain && Math.abs(e.onsetTime - 1.2) < 0.07).at(-1);
  assert.ok(second, 'the second strum was not heard');
  return second.rise!;
}

test('listener: a strum over a ringing chord rises, and hum or a DC offset under it does not hide that', () => {
  const clean = softSecond(() => 0);
  assert.ok(clean > 1.15, `clean rise ${clean.toFixed(3)}`);
  for (const [name, under] of [['DC', () => 0.3], ['50 Hz hum', (t: number) => 0.05 * Math.sin(2 * Math.PI * 50 * t)]] as const) {
    const rise = softSecond(under);
    assert.ok(Math.abs(rise - clean) < 0.05, `${name}: rise ${rise.toFixed(3)} against ${clean.toFixed(3)} without`);
  }
});

test('listener: only a strike has a rise', () => {
  const heard = listen(concat(lead(0.5), struck(220, [0, -6], 2.5, SR, 3)));
  assert.ok(heard.some((e) => e.sustain) && heard.some((e) => !e.sustain));
  for (const e of heard) assert.equal(e.rise === undefined, !!e.sustain);
});

test('listener: a DC offset is not a jump at the very start', () => {
  const x = mix(concat(lead(0.15), struck(220, [-20, -26], 1, SR, 3))).map((v) => v + 0.3);
  const strike = listen(x).find((e) => !e.sustain && Math.abs(e.onsetTime - 0.15) < 0.07);
  assert.ok(strike, 'the strum was not heard');
  assert.ok(strike.rise === undefined || strike.rise > 2, `rise ${strike.rise}`);
});
