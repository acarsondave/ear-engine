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

import { checkSungInterval, CHECK_PROFILES } from '../src/index.js';

test('checkSungInterval: octave and direction are verified in exact mode', () => {
  // root C4 (60), target a fifth up = G4 (67)
  const ok = checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 67.2 });
  assert.deepEqual([ok.verdict, ok.directionOk, ok.octaveShift, ok.reason], ['match', true, 0, null]);
  // right note, an octave low: wrong-octave (this is the case a pitch-class-only check accepts)
  const low = checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 55.1 });
  assert.deepEqual([low.verdict, low.reason, low.octaveShift], ['miss', 'wrong-octave', -1]);
  // a fifth DOWN instead of up (F3 5 semitones... G3 = 55 is also 5 below C4): wrong direction
  const down = checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 53 });
  assert.equal(down.reason, 'wrong-direction');
  // descending target
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: -5, sungMidiFloat: 55 }).verdict, 'match');
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: -5, sungMidiFloat: 65 }).reason, 'wrong-direction');
  // P8 up but the singer repeated the root: right note, an octave low
  assert.equal(checkSungInterval({ rootMidi: 57, semitones: 12, sungMidiFloat: 57.1 }).reason, 'wrong-octave');
  assert.equal(checkSungInterval({ rootMidi: 57, semitones: 12, sungMidiFloat: 69.3 }).verdict, 'match');
  // plain intonation miss and abstain
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 67.8 }).reason, 'off-pitch');
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: null }).verdict, 'abstain');
  // unison: no direction
  const u = checkSungInterval({ rootMidi: 60, semitones: 0, sungMidiFloat: 60.1 });
  assert.deepEqual([u.verdict, u.directionOk], ['match', null]);
});

test('checkSungInterval: register-free accepts any octave but reports it; tolerance is respected', () => {
  const r = checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 79.1 }, { octave: 'register-free' });
  assert.deepEqual([r.verdict, r.octaveShift, r.directionOk], ['match', 1, null]);
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 67.4 }, { toleranceCents: 30 }).verdict, 'miss');
  assert.equal(checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat: 67.4 }, { toleranceCents: CHECK_PROFILES.voice.toleranceCents }).verdict, 'match');
});

test("checkSungInterval: 'direction' mode accepts the target in another octave only on the correct side of the root", () => {
  const d = (semitones: number, sung: number) => checkSungInterval({ rootMidi: 60, semitones, sungMidiFloat: sung }, { octave: 'direction' });
  assert.equal(d(7, 67.1).verdict, 'match'); // the target itself
  const up = d(7, 79.1); // a fifth up, an octave higher
  assert.deepEqual([up.verdict, up.octaveShift], ['match', 1]);
  const below = d(7, 55); // the same note name BELOW the root: that is a fourth down
  assert.deepEqual([below.verdict, below.reason, below.directionOk], ['miss', 'wrong-direction', false]);
  assert.equal(d(-5, 55).verdict, 'match');
  assert.equal(d(-5, 43.2).verdict, 'match'); // an octave lower still descends
  assert.equal(d(-5, 67).reason, 'wrong-direction');
  assert.equal(d(7, 68.2).reason, 'off-pitch');
  assert.equal(d(0, 72.1).verdict, 'match'); // unison in any octave
});

test('voice profile: +-60c vibrato around the target is achieved; guitar profile rejects it; grace forgives a short dropout but not a wrong note', () => {
  const vib = (t: number) => 62 + 0.6 * Math.sin(2 * Math.PI * 5.5 * t);
  const v = new TargetHoldTracker({ midi: 62 }, CHECK_PROFILES.voice);
  assert.ok(run(0, 1.5, vib).map((f) => v.push(f)).some((s) => s.state === 'achieved'));
  const g = new TargetHoldTracker({ midi: 62 }, CHECK_PROFILES.guitar);
  assert.ok(run(0, 1.5, vib).map((f) => g.push(f)).every((s) => s.state !== 'achieved'));
  const opts = { ...CHECK_PROFILES.voice, holdSec: 0.6 };
  const withDrop = (bad: number | null) => {
    const t = new TargetHoldTracker({ midi: 62 }, opts);
    const fr = [...run(0, 0.5, () => 62), ...run(0.51, 0.55, () => bad), ...run(0.56, 1.4, () => 62)];
    return fr.map((f) => t.push(f));
  };
  assert.equal(withDrop(null).at(-1)!.state, 'achieved');
  assert.ok(withDrop(null).some((s) => s.state === 'holding' && s.heldSec > 0.5), 'dropout did not reset heldSec');
  const t = new TargetHoldTracker({ midi: 62 }, opts);
  const states = [...run(0, 0.5, () => 62), ...run(0.51, 0.7, () => 65), ...run(0.71, 0.95, () => 62)].map((f) => t.push(f));
  assert.notEqual(states.at(-1)!.state, 'achieved', 'a confident wrong note resets the hold');
});
