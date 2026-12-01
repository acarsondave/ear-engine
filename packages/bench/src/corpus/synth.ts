/**
 * Guitar model for the corpus: plucked-string Karplus-Strong loop (pick-position comb from a triangular initial
 * displacement, one-zero loop damping, first-order allpass dispersion for inharmonicity), pick click, fret buzz,
 * muted-string thuds, per-guitar string detune, steel vs nylon voicing and a synthetic body-resonance impulse response.
 * Approximate and uncalibrated against measured guitars: it is a simulator for relative verifier comparisons, not a recording.
 */
import { STANDARD_TUNING } from 'ear-engine';
import { applyBiquad, biquadPeak, gauss, type Rand, rng } from './dsp.js';

export type StringState = 'ring' | 'buzz' | 'muted' | 'dead' | 'skipped';
export interface StringSpec {
  /** sounding pitch (MIDI) when the string rings; for skipped/muted/dead strings: the pitch the shape intended */
  midi: number;
  /** player's tuning error of this string (cents), on top of the instrument's own detune */
  cents: number;
  state: StringState;
  /** relative velocity (1 = nominal) */
  vel: number;
  /** fret held on this string (0 = open); absent when unknown */
  fret?: number;
}
export interface StrumSpec {
  t: number;
  down: boolean;
  /** seconds between consecutive strings */
  spreadSec: number;
  amp: number;
  /** 6 strings, low E first */
  strings: StringSpec[];
  /** seconds: every string is damped from this time (fretted strings only when `stopOpenKeep`) */
  stopAt?: number;
  /** per-string damp times (override stopAt) */
  stopAtString?: Array<number | undefined>;
  /** palm-muted: short, dull */
  palm?: boolean;
  /** only a subset of strings is hit (upstroke) is expressed by marking the rest 'skipped' */
  label: string;
}

export interface Instrument {
  kind: 'steel' | 'nylon';
  bodyName: string;
  bright: number; damp: number; T60: number; dispersion: number; pickPos: number;
  detune: number[];
  bodyIR: Float32Array;
  seed: number;
}

const BODIES: Record<string, { air: [number, number]; top: [number, number]; back: [number, number]; hi: number; hiGain: number; decayMs: number }> = {
  dreadnought: { air: [95, 108], top: [190, 215], back: [260, 330], hi: 8, hiGain: 0.25, decayMs: 60 },
  parlor: { air: [115, 135], top: [230, 270], back: [330, 420], hi: 7, hiGain: 0.3, decayMs: 40 },
  classical: { air: [100, 112], top: [195, 225], back: [270, 340], hi: 9, hiGain: 0.2, decayMs: 70 },
  jumbo: { air: [90, 102], top: [180, 205], back: [240, 300], hi: 9, hiGain: 0.22, decayMs: 80 },
};
export const BODY_NAMES = Object.keys(BODIES);

export function makeBodyIR(name: string, fs: number, r: Rand): Float32Array {
  const b = BODIES[name]!;
  const n = Math.round(0.18 * fs);
  const ir = new Float32Array(n);
  ir[0] = 1;
  // modes as minimum-phase peaking filters (no deep notches); Q follows the stated decay time (Q ~ pi f tau)
  const modes: Array<{ f: number; gDb: number; tau: number }> = [
    { f: b.air[0] + r() * (b.air[1] - b.air[0]), gDb: 9, tau: b.decayMs / 1000 },
    { f: b.top[0] + r() * (b.top[1] - b.top[0]), gDb: 7, tau: (b.decayMs * 0.7) / 1000 },
    { f: b.back[0] + r() * (b.back[1] - b.back[0]), gDb: 5, tau: (b.decayMs * 0.5) / 1000 },
  ];
  for (let i = 0; i < b.hi; i++) modes.push({ f: 400 + r() * 2800, gDb: 1 + 14 * b.hiGain * r(), tau: 0.006 + r() * 0.02 });
  for (const m of modes) applyBiquad(ir, biquadPeak(m.f, Math.max(1.5, Math.min(12, Math.PI * m.f * m.tau)), m.gDb, fs));
  return ir;
}

export function makeInstrument(r: Rand, fs: number, kind?: 'steel' | 'nylon', body?: string): Instrument {
  const k = kind ?? (r() < 0.75 ? 'steel' : 'nylon');
  const bodyName = body ?? (k === 'nylon' ? 'classical' : BODY_NAMES[Math.floor(r() * BODY_NAMES.length)]!);
  const seed = Math.floor(r() * 2 ** 31);
  return {
    kind: k, bodyName,
    bright: k === 'steel' ? 0.55 + r() * 0.35 : 0.2 + r() * 0.2,
    damp: k === 'steel' ? 0.12 + r() * 0.1 : 0.3 + r() * 0.15,
    T60: k === 'steel' ? 3.0 + r() * 2.5 : 1.8 + r() * 1.4,
    dispersion: k === 'steel' ? 0.015 + r() * 0.035 : 0.005 + r() * 0.015,
    pickPos: 0.1 + r() * 0.14,
    detune: Array.from({ length: 6 }, () => (r() < 0.5 ? -1 : 1) * (5 + r() * 10)),
    bodyIR: makeBodyIR(bodyName, fs, rng(seed)),
    seed,
  };
}

/** phase delay (samples) of the loop filters at f0 */
function loopPhaseDelay(d: number, a: number, f0: number, fs: number): number {
  const w = (2 * Math.PI * f0) / fs;
  const c = Math.cos(w), s = -Math.sin(w); // z^-1 = c + j s
  // one-zero: (1-d) + d z^-1
  const lr = 1 - d + d * c, li = d * s;
  // allpass: (a + z^-1) / (1 + a z^-1)
  const nr = a + c, ni = s, dr = 1 + a * c, di = a * s;
  const ph = Math.atan2(li, lr) + Math.atan2(ni, nr) - Math.atan2(di, dr);
  return -ph / w;
}

function pluck(out: Float32Array, fs: number, inst: Instrument, idx: number, st: StringSpec, t: number, amp: number, stopAt: number | undefined, palm: boolean, r: Rand): void {
  const start = Math.round(t * fs);
  if (start >= out.length) return;
  const f0 = 440 * Math.pow(2, (st.midi - 69 + (st.cents + inst.detune[idx]!) / 100) / 12);
  if (st.state === 'muted' || st.state === 'dead') {
    // pitch-less thud: noise through a one-pole lowpass, very short
    const tau = st.state === 'dead' ? 0.028 : 0.04, fc = st.state === 'dead' ? 900 : 450 + f0 * 1.2;
    const a = Math.exp((-2 * Math.PI * fc) / fs);
    let lp = 0;
    const len = Math.min(out.length - start, Math.round(fs * tau * 6));
    const g = amp * (st.state === 'dead' ? 0.35 : 0.22);
    for (let n = 0; n < len; n++) { lp = (1 - a) * (r() * 2 - 1) + a * lp; out[start + n]! += g * 3 * lp * Math.exp(-n / fs / tau); }
    return;
  }
  const buzz = st.state === 'buzz';
  let T60 = inst.T60 * Math.pow(220 / f0, 0.3) * (0.8 + r() * 0.4);
  if (buzz) T60 *= 0.4;
  if (palm) T60 = Math.min(T60, 0.22);
  const d = Math.min(0.8, inst.damp * (palm ? 2.5 : 1) * (0.7 + 0.6 * Math.min(1.5, f0 / 400)));
  const a = -inst.dispersion;
  const period = fs / f0 - loopPhaseDelay(d, a, f0, fs);
  const N = Math.floor(period), frac = period - N, M = N + 1;
  // initial displacement: triangle with pick-position, then low-passed (brighter when played harder)
  const pickN = Math.max(2, Math.round(period * inst.pickPos * (0.85 + r() * 0.3)));
  const ring = new Float32Array(M);
  const bright = Math.min(0.95, inst.bright * (0.6 + 0.5 * Math.min(1.4, st.vel * amp)) * (palm ? 0.6 : 1));
  let lp = 0, mean = 0;
  for (let i = 0; i < M; i++) {
    const tri = i < pickN ? i / pickN : Math.max(0, (M - i) / (M - pickN));
    lp += bright * (tri + 0.02 * (r() * 2 - 1) - lp); ring[i] = lp; mean += lp;
  }
  mean /= M;
  let en = 0;
  for (let i = 0; i < M; i++) { ring[i]! -= mean; en += ring[i]! * ring[i]!; }
  const sc = (amp * st.vel * 0.9) / Math.sqrt(en / M + 1e-12) * 0.25;
  for (let i = 0; i < M; i++) ring[i]! *= sc;
  const g = Math.pow(10, -3 / (f0 * T60));
  const tail = stopAt !== undefined ? Math.max(0, stopAt - t) + 0.08 : Infinity;
  const len = Math.min(out.length - start, Math.floor(fs * Math.min(T60 * 1.1 + 0.2, 5, tail)));
  let w = 0, prev = 0, apx = 0, apy = 0, yprev = 0;
  const clickLen = Math.round(0.0025 * fs), clickG = amp * st.vel * (inst.kind === 'steel' ? 0.05 : 0.025);
  for (let n = 0; n < len; n++) {
    const y = ring[w]! * frac + ring[(w + 1) % M]! * (1 - frac);
    const lpv = (1 - d) * y + d * prev; prev = y;
    const z = a * lpv + apx - a * apy; apx = lpv; apy = z;
    ring[w] = g * z; w = (w + 1) % M;
    let o = y - 0.35 * yprev; yprev = y; // pick-up/mic tilt: weaker fundamental on low strings
    if (buzz && y > 0) o += (r() * 2 - 1) * 0.9 * y * Math.exp(-n / fs / (T60 * 0.9)) * 2;
    if (n < clickLen) o += clickG * (r() * 2 - 1) * (1 - n / clickLen);
    let e = 1;
    if (stopAt !== undefined) { const ts = n / fs + t - stopAt; if (ts > 0) e = Math.max(0, 1 - ts / 0.04); if (e === 0) break; }
    out[start + n]! += o * e;
  }
}

/** Dry string output (no body, no room) of a sequence of strums. */
export function renderStrumsDry(strums: StrumSpec[], durSec: number, fs: number, inst: Instrument, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(Math.round(durSec * fs));
  for (const s of strums) {
    const hit = s.strings.map((x, i) => [x, i] as const).filter(([x]) => x.state !== 'skipped');
    const order = s.down ? hit : hit.slice().reverse();
    order.forEach(([st, i], k) => {
      const prof = s.down ? 1.1 - 0.25 * (i / 5) : 0.85 + 0.3 * (i / 5);
      const t = s.t + k * s.spreadSec * (0.85 + 0.3 * r()) + (r() - 0.5) * 0.003;
      pluck(out, fs, inst, i, st, t, s.amp * prof * Math.exp(0.15 * gauss(r)), s.stopAtString?.[i] ?? s.stopAt, !!s.palm, r);
    });
  }
  return out;
}

export const OPEN_MIDI = STANDARD_TUNING;
