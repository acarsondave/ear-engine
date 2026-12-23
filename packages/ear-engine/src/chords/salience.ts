/**
 * Harmonic-aware pitch salience for chord verification: a non-negative least-squares fit of a short magnitude
 * spectrum by a dictionary of guitar-note harmonic combs (one atom per semitone, MIDI 36..88) plus two
 * broadband-noise atoms. The fit's coefficients are per-semitone activations that explain each partial once
 * (an A2 and its octave-higher A3 share partials; NNLS decides how much belongs to which), which is what
 * lets "is the low string actually sounding" be asked directly instead of read off a 12-bin chroma.
 *
 * Idea after NNLS-Chroma (Mauch & Dixon, ISMIR 2010: approximate-transcription NNLS on a log-frequency
 * spectrum with a note-profile dictionary). Re-implemented from the published description: here on a
 * Hann-window linear spectrum, with the window's exact main-lobe shape as the partial kernel and a Gram-matrix
 * coordinate-descent solver, so one fit is ~50x50 multiply-adds and fits any real-time budget.
 * Browser-safe (no Node imports).
 */
import { FFT } from '../pitch/fft.js';

export const SAL_MIDI_MIN = 36;
export const SAL_MIDI_MAX = 88;
export const SAL_NOTES = SAL_MIDI_MAX - SAL_MIDI_MIN + 1;

export interface SalienceParams {
  /** Partial amplitude falls as h^-alpha. */
  alpha: number;
  /** Extra weight on the fundamental (guitar mics under-represent it on low strings). */
  beta: number;
  /** Magnitude compression exponent applied to the spectrum (and to the atoms). */
  power: number;
  /** L1 penalty on note coefficients, as a fraction of the largest correlation. */
  lambda: number;
  /** Partials per note. */
  partials: number;
  bandLoHz: number;
  bandHiHz: number;
  nfft: number;
  /** Global tuning offset of the instrument, cents (A4 = 440 * 2^(cents/1200)). */
  tuningCents: number;
  /** Relative frequency tolerance of a partial (detune, string stiffness): atoms get a flat top this wide. */
  tolRel: number;
  /** Ring-over subtraction: fraction of the magnitude spectrum of the audio just before the strike removed from the post-strike spectrum (0 = off). */
  ringGamma: number;
  /**
   * Automatic tuning search: besides `tuningCents` the fit tries instrument offsets in steps of `tuneStepCents` up to +-tuneSearchCents
   * (hill-climbing outward from 0) and keeps the one that leaves the least unexplained energy, if it beats the nominal tuning by
   * `tuneMinGain` (relative residual drop; keeps in-tune audio on the nominal dictionary). 0 = off.
   */
  tuneSearchCents: number;
  tuneStepCents: number;
  tuneMinGain: number;
  /**
   * Lowest note the guitar can play (MIDI); notes under it stay out of the fit and read 0. With them in, the thump of a strum and the
   * undertones several strings share pass for a C2, C#2, D2 or D#2 that nobody can play in standard tuning, and an Em is taken for a C.
   * 40 is E2, the open low string. Pass the lowest string's note for a guitar tuned down (38 for drop D), never under `SAL_MIDI_MIN`.
   */
  lowestMidi: number;
}
export const DEFAULT_SALIENCE: SalienceParams = {
  alpha: 0.6, beta: 0.6, power: 0.6, lambda: 0.02, partials: 10, bandLoHz: 70, bandHiHz: 3500, nfft: 4096, tuningCents: 0, tolRel: 0.003, ringGamma: 0,
  tuneSearchCents: 30, tuneStepCents: 10, tuneMinGain: 0.04, lowestMidi: 40,
};

export interface SalienceResult {
  /** Activation per semitone, index 0 = MIDI 36. Units: compressed-magnitude amplitude of the note's strongest partial. */
  act: Float64Array;
  /** Energy fraction left unexplained after the fit (0 = perfect). */
  residual: number;
  /** Share of the fitted energy assigned to the noise atoms (0..1). */
  noiseShare: number;
  /** The compressed magnitude spectrum that was fitted (bins kLo..kHi of an nfft FFT), for the string-level veto (strings.ts). */
  spec: Float32Array;
  /** Window length (samples) the spectrum came from. */
  winLen: number;
  /** Instrument tuning offset (cents, relative to `tuningCents`) of the dictionary the fit used; 0 when in tune or the search is off. */
  tuneCents: number;
}

interface Dict {
  /** Per-atom sparse column: bins and values. */
  bins: Int32Array[];
  vals: Float64Array[];
  gram: Float64Array; // NA x NA
  diag: Float64Array;
}

function hannKernel(d: number): number {
  const a = Math.abs(d);
  if (a >= 2.6) return 0;
  if (a < 1e-9) return 1;
  if (Math.abs(a - 1) < 1e-6) return 0.5;
  return Math.abs(Math.sin(Math.PI * a) / (Math.PI * a * (1 - a * a)));
}

/** Harmonic-comb atom of a note with fundamental f0 for a window of L samples: sparse bins (relative to kLo) and values. Shared with the string veto (strings.ts). */
export function noteAtom(p: SalienceParams, fs: number, L: number, kLo: number, kHi: number, f0: number, keep?: (h: number, f: number) => boolean): { bins: Int32Array; vals: Float64Array } {
  const n = p.nfft, binHz = fs / n;
  const acc = new Float64Array(kHi - kLo + 1);
  for (let h = 1; h <= p.partials; h++) {
    const f = f0 * h;
    if (f > p.bandHiHz + 100) break;
    if (keep && !keep(h, f)) continue;
    const w = Math.pow(h === 1 ? p.beta : 1, p.power) * Math.pow(Math.pow(h, -p.alpha), p.power);
    const kc = f / binHz;
    for (let k = Math.max(kLo, Math.floor(kc - 3 * (n / L) - (p.tolRel * f) / binHz)); k <= Math.min(kHi, Math.ceil(kc + 3 * (n / L) + (p.tolRel * f) / binHz)); k++) {
      const dlt = ((k - kc) * binHz * L) / fs;
      const kv = hannKernel(Math.max(0, Math.abs(dlt) - (p.tolRel * f * L) / fs));
      if (kv > 0) acc[k - kLo]! += w * Math.pow(kv, p.power);
    }
  }
  let count = 0;
  for (let k = 0; k < acc.length; k++) if (acc[k]! > 0) count++;
  const bins = new Int32Array(count), vals = new Float64Array(count);
  for (let k = 0, j = 0; k < acc.length; k++) if (acc[k]! > 0) { bins[j] = k; vals[j++] = acc[k]!; }
  return { bins, vals };
}

/** Solves for note activations from a windowed audio segment at one sample rate. Reuses buffers; not re-entrant. */
export class NoteSalience {
  readonly params: SalienceParams;
  readonly fs: number;
  private readonly fft: FFT;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly kLo: number;
  private readonly kHi: number;
  private readonly dicts = new Map<string, Dict>();
  private readonly NA = SAL_NOTES + 2;
  /** Index of the first note in the fit (`lowestMidi`). */
  private readonly first: number;
  private readonly b: Float64Array;
  private readonly c: Float64Array;
  private readonly pm: Float64Array;
  private readonly re2: Float64Array;
  private readonly im2: Float64Array;
  private readonly x: Float64Array;
  private readonly windows = new Map<number, Float64Array>();

  constructor(fs: number, params: Partial<SalienceParams> = {}) {
    this.params = { ...DEFAULT_SALIENCE, ...params };
    this.fs = fs;
    this.first = Math.max(0, Math.ceil(this.params.lowestMidi) - SAL_MIDI_MIN);
    const n = this.params.nfft;
    this.fft = new FFT(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.kLo = Math.max(1, Math.floor((this.params.bandLoHz * n) / fs));
    this.kHi = Math.min(n / 2 - 1, Math.ceil((this.params.bandHiHz * n) / fs));
    this.b = new Float64Array(this.kHi - this.kLo + 1);
    this.c = new Float64Array(this.NA);
    this.pm = new Float64Array(this.kHi - this.kLo + 1);
    this.re2 = new Float64Array(n);
    this.im2 = new Float64Array(n);
    this.x = new Float64Array(this.NA);
  }

  private hann(L: number): Float64Array {
    let w = this.windows.get(L);
    if (!w) {
      w = new Float64Array(L);
      for (let i = 0; i < L; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / L);
      this.windows.set(L, w);
    }
    return w;
  }

  private dict(L: number, offCents = 0): Dict {
    const key = `${L}:${offCents}`;
    let d = this.dicts.get(key);
    if (d) return d;
    const p = this.params, n = p.nfft, fs = this.fs;
    const nb = this.kHi - this.kLo + 1;
    const binHz = fs / n;
    const bins: Int32Array[] = [], vals: Float64Array[] = [];
    const tune = Math.pow(2, (p.tuningCents + offCents) / 1200);
    for (let i = 0; i < SAL_NOTES; i++) {
      const a = noteAtom(p, fs, L, this.kLo, this.kHi, 440 * tune * Math.pow(2, (SAL_MIDI_MIN + i - 69) / 12));
      bins.push(a.bins); vals.push(a.vals);
    }
    // noise atoms: flat and 1/f-ish
    const flat = new Float64Array(nb).fill(0.5), tilt = new Float64Array(nb);
    for (let k = 0; k < nb; k++) tilt[k] = 0.5 * Math.min(1, 400 / ((k + this.kLo) * binHz));
    const allBins = Int32Array.from({ length: nb }, (_, k) => k);
    bins.push(allBins, allBins);
    vals.push(flat, tilt);
    const NA = this.NA;
    const gram = new Float64Array(NA * NA);
    const dense = bins.map((bi, a) => { const v = new Float64Array(nb); bi.forEach((k, j) => (v[k] = vals[a]![j]!)); return v; });
    for (let a = 0; a < NA; a++) for (let c2 = a; c2 < NA; c2++) {
      let s = 0;
      const va = dense[a]!, vb = dense[c2]!;
      for (let k = 0; k < nb; k++) s += va[k]! * vb[k]!;
      gram[a * NA + c2] = s; gram[c2 * NA + a] = s;
    }
    const diag = new Float64Array(NA);
    for (let a = 0; a < NA; a++) diag[a] = gram[a * NA + a]! + 1e-9;
    d = { bins, vals, gram, diag };
    this.dicts.set(key, d);
    return d;
  }

  /** Magnitude spectrum (same normalisation as the fit) of the pre-strike segment into `pm`. */
  private preSpectrum(pre: ArrayLike<number>): void {
    const L = pre.length, w = this.hann(L);
    let gain = 0;
    for (let i = 0; i < L; i++) { this.re2[i] = pre[i]! * w[i]!; gain += w[i]!; }
    this.re2.fill(0, L); this.im2.fill(0);
    this.fft.transform(this.re2, this.im2);
    for (let k = 0; k < this.pm.length; k++) this.pm[k] = Math.hypot(this.re2[k + this.kLo]!, this.im2[k + this.kLo]!) / gain;
  }

  /** Fit `seg` (any length up to nfft; Hann-windowed internally). */
  analyze(seg: ArrayLike<number>, pre?: ArrayLike<number> | null): SalienceResult {
    const gamma = pre && pre.length === seg.length ? this.params.ringGamma : 0;
    if (gamma > 0) this.preSpectrum(pre!);
    const L = seg.length, n = this.params.nfft, pw = this.params.power;
    const w = this.hann(L);
    let gain = 0;
    for (let i = 0; i < L; i++) { this.re[i] = seg[i]! * w[i]!; gain += w[i]!; }
    this.re.fill(0, L); this.im.fill(0);
    this.fft.transform(this.re, this.im);
    const nb = this.b.length;
    let bb = 0;
    // magnitude normalised by window gain so one unit = one unit of sinusoid amplitude/2, independent of L
    for (let k = 0; k < nb; k++) {
      const kk = k + this.kLo;
      let m = Math.hypot(this.re[kk]!, this.im[kk]!) / gain;
      if (gamma > 0) m = Math.max(0, m - gamma * this.pm[k]!);
      const v = Math.pow(m, pw);
      this.b[k] = v; bb += v * v;
    }
    void n;
    const nominal = this.solve(this.dict(L), bb);
    let best = nominal, bestOff = 0;
    const R = this.params.tuneSearchCents, step = this.params.tuneStepCents;
    if (R > 0 && step > 0 && bb > 0) {
      // hill-climb outward from the nominal tuning, each direction while the residual keeps falling
      for (const dir of [1, -1]) {
        let prev = nominal.res;
        for (let off = dir * step; Math.abs(off) <= R; off += dir * step) {
          const r = this.solve(this.dict(L, off), bb);
          if (r.res >= prev - 1e-9) break;
          prev = r.res;
          if (r.res < best.res - 1e-9) { best = r; bestOff = off; }
        }
      }
      if (best.res > nominal.res * (1 - this.params.tuneMinGain)) { best = nominal; bestOff = 0; }
    }
    return { act: best.act, residual: best.res, noiseShare: best.noiseShare, spec: Float32Array.from(this.b), winLen: L, tuneCents: bestOff };
  }

  /** NNLS of the current spectrum `this.b` on one dictionary. */
  private solve(d: Dict, bb: number): { act: Float64Array; res: number; noiseShare: number } {
    const NA = this.NA, first = this.first;
    let cmax = 0;
    for (let a = first; a < NA; a++) {
      const bi = d.bins[a]!, vi = d.vals[a]!;
      let s = 0;
      for (let j = 0; j < bi.length; j++) s += vi[j]! * this.b[bi[j]!]!;
      this.c[a] = s;
      if (a < SAL_NOTES && s > cmax) cmax = s;
    }
    const lam = this.params.lambda * cmax;
    const x = this.x; x.fill(0);
    const G = d.gram;
    for (let sweep = 0; sweep < 60; sweep++) {
      let maxStep = 0;
      for (let a = first; a < NA; a++) {
        let gx = 0;
        const row = a * NA;
        for (let j = 0; j < NA; j++) gx += G[row + j]! * x[j]!;
        const pen = a < SAL_NOTES ? lam : 0;
        const nx = Math.max(0, x[a]! + (this.c[a]! - pen - gx) / d.diag[a]!);
        const st = Math.abs(nx - x[a]!);
        if (st > maxStep) maxStep = st;
        x[a] = nx;
      }
      if (maxStep < 1e-5) break;
    }
    // residual = |b|^2 - 2 x.c + x'Gx
    let xc = 0, xgx = 0, noise = 0, tot = 0;
    for (let a = first; a < NA; a++) {
      xc += x[a]! * this.c[a]!;
      let gx = 0;
      for (let j = 0; j < NA; j++) gx += G[a * NA + j]! * x[j]!;
      xgx += x[a]! * gx;
    }
    for (let a = first; a < NA; a++) { const e = x[a]! * Math.sqrt(d.diag[a]!); tot += e; if (a >= SAL_NOTES) noise += e; }
    const res = bb > 0 ? Math.max(0, bb - 2 * xc + xgx) / bb : 1;
    return { act: Float64Array.from(x.subarray(0, SAL_NOTES)), res, noiseShare: tot > 0 ? noise / tot : 1 };
  }
}
