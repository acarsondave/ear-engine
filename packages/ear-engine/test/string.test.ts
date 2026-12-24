import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StringTracker, type PitchFrame } from '../src/index.js';
import { chunks, concat, mix, noise } from './synth.js';

const SR = 48000;
const OPEN = [82.407, 110, 146.832, 195.998, 246.942, 329.628];
const [E2, A2, D3, G3, B3, E4] = OPEN as [number, number, number, number, number, number];
const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);

interface Pluck {
  sec?: number;
  gain?: number;
  /** Level of each partial, dB, and how long it takes to fall to 1/e, seconds. */
  levels?: readonly number[];
  taus?: readonly number[];
  /** Where each partial really sits against a perfect one, cents: no string's are in tune with each other. */
  offs?: readonly number[];
  /** The peg: cents from `hz` at a time. */
  peg?: (t: number) => number;
}
const LEVELS = [0, -2, -5, -8, -12, -15, -20, -24], TAUS = [2.2, 1.6, 1.2, 0.9, 0.7, 0.5, 0.4, 0.3];

function string(hz: number, { sec = 3, gain = 0.1, levels = LEVELS, taus = TAUS, offs = [], peg = () => 0 }: Pluck = {}): Float32Array {
  const x = new Float32Array(Math.round(sec * SR));
  levels.forEach((level, k) => {
    let turn = k;
    for (let i = 0; i < x.length; i++) {
      const t = i / SR;
      turn += (2 * Math.PI * hz * (k + 1) * 2 ** ((peg(t) + (offs[k] ?? 0)) / 1200)) / SR;
      x[i]! += gain * 10 ** (level / 20) * Math.min(1, t / 0.002) * Math.exp(-t / taus[k]!) * Math.sin(turn);
    }
  });
  return x;
}
const wait = (sec: number) => new Float32Array(Math.round(sec * SR));
/** A small microphone: nothing much under 300 Hz, 12 dB an octave. */
const small = (hz: number) => LEVELS.map((l, k) => l - Math.max(0, 40 * Math.log10(300 / (hz * (k + 1)))));
const run = (x: Float32Array, tracker = new StringTracker({ sampleRate: SR })): PitchFrame[] => tracker.pushCollect(x);
const between = (f: PitchFrame[], from: number, to: number) => f.filter((v) => v.time >= from && v.time < to);
const heard = (f: PitchFrame[]) => f.filter((v) => v.hz !== null) as (PitchFrame & { hz: number })[];

test('every open string is read to 2 cents within 0.12 s of the pluck and until it has rung out', () => {
  for (const hz of OPEN) {
    const f = run(concat(wait(0.3), string(hz), wait(0.2)));
    const first = heard(f)[0];
    assert.ok(first && first.time < 0.42, `${hz} Hz first read at ${first?.time}`);
    const ring = between(f, 0.42, 3.2);
    assert.equal(heard(ring).length, ring.length, `${hz} Hz went blank while it rang`);
    for (const v of heard(ring)) assert.ok(Math.abs(cents(v.hz, hz)) < 2, `${hz} Hz read as ${v.hz} at ${v.time}`);
  }
});

test('the reading stays put while the partials, each a little out, die one after another', () => {
  const x = concat(wait(0.3), string(E2, { sec: 5, offs: [0, 3, -4, 5, -3, 6, 2, 8], taus: [0.9, 0.5, 2.6, 0.8, 1.4, 0.4, 0.3, 0.2] }));
  const v = heard(between(run(mix(x, noise(5.3, SR, 0.0004))), 0.6, 4.5)).map((f) => cents(f.hz, E2));
  assert.ok(v.length > 200);
  assert.ok(Math.max(...v) - Math.min(...v) < 3, `moved ${Math.max(...v) - Math.min(...v)} cents`);
});

test('a string far out of tune keeps its name through a microphone with no bass', () => {
  for (const hz of OPEN) for (const off of [-250, -60, 60, 250]) {
    const real = hz * 2 ** (off / 1200), v = heard(run(concat(wait(0.3), string(real, { levels: small(real) }))));
    assert.ok(v.length > 150, `${hz} Hz ${off} cents out: only ${v.length} frames`);
    for (const f of v) assert.ok(Math.abs(cents(f.hz, real)) < 5, `${hz} Hz ${off} cents out read as ${f.hz}`);
  }
});

test('a turning peg shows within 0.12 s, through the target and out again', () => {
  // Up 60 cents in a second, a rest, and down again.
  const peg = (t: number) => (t < 0.5 ? -30 : t < 1.5 ? -30 + 60 * (t - 0.5) : t < 2 ? 30 : t < 3 ? 30 - 60 * (t - 2) : -30);
  for (const hz of [E2, D3, E4]) for (const v of heard(between(run(concat(wait(0.3), string(hz, { sec: 4, peg }))), 0.6, 4.2))) {
    const now = cents(v.hz, hz), t = v.time - 0.3, near = [0, 0.03, 0.06, 0.09, 0.12].map((lag) => Math.abs(now - peg(t - lag)));
    assert.ok(Math.min(...near) < 3, `${hz} Hz at ${t.toFixed(2)} s: ${now.toFixed(1)} cents, the peg at ${peg(t).toFixed(1)}`);
  }
});

test('the same string again, softer each time, is one steady answer', () => {
  const f = run(concat(wait(0.3), ...[1, 0.7, 0.5, 0.35, 0.25].map((g) => string(A2, { sec: 0.8, gain: 0.1 * g }))));
  const v = heard(between(f, 0.45, 4.2));
  assert.ok(v.length > 0.8 * between(f, 0.45, 4.2).length);
  for (const s of v) assert.ok(Math.abs(cents(s.hz, A2)) < 3, `${s.hz} at ${s.time}`);
});

test('a string plucked, damped and plucked again is heard to the end of every pluck, and a peg turned in the last one shows', () => {
  for (const gap of [0.2, 0.4, 0.7, 1, 1.4, 1.7]) {
    const pluck = (peg?: (t: number) => number) => {
      const x = string(A2, { sec: 1.6, peg });
      for (let i = 0; i < 2400; i++) x[x.length - 1 - i]! *= i / 2400;
      return x;
    };
    const parts: Float32Array[] = [wait(0.3)];
    for (let i = 0; i < 5; i++) parts.push(pluck(), wait(gap));
    const f = run(mix(concat(...parts, pluck((t) => 25 * Math.min(1, Math.max(0, t - 0.5) / 0.4))), noise(0.3 + 6 * 1.6 + 5 * gap, SR, 0.0005)));
    for (let i = 0; i < 6; i++) {
      const on = 0.3 + i * (1.6 + gap), ring = between(f, on + 0.15, on + 1.5);
      assert.ok(heard(ring).length > 0.95 * ring.length, `${gap} s apart, pluck ${i + 1}: ${heard(ring).length} of ${ring.length} frames`);
    }
    const last = heard(f).at(-1)!;
    assert.ok(Math.abs(cents(last.hz, A2) - 25) < 3, `${gap} s apart: turned 25 cents sharp, read ${cents(last.hz, A2)}`);
  }
});

test('a string that starts out of complete silence is heard, also straight after its neighbour', () => {
  // A gated microphone cuts the start of the pluck off and opens with a click, the brightest sound of all. A plain string,
  // so that nothing but its level gives the pluck away.
  for (let i = 0; i < 5; i++) for (const late of [0, 0.004, 0.008]) {
    const one = OPEN[i]!, two = OPEN[i + 1]!, x = string(two, { sec: 1, levels: LEVELS.slice(0, 4) }).subarray(480);
    for (let k = 0; k < 48; k++) x[k]! += 0.3 * Math.sin((2 * Math.PI * k) / 24);
    const v = heard(between(run(concat(wait(0.3), string(one, { sec: 1 }), wait(0.35 + late), x)), 1.8, 2.6));
    assert.ok(v.length > 70 && v.every((f) => Math.abs(cents(f.hz, two)) < 3), `${two} Hz after ${one} Hz: ${v.length} frames, ${v[0]?.hz}`);
  }
});

test('a string that swells in with no pluck is still read', () => {
  // As on a volume pedal, and plain, so that its partials do not give it away either: it is named late, on its steadiness.
  // After a knock on the guitar: that starts like a pluck, with nothing learned from it to judge a later string by.
  for (const hz of [A2, G3, E4]) {
    const x = string(hz, { sec: 5, levels: LEVELS.slice(0, 4), taus: TAUS.map(() => 60) });
    // 15 dB a second, from under the noise: at no moment twice what it was a tenth of a second before.
    for (let i = 0; i < 3 * SR; i++) x[i]! *= 10 ** (-2.3 * (1 - i / (3 * SR)));
    const v = heard(between(run(mix(concat(wait(0.3), noise(0.05, SR, 0.2), wait(2.95), x), noise(8.3, SR, 0.0005))), 6.3, 8.2));
    assert.ok(v.length > 170 && v.every((f) => Math.abs(cents(f.hz, hz)) < 3), `${hz} Hz: ${v.length} frames`);
  }
});

test('the next string is named over the one still ringing, and nothing else is', () => {
  for (let i = 0; i < 5; i++) for (const gain of [0.1, 0.04]) {
    const one = OPEN[i]!, two = OPEN[i + 1]!, f = run(mix(concat(wait(0.3), string(one, { sec: 3 })), concat(wait(1.8), string(two, { sec: 1.5, gain }))));
    const late = heard(between(f, 2.2, 3.1));
    assert.ok(late.length > 40, `${two} Hz over ${one} Hz: ${late.length} frames`);
    for (const v of late) assert.ok(Math.abs(cents(v.hz, two)) < 5, `${two} Hz over ${one} Hz at gain ${gain} read as ${v.hz} at ${v.time}`);
  }
});

test('a knock or a bump in the room does not rename a string that is ringing out', () => {
  const x = concat(wait(0.3), string(E2, { sec: 4 })), knock = new Float32Array(x.length);
  for (const at of [1.5, 2.4, 3.1]) for (let i = 0; i < 0.08 * SR; i++) knock[Math.round(at * SR) + i]! += 0.03 * Math.exp(-i / (0.02 * SR)) * Math.sin((2 * Math.PI * 95 * i) / SR);
  for (const v of heard(between(run(mix(x, knock)), 0.5, 4.2))) assert.ok(Math.abs(cents(v.hz, E2)) < 8, `${v.hz} at ${v.time}`);
});

test('a quiet guitar is heard: 60 dB under full scale, over a quiet room', () => {
  for (const hz of OPEN) {
    const v = heard(run(mix(concat(wait(0.3), string(hz, { gain: 0.001 })), noise(3.3, SR, 0.00003))));
    assert.ok(v.length > 80, `${hz} Hz: ${v.length} frames`);
    for (const f of v) assert.ok(Math.abs(cents(f.hz, hz)) < 4, `${hz} Hz read as ${f.hz}`);
  }
});

test('mains hum is not a string, a string plucked in it is, and so is one at the same pitch', () => {
  for (const mains of [50, 60]) {
    const hum = (from: number) => {
      const x = new Float32Array(4 * SR);
      for (let i = Math.round(from * SR); i < x.length; i++) [1, 0.8, 0.9, 0.4, 0.6, 0, 0.3].forEach((g, k) => { x[i]! += 0.003 * g * Math.sin((2 * Math.PI * mains * (k + 1) * i) / SR + k * k); });
      return x;
    };
    assert.equal(heard(run(hum(0))).length, 0, `${mains} Hz hum was named`);
    // Switched on it starts like a pluck, but it never fades.
    assert.equal(heard(between(run(hum(0.3)), 1.6, 4)).length, 0, `${mains} Hz hum was kept`);
    const v = heard(between(run(mix(hum(0), concat(wait(1.5), string(G3, { sec: 2 })))), 1.6, 3.4));
    assert.ok(v.length > 100 && v.every((f) => Math.abs(cents(f.hz, G3)) < 5), `G3 in ${mains} Hz hum`);
  }
  for (const hz of [60, 100, 120]) {
    const v = heard(run(concat(wait(0.3), string(hz))));
    assert.ok(v.length > 200 && v[0]!.time < 0.45 && v.slice(8).every((f) => Math.abs(cents(f.hz, hz)) < 3), `a string at ${hz} Hz: ${v.length} frames from ${v[0]?.time}`);
  }
});

test('noise and silence are nothing, and neither is a broken sample', () => {
  assert.equal(heard(run(noise(4, SR, 0.05))).length, 0);
  assert.ok(run(wait(1)).every((f) => f.abstain === 'silence' && f.hz === null));
  const x = concat(wait(0.3), string(B3)); x[20000] = NaN; x[20001] = Infinity;
  const late = heard(between(run(x), 1.2, 3));
  assert.ok(late.length > 100 && late.every((f) => Math.abs(cents(f.hz, B3)) < 3));
});

test('block size and sample rate do not change the answer, and reset forgets', () => {
  const x = concat(wait(0.2), string(D3, { sec: 1 })), whole = run(x), t = new StringTracker({ sampleRate: SR });
  for (const size of [128, 441, 4096]) {
    t.reset();
    const f = chunks(x, size).flatMap((c) => t.pushCollect(c));
    assert.deepEqual(f.map((v) => [v.time, v.hz]), whole.map((v) => [v.time, v.hz]), `blocks of ${size}`);
  }
  for (const rate of [16000, 44100, 96000]) {
    // The same samples said to be at another rate are the same string, that much higher or lower.
    const hz = (D3 * rate) / SR, v = heard(new StringTracker({ sampleRate: rate, minHz: 30, maxHz: 900 }).pushCollect(x));
    assert.ok(v.length > 10 && v.slice(5).every((f) => Math.abs(cents(f.hz, hz)) < 6), `${rate} Hz: ${v.length} frames, ${v.at(-1)?.hz} for ${hz}`);
  }
});
