import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NoteListener, decodeWav, midiToHz, resample, type HeardNote } from '../src/index.js';
import { chunks, concat, mix, noise, pluck, tone } from './synth.js';

// Real playing, a few seconds each: fixtures/notes/notes.json says where each clip comes from and what was played.
const dir = fileURLToPath(new URL('../../../../fixtures/notes/', import.meta.url));
const clips = JSON.parse(readFileSync(dir + 'notes.json', 'utf8')) as { file: string; notes: [at: number, midi: number][] }[];
const CLIP_SR = 22050;
const load = (file: string): Float32Array => {
  const w = decodeWav(readFileSync(dir + file));
  assert.equal(w.sampleRate, CLIP_SR);
  return w.channels[0]!;
};

type Heard = HeardNote & { heardAt: number };
function hear(x: Float32Array, sampleRate: number, block = 512, listener = new NoteListener({ sampleRate })): Heard[] {
  const out: Heard[] = [];
  let fed = 0;
  for (const c of chunks(x, block)) {
    fed += c.length;
    listener.push(c, (n) => out.push({ ...n, heardAt: fed / sampleRate }));
  }
  return out;
}
const names = (notes: Heard[]): number[] => notes.map((n) => n.midi);
const scaled = (x: Float32Array, by: number): Float32Array => x.map((v) => v * by);
/** A string plucked after 0.4 s of a quiet room. */
const SR = 44100;
const room = (sec: number, seed = 3): Float32Array => noise(sec, SR, 0.0004, seed);
const late = (x: Float32Array, sec: number): Float32Array => concat(new Float32Array(Math.round(sec * SR)), x);
const fade = (x: Float32Array, inSec: number, outSec: number): Float32Array => x.map((v, i) => v * Math.min(1, inSec ? i / (inSec * SR) : 1, (x.length - i) / (outSec * SR)));

for (const { file, notes } of clips) {
  test(`real playing, ${file}: each note once, when it was played, and nothing else`, () => {
    const got = hear(load(file), CLIP_SR);
    assert.deepEqual(names(got), notes.map(([, midi]) => midi));
    got.forEach((n, i) => assert.ok(Math.abs(n.at - notes[i]![0]) < 0.07, `note ${i + 1} at ${n.at.toFixed(3)} s, played at ${notes[i]![0]} s`));
  });
}

test('a struck note is reported within 0.17 s of being played, or 0.33 s if its pitch wobbles at first', () => {
  // The two scale clips come from a microphone in the room: some of their notes take 0.1 to 0.2 s to settle on a pitch.
  const limits = { 'fast.wav': 0.17, 'twice.wav': 0.17, 'scale-soft.wav': 0.33, 'scale-room.wav': 0.33 };
  for (const [file, limit] of Object.entries(limits))
    for (const n of hear(load(file), CLIP_SR)) assert.ok(n.heardAt - n.at < limit, `${file}: ${n.midi} took ${(n.heardAt - n.at).toFixed(3)} s`);
});

test('the notes do not depend on the block size', () => {
  for (const file of ['scale-room.wav', 'fast.wav', 'bend.wav']) {
    const x = load(file), want = hear(x, CLIP_SR, 128).map(({ midi, cents, at }) => ({ midi, cents, at }));
    for (const block of [441, 4096, x.length]) assert.deepEqual(hear(x, CLIP_SR, block).map(({ midi, cents, at }) => ({ midi, cents, at })), want, `${file} in blocks of ${block}`);
  }
});

test('the same notes at every sample rate from 8 to 192 kHz', () => {
  const x = load('twice.wav');
  for (const rate of [8000, 16000, 32000, 44100, 48000, 88200, 96000, 192000]) assert.deepEqual(names(hear(resample(x, CLIP_SR, rate), rate)), [71, 71, 69], `${rate} Hz`);
});

test('a quiet mic hears what a loud one hears', () => {
  const x = load('scale-room.wav');
  for (const gain of [0.1, 0.25, 4]) assert.deepEqual(names(hear(scaled(x, gain), CLIP_SR)), [57, 58, 60], `gain ${gain}`);
});

test('steady noise 15 dB under the playing hides no note', () => {
  // A held pitch wobbles more the closer the noise is, and these soft notes have no clear attack to be read from.
  const x = load('scale-soft.wav'), rms = Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length), amp = rms * Math.sqrt(3) * 10 ** (-15 / 20);
  for (const seed of [1, 2, 3, 4, 5, 6]) assert.deepEqual(names(hear(mix(x, noise(x.length / CLIP_SR, CLIP_SR, amp, seed)), CLIP_SR)), [50, 52, 54], `seed ${seed}`);
});

test('listening may start while a string rings: that note is not reported, the next one is', () => {
  // As in a scale: the ringing string is let go as the next note is played.
  const ringing = pluck(midiToHz(52), 2, SR, 5, 0.999).x.subarray(Math.round(0.5 * SR), Math.round(0.81 * SR)), next = late(pluck(midiToHz(57), 0.9, SR, 6, 0.999).x, 0.3);
  for (const gain of [1, 0.03]) assert.deepEqual(names(hear(scaled(mix(room(1.5), fade(ringing, 0, 0.02), scaled(next, 0.6)), gain), SR)), [57], `gain ${gain}`);
});

test('two strings left ringing are not a third, low note', () => {
  // E4 and the A4 a fourth above repeat together at the period of an A2 that nobody played.
  const e = pluck(midiToHz(64), 1.6, SR, 5, 0.999).x, a = pluck(midiToHz(69), 1.2, SR, 9, 0.999).x;
  const got = names(hear(mix(room(2.2), late(e, 0.4), late(a, 0.8)), SR));
  assert.deepEqual(got, [64, 69]);
});

test('a note without an attack is heard once its pitch has held, and stamped where that began', () => {
  // The second note swells in as the first dies away: a slide or a hammer-on, with nothing struck.
  const x = mix(room(1.9), late(fade(tone(midiToHz(57), 0.7, SR, 0.15), 0.01, 0.08), 0.4), late(fade(tone(midiToHz(62), 0.7, SR, 0.2), 0.08, 0.05), 1.02));
  const got = hear(x, SR);
  assert.deepEqual(names(got), [57, 62]);
  assert.ok(Math.abs(got[1]!.at - 1.06) < 0.06, `at ${got[1]!.at.toFixed(3)} s`);
});

test('a pitch halfway between two notes is neither', () => {
  const at = (midi: number) => names(hear(mix(room(1.4), late(fade(tone(midiToHz(midi), 0.9, SR, 0.2), 0.005, 0.05), 0.4)), SR));
  assert.deepEqual(at(60.5), []);
  assert.deepEqual(at(60.3), [60]);
});

test('says how far out of tune the string is, by the tuning it is given', () => {
  const x = mix(room(1.4), late(fade(tone(midiToHz(60) * 2 ** (-20 / 1200), 0.9, SR, 0.2), 0.005, 0.05), 0.4));
  assert.ok(Math.abs(hear(x, SR)[0]!.cents + 20) < 2);
  assert.ok(Math.abs(hear(x, SR, 512, new NoteListener({ sampleRate: SR, a4Hz: 440 * 2 ** (-20 / 1200) }))[0]!.cents) < 2);
});

test('reset forgets the last note and starts the clock again', () => {
  const x = load('scale-room.wav'), listener = new NoteListener({ sampleRate: CLIP_SR }), first = hear(x, CLIP_SR, 512, listener);
  listener.reset();
  assert.deepEqual(hear(x, CLIP_SR, 512, listener), first);
});
