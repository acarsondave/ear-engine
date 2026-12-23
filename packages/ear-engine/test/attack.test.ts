import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AttackDetector } from '../src/onset/attack.js';
import { decodeWav, midiToHz } from '../src/index.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

const SR = 44100;
const at = (x: Float32Array, sec: number): Float32Array => concat(new Float32Array(Math.round(sec * SR)), x);
const string = (midi: number, sec: number, seed: number): Float32Array => pluck(midiToHz(midi), sec, SR, seed, 0.999).x;
function attacks(x: Float32Array, block = 512, sampleRate = SR): number[] {
  const d = new AttackDetector({ sampleRate }), out: number[] = [];
  for (const c of chunks(x, block)) d.push(c, (t) => out.push(t));
  return out;
}
const near = (got: number[], want: number[]): void => {
  assert.equal(got.length, want.length, `attacks at ${got.map((t) => t.toFixed(3)).join(', ')}`);
  want.forEach((t, i) => assert.ok(Math.abs(got[i]! - t) < 0.02, `attack ${i + 1} at ${got[i]!.toFixed(3)} s, played at ${t} s`));
};
/** A steady string whose pitch moves as `cents(t)` says. */
function moving(midi: number, sec: number, cents: (t: number) => number): Float32Array {
  const x = new Float32Array(Math.round(sec * SR));
  for (let h = 1; h <= 8; h++) for (let i = 0, turn = 0; i < x.length; i++) {
    turn += (2 * Math.PI * h * midiToHz(midi + cents(i / SR) / 100)) / SR;
    x[i]! += (0.2 / h) * Math.sin(turn);
  }
  return x;
}

test('finds each pluck, also one under strings that ring louder', () => {
  const x = mix(noise(2.6, SR, 0.0004, 3), at(string(45, 2.2, 5), 0.4), at(string(52, 1.7, 6), 0.9), at(string(64, 1.2, 7).map((v) => v * 0.3), 1.4));
  near(attacks(x), [0.4, 0.9, 1.4]);
});

test('finds the same plucks on a quiet mic and in any block size', () => {
  const x = mix(noise(1.6, SR, 0.0004, 3), at(string(50, 1.2, 5), 0.4), at(string(57, 0.7, 6), 0.9)), want = attacks(x);
  near(want, [0.4, 0.9]);
  near(attacks(x.map((v) => v * 0.05)), want);
  assert.deepEqual(attacks(x, 128), want);
  assert.deepEqual(attacks(x, x.length), want);
});

test('finds a pluck when it starts listening on a string that rings louder', () => {
  const ringing = string(45, 2, 5).subarray(Math.round(0.3 * SR));
  near(attacks(mix(noise(1.2, SR, 0.0004, 3), ringing, at(string(57, 0.9, 6).map((v) => v * 0.35), 0.3))), [0.3]);
});

test('vibrato, a bend and hiss are not plucks', () => {
  assert.deepEqual(attacks(moving(69, 2, (t) => 40 * Math.sin(2 * Math.PI * 5.5 * t))).filter((t) => t > 0.1), []);
  assert.deepEqual(attacks(moving(62, 1.5, (t) => Math.min(200, Math.max(0, (t - 0.6) * 800)))).filter((t) => t > 0.1), []);
  assert.deepEqual(attacks(noise(3, SR, 0.02, 8)).filter((t) => t > 0.1), []);
});

test('a hiss that swells and fades is not a row of plucks', () => {
  for (const seed of [8, 9, 10]) {
    const fan = noise(3, SR, 0.02, seed).map((v, i) => v * (1 + 0.3 * Math.sin((2 * Math.PI * 7 * i) / SR)));
    assert.deepEqual(attacks(fan).filter((t) => t > 0.5), []);
  }
});

test('attacks less than 30 ms apart are one', () => {
  // Someone talking: the clip in the fixtures where the sound jumps twice that quickly.
  const talk = decodeWav(readFileSync(fileURLToPath(new URL('../../../../fixtures/notes/talk.wav', import.meta.url))));
  const got = attacks(talk.channels[0]!, 512, talk.sampleRate), gaps = got.slice(1).map((t, i) => t - got[i]!);
  assert.ok(got.length > 10, `${got.length} attacks`);
  assert.ok(Math.min(...gaps) >= 0.03, `two attacks ${(1000 * Math.min(...gaps)).toFixed(0)} ms apart`);
});
