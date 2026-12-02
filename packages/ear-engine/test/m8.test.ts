import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StrumDecider, DEFAULT_VERIFY, SAL_MIDI_MIN, SAL_NOTES, targetFromName, voicingFromFrets, GUITAR_SHAPES, type StrumEvidence, type ChordTarget, type VerifyOptions } from '../src/index.js';
import { StrumListener, DEFAULT_LISTENER } from '../src/chords/listener.js';
import { chunks, concat, lcg, mix, noise, pluck } from './synth.js';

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
  assert.equal(DEFAULT_VERIFY.poolCleanAbsent, 0.5);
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
  // two of five strings absent is still < 0.5 x 5 -> accept; three of five is not
  const two = { 48: 1, 52: 1, 55: 1 }, three = { 48: 1, 52: 1 };
  assert.deepEqual(run(two, CLEAR_ONLY), [null, 'accept']);
  assert.deepEqual(run(three, CLEAR_ONLY), [null, null, null]);
  assert.deepEqual(run(two, { ...CLEAR_ONLY, poolCleanAbsent: 0.4 }), [null, null, null], 'stricter fraction blocks two of five');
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

// ---------------------------------------------------------------- listener: mergeSec, mergeFlux

/** A strum of `notes` (MIDI): later strings `gap` s apart (+ up to `jit` s random per string), each string a decaying pluck. */
function strum(notes: number[], gap: number, jit: number, seed: number, amp: number, sec: number): Float32Array {
  const R = lcg(seed);
  const parts = notes.map((m, i) => concat(new Float32Array(Math.round((i * gap + R() * jit) * SR)), pluck(hz(m), sec, SR, 11 + m, 0.9985).x.map((v, k) => v * Math.min(1, k / (0.003 * SR)))));
  const len = Math.max(...parts.map((p) => p.length));
  return mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * amp);
}
/** Onset times of the strikes (checkpoint-0 events) the listener reports. */
function strikes(x: Float32Array, opts: Partial<typeof DEFAULT_LISTENER> = {}): number[] {
  const L = new StrumListener({ sampleRate: SR, ...opts });
  const on: number[] = [];
  for (const c of chunks(x, 1024)) for (const e of L.push(c)) if (e.checkpoint === 0 && !e.sustain) on.push(e.onsetTime);
  for (const e of L.flush()) if (e.checkpoint === 0 && !e.sustain) on.push(e.onsetTime);
  return on;
}
const G = voicingFromFrets(GUITAR_SHAPES['G']!), CV = voicingFromFrets(GUITAR_SHAPES['C']!);
/** noise bed + strum `a` at 0.4 s + strum `b` `sp` s later */
function twoStrums(sp: number, gap: number, seed: number): Float32Array {
  const a = strum(G, gap, 0.01, seed, 0.4, 0.5), b = strum(CV, gap, 0.01, seed + 9, 0.5, 1.0);
  const x = noise(2.2, SR, 0.002, 5);
  for (let i = 0; i < a.length; i++) x[Math.round(0.4 * SR) + i]! += a[i]!;
  for (let i = 0; i < b.length && Math.round((0.4 + sp) * SR) + i < x.length; i++) x[Math.round((0.4 + sp) * SR) + i]! += b[i]!;
  return x;
}

test('listener: defaults', () => {
  assert.equal(DEFAULT_LISTENER.mergeSec, 0.1);
  assert.equal(DEFAULT_LISTENER.mergeFlux, 1);
});

test('listener: mergeSec merges a later string of a slow strum into the open strum; 0 cuts every onset', () => {
  const x = concat(noise(0.4, SR, 0.002, 5), strum(G, 0.03, 0.01, 1, 0.5, 1.0), noise(0.6, SR, 0.002, 5));
  const cut = strikes(x, { mergeSec: 0 }), merged = strikes(x, { mergeSec: 0.14 });
  assert.equal(cut.length, 3, `cut ${cut}`);
  assert.equal(merged.length, 2, `merged ${merged}`);
  assert.equal(merged[0], cut[0], 'the merged strum keeps its first onset');
});

test('listener: mergeFlux 0 means nothing is weak enough to merge', () => {
  const x = concat(noise(0.4, SR, 0.002, 5), strum(G, 0.03, 0.01, 1, 0.5, 1.0), noise(0.6, SR, 0.002, 5));
  assert.deepEqual(strikes(x, { mergeSec: 0.14, mergeFlux: 0 }), strikes(x, { mergeSec: 0 }));
});

test('listener: a real second strike 0.30 s later is its own strike (a re-trigger + strike must not chain into one strum)', () => {
  // seeds where timing-only merging (mergeFlux Infinity, mergeSec 0.14) chains the re-trigger at +0.15 and the strike at +0.30 and loses the strike
  for (const seed of [2, 4]) {
    const x = twoStrums(0.3, 0.02, seed);
    const has = (o: Partial<typeof DEFAULT_LISTENER>) => strikes(x, o).some((t) => Math.abs(t - 0.7) < 0.06);
    assert.equal(has({ mergeSec: 0 }), true, `seed ${seed}: cut baseline`);
    assert.equal(has({ mergeSec: 0.14, mergeFlux: Infinity }), false, `seed ${seed}: timing-only merge loses the strike (the bug)`);
    assert.equal(has({ mergeSec: 0.14 }), true, `seed ${seed}: flux rule keeps it`);
    assert.equal(has({}), true, `seed ${seed}: defaults keep it`);
  }
});
