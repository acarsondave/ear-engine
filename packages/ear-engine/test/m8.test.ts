import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrumDecider, DEFAULT_VERIFY, SAL_MIDI_MIN, SAL_NOTES, targetFromName, voicingFromFrets, GUITAR_SHAPES, type StrumEvidence, type ChordTarget, type VerifyOptions } from '../src/index.js';

const SR = 44100;
const hz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

// ---------------------------------------------------------------- decider: clear-margin accept, per-string gate, rejectFromCheckpoint

/** Hand-made post-NNLS evidence: `amps` = note activation by MIDI pitch (a plain `act` vector, no audio). */
function evidence(amps: Record<number, number>, checkpoint: number): StrumEvidence {
  const act = new Float64Array(SAL_NOTES);
  for (const [m, a] of Object.entries(amps)) act[Number(m) - SAL_MIDI_MIN] = a;
  return { onsetTime: 1, time: 1.2, windowSec: 0.2, checkpoint, cut: false, act, chroma: new Float64Array(12), residual: 0.05, noiseShare: 0.05, snrDb: 20, weak: false };
}
const POOL = ['Am', 'C', 'D', 'Em', 'G'];
const pool: ChordTarget[] = POOL.map((n) => targetFromName(n));
const C = targetFromName('C');
const cVoicing = voicingFromFrets(GUITAR_SHAPES['C']!); // x32010 = C3 E3 G3 C4 E4

/** Verdict names ("accept"/"reject"/null) per checkpoint 0..2 for one strum; stops at the first verdict. */
function run(amps: Record<number, number>, o: Partial<VerifyOptions> = {}): Array<string | null> {
  const d = new StrumDecider(C, { pool, stringVeto: false, ...o });
  const out: Array<string | null> = [];
  for (let cp = 0; cp < 3; cp++) { const v = d.add(evidence(amps, cp)); out.push(v ? v.verdict : null); if (v) break; }
  return out;
}
/** The plain accept paths are unreachable, so only the clear-margin accept can issue an accept. */
const CLEAR_ONLY: Partial<VerifyOptions> = { acceptAt: [2, 2, 2], poolAcceptAt: [2, 2, 2] };

/** C with the C4 string at `weak` of the others: the rescued quiet-string case. */
function cWithWeakString(weak: number): Record<number, number> {
  const amps: Record<number, number> = {};
  cVoicing.forEach((m, i) => { amps[m] = i === 3 ? weak : 1; });
  return amps;
}
/** C5 power chord (x35xxx): C3 + G3 only; the other C-chord strings (E3, C4, E4) are absent. */
const POWER_C: Record<number, number> = { 48: 1, 55: 0.7 };

test('verify: defaults carry the m8 clear-margin and checkpoint settings', () => {
  assert.equal(DEFAULT_VERIFY.rejectFromCheckpoint, 2);
  assert.equal(DEFAULT_VERIFY.poolClearMin, 0.1);
  assert.equal(DEFAULT_VERIFY.poolClearRatio, 10);
  assert.equal(DEFAULT_VERIFY.poolCleanFloor, 0.1);
  assert.equal(DEFAULT_VERIFY.poolCleanAbsent, 0.3);
  assert.equal(DEFAULT_VERIFY.poolCleanPcFloor, 0, 'the pitch-class check is opt-in (see DECISIONS M8)');
});

test('verify: clear-margin accept credits a clean spectrum with one quiet or absent string, from checkpoint 1', () => {
  for (const weak of [0.3, 0.1, 0.03, 0]) {
    assert.deepEqual(run(cWithWeakString(weak), CLEAR_ONLY), [null, 'accept'], `weak ${weak}`);
    assert.deepEqual(run(cWithWeakString(weak), { ...CLEAR_ONLY, poolClearMin: 0 }), [null, null, null], `weak ${weak}, clear-margin off`);
  }
});

test('verify: the C power chord (x35xxx) is NOT accepted as C; only the per-string gate stops it', () => {
  // the ungated clear-margin accept credits it (the m8 review's P2: coverage/foreign/contra are clean because the two notes it plays are C-chord notes)
  assert.deepEqual(run(POWER_C, { ...CLEAR_ONLY, poolCleanAbsent: 2 }), [null, 'accept'], 'precondition: without the gate the clear-margin accept fires');
  // 3 of the 5 voiced strings are absent (presence < poolCleanFloor): gated
  assert.deepEqual(run(POWER_C, CLEAR_ONLY), [null, null, null]);
  assert.deepEqual(run(POWER_C, {}), [null, null, null], 'with the default settings too');
});

test('verify: the gate counts absent strings against poolCleanFloor and poolCleanAbsent', () => {
  // one of five strings absent is < 0.3 x 5 -> accept; two of five is not (this is the C5 x355xx case: its two C-chord pitches are on 3 strings)
  const one = { 48: 1, 52: 1, 55: 1, 60: 1 }, two = { 48: 1, 52: 1, 55: 1 };
  assert.deepEqual(run(one, CLEAR_ONLY), [null, 'accept']);
  assert.deepEqual(run(two, CLEAR_ONLY), [null, null, null]);
  assert.deepEqual(run(two, { ...CLEAR_ONLY, poolCleanAbsent: 0.5 }), [null, 'accept'], 'the earlier 0.5 let two of five through');
});

test('verify: poolCleanPcFloor (opt-in) blocks a chord whose third/fifth pitch class is (nearly) missing', () => {
  const noFifth = { 48: 1, 52: 1, 55: 0.2, 60: 1, 64: 1 }; // the only G string quiet (presence ~0.2)
  assert.deepEqual(run(noFifth, CLEAR_ONLY), [null, 'accept'], 'default: one absent string passes');
  assert.deepEqual(run(noFifth, { ...CLEAR_ONLY, poolCleanPcFloor: 0.3 }), [null, null, null]);
  assert.deepEqual(run(cWithWeakString(0), { ...CLEAR_ONLY, poolCleanPcFloor: 0.3 }), [null, 'accept'], 'a missing string whose pitch class sounds elsewhere is fine');
});

test('verify: rejectFromCheckpoint holds a dominant-rival reject back until that checkpoint', () => {
  // G notes with strong C notes laid over them: rival G dominates, but C's own identity is not low enough for the plain reject
  const amps: Record<number, number> = {};
  for (const m of voicingFromFrets(GUITAR_SHAPES['G']!)) amps[m] = 1;
  for (const m of [48, 52, 60, 64]) amps[m] = (amps[m] ?? 0) + 0.6;
  assert.deepEqual(run(amps, { rejectFromCheckpoint: 1 }), [null, 'reject']);
  assert.deepEqual(run(amps, { rejectFromCheckpoint: 2 }), [null, null, 'reject']);
  assert.deepEqual(run(amps), [null, null, 'reject'], 'default is 2');
});
