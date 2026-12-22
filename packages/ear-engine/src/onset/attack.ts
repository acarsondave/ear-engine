import { FFT, nextPow2 } from '../pitch/fft.js';

export interface AttackDetectorOptions {
  sampleRate: number;
  /** An attack must raise the spectrum by this many dB a band, on average, within about 23 ms ... Default 2.2. */
  minRiseDb?: number;
  /** ... plus this many times what is usual lately (a ringing, buzzing or noisy signal moves by itself). Default 2. */
  overUsual?: number;
  /** Two attacks closer than this are one, seconds. Default 0.07. */
  refractorySec?: number;
}

const FRAME_SEC = 0.0213;
/** Levels are compared with this many frames back: a soft pluck in an echoing room takes that long to build. */
const LAG = 4;
const BANDS_PER_OCTAVE = 6, LOW_HZ = 150, HIGH_HZ = 8000;
/** One band can add this much to the rise, dB: a click in one place is not a pluck. */
const BAND_CAP_DB = 12;
/** A band counts from this far over its own noise floor, dB, so hiss moving about is not an attack. */
const OVER_FLOOR_DB = 6;
/** The floor of a band rises this slowly, dB a second, and falls at once. */
const FLOOR_UP_DB_PER_SEC = 1.5;
/** It starts this far under the first frame, dB: listening may start on a ringing string, which is not the floor. */
const FLOOR_START_DB = 24;
const USUAL_SEC = 0.3;

/**
 * Streaming detector of plucks and other struck sounds: the mean rise, in dB, over log-spaced bands from `LAG` frames back.
 *
 * - Works in dB over each band's own noise floor, so a quiet mic and a loud one give the same answer.
 * - Each band is compared with its neighbours too, so vibrato and bends do not read as attacks.
 * - A note struck while others ring raises only its own bands; that is enough, where a detector of total energy hears nothing.
 * - Any block size; the result does not depend on it. Reports an attack one frame (5 to 8 ms) after its peak.
 */
export class AttackDetector {
  /** Samples between spectra. */
  readonly hop: number;
  private readonly sr: number;
  private readonly size: number;
  private readonly minRise: number;
  private readonly overUsual: number;
  private readonly refractory: number;
  private readonly fft: FFT;
  private readonly win: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly buf: Float32Array;
  /** First FFT bin of each band; the last entry closes the last band. */
  private readonly edges: number[];
  private readonly usualFrames: number;
  private readonly floorUp: number;
  private readonly floor: Float64Array;
  /** Band levels of the last `LAG` frames and the one being filled, as a ring by frame number. */
  private readonly rows: Float64Array[];
  private filled = 0;
  private frames = 0;
  private rises: number[] = [];
  private last = -Infinity;

  constructor(o: AttackDetectorOptions) {
    this.sr = o.sampleRate;
    this.size = nextPow2(FRAME_SEC * o.sampleRate);
    this.hop = this.size >> 2;
    this.minRise = o.minRiseDb ?? 2.2;
    this.overUsual = o.overUsual ?? 2;
    this.refractory = o.refractorySec ?? 0.07;
    this.fft = new FFT(this.size);
    this.win = Float64Array.from({ length: this.size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.size));
    this.re = new Float64Array(this.size);
    this.im = new Float64Array(this.size);
    this.buf = new Float32Array(this.size);
    const bins: number[] = [];
    for (let b = 0; LOW_HZ * 2 ** (b / BANDS_PER_OCTAVE) <= Math.min(HIGH_HZ, this.sr * 0.45); b++) bins.push(Math.max(b + 1, Math.round((LOW_HZ * 2 ** (b / BANDS_PER_OCTAVE) * this.size) / this.sr)));
    this.edges = [...new Set(bins)].sort((a, b) => a - b);
    const bands = this.edges.length - 1, hopSec = this.hop / this.sr;
    this.usualFrames = Math.round(USUAL_SEC / hopSec);
    this.floorUp = FLOOR_UP_DB_PER_SEC * hopSec;
    this.floor = new Float64Array(bands);
    this.rows = Array.from({ length: LAG + 1 }, () => new Float64Array(bands));
  }

  reset(): void {
    this.filled = 0;
    this.frames = 0;
    this.rises = [];
    this.last = -Infinity;
  }

  /** Feed samples; `onAttack` gets the time of each attack, seconds from the first sample. */
  push(samples: Float32Array, onAttack: (at: number) => void): void {
    for (let i = 0; i < samples.length; ) {
      const take = Math.min(this.size - this.filled, samples.length - i);
      this.buf.set(samples.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;
      if (this.filled < this.size) continue;
      const at = this.analyse();
      if (at !== null) onAttack(at);
      this.buf.copyWithin(0, this.hop, this.size);
      this.filled = this.size - this.hop;
    }
  }

  private analyse(): number | null {
    const { re, im, edges, floor, rises, rows } = this, bands = floor.length;
    const now = rows[this.frames % rows.length]!, before = rows[(this.frames + 1) % rows.length]!;
    for (let i = 0; i < this.size; i++) re[i] = this.buf[i]! * this.win[i]!;
    im.fill(0);
    this.fft.transform(re, im);
    for (let b = 0; b < bands; b++) {
      const lo = edges[b]!, hi = edges[b + 1]!;
      let e = 0;
      for (let k = lo; k < hi; k++) e += re[k]! * re[k]! + im[k]! * im[k]!;
      const db = 10 * Math.log10(e / (hi - lo) + 1e-9), f = floor[b]!;
      floor[b] = this.frames === 0 ? db - FLOOR_START_DB : db < f ? f + 0.3 * (db - f) : Math.min(db, f + this.floorUp);
      now[b] = Math.max(db, floor[b]! + OVER_FLOOR_DB);
    }
    let rise = 0;
    if (this.frames >= LAG) for (let b = 0; b < bands; b++) {
      const was = Math.max(before[b]!, before[b - 1] ?? -Infinity, before[b + 1] ?? -Infinity);
      rise += Math.min(BAND_CAP_DB, Math.max(0, now[b]! - was));
    }
    this.frames++;
    rises.push(rise / bands);
    if (rises.length > this.usualFrames + 2) rises.shift();
    // The frame before this one is an attack when it peaks and stands out from the 0.3 s before it.
    const n = rises.length, peak = rises[n - 2] ?? 0;
    if (n < 3 || peak < this.minRise || peak < rises[n - 1]! || peak <= rises[n - 3]!) return null;
    const usual = rises.slice(0, -2).sort((a, b) => a - b);
    if (peak < this.minRise + this.overUsual * usual[usual.length >> 1]!) return null;
    const at = ((this.frames - 2) * this.hop + 0.6 * this.size) / this.sr;
    if (at - this.last < this.refractory) return null;
    this.last = at;
    return at;
  }
}
