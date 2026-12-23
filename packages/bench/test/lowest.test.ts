import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChordVerifier, GUITAR_SHAPES, targetFromName, type VerifyEvent } from 'ear-engine';
import { rng } from '../src/corpus/dsp.js';
import { applyScene } from '../src/corpus/phone.js';
import { makeInstrument, OPEN_MIDI, renderStrumsDry, type StringSpec } from '../src/corpus/synth.js';

test('a clean open Em is heard as an Em, not refused as a C', () => {
  // An Em's G and E are also overtones of the C two octaves down, under any note the guitar has. While the fit could use that C,
  // the first answer was right for two of these twelve guitars.
  const fs = 44100, pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const heard = Array.from({ length: 12 }, (_, i) => {
    const seed = i + 1, r = rng(seed), inst = makeInstrument(r, fs);
    const strings = GUITAR_SHAPES.Em!.map((fret, s): StringSpec => ({ midi: OPEN_MIDI[s]! + fret, cents: 0, state: 'ring', vel: 1, fret }));
    const dry = renderStrumsDry([{ t: 0.4, down: true, spreadSec: 0.01, amp: 0.5, strings, label: '' }], 1.4, fs, inst, seed);
    const x = applyScene(dry, inst.bodyIR, null, fs, r), v = new ChordVerifier({ sampleRate: fs, target: targetFromName('Em'), pool });
    const out: VerifyEvent[] = [];
    for (let at = 0; at < x.length; at += 1024) out.push(...v.push(x.subarray(at, at + 1024)));
    out.push(...v.flush());
    const first = out.flatMap((e) => (e.type === 'verdict' && e.source === 'strike' ? [e.verdict] : []))[0];
    return first === 'accept';
  });
  assert.ok(heard.filter(Boolean).length >= 8, `heard ${heard.map(Number).join('')}`);
});
