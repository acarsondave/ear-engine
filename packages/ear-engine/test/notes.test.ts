import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NoteListener, decodeWav, midiToHz, resample, type HeardNote } from '../src/index.js';
import { chunks, clickInRoom, concat, mix, noise, pluck, struck, tone } from './synth.js';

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

/** A metronome's click. */
const click = Float32Array.from({ length: 0.03 * SR }, (_, i) => 0.25 * Math.exp(-i / (0.006 * SR)) * (Math.sin((2 * Math.PI * 2600 * i) / SR) + Math.sin((2 * Math.PI * 3900 * i) / SR)));

test('a metronome click just before or after a pluck does not hide the note', () => {
  const played = [0.5, 0.9, 1.3, 1.7, 2.1, 2.5];
  // Under about 40 ms before the pluck the two are one jump in the sound, and the note is stamped with the click's time.
  for (const midi of [45, 57, 69]) for (const [away, limit] of [[-0.05, 0.025], [-0.035, 0.045], [0.035, 0.025], [0.05, 0.025]] as const) {
    // The same note over and over: a repeat is only told from the old note ringing on by how much it grew when it was struck.
    const notes = played.map((t, i) => late(fade(pluck(midiToHz(midi), 0.4, SR, i + 1, 0.999).x, 0, 0.02), t)), clicks = played.map((t) => late(click, t + away));
    const got = hear(mix(room(3.1), ...notes, ...clicks), SR), what = `note ${midi}, clicks ${away * 1000} ms from the plucks`;
    assert.deepEqual(names(got), played.map(() => midi), what);
    got.forEach((n, i) => assert.ok(Math.abs(n.at - played[i]!) < limit, `${what}: at ${n.at.toFixed(3)} s, played at ${played[i]} s`));
  }
});

test('nor does a click after a real pluck whose pitch takes a while to settle', () => {
  const file = 'scale-room.wav', x = resample(load(file), CLIP_SR, SR), { notes } = clips.find((c) => c.file === file)!, peak = x.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  for (const away of [0.05, 0.065]) assert.deepEqual(names(hear(mix(x, ...notes.map(([t]) => late(scaled(click, peak), t + away))), SR)), [57, 58, 60], `clicks ${away * 1000} ms after the plucks`);
});

const clickHz = [2600, 3900];
/** 16 clicks, one every 0.6 s, in a quiet room with nobody playing. */
const ticking = (sampleRate: number, ...how: [rt60: number, gain: number, clip?: number]): Float32Array => {
  const one = clickInRoom(how[0], sampleRate, how[1], how[2]), x = noise(11, sampleRate, 0.0004, 3);
  for (let k = 0; k < 16; k++) one.forEach((v, i) => { x[Math.round((0.5 + 0.6 * k) * sampleRate) + i]! += v; });
  return x;
};

test("the app's own click is not a note, in any room, loud or soft, nor from a speaker that distorts", () => {
  for (const sampleRate of [SR, 48000]) for (const rt60 of [0.15, 0.4, 0.8]) for (const [gain, clip] of [[0.02], [0.2], [0.2, 0.3], [0.2, 0.1]] as const) {
    const listener = new NoteListener({ sampleRate, clickHz }), what = `${sampleRate} Hz, echo ${rt60} s, gain ${gain}, cut off at ${clip}`;
    assert.deepEqual(names(hear(ticking(sampleRate, rt60, gain, clip), sampleRate, 512, listener)), [], what);
  }
});

test('without its tones a distorted click is named as a note a guitar has', () => {
  assert.ok(names(hear(ticking(48000, 0.15, 0.2, 0.1), 48000)).filter((midi) => midi === 88).length > 4);
});

test('a pitch higher than a guitar goes is not a note', () => {
  const at = (midi: number) => names(hear(mix(room(1.4), late(fade(tone(midiToHz(midi), 0.9, SR, 0.2), 0.005, 0.05), 0.4)), SR));
  assert.deepEqual([88, 91, 100].map(at), [[88], [], []]);
  assert.deepEqual(names(hear(ticking(SR, 0.4, 0.2), SR)), []);
});

test('notes on the click are still heard, also those with a partial on its tones', () => {
  const played = [0.5, 1.1, 1.7, 2.3], wet = clickInRoom(0.4, SR, 0.2);
  // The 8th partial of 64, the 4th and 6th of 76 and the 2nd and 3rd of 88 are within 60 Hz of 2600 and 3900.
  for (const midi of [40, 52, 64, 76, 88]) {
    const notes = played.map((t, i) => late(fade(pluck(midiToHz(midi), 0.5, SR, i + 1, 0.999).x, 0, 0.02), t));
    const x = mix(room(3.6), ...notes, ...played.map((t) => late(wet, t)));
    assert.deepEqual(names(hear(x, SR, 512, new NoteListener({ sampleRate: SR, clickHz }))), played.map(() => midi), `note ${midi}`);
  }
});

test('a string left ringing under the click is heard once, when it was plucked', () => {
  // A dead room, where the click stops short, and a speaker too small for the click, which adds tones of its own.
  for (const [rt60, clip] of [[0.15, Infinity], [0.4, 0.3]] as const) {
    const wet = clickInRoom(rt60, SR, 0.2, clip), ticks = [0.65, 1.2, 1.75, 2.3, 2.85, 3.4].map((t) => late(wet, t));
    for (const level of [0.3, 0.1]) for (const midi of [40, 50, 59, 64, 76, 78, 81, 86]) {
      const string = late(scaled(pluck(midiToHz(midi), 3.4, SR, midi, 0.999).x, level), 0.4);
      const got = hear(mix(room(4), string, ...ticks), SR, 512, new NoteListener({ sampleRate: SR, clickHz })), what = `note ${midi} at ${level}, ${rt60} s room`;
      assert.deepEqual(names(got), [midi], what);
      assert.ok(Math.abs(got[0]!.at - 0.4) < 0.03, `${what}: heard at ${got[0]!.at.toFixed(3)} s`);
    }
  }
});

test('the same note again is heard with the click just after it', () => {
  // People play a little ahead of a click. What it adds to the string says nothing about whether the string was picked again.
  const played = [0.5, 0.9, 1.3, 1.7, 2.1];
  for (const rt60 of [0.01, 0.4]) for (const away of [0.02, 0.04]) for (const level of [1, 0.3]) for (const midi of [48, 72, 76]) {
    const wet = clickInRoom(rt60, SR, 0.3), notes = played.map((t, i) => late(fade(scaled(pluck(midiToHz(midi), 0.4, SR, i + 1, 0.999).x, level), 0, 0.01), t));
    const got = hear(mix(room(2.8), ...notes, ...played.map((t) => late(wet, t + away))), SR, 512, new NoteListener({ sampleRate: SR, clickHz }));
    assert.deepEqual(names(got), played.map(() => midi), `note ${midi} at ${level}, click ${away * 1000} ms after, ${rt60} s room`);
  }
});

test('a click that comes before the note is named does not hide it', () => {
  const played = [0.5, 1.1, 1.7, 2.3], wet = clickInRoom(0.4, SR, 0.2);
  for (const away of [0.08, 0.12]) for (const midi of [45, 57, 64, 69]) {
    const notes = played.map((t, i) => late(fade(scaled(pluck(midiToHz(midi), 0.5, SR, i + 1, 0.999).x, 0.3), 0, 0.02), t));
    const got = hear(mix(room(3.6), ...notes, ...played.map((t) => late(wet, t + away))), SR, 512, new NoteListener({ sampleRate: SR, clickHz }));
    assert.deepEqual(names(got), played.map(() => midi), `note ${midi}, click ${away * 1000} ms after`);
    got.forEach((n, i) => assert.ok(Math.abs(n.at - played[i]!) < 0.03, `note ${midi}, click ${away * 1000} ms after: ${n.at.toFixed(3)} s for ${played[i]} s`));
  }
});

test('a soft note just before a louder one that shares its overtones does not take its start', () => {
  // The first string already sounds some of the second note's partials, so that note grew at both plucks, and most at the first.
  for (const [first, second] of [[40, 52], [40, 59], [45, 57], [50, 62]] as const) for (const gap of [0.075, 0.09]) {
    const soft = late(scaled(pluck(midiToHz(first), gap, SR, 1, 0.999).x, 0.1), 0.4), loud = late(pluck(midiToHz(second), 0.7, SR, 2, 0.999).x, 0.4 + gap);
    const got = hear(mix(room(1.6), soft, loud), SR), name = `${first} then ${second} after ${gap * 1000} ms`;
    assert.deepEqual(names(got), [second], name);
    assert.ok(Math.abs(got[0]!.at - 0.4 - gap) < 0.03, `${name}: ${got[0]!.at.toFixed(3)} s`);
  }
});

test('a loud click in an echoing room 0.2 s after each note takes none of them', () => {
  const x = resample(load('scale-room.wav'), CLIP_SR, SR), peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), click = clickInRoom(0.8, SR, 4 * peak);
  const { notes } = clips.find((c) => c.file === 'scale-room.wav')!;
  const got = hear(mix(x, ...notes.map(([at]) => late(click, at + 0.22))), SR, 512, new NoteListener({ sampleRate: SR, clickHz }));
  assert.deepEqual(names(got), notes.map(([, midi]) => midi));
});

test('a click it cannot tell from a string is refused', () => {
  for (const hz of [[1000, 1500], [1400], [NaN]]) assert.throws(() => new NoteListener({ sampleRate: SR, clickHz: hz }), /clickHz must be over 1400 Hz/);
});

test('a click tone too high for the sample rate hides no note', () => {
  // At 8 kHz there is no 4500 Hz: looking for it finds what sounds at 3500 Hz, here a whistle.
  const rate = 8000, x = mix(room(1.3), late(scaled(pluck(midiToHz(45), 0.6, SR, 2, 0.999).x, 0.3), 0.5), tone(3500, 1.3, SR, 0.03, 1));
  assert.deepEqual(names(hear(resample(x, SR, rate), rate, 512, new NoteListener({ sampleRate: rate, clickHz: [2600, 4500] }))), [45]);
});

test('two strings left ringing are not a third, low note', () => {
  // E4 and the A4 a fourth above repeat together at the period of an A2 that nobody played.
  const e = pluck(midiToHz(64), 1.6, SR, 5, 0.999).x, a = pluck(midiToHz(69), 1.2, SR, 9, 0.999).x;
  const got = names(hear(mix(room(2.2), late(e, 0.4), late(a, 0.8)), SR));
  assert.deepEqual(got, [64, 69]);
});

test('one string whose own partials are weak is not two higher ones', () => {
  // Its 2nd and 3rd partials are 21 dB over the 1st, as on some strings of an acoustic: an octave and a twelfth up, alone, would sound much the same.
  for (const midi of [57, 60, 64, 67]) {
    const string = struck(midiToHz(midi), [-21, 0, 0, -21, -21, -6, -21, -12, -12, -21], 1.1, SR, 0.5);
    assert.deepEqual(names(hear(mix(room(1.6), late(string, 0.4)), SR)), [midi], `note ${midi}`);
  }
});

test('the thump of a pluck is not a note under the string', () => {
  // The pick and the body of an acoustic: a low sound an octave, a twelfth or two octaves under the string, for the first 0.1 s.
  for (const [times, levels] of [[2, [-3, -15]], [3, [3, -9]], [4, [6, -20]]] as const) for (const midi of [57, 60, 64]) {
    const string = struck(midiToHz(midi), [0, -6, -12, -14, -24], 1.1, SR, 0.5), thump = struck(midiToHz(midi) / times, levels, 0.8, SR, 0.05);
    assert.deepEqual(names(hear(mix(room(1.6), late(string, 0.4), late(thump, 0.4)), SR)), [midi], `note ${midi}, thump ${times} times lower`);
  }
});

test('a dark string too high to be a thump is named as soon as any other', () => {
  const string = struck(midiToHz(64), [0, -3], 1.1, SR, 0.5);
  let fed = 0, told = Infinity;
  const listener = new NoteListener({ sampleRate: SR });
  for (const c of chunks(mix(room(1.6), late(string, 0.4)), 128)) {
    fed += c.length;
    listener.push(c, () => (told = Math.min(told, fed / SR - 0.4)));
  }
  assert.ok(told < 0.12, `${told} s`);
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

/** Strings plucked one after the other, each damped by the next; `midi` may fall between two notes. */
const plucked = (...midi: number[]) => mix(room(0.6 + 0.5 * midi.length), ...midi.map((m, i) => late(fade(struck(midiToHz(m), [0, -6, -12, -14, -24], 0.48, SR, 0.5), 0, 0.03), 0.4 + 0.5 * i)));

test('on a guitar tuned sharp or flat as a whole, a string a little further off is still its note', () => {
  assert.deepEqual(names(hear(plucked(45.46), SR)), [], 'alone, 46 cents sharp could be either note');
  assert.deepEqual(names(hear(plucked(50.28, 48.28, 50.28, 45.46), SR)), [50, 48, 50, 45]);
  assert.deepEqual(names(hear(plucked(49.72, 47.72, 49.72, 44.54), SR)), [50, 48, 50, 45]);
});

test('a guitar halfway between two tunings, or strings that disagree, teach it nothing', () => {
  assert.deepEqual(names(hear(plucked(50.48, 48.5, 50.52, 45.5, 50.48), SR)), []);
  assert.deepEqual(names(hear(plucked(50.35, 47.65, 50, 45.46), SR)), [50, 48, 50]);
});

test('strings tuned sharp and flat by turns are no tuning to go by', () => {
  // Their average is a little sharp, and would make the last string's pitch, which could be either note, the lower one.
  assert.deepEqual(names(hear(plucked(50.3, 47.85, 50.3, 47.85, 45.46), SR)), [50, 48, 50, 48]);
});

test('vibrato on a guitar tuned sharp does not swing the note between two names', () => {
  // The last note is pushed up 50 cents and let back, five times a second: to 78 cents over its semitone.
  const shaken = new Float32Array(Math.round(1.6 * SR));
  let phase = 0;
  for (let i = 0; i < shaken.length; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * midiToHz(57.28 + (0.5 * (1 - Math.cos(2 * Math.PI * 5 * Math.max(0, t - 0.3)))) / 2)) / SR;
    for (let k = 1; k <= 5; k++) shaken[i]! += (0.3 / k) * Math.min(1, t / 0.002) * Math.exp(-t / 1.2) * Math.sin(k * phase + k);
  }
  const got = names(hear(mix(room(3.8), plucked(50.28, 48.28, 50.28), late(shaken, 1.95)), SR));
  assert.deepEqual(got.slice(0, 4), [50, 48, 50, 57]);
  assert.ok(got.length <= 5, got.join(' '));
});

test('reset forgets the tuning', () => {
  const listener = new NoteListener({ sampleRate: SR });
  hear(plucked(50.28, 48.28, 50.28), SR, 512, listener);
  listener.reset();
  assert.deepEqual(names(hear(plucked(45.46), SR, 512, listener)), []);
});

test('a string struck again while it moves counts again, though its pitch slides at first', () => {
  // From 35 cents sharp to 35 flat over the first quarter of a second: about 16 cents in any 6 frames.
  const sliding = new Float32Array(Math.round(0.8 * SR));
  let phase = 0;
  for (let i = 0; i < sliding.length; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * midiToHz(50.35 - 2.8 * Math.min(t, 0.25))) / SR;
    for (let k = 1; k <= 5; k++) sliding[i]! += (0.3 / k) * Math.min(1, t / 0.002) * Math.exp(-t / 0.5) * Math.sin(k * phase + k);
  }
  assert.deepEqual(names(hear(mix(room(1.8), late(struck(midiToHz(50), [0, -6, -12, -14, -24], 0.6, SR, 0.5), 0.4), late(sliding, 1)), SR)), [50, 50]);
});

test('says how far out of tune the string is, by the tuning it is given', () => {
  const x = mix(room(1.4), late(fade(tone(midiToHz(60) * 2 ** (-20 / 1200), 0.9, SR, 0.2), 0.005, 0.05), 0.4));
  assert.ok(Math.abs(hear(x, SR)[0]!.cents + 20) < 2);
  assert.ok(Math.abs(hear(x, SR, 512, new NoteListener({ sampleRate: SR, a4Hz: 440 * 2 ** (-20 / 1200) }))[0]!.cents) < 2);
});

test('one broken sample (NaN, infinity) neither hides the notes after it nor makes notes of talking', () => {
  for (const file of ['twice.wav', 'fast.wav', 'talk.wav']) {
    const x = load(file), want = names(hear(x, CLIP_SR));
    for (const bad of [NaN, Infinity, -Infinity]) assert.deepEqual(names(hear(x.map((v, i) => (i === 1000 ? bad : v)), CLIP_SR)), want, `${file}, ${bad}`);
  }
});

test('reset forgets the last note and starts the clock again', () => {
  const x = load('scale-room.wav'), listener = new NoteListener({ sampleRate: CLIP_SR }), first = hear(x, CLIP_SR, 512, listener);
  listener.reset();
  assert.deepEqual(hear(x, CLIP_SR, 512, listener), first);
});
