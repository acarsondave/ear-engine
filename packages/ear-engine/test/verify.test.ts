import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChordVerifier, GUITAR_SHAPES, targetFromName, voicingFromFrets, type VerifyEvent } from '../src/index.js';
import { chunks, concat, lcg, mix, noise, pluck } from './synth.js';

const SR = 44100;
const hz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

/** One-pole lowpass + 3 ms attack: a plucked string's noise burst is far duller than raw Karplus-Strong's. */
function soften(x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) { s += 0.35 * (x[i]! - s); y[i] = s * Math.min(1, i / (0.003 * SR)); }
  return y;
}

/** A down-strum of the named open shape; `drop` removes strings by MIDI pitch. */
function strum(name: string, sec: number, drop: number[] = [], gap = 0.012): Float32Array {
  const notes = voicingFromFrets(GUITAR_SHAPES[name]!).filter((m) => !drop.includes(m));
  const parts = notes.map((m, i) => concat(new Float32Array(Math.round(i * gap * SR)), soften(pluck(hz(m), sec, SR, 11 + m, 0.9985).x)));
  const len = Math.max(...parts.map((p) => p.length));
  return mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * 0.5);
}
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);

function run(x: Float32Array, target: string, opts: { anyVoicing?: boolean } = {}): VerifyEvent[] {
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target, opts) });
  const out: VerifyEvent[] = [];
  for (const c of chunks(x, 1024)) out.push(...v.push(c));
  out.push(...v.flush());
  return out;
}
const verdicts = (ev: VerifyEvent[]) => ev.filter((e): e is Extract<VerifyEvent, { type: 'verdict' }> => e.type === 'verdict');

test('verify: a clean G strum is accepted quickly, at the right time', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  const v = verdicts(run(x, 'G'));
  // the synthetic strum's own decay can fire a second onset ~150 ms later; the drill cares that the chord is accepted promptly
  const a = v.find((e) => e.verdict === 'accept');
  assert.ok(a, `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(a.onsetTime >= 0.35 && a.onsetTime < 0.7, `onset ${a.onsetTime}`);
  assert.ok(a.latencySec <= 0.3, `latency ${a.latencySec}`);
});

test('verify: other open chords are never accepted for a G strum', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  for (const t of ['C', 'D', 'Em', 'Am', 'E', 'A', 'F', 'Dm']) {
    const v = verdicts(run(x, t));
    assert.ok(v.every((e) => e.verdict !== 'accept'), `${t} accepted a G strum`);
  }
});

test('verify: a dropped string is reported as missing on the right chord', () => {
  const x = concat(lead(0.4), strum('G', 1.2, [43]), lead(0.2)); // low G string not played
  const v = verdicts(run(x, 'G'));
  assert.ok(v.length >= 1 && v.every((e) => e.verdict !== 'accept'), `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(v.some((e) => e.missing.includes(43)), `missing ${v.map((e) => e.missing)}`);
});

test('verify: silence and room noise abstain or produce nothing, never accept', () => {
  const v = verdicts(run(noise(2, SR, 0.003, 3), 'G'));
  assert.ok(v.every((e) => e.verdict !== 'accept'));
  assert.equal(verdicts(run(new Float32Array(SR), 'G')).length, 0);
});

test('verify: a chord change is reported as a new strum with its own verdict', () => {
  const x = concat(lead(0.3), strum('G', 1.0), strum('C', 1.0), lead(0.1));
  const v = verdicts(run(x, 'C', { anyVoicing: true }));
  assert.ok(v.filter((e) => e.onsetTime < 1.2).every((e) => e.verdict !== 'accept'), 'G strum accepted as C');
  const a = v.find((e) => e.verdict === 'accept');
  assert.ok(a, `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(Math.abs(a.onsetTime - 1.3) < 0.2, `change at ${a.onsetTime}`);
  assert.equal(a.source, 'strike');
  assert.ok(a.changeAt !== null && Math.abs(a.changeAt - 1.3) < 0.06, `changeAt ${a.changeAt}`);
});

test('verify: a pool lets a drill accept on weaker evidence without accepting a rival', () => {
  const x = concat(lead(0.4), strum('Em', 1.2), lead(0.2));
  const pool = ['Em', 'G', 'C'].map((n) => targetFromName(n, { anyVoicing: true }));
  const run2 = (t: string) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(t, { anyVoicing: true }), pool });
    const out: VerifyEvent[] = [];
    for (const c of chunks(x, 1024)) out.push(...v.push(c));
    out.push(...v.flush());
    return verdicts(out);
  };
  assert.ok(run2('Em').some((e) => e.verdict === 'accept'));
  assert.ok(run2('G').every((e) => e.verdict !== 'accept'));
});
void lcg;

test('verify: a chord already ringing when listening starts (no onset) still gets a verdict from the sustain fallback', () => {
  const x = concat(strum('G', 1.4), lead(0.2));
  const v = verdicts(run(x, 'G', { anyVoicing: true }));
  assert.ok(v.some((e) => e.verdict === 'accept'), `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(v[0]!.onsetTime < 0.1 && v[0]!.latencySec <= 0.35, `first verdict at ${v[0]!.onsetTime}+${v[0]!.latencySec}`);
  const wrong = verdicts(run(x, 'Am', { anyVoicing: true }));
  assert.ok(wrong.every((e) => e.verdict !== 'accept'), 'Am accepted a ringing G');
});
