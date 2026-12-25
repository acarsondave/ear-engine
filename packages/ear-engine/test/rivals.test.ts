import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrumDecider, StrumListener, targetFromName, voicingFromFrets, type StrumEvidence } from '../src/index.js';
import { ownNoteSilent } from '../src/chords/rivals.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

// A bigger chord (Fmaj7 is Am plus an F) only stands in the way of the smaller one when its added note sounds.

const SR = 44100;
const AM = [-1, 0, 2, 2, 1, 0], FMAJ7 = [-1, -1, 3, 2, 1, 0], D = [-1, -1, 0, 2, 3, 2], D7 = [-1, -1, 0, 2, 1, 2];

function heard(frets: readonly number[], seed: number): StrumEvidence[] {
  const strings = voicingFromFrets(frets).map((m, i) => concat(new Float32Array(Math.round(i * 0.012 * SR)), pluck(440 * 2 ** ((m - 69) / 12), 1.3, SR, seed + m, 0.9985).x));
  const len = Math.max(...strings.map((p) => p.length));
  const strum = mix(...strings.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * 0.3);
  const l = new StrumListener({ sampleRate: SR });
  return chunks(concat(noise(0.4, SR, 0.002, 5), strum), 1024).flatMap((c) => l.push(c)).filter((e) => !e.sustain);
}
const any = (n: string) => targetFromName(n, { anyVoicing: true });
/** The windows long enough for the rule to act on. */
const long = (evs: StrumEvidence[]) => {
  const windows = evs.filter((e) => e.windowSec >= 0.15);
  assert.ok(windows.length, 'no window long enough');
  return windows;
};
const open = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map(any);
function decide(name: string, pool: ReturnType<typeof any>[], evs: StrumEvidence[]) {
  const d = new StrumDecider(targetFromName(name), { pool });
  let v = null;
  for (const ev of evs) v ??= d.add(ev);
  return (v ?? d.finish()).verdict;
}

test('rivals: a bigger chord is ruled out when its added note is silent', () => {
  for (const seed of [11, 12, 13]) {
    for (const ev of long(heard(AM, seed))) assert.equal(ownNoteSilent(ev, any('Am'), any('Fmaj7')), true, `Am ${seed} ${ev.windowSec}`);
    for (const ev of long(heard(D, seed))) assert.equal(ownNoteSilent(ev, any('D'), any('D7')), true, `D ${seed} ${ev.windowSec}`);
  }
});

test('rivals: it stays when that note sounds, in every window', () => {
  for (const seed of [11, 12, 13]) {
    for (const ev of long(heard(FMAJ7, seed))) assert.equal(ownNoteSilent(ev, any('Am'), any('Fmaj7')), false, `Fmaj7 ${seed} ${ev.windowSec}`);
    for (const ev of long(heard(D7, seed))) assert.equal(ownNoteSilent(ev, any('D'), any('D7')), false, `D7 ${seed} ${ev.windowSec}`);
  }
});

test('rivals: only a chord that holds the whole target is ruled out', () => {
  const ev = long(heard(AM, 11)).at(-1)!;
  assert.equal(ownNoteSilent(ev, any('Am'), any('C')), false);
  assert.equal(ownNoteSilent(ev, any('Am'), any('Am')), false);
});

test('rivals: a plain Am is accepted with Fmaj7 in the pool', () => {
  for (const seed of [11, 15, 18]) assert.equal(decide('Am', [...open, any('Fmaj7')], heard(AM, seed)), 'accept', `seed ${seed}`);
});

test('rivals: ruling out the only rival still leaves the easier pool check', () => {
  for (const seed of [11, 15, 18]) assert.equal(decide('Am', [any('Am'), any('Fmaj7')], heard(AM, seed)), 'accept', `seed ${seed}`);
});

test('rivals: these six takes of a real Fmaj7 are not accepted as Am', () => {
  for (const seed of [11, 12, 13, 14, 15, 16]) assert.notEqual(decide('Am', [any('Am'), any('Fmaj7')], heard(FMAJ7, seed)), 'accept', `seed ${seed}`);
});
