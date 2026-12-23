import { test } from 'node:test';
import assert from 'node:assert/strict';
import { midiToHz, StrumDetector } from '../src/index.js';
import { chunks, mix, noise, pluck } from './synth.js';

const SR = 48000;
const G = [43, 47, 50, 55, 59, 67], E = [40, 47, 52, 56, 59, 64];
/** `strings`: from the low E, null where the hand does not strike. An up-strum meets the high strings first. `spread`: seconds from string to string. `ring`: seconds in which it fades to a third. */
interface Strum { at: number; strings: (number | null)[]; gain?: number; up?: boolean; spread?: number; ring?: number }
const TOP_THREE_OF_G: Strum['strings'] = [null, null, null, 55, 59, 67];
/** A guitar: strings struck one after another, each ringing, and fading as it rings, until it is struck again, through a body that passes little over 2 kHz. */
function guitar(sec: number, strums: Strum[], sr = SR): Float32Array {
  const x = new Float32Array(Math.round(sec * sr));
  for (let string = 0; string < 6; string++) {
    const hits = strums.filter((s) => s.strings[string] !== null).map((s) => {
      const struck = s.strings.flatMap((m, i) => (m === null ? [] : [i])), order = (s.up ? struck.reverse() : struck).indexOf(string);
      return { from: Math.round((s.at + order * (s.spread ?? 0.008)) * sr), midi: s.strings[string]!, gain: s.gain ?? 0.3, ring: s.ring ?? 0.25 };
    });
    hits.forEach((h, k) => {
      const until = hits[k + 1]?.from ?? x.length, tone = pluck(midiToHz(h.midi), (until - h.from) / sr, sr, 7 * string + k + 1, 0.998).x;
      for (let i = 0; i < tone.length && h.from + i < until; i++) x[h.from + i]! += h.gain * tone[i]! * Math.exp(-i / sr / h.ring);
    });
  }
  const a = 1 - Math.exp((-2 * Math.PI * 1500) / sr);
  for (let stage = 0; stage < 2; stage++) for (let i = 0, y = 0; i < x.length; i++) x[i] = y += a * (x[i]! - y);
  return x;
}
const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const hiss = (sec: number, amp = 0.0003, sr = SR): Float32Array => noise(sec, sr, amp, 3);
/** Noise with most of its sound low down, more so the nearer `pole` is to 1. */
function rumble(sec: number, pole: number, seed: number): Float32Array {
  const x = noise(sec, SR, 0.01, seed);
  for (let i = 1; i < x.length; i++) x[i]! += pole * x[i - 1]!;
  return x;
}
/** A metronome's click as a speaker plays it: two high tones, 1 ms in and 6 ms out. */
function clicks(sec: number, at: number[], gain: number): Float32Array {
  const x = new Float32Array(Math.round(sec * SR));
  for (const t0 of at) for (let i = 0; i < 0.03 * SR; i++) {
    const t = i / SR;
    x[Math.round(t0 * SR) + i]! += gain * Math.min(1, t / 0.001) * Math.exp(-t / 0.006) * (Math.sin(2 * Math.PI * 2600 * t) + Math.sin(2 * Math.PI * 3900 * t));
  }
  return x;
}
/** One click at 0 in a room: its sound, then an echo like noise that takes `rt60` seconds to fade 60 dB, 8 dB under it in all. */
function clickInRoom(rt60: number, gain: number): Float32Array {
  const dry = clicks(0.03, [0], gain), n = Math.round(1.2 * rt60 * SR), start = 0.006 * SR, echo = noise(1.2 * rt60, SR, 1, 5);
  for (let i = 0; i < n; i++) echo[i] = i < start ? 0 : echo[i]! * 10 ** ((-3 * (i - start)) / (rt60 * SR));
  const by = Math.sqrt(10 ** (-8 / 10) / echo.reduce((s, v) => s + v * v, 0)), wet = new Float32Array(dry.length + n);
  dry.forEach((v, i) => { wet[i]! += v; for (let j = start; j < n; j++) wet[i + j]! += v * by * echo[j]!; });
  return wet;
}
function strums(x: Float32Array, block = 512, o: { sampleRate?: number; clickHz?: number[] } = {}): number[] {
  const d = new StrumDetector({ sampleRate: SR, ...o }), out: number[] = [];
  for (const c of chunks(x, block)) d.push(c, (t) => out.push(t));
  return out;
}
const near = (got: number[], want: number[], within = 0.02): void => {
  assert.equal(got.length, want.length, `strums at ${got.map((t) => t.toFixed(3)).join(', ')}`);
  want.forEach((t, i) => assert.ok(Math.abs(got[i]! - t) < within, `strum ${i + 1} at ${got[i]!.toFixed(3)} s, not ${t} s`));
};

const PLAYED = [0.5, 1.1, 1.4, 1.9];
/** A chord out of silence, the same chord again over its own ring, a softer up-strum of its top strings, another chord. */
const playing = (sr = SR): Float32Array => mix(hiss(2.6, 0.0003, sr), guitar(2.6, [{ at: 0.5, strings: G }, { at: 1.1, strings: G }, { at: 1.4, strings: TOP_THREE_OF_G, gain: 0.25, up: true }, { at: 1.9, strings: E }], sr));

test('times each strum once: out of silence, the same chord again, an up-strum, a new chord', () => {
  for (const sampleRate of [16000, 44100, 48000]) near(strums(playing(sampleRate), 512, { sampleRate }), PLAYED);
});

test('a slow strum is one strum, also when it gets louder as it goes', () => {
  const at = [0.5, 1.5, 2.5];
  near(strums(mix(hiss(4), guitar(4, at.map((t) => ({ at: t, strings: G, spread: 0.022 }))))), at, 0.03);
  near(strums(mix(hiss(4), guitar(4, at.flatMap((t) => [{ at: t, strings: [43, 47, 50, null, null, null], gain: 0.1 }, { at: t + 0.06, strings: TOP_THREE_OF_G, gain: 0.4 }])))), at);
});

test('damped strums 0.17 s apart are each heard, as in sixteenths at 88 bpm', () => {
  const at = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => 0.5 + 0.17 * k);
  near(strums(mix(hiss(2.4), guitar(2.4, at.map((t, i) => ({ at: t, strings: i % 2 ? E : G, spread: 0.004, ring: 0.04, up: i % 2 === 1 }))))), at);
});

test('times a strum between two spectra too, which are 11 ms apart', () => {
  const late = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => { const at = 0.5 + k * 0.0013; return strums(mix(hiss(1, 0.003), guitar(1, [{ at, strings: E }])))[0]! - at; });
  assert.ok(Math.max(...late) - Math.min(...late) < 0.007, `off by ${late.map((t) => (1000 * t).toFixed(1)).join(', ')} ms`);
});

test('hears the same strums on a mic 40 dB quieter and in any block size', () => {
  const x = playing(), want = strums(x);
  near(strums(x.map((v) => v * 0.01)), want, 0.003);
  assert.deepEqual(strums(x, 128), want);
  assert.deepEqual(strums(x, x.length), want);
});

test('hears strums over a noisy room, 6 dB under them', () => {
  const at = [0.5, 1.1, 1.7, 2.3, 2.9, 3.5], x = guitar(4.5, at.map((t, i) => ({ at: t, strings: i % 2 ? E : G }))), room = rumble(4.5, 0.97, 9);
  const level = (v: Float32Array): number => Math.sqrt(v.reduce((s, y) => s + y * y, 0) / v.length), gain = (0.5 * level(x)) / level(room);
  near(strums(mix(x, room.map((v) => v * gain))), at);
});

test('steady noise, silence and a chord ringing out are not strums', () => {
  for (const x of [noise(20, SR, 0.02, 8), hiss(20), rumble(20, 0.995, 4), new Float32Array(5 * SR)]) assert.deepEqual(strums(x), []);
  near(strums(mix(hiss(6), guitar(6, [{ at: 0.5, strings: E }]))), [0.5]);
});

test('hears quiet playing after a knock 35 dB louder', () => {
  const played = [15, 15.7, 16.4, 17.1], x = mix(hiss(18, 0.00001), guitar(18, played.map((at) => ({ at, strings: G, gain: 0.02 }))));
  for (let i = 0; i < 0.1 * SR; i++) x[SR + i]! += Math.exp(-i / SR / 0.02) * Math.sin((2 * Math.PI * 140 * i) / SR);
  near(strums(x).filter((t) => t > 2), played);
});

const clickHz = [2600, 3900], BETWEEN = [0.3, 0.8, 1.3, 1.8, 2.3];

test("the app's own click is not a strum, however quiet the room, also from a speaker that distorts or a microphone it overloads", () => {
  const click = clicks(2.6, BETWEEN, 0.45);
  for (const x of [click, click.map((v) => v + 0.03 * v * v + 0.03 * v * v * v), click.map((v) => Math.max(-0.4, Math.min(0.4, v)))]) assert.deepEqual(strums(mix(hiss(2.6, 0.00003), x), 512, { clickHz }), []);
});

test("the app's click in a room that echoes does not turn the noise of the room into strums", () => {
  const x = hiss(17, 0.001), wet = clickInRoom(0.5, 0.25);
  for (let k = 0; k < 25; k++) wet.forEach((v, i) => { x[Math.round((1 + 0.6 * k) * SR) + i]! += v; });
  assert.deepEqual(strums(x, 512, { clickHz }), []);
});

test('a click it cannot tell from the strings is refused', () => {
  for (const hz of [[1000, 1500], [2000], [NaN]]) assert.throws(() => new StrumDetector({ sampleRate: SR, clickHz: hz }), /clickHz must be 2500 Hz or more/);
});

test('a click 20 or 30 dB louder than the guitar hides no strum, right on it or around it', () => {
  const x = playing();
  for (const db of [20, 30]) for (const at of [PLAYED, BETWEEN]) near(strums(mix(x, clicks(2.6, at, (10 ** (db / 20) * peak(x)) / 2)), 512, { clickHz }), PLAYED, 0.025);
});

test("a pick's scrape is not taken for the click", () => {
  const x = playing(), scrape = noise(0.008, SR, peak(x), 12);
  for (const at of PLAYED) scrape.forEach((v, i) => { x[Math.round(at * SR) + i]! += v; });
  near(strums(x, 512, { clickHz }), PLAYED);
});

test('samples that are not numbers do not stop it', () => {
  const x = playing();
  x.fill(NaN, Math.round(0.8 * SR), Math.round(0.81 * SR));
  near(strums(x).filter((t) => t > 1), PLAYED.slice(1));
});

test('after reset it counts from the first sample again', () => {
  const d = new StrumDetector({ sampleRate: SR }), out: number[] = [];
  d.push(playing(), () => {});
  d.reset();
  d.push(playing(), (t) => out.push(t));
  assert.deepEqual(out, strums(playing()));
});
