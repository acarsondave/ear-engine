import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeldNotes, midiToHz, type HeldNote } from '../src/index.js';
import { chunks, concat, lcg, struck } from './synth.js';

const SR = 48_000;
/** A voice: harmonics on a pitch that drifts a few cents at random, 12 times a second, and swells in. */
function sung(midi: number, sec: number, sr = SR, seed = 3, cents = 14): Float32Array {
  const r = lcg(seed), x = new Float32Array(Math.round(sec * sr)), every = Math.round(sr / 12);
  let phase = 0, from = 0, to = 0;
  for (let i = 0; i < x.length; i++) {
    if (i % every === 0) { from = to; to = (r() * 2 - 1) * cents; }
    const c = from + (to - from) * ((i % every) / every);
    phase += (2 * Math.PI * midiToHz(midi + c / 100)) / sr;
    const level = 0.15 * Math.min(1, i / sr / 0.12);
    for (let k = 1; k <= 5; k++) x[i]! += (level / k) * Math.sin(k * phase);
  }
  return x;
}
const string = (midi: number, sec: number, sr = SR) => struck(midiToHz(midi), [0, -6, -12, -18], sec, sr, 0.8);
const quiet = (sec: number, sr = SR) => new Float32Array(Math.round(sec * sr));

/** Every note held for `least` seconds, as it stood when it ended. */
function hold(x: Float32Array, sampleRate = SR, block = 1024, least = 0.4): HeldNote[] {
  const h = new HeldNotes({ sampleRate }), seen: Readonly<HeldNote>[] = [];
  for (const c of chunks(x, block)) h.push(c, (s) => { if (s.note && seen.at(-1) !== s.note) seen.push(s.note); });
  return seen.filter((n) => n.sec >= least).map((n) => ({ ...n }));
}

test('a sung note and a plucked one are each heard once, and told apart', () => {
  const notes = hold(concat(quiet(0.3), sung(50, 1.2), quiet(0.4), string(57, 1.2), quiet(0.3)));
  assert.deepEqual(notes.map((n) => [Math.round(n.midi), n.by]), [[50, 'voice'], [57, 'string']]);
});

test('the start of a note is when it began, not when it was believed', () => {
  const [note] = hold(concat(quiet(0.5), string(57, 1.2)));
  assert.ok(Math.abs(note!.start - 0.5) < 0.06, `${note!.start}`);
});

test('block size changes nothing', () => {
  const x = concat(quiet(0.2), sung(52, 1), quiet(0.3), string(59, 1));
  assert.deepEqual(hold(x, SR, 128), hold(x, SR, 4096));
});

test('it reads the same at 44.1 kHz', () => {
  const notes = hold(concat(quiet(0.3, 44_100), sung(50, 1.2, 44_100), quiet(0.4, 44_100), string(57, 1.2, 44_100)), 44_100);
  assert.deepEqual(notes.map((n) => [Math.round(n.midi), n.by]), [[50, 'voice'], [57, 'string']]);
});

test('singing the interval without a breath gives two notes', () => {
  assert.deepEqual(hold(concat(sung(50, 1), sung(57, 1, SR, 5))).map((n) => Math.round(n.midi)), [50, 57]);
});

test('the same string picked twice is two notes', () => {
  assert.equal(hold(concat(quiet(0.2), string(57, 0.9), string(57, 0.9))).length, 2);
});

test('a string struck on the pitch just sung is its own note, when a string is waited for', () => {
  const x = concat(quiet(0.2), sung(50, 0.9), quiet(0.05), string(50, 0.9)), heard = (expectString: boolean) => {
    const h = new HeldNotes({ sampleRate: SR }), seen = new Set<unknown>();
    h.expectString = expectString;
    for (const c of chunks(x, 1024)) h.push(c, (s) => { if (s.note) seen.add(s.note); });
    return seen.size;
  };
  assert.deepEqual([heard(true), heard(false)], [2, 1]);
});

test('silence and noise hold nothing', () => {
  const r = lcg(9);
  assert.deepEqual(hold(quiet(1)), []);
  assert.deepEqual(hold(new Float32Array(SR * 2).map(() => (r() * 2 - 1) * 0.1)), []);
});

test('reset forgets the note', () => {
  const h = new HeldNotes({ sampleRate: SR });
  let note: unknown = null;
  h.push(string(57, 0.8), (s) => { note = s.note; });
  assert.ok(note);
  h.reset();
  h.push(quiet(0.1), (s) => { note = s.note; });
  assert.equal(note, null);
});
