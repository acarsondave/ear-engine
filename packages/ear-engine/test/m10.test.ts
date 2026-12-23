import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChordVerifier, GUITAR_SHAPES, StrumListener, parallelStep, targetFromName, voicingFromFrets, type VerifyEvent } from '../src/index.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

// m10: the third tie-break. One string out of tune must not turn a chord into its parallel major/minor, and the parallel chord itself
// (in tune or out of tune but nearer its own third) must never be credited as the target.

const SR = 44100;
const hz = (m: number, cents = 0): number => 440 * 2 ** ((m - 69 + cents / 100) / 12);

function soften(x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) { s += 0.35 * (x[i]! - s); y[i] = s * Math.min(1, i / (0.003 * SR)); }
  return y;
}

/** A plucked string at exactly `f` Hz: Karplus-Strong only hits integer delays (~15 cents apart up the neck), so resample to the asked pitch. */
function tuned(f: number, sec: number, seed: number): Float32Array {
  const p = pluck(f, sec + 0.1, SR, seed, 0.9985), r = f / p.actualHz, y = new Float32Array(Math.round(sec * SR));
  for (let i = 0; i < y.length; i++) { const t = i * r, k = Math.floor(t), u = t - k; y[i] = (p.x[k] ?? 0) * (1 - u) + (p.x[k + 1] ?? 0) * u; }
  return y;
}

/** A down-strum of `frets`; `cents[string]` detunes one string (0 = low E ... 5 = high E). */
function strum(frets: readonly number[], sec: number, cents: Record<number, number> = {}, seed = 11): Float32Array {
  const parts: Float32Array[] = [];
  let i = 0;
  frets.forEach((f, s) => {
    if (f < 0) return;
    const m = voicingFromFrets(frets.map((g, k) => (k === s ? g : -1)))[0]!;
    parts.push(concat(new Float32Array(Math.round(i++ * 0.012 * SR)), soften(tuned(hz(m, cents[s] ?? 0), sec, seed + m))));
  });
  const len = Math.max(...parts.map((p) => p.length));
  return mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * 0.5);
}
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);
const POOL = ['A', 'C', 'D', 'E', 'G', 'Am', 'Dm', 'Em', 'F'];
const DM: number[] = [-1, -1, 0, 2, 3, 1];

function verdicts(x: Float32Array, target: string, thirdTieBreak?: false): Array<Extract<VerifyEvent, { type: 'verdict' }>> {
  const pool = POOL.map((n) => targetFromName(n, { anyVoicing: true }));
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target), pool, ...(thirdTieBreak === false ? { thirdTieBreak: false as const } : {}) });
  const out: VerifyEvent[] = [];
  for (const c of chunks(x, 1024)) out.push(...v.push(c));
  out.push(...v.flush());
  return out.filter((e): e is Extract<VerifyEvent, { type: 'verdict' }> => e.type === 'verdict');
}
const take = (frets: readonly number[], cents: Record<number, number> = {}, seed = 11) => concat(lead(0.4), strum(frets, 1.3, cents, seed), lead(0.3));

test('m10: parallelStep finds only the parallel major/minor', () => {
  const t = (n: string) => targetFromName(n, { anyVoicing: true });
  assert.equal(parallelStep(t('D'), t('Dm')), -1);
  assert.equal(parallelStep(t('Dm'), t('D')), 1);
  assert.equal(parallelStep(t('A'), t('Am')), -1);
  assert.equal(parallelStep(t('Em'), t('E')), 1);
  for (const [a, b] of [['D', 'G'], ['D', 'Em'], ['C', 'Am'], ['G', 'Em'], ['D', 'D']] as const) assert.equal(parallelStep(t(a), t(b)), 0, `${a}/${b}`);
});

test('m10: D with the high E 45 cents flat is accepted (and says which string), a D in tune is unchanged', () => {
  for (const seed of [11, 23, 37]) {
    const v = verdicts(take(GUITAR_SHAPES.D!, { 5: -45 }, seed), 'D');
    const a = v.find((e) => e.verdict === 'accept');
    assert.ok(a, `seed ${seed}: verdicts ${v.map((e) => `${e.verdict}:${e.reason}`)}`);
    const flat = v.filter((e) => e.verdict === 'accept').flatMap((e) => e.detuned ?? []);
    assert.ok(flat.some((d) => d.string === 5 && d.cents < -25 && d.cents > -55), `seed ${seed}: detuned ${JSON.stringify(flat)}`);
  }
  const clean = verdicts(take(GUITAR_SHAPES.D!), 'D');
  assert.ok(clean.some((e) => e.verdict === 'accept'));
  assert.ok(clean.every((e) => !e.detuned), 'an in-tune D reports no detuned string');
});

test('m10: Dm is never credited as D, in tune or with its F out of tune (nearer F than F#)', () => {
  for (const c of [0, -45, -30, 20, 30, 40, 45]) {
    for (const seed of [11, 23]) {
      const v = verdicts(take(DM, { 5: c }, seed), 'D');
      assert.ok(v.every((e) => e.verdict !== 'accept'), `Dm e${c} seed ${seed} accepted as D: ${v.map((e) => `${e.verdict}:${e.reason}`)}`);
    }
  }
});

test('m10: D is never credited as Dm, in tune or with its F# out of tune (nearer F# than F)', () => {
  for (const c of [0, -45, -30, 30, 45]) {
    const v = verdicts(take(GUITAR_SHAPES.D!, { 5: c }), 'Dm');
    assert.ok(v.every((e) => e.verdict !== 'accept'), `D e${c} accepted as Dm`);
  }
});

test('m10: D5 (no third) is not D, with or without the tie-break', () => {
  const x = take([-1, -1, 0, 2, 3, -1]);
  assert.ok(verdicts(x, 'D').every((e) => e.verdict !== 'accept'));
  assert.ok(verdicts(x, 'D', false).every((e) => e.verdict !== 'accept'));
});

// ---------------------------------------------------------------- a quiet microphone

test('a strum on a mic 36 dB quieter is found, and gets the same verdict', () => {
  for (const name of ['D', 'G', 'Em', 'Am'] as const) {
    const x = take(GUITAR_SHAPES[name]!), quiet = mix(x.map((v) => v * 0.015), noise(x.length / SR, SR, 0.0002, 9));
    // the strike's own verdict: the ring is judged again without one, which would hide a strum nobody heard
    const first = (y: Float32Array) => verdicts(y, name).find((v) => v.source === 'strike');
    assert.equal(first(x)?.verdict, 'accept', name);
    assert.equal(first(quiet)?.verdict, 'accept', `${name} on the quiet mic`);
    assert.ok(Math.abs(first(quiet)!.onsetTime - first(x)!.onsetTime) < 0.02, `${name} at ${first(quiet)!.onsetTime.toFixed(3)} s, not ${first(x)!.onsetTime.toFixed(3)}`);
  }
});

test('a minute of a quiet room is not a strum', () => {
  const room = noise(60, SR, 0.0005, 6), l = new StrumListener({ sampleRate: SR, sustainSec: 0 });
  for (let i = 1; i < room.length; i++) room[i]! += 0.97 * room[i - 1]!;
  assert.deepEqual(chunks(room, 1024).flatMap((c) => l.push(c)).map((e) => e.onsetTime), []);
});

test('a loud knock does not make the quiet strums after it unheard', () => {
  const knock = Float32Array.from({ length: SR * 16 }, (_, i) => 0.8 * Math.exp(-i / SR / 0.02) * Math.sin((2 * Math.PI * 140 * i) / SR));
  const x = mix(concat(knock, take(GUITAR_SHAPES.D!).map((v) => v * 0.015)), noise(18, SR, 0.0002, 9)), l = new StrumListener({ sampleRate: SR, sustainSec: 0 });
  const at = chunks(x, 1024).flatMap((c) => l.push(c)).map((e) => e.onsetTime);
  assert.ok(at.some((t) => Math.abs(t - 16.4) < 0.03), `strikes at ${[...new Set(at)].map((t) => t.toFixed(2)).join(', ')}`);
});

// ---------------------------------------------------------------- listener: onsetStrength (diagnostics trace export)

test('onsetStrength: flux stays under its threshold on a steady noise floor and crosses it on a pluck', () => {
  const sr = 44100;
  const L = new StrumListener({ sampleRate: sr });
  const lead = noise(1.5, sr, 0.003, 5);
  const strike = mix(pluck(146.83, 1, sr, 3).x, pluck(220, 1, sr, 4).x, pluck(293.66, 1, sr, 5).x);
  const reads: Array<{ t: number; over: boolean }> = [];
  for (const c of chunks(concat(lead, strike), 128)) {
    L.push(c);
    const s = L.onsetStrength;
    assert.ok(Number.isFinite(s.flux) && Number.isFinite(s.threshold));
    reads.push({ t: L.now, over: s.flux > s.threshold });
  }
  const quiet = reads.filter((r) => r.t > 1.2 && r.t < 1.45);
  assert.ok(quiet.length > 0 && quiet.every((r) => !r.over), 'no crossing on the settled noise floor');
  assert.ok(reads.some((r) => r.t >= 1.5 && r.t < 1.6 && r.over), 'a crossing within 0.1 s of the pluck');
});

test('one broken sample (NaN, infinity) changes nothing about the strums after it', () => {
  const sr = 44100;
  const strum = (seed: number) => mix(pluck(146.83, 1, sr, seed).x, pluck(220, 1, sr, seed + 1).x, pluck(293.66, 1, sr, seed + 2).x);
  const x = concat(noise(1, sr, 0.003, 5), strum(3), strum(7), strum(11));
  const onsets = (y: Float32Array): string[] => {
    const L = new StrumListener({ sampleRate: sr }), out = new Set<string>();
    for (const c of chunks(y, 512)) for (const e of L.push(c)) out.add(e.onsetTime.toFixed(3));
    return [...out];
  };
  const want = onsets(x);
  assert.ok(want.length >= 3);
  for (const bad of [NaN, Infinity, -Infinity]) assert.deepEqual(onsets(x.map((v, i) => (i === 1000 ? bad : v))), want, String(bad));
});

test('takeOnsetPeak: one read per long block sees the peak that per-frame reads see, then starts over', () => {
  const sr = 16000;
  const audio = concat(noise(1.5, sr, 0.003, 5), mix(pluck(146.83, 1, sr, 3).x, pluck(220, 1, sr, 4).x, pluck(293.66, 1, sr, 5).x));
  const ratio = (o: { flux: number; threshold: number }) => o.flux / o.threshold;
  const fine = new StrumListener({ sampleRate: sr });
  const coarse = new StrumListener({ sampleRate: sr });
  let missed = 0;
  for (const block of chunks(audio, 2048)) {
    let best = 0;
    let frames = fine.odfHistory.seen;
    for (const c of chunks(block, 32)) {
      fine.push(c);
      if (fine.odfHistory.seen === frames) continue;
      frames = fine.odfHistory.seen;
      if (frames > 8) best = Math.max(best, ratio(fine.onsetStrength)); // the detector never calls its first 8 frames an onset
    }
    coarse.push(block);
    if (coarse.now > 1.5 && best > 1 && ratio(coarse.onsetStrength) < best / 2) missed++;
    assert.equal(ratio(coarse.takeOnsetPeak()), best);
    assert.equal(coarse.takeOnsetPeak().flux, 0);
  }
  assert.ok(missed > 0, 'after the strum, the newest frame alone reads under half the peak at least once');
});
