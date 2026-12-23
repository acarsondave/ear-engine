import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChordVerifier, GUITAR_SHAPES, targetFromName, type VerifyEvent } from 'ear-engine';
import { rng } from '../src/corpus/dsp.js';
import { applyScene } from '../src/corpus/phone.js';
import { makeInstrument, OPEN_MIDI, renderStrumsDry, type StringSpec } from '../src/corpus/synth.js';

const NAMES = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'];

/** One clean strum of an open chord on guitar number `seed`, tuned `capo` semitones up (below zero: down). Was the first answer yes? */
function heard(name: string, seed: number, capo = 0): boolean {
  const fs = 44100, r = rng(seed), inst = makeInstrument(r, fs);
  const strings = GUITAR_SHAPES[name]!.map((f, s): StringSpec =>
    ({ midi: OPEN_MIDI[s]! + capo + Math.max(0, f), cents: 0, state: f < 0 ? 'skipped' : 'ring', vel: 1, fret: Math.max(0, f) }));
  const dry = renderStrumsDry([{ t: 0.4, down: true, spreadSec: 0.01, amp: 0.5, strings, label: '' }], 1.4, fs, inst, seed);
  const x = applyScene(dry, inst.bodyIR, null, fs, r);
  const pool = NAMES.map((n) => targetFromName(n, { anyVoicing: true, capo }));
  const v = new ChordVerifier({ sampleRate: fs, target: targetFromName(name, { capo }), pool });
  const out: VerifyEvent[] = [];
  for (let at = 0; at < x.length; at += 1024) out.push(...v.push(x.subarray(at, at + 1024)));
  out.push(...v.flush());
  return out.flatMap((e) => (e.type === 'verdict' && e.source === 'strike' ? [e.verdict] : []))[0] === 'accept';
}

test('a clean open Em is heard as an Em, not refused as a C', () => {
  // An Em's G and E are also overtones of the C two octaves down, under any note the guitar has. While the fit could use that C,
  // the first answer was right for two of these twelve guitars.
  const right = Array.from({ length: 12 }, (_, i) => heard('Em', i + 1));
  assert.ok(right.filter(Boolean).length >= 8, `heard ${right.map(Number).join('')}`);
});

test('a guitar tuned a half step down is heard like any other', () => {
  const missed = ['Am', 'C', 'D', 'Dm', 'E', 'G'].flatMap((name) => [1, 2].flatMap((seed) => (heard(name, seed, -1) ? [] : [`${name} ${seed}`])));
  assert.ok(missed.length <= 1, `missed ${missed.join(', ')}`);
});
