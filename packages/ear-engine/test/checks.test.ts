import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPitch, checkInterval, stableNoteStatus, StableNoteDetector, TargetHoldTracker, type PitchFrame } from '../src/index.js';

const fr = (time: number, midiFloat: number | null, confidence = 0.95): PitchFrame => ({
  time, midiFloat, hz: midiFloat === null ? null : 440 * 2 ** ((midiFloat - 69) / 12), confidence, rms: 0.1,
  abstain: midiFloat === null ? 'aperiodic' : null,
});
const run = (from: number, to: number, f: (t: number) => number | null, dt = 0.0116) => {
  const out: PitchFrame[] = [];
  for (let t = from; t <= to; t += dt) out.push(fr(t, f(t)));
  return out;
};

test('checkPitch: exact octave, tolerance edges, octave-agnostic mode, abstain', () => {
  assert.equal(checkPitch(fr(0, 69.2), { midi: 69 }, { toleranceCents: 25 }).verdict, 'match');
  assert.equal(checkPitch(fr(0, 69.3), { midi: 69 }, { toleranceCents: 25 }).verdict, 'miss');
  // a voice an octave down: wrong for an exact target, right for pitch-class
  assert.equal(checkPitch(fr(0, 57.1), { midi: 69 }).verdict, 'miss');
  const pc = checkPitch(fr(0, 57.1), { pitchClass: 9 });
  assert.equal(pc.verdict, 'match');
  assert.equal(pc.octaveShift, -1);
  assert.ok(Math.abs(pc.centsOff! - 10) < 1e-6);
  assert.equal(checkPitch(fr(0, 70), { pitchClass: 9 }, { toleranceCents: 50 }).verdict, 'miss');
  const ab = checkPitch(fr(0, null), { midi: 69 });
  assert.deepEqual([ab.verdict, ab.centsOff, ab.reason], ['abstain', null, 'aperiodic']);
  assert.equal(checkPitch(fr(0, 69, 0.4), { midi: 69 }, { minConfidence: 0.7 }).verdict, 'abstain');
});

test('checkInterval: a major third sung 30 cents flat is within 50 but not 20', () => {
  assert.equal(checkInterval(60, 63.7, 4, 50).match, true);
  assert.equal(checkInterval(60, 63.7, 4, 20).match, false);
  assert.ok(Math.abs(checkInterval(60, 63.7, 4).centsOff + 30) < 1e-6);
});

test('stable note: steady passes, vibrato +-60c fails, patchy voicing fails', () => {
  const steady = run(0, 0.35, () => 60.08);
  const s = stableNoteStatus(steady);
  assert.equal(s.stable, true);
  assert.equal(s.midi, 60);
  assert.ok(Math.abs(s.centsFromNearest! - 8) < 0.5);
  const vib = stableNoteStatus(run(0, 0.35, (t) => 60 + 0.6 * Math.sin(2 * Math.PI * 6 * t)));
  assert.deepEqual([vib.stable, vib.reason], [false, 'unsteady']);
  const patchy = stableNoteStatus(run(0, 0.35, (t) => (Math.floor(t / 0.0116) % 2 ? null : 60)));
  assert.deepEqual([patchy.stable, patchy.reason], [false, 'too-much-abstention']);
  assert.equal(stableNoteStatus(run(0, 0.1, () => 60)).reason, 'window-short');
});

test('StableNoteDetector (streaming) becomes stable after the window fills, and drops on a jump', () => {
  const d = new StableNoteDetector({ windowSec: 0.3 });
  const states = [...run(0, 0.5, () => 64), ...run(0.51, 0.9, () => 67)].map((f) => d.push(f));
  const at = (t: number) => states[Math.round(t / 0.0116)]!;
  assert.equal(at(0.1).stable, false);
  assert.equal(at(0.4).stable, true);
  assert.equal(at(0.4).midi, 64);
  assert.equal(at(0.6).stable, false, 'mixed window must not be stable');
  assert.equal(at(0.89).midi, 67);
});

test('TargetHoldTracker: achieved after holdSec on target; wrong note or one dropout resets', () => {
  const t = new TargetHoldTracker({ midi: 62 }, { toleranceCents: 30, holdSec: 0.5, windowSec: 0.2 });
  const states = run(0, 1.2, () => 62.1).map((f) => t.push(f));
  const first = states.findIndex((s) => s.state === 'achieved');
  assert.ok(first > 0 && states[first]!.heldSec >= 0.5);
  assert.equal(states[10]!.state, 'idle'); // window not yet full
  const t2 = new TargetHoldTracker({ midi: 62 }, { toleranceCents: 30, holdSec: 0.5, windowSec: 0.2 });
  const wrong = run(0, 1.2, () => 63).map((f) => t2.push(f));
  assert.ok(wrong.every((s) => s.state !== 'achieved'));
  const t3 = new TargetHoldTracker({ midi: 62 }, { toleranceCents: 30, holdSec: 0.5, windowSec: 0.2 });
  const drop = [...run(0, 0.8, () => 62), ...run(0.81, 1.1, () => null)].map((f) => t3.push(f));
  assert.equal(drop[drop.length - 1]!.state, 'idle');
});
