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
