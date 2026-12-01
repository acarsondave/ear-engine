/**
 * Plucked-chord synthesiser for the chord-verification benchmark: extended Karplus-Strong strings played with a
 * strum, then a random "guitar + microphone + room" colouring. It is a physical model of plausible guitars, NOT
 * a recording: results on it measure the harness' controlled conditions (missing/muted strings, wrong fingers),
 * and say little about real-instrument accuracy (GuitarSet covers that).
 */
import { STANDARD_TUNING } from 'ear-engine';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StringHit {
  midi: number;
  /** seconds from the start of the output buffer */
  t: number;
  amp: number;
  /** T60 in seconds */
  decay?: number;
  /** a muted/dead string: very short thud instead of a ringing note */
  dead?: boolean;
  /** detune in cents */
  cents?: number;
  /** string is damped (hand mute / chord change) from this time on, seconds */
  stopAt?: number;
}

/** One Karplus-Strong string (fractional delay by linear interpolation, loop low-pass, stiffness-free). */
function pluck(out: Float32Array, fs: number, h: StringHit, rand: () => number): void {
  const f0 = 440 * Math.pow(2, (h.midi - 69 + (h.cents ?? 0) / 100) / 12);
  const start = Math.round(h.t * fs);
  const T60 = h.dead ? 0.06 : (h.decay ?? 2.5 + rand() * 1.5);
  const damp = h.dead ? 0.5 : 0.3 + 0.2 * Math.min(1, f0 / 400);
  const period = fs / f0 - damp; // the loop's one-zero lowpass delays by `damp` samples
  const N = Math.floor(period), frac = period - N;
  const buf = new Float32Array(N + 2);
  // excitation: noise lowpassed, pick-position comb
  let lp = 0;
  const pickN = Math.max(1, Math.round(period * (0.12 + rand() * 0.1)));
  const ex = new Float32Array(N + 2);
  const bright = 0.35 + rand() * 0.4;
  for (let i = 0; i < ex.length; i++) { lp += bright * ((rand() * 2 - 1) - lp); ex[i] = lp; }
  for (let i = 0; i < ex.length; i++) buf[i] = ex[i]! - (i >= pickN ? ex[i - pickN]! : 0) * 0.9;
  let norm = 0;
  for (let i = 0; i < buf.length; i++) norm += buf[i]! * buf[i]!;
  const sc = h.amp / Math.sqrt(norm / buf.length + 1e-12) * 0.35;
  const g = Math.pow(10, (-3 * (1 / f0)) / T60);
  const len = Math.min(out.length - start, Math.floor(fs * Math.min(T60 * 1.3, 4)));
  const M = N + 1;
  const ring = new Float32Array(M);
  let w = 0;
  for (let i = 0; i < M; i++) ring[i] = buf[i]! * sc;
  let prev = 0;
  for (let n = 0; n < len; n++) {
    const r0 = ring[w]!, r1 = ring[(w + 1) % M]!;
    const y = r0 * frac + r1 * (1 - frac); // delay M - 1 + frac = N + frac
    const avg = (1 - damp) * y + damp * prev;
    prev = y;
    ring[w] = g * avg;
    w = (w + 1) % M;
    let e = 1;
    if (h.stopAt !== undefined) { const ts = n / fs + h.t - h.stopAt; if (ts > 0) e = Math.max(0, 1 - ts / 0.04); }
    out[start + n] = (out[start + n] ?? 0) + y * e;
  }
}

export interface Strum {
  t0: number;
  /** MIDI pitches low-string to high-string; null = string not played (muted / missed) */
  notes: Array<number | null>;
  /** per-string dead (thud) flags */
  dead?: boolean[];
  /** per-string amplitude multipliers */
  gain?: number[];
  down?: boolean;
  /** seconds between consecutive strings */
  spread?: number;
  amp?: number;
  /** time all strings of this strum stop ringing (damped), seconds; absent = they ring out */
  stopAt?: number;
}

export interface Colour {
  noiseDb: number; // noise RMS relative to peak signal, dB (e.g. -35)
  eq: Array<{ f: number; q: number; gainDb: number }>;
  lowpassHz: number;
  reverbMix: number;
  reverbT60: number;
}

export function randomColour(rand: () => number, level: 'clean' | 'typical' | 'hard' = 'typical'): Colour {
  const k = level === 'clean' ? 0 : level === 'typical' ? 1 : 2;
  return {
    noiseDb: level === 'clean' ? -60 : -42 + rand() * 0 + (k === 2 ? 16 * rand() : 12 * rand() - 6),
    eq: [0, 1, 2].map(() => ({ f: 100 * Math.pow(30, rand()), q: 0.7 + rand() * 2, gainDb: (rand() * 2 - 1) * (k === 0 ? 0 : 5 + 3 * k) })),
    lowpassHz: k === 0 ? 8000 : 2500 + rand() * 4000,
    reverbMix: k === 0 ? 0 : rand() * (k === 2 ? 0.4 : 0.2),
    reverbT60: 0.2 + rand() * 0.5,
  };
}

function biquadPeak(f: number, q: number, gainDb: number, fs: number): [number, number, number, number, number] {
  const A = Math.pow(10, gainDb / 40), w = (2 * Math.PI * f) / fs, al = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = 1 + al * A, b1 = -2 * c, b2 = 1 - al * A, a0 = 1 + al / A, a1 = -2 * c, a2 = 1 - al / A;
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function biquad(x: Float32Array, c: [number, number, number, number, number]): void {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i]!;
    const y0 = c[0] * x0 + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0; x[i] = y0;
  }
}
function lowpass1(x: Float32Array, fc: number, fs: number, order = 2): void {
  const a = Math.exp((-2 * Math.PI * fc) / fs);
  for (let o = 0; o < order; o++) { let y = 0; for (let i = 0; i < x.length; i++) { y = (1 - a) * x[i]! + a * y; x[i] = y; } }
}

/** Render strums into a buffer of `durSec`, then apply the colouring. Peak-normalised to 0.5 before noise is added. */
export function renderStrums(strums: Strum[], durSec: number, fs: number, seed: number, colour: Colour): Float32Array {
  const rand = rng(seed);
  const out = new Float32Array(Math.round(durSec * fs));
  for (const s of strums) {
    const spread = s.spread ?? 0.008 + rand() * 0.014;
    const idx = s.notes.map((_, i) => i);
    const order = s.down === false ? idx.slice().reverse() : idx;
    let k = 0;
    for (const i of order) {
      const m = s.notes[i];
      if (m === null || m === undefined) continue;
      const vel = (s.amp ?? 1) * (s.gain?.[i] ?? 1) * (0.75 + 0.5 * rand());
      pluck(out, fs, { midi: m, t: s.t0 + k * spread + rand() * 0.002, amp: vel, dead: s.dead?.[i], stopAt: s.stopAt, cents: (rand() * 2 - 1) * 6 }, rand);
      k++;
    }
  }
  // colouring
  for (const e of colour.eq) biquad(out, biquadPeak(e.f, e.q, e.gainDb, fs));
  lowpass1(out, colour.lowpassHz, fs);
  if (colour.reverbMix > 0) {
    // Schroeder reverb: 4 feedback combs in parallel, 2 allpasses in series. Cheap and plenty for room colouring.
    const wet = new Float32Array(out.length);
    for (const ms of [29.7, 37.1, 41.1, 43.7]) {
      const d = Math.round((ms / 1000) * fs), fb = Math.pow(10, (-3 * (d / fs)) / colour.reverbT60);
      const line = new Float32Array(d); let p = 0;
      for (let n = 0; n < out.length; n++) { const y = out[n]! + line[p]! * fb; line[p] = y; p = (p + 1) % d; wet[n] += y * 0.25; }
    }
    for (const ms of [5.0, 1.7]) {
      const d = Math.round((ms / 1000) * fs), line = new Float32Array(d); let p = 0;
      for (let n = 0; n < wet.length; n++) { const z = line[p]!; const y = -0.7 * wet[n]! + z; line[p] = wet[n]! + 0.7 * y; p = (p + 1) % d; wet[n] = y; }
    }
    for (let n = 0; n < out.length; n++) out[n] = out[n]! * (1 - colour.reverbMix) + wet[n]! * colour.reverbMix * 0.6;
  }
  let pk = 0;
  for (const v of out) pk = Math.max(pk, Math.abs(v));
  const g = pk > 0 ? 0.5 / pk : 1;
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * g;
  // noise: pink-ish (leaky integral of white) + hum-free
  const nl = 0.5 * Math.pow(10, colour.noiseDb / 20);
  let p = 0;
  for (let i = 0; i < out.length; i++) { p = 0.97 * p + (rand() * 2 - 1) * 0.35; out[i] += nl * (p * 1.4 + (rand() * 2 - 1) * 0.5); }
  return out;
}

/** String pitches of a shape, `null` where muted. */
export function shapeNotes(frets: readonly number[], capo = 0): Array<number | null> {
  return frets.map((f, i) => (f >= 0 ? STANDARD_TUNING[i]! + capo + f : null));
}
