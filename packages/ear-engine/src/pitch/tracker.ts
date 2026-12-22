import { finite } from '../audio/finite.js';
import type { AbstainReason, PitchFrame } from '../events.js';
import { hzToMidi } from '../music.js';
import { FFT, nextPow2 } from './fft.js';

export type PitchAlgorithm = 'yin' | 'mpm';

export interface PitchTrackerOptions {
  sampleRate: number;
  /** 'yin' (de Cheveigne & Kawahara 2002) or 'mpm' (McLeod & Wyvill 2005). Default 'mpm' (see README for the measurements behind the choice). */
  algorithm?: PitchAlgorithm;
  /**
   * How much audio one analysis looks at, seconds: at least this, rounded up to a power of two samples. The default
   * 0.0426 is 2048 samples at 44.1 and 48 kHz, and the same length in time on a 96 kHz interface or a 16 kHz headset
   * mic. A window in samples would be 21 ms at 96 kHz (too short for a low E) and 128 ms at 16 kHz (late).
   */
  windowSec?: number;
  /** The same in samples, for a caller that knows its rate; overrides `windowSec`. */
  frameSize?: number;
  /** Samples between analyses. Default a quarter of the window (512 at 44.1 and 48 kHz), or 512 when `frameSize` is given. */
  hop?: number;
  minHz?: number; // default 60
  maxHz?: number; // default 1400
  /** YIN absolute threshold on the normalised difference (lower = stricter). Ignored by MPM. Default 0.15. */
  yinThreshold?: number;
  /** MPM key-maximum constant (fraction of the highest peak a peak must reach). Ignored by YIN. Default 0.9. */
  mpmK?: number;
  /** Below this RMS the frame is `silence`. Default 0.004 (~ -48 dBFS). */
  silenceRms?: number;
  /**
   * Let that level follow the room: 8 dB over the room's own noise (`roomRms`), from -64 dBFS up to `silenceRms`. For a
   * mic without automatic gain, where a guitar a metre away can sit under a fixed level in a silent room. Default false.
   */
  followRoom?: boolean;
  /** Frames whose confidence is below this abstain as `low-confidence`. Default 0.7. */
  minConfidence?: number;
  /** Promote to the lower octave when the period two times longer fits clearly better than the chosen one. Deliberately stateless: a continuity rule ("stay in the previous octave") was tried and rejected because every periodic signal is also periodic at 2x its period, so it would also suppress genuine octave leaps (sung P8). Default true. */
  octaveGuard?: boolean;
  a4Hz?: number;
}

/** Minimal 'score' (higher = more periodic) based tracker core shared by YIN and MPM. */
const PROMOTE_MIN_MISS = 0.05; // never promote when tau already fits almost perfectly (ties between tau and 2*tau are noise)
const WINDOW_SEC = 0.0426;
const PROMOTE_RATIO = 0.5; // 2*tau is the period if its dip is less than half as deep a miss as tau's
/** `followRoom`: lowest silence level, how far over the room it sits (8 dB), and how fast the room's level may rise (1.1 dB a second). */
const ROOM_MIN_RMS = 0.0006, OVER_ROOM = 10 ** (8 / 20), ROOM_UP_PER_SEC = 1.138;

/**
 * Streaming monophonic pitch tracker, FFT-based (O(N log N) per frame), for the browser main
 * thread or an AudioWorklet.
 *
 * - Pure TypeScript. No DOM/Node APIs. Nothing is allocated in `push` after construction.
 * - Feed any block size (128-sample worklet quanta included): frames are produced once per `hop`
 *   samples after the first `frameSize` samples, and the result does not depend on chunking.
 * - It refuses rather than guesses: silence, aperiodic frames and weak periodicity come back with
 *   `abstain` set and hz = null. It tracks ONE pitch; chords/two strings ringing together are
 *   not detected as such (confidence = periodicity, not correctness).
 * - The window is split as W + tauMax = frameSize: the difference/NSDF is computed over a fixed
 *   window W of samples against lags up to tauMax (the "true YIN" formulation), so the lowest
 *   trackable pitch needs W to hold at least a period or two (checked in the constructor).
 */
export class PitchTracker {
  readonly sampleRate: number;
  readonly algorithm: PitchAlgorithm;
  readonly frameSize: number;
  readonly hop: number;
  readonly minHz: number;
  readonly maxHz: number;
  /** Duration of audio one analysis looks at, ms. A note's pitch is only fully "in" the window this long after it starts. */
  readonly windowMs: number;
  /** Spacing between frames, ms. */
  readonly hopMs: number;

  private readonly W: number;
  private readonly tauMin: number;
  private readonly tauMax: number;
  private readonly yinThreshold: number;
  private readonly mpmK: number;
  private readonly silenceRms: number;
  private readonly followRoom: boolean;
  private readonly roomUp: number;
  private readonly minConfidence: number;
  private readonly octaveGuard: boolean;
  private readonly a4: number;

  private readonly buf: Float32Array;
  private readonly x: Float64Array;
  private readonly prefix: Float64Array;
  private readonly score: Float64Array; // index 0..tauMax+1
  private readonly fft: FFT;
  private readonly M: number;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly pr: Float64Array;
  private readonly pi: Float64Array;
  private readonly peaks: Int32Array;

  private filled = 0;
  private samplesConsumed = 0;
  private room = 0;
  private readonly out: PitchFrame = { time: 0, hz: null, midiFloat: null, confidence: 0, rms: 0, abstain: null };

  constructor(opts: PitchTrackerOptions) {
    this.sampleRate = opts.sampleRate;
    this.algorithm = opts.algorithm ?? 'mpm';
    this.frameSize = opts.frameSize ?? nextPow2((opts.windowSec ?? WINDOW_SEC) * opts.sampleRate);
    this.hop = opts.hop ?? (opts.frameSize === undefined ? this.frameSize >> 2 : 512);
    if (this.hop < 1 || this.hop > this.frameSize) throw new Error('hop must be in [1, frameSize]');
    this.minHz = opts.minHz ?? 60;
    this.maxHz = opts.maxHz ?? 1400;
    this.tauMin = Math.max(2, Math.floor(this.sampleRate / this.maxHz));
    this.tauMax = Math.ceil(this.sampleRate / this.minHz) + 1;
    this.W = this.frameSize - this.tauMax;
    if (this.W < Math.max(64, this.tauMax / 2))
      throw new Error(`frameSize ${this.frameSize} too small for minHz ${this.minHz} at ${this.sampleRate} Hz (analysis window would be ${this.W} samples); raise frameSize or minHz`);
    if (this.tauMax <= this.tauMin + 2) throw new Error('minHz/maxHz leave no usable lag range');
    this.yinThreshold = opts.yinThreshold ?? 0.15;
    this.mpmK = opts.mpmK ?? 0.9;
    this.silenceRms = opts.silenceRms ?? 0.004;
    this.followRoom = opts.followRoom ?? false;
    this.roomUp = ROOM_UP_PER_SEC ** (this.hop / this.sampleRate);
    this.minConfidence = opts.minConfidence ?? 0.7;
    this.octaveGuard = opts.octaveGuard ?? true;
    this.a4 = opts.a4Hz ?? 440;
    this.windowMs = (this.frameSize / this.sampleRate) * 1000;
    this.hopMs = (this.hop / this.sampleRate) * 1000;

    this.M = nextPow2(this.frameSize);
    this.fft = new FFT(this.M);
    this.buf = new Float32Array(this.frameSize);
    this.x = new Float64Array(this.frameSize);
    this.prefix = new Float64Array(this.frameSize + 1);
    this.score = new Float64Array(this.tauMax + 2);
    this.re = new Float64Array(this.M);
    this.im = new Float64Array(this.M);
    this.pr = new Float64Array(this.M);
    this.pi = new Float64Array(this.M);
    this.peaks = new Int32Array(Math.ceil(this.tauMax / 2) + 2);
  }

  /** Lowest pitch this configuration can resolve, Hz. */
  get lowestHz(): number {
    return this.sampleRate / (this.tauMax - 1);
  }

  /** With `followRoom`: how loud the room's own noise is, RMS. 0 before the first frame. */
  get roomRms(): number {
    return this.room;
  }

  reset(): void {
    this.filled = 0;
    this.samplesConsumed = 0;
    this.room = 0;
  }

  /** Feed samples; `onFrame` is called once per completed hop. The frame object is REUSED between calls: copy what you need (or use `pushCollect`). */
  push(samples: Float32Array, onFrame: (f: PitchFrame) => void): void {
    samples = finite(samples);
    let i = 0;
    while (i < samples.length) {
      const take = Math.min(this.frameSize - this.filled, samples.length - i);
      this.buf.set(samples.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;
      if (this.filled === this.frameSize) {
        this.analyse();
        if (this.followRoom) this.hearRoom();
        onFrame(this.out);
        this.buf.copyWithin(0, this.hop, this.frameSize);
        this.filled = this.frameSize - this.hop;
        this.samplesConsumed += this.hop;
      }
    }
  }

  /** Convenience for tests/offline use: allocates. */
  pushCollect(samples: Float32Array): PitchFrame[] {
    const frames: PitchFrame[] = [];
    this.push(samples, (f) => frames.push({ ...f }));
    return frames;
  }

  private fail(reason: AbstainReason, confidence: number, rms: number): void {
    const o = this.out;
    o.hz = null;
    o.midiFloat = null;
    o.confidence = Math.max(0, Math.min(1, confidence));
    o.abstain = reason;
    o.rms = rms;
  }

  /** The level under which a frame is silence. */
  private silenceLevel(): number {
    return this.followRoom ? Math.min(this.silenceRms, Math.max(ROOM_MIN_RMS, this.room * OVER_ROOM)) : this.silenceRms;
  }

  /**
   * Take in the room's noise from the last frame: the part of it that does not repeat, at its quietest lately. The
   * confidence is the share of the power that does, so a string that is ringing is not taken for the room.
   */
  private hearRoom(): void {
    const level = Math.max(this.out.rms * Math.sqrt(1 - this.out.confidence), 1e-6);
    if (this.room === 0) this.room = level;
    else if (level < this.room) this.room += 0.2 * (level - this.room);
    else this.room *= this.roomUp;
  }

  private analyse(): void {
    const { buf, x, W, tauMin, tauMax, score, prefix, M } = this;
    const N = this.frameSize;
    const time = (this.samplesConsumed + N / 2) / this.sampleRate;
    this.out.time = time;

    let sum = 0;
    for (let j = 0; j < N; j++) sum += buf[j]!;
    const mean = sum / N;
    let energy = 0;
    prefix[0] = 0;
    for (let j = 0; j < N; j++) {
      const v = buf[j]! - mean;
      x[j] = v;
      energy += v * v;
      prefix[j + 1] = energy;
    }
    const rms = Math.sqrt(energy / N);
    if (rms < this.silenceLevel()) return this.fail('silence', 0, rms);

    // c(tau) = sum_{j<W} x[j] x[j+tau], tau = 0..tauMax via one packed complex FFT + one inverse.
    const { re, im, pr, pi } = this;
    for (let j = 0; j < W; j++) re[j] = x[j]!;
    re.fill(0, W);
    for (let j = 0; j < N; j++) im[j] = x[j]!;
    im.fill(0, N);
    this.fft.transform(re, im);
    for (let k = 0; k < M; k++) {
      const k2 = (M - k) & (M - 1);
      const zr = re[k]!, zi = im[k]!, wr = re[k2]!, wi = im[k2]!;
      const ar = (zr + wr) / 2, ai = (zi - wi) / 2; // spectrum of the W-sample window
      const br = (zi + wi) / 2, bi = -(zr - wr) / 2; // spectrum of the full buffer
      // conj(A) * B, then conjugated again for the forward-FFT-as-inverse trick
      pr[k] = ar * br + ai * bi;
      pi[k] = -(ar * bi - ai * br);
    }
    this.fft.transform(pr, pi); // pr[tau] / M = c(tau)

    const e0 = prefix[W]!;
    const yin = this.algorithm === 'yin';
    // score: YIN -> 1 - CMND, MPM -> NSDF. Higher is more periodic.
    let running = 0;
    score[0] = 1;
    for (let tau = 1; tau <= tauMax + 1 && tau < N - W + 1; tau++) {
      const c = pr[tau]! / M;
      const m = prefix[tau + W]! - prefix[tau]!;
      const den = e0 + m;
      if (yin) {
        const d = e0 + m - 2 * c;
        running += d;
        score[tau] = running > 0 ? 1 - (d * tau) / running : 0;
      } else {
        score[tau] = den > 0 ? (2 * c) / den : 0;
      }
    }

    const best = yin ? this.pickYin(tauMin, tauMax) : this.pickMpm(tauMin, tauMax);
    if (best < 0) return this.fail('aperiodic', 0, rms);
    let tau = best;
    let s = score[tau]!;

    if (this.octaveGuard) {
      // 1) promotion to the lower octave: the period twice as long is clearly the better fit.
      const t2 = tau * 2;
      if (t2 <= tauMax) {
        const a = this.localBest(t2);
        if (a > 0 && 1 - s > PROMOTE_MIN_MISS && 1 - score[a]! < PROMOTE_RATIO * (1 - s)) {
          tau = a;
          s = score[a]!;
        }
      }
    }

    // parabolic interpolation of the score peak
    let tauF = tau;
    if (tau > tauMin && tau < tauMax) {
      const a = score[tau - 1]!, b = score[tau]!, c = score[tau + 1]!;
      const den = a - 2 * b + c;
      if (den < -1e-12) {
        const shift = (0.5 * (a - c)) / den;
        if (Math.abs(shift) < 1) tauF = tau + shift;
      }
    }
    const hz = this.sampleRate / tauF;
    const confidence = Math.max(0, Math.min(1, s));
    if (confidence < this.minConfidence) return this.fail(confidence < 0.5 ? 'aperiodic' : 'low-confidence', confidence, rms);
    if (hz < this.minHz * 0.98 || hz > this.maxHz * 1.02) return this.fail('out-of-range', confidence, rms);
    const o = this.out;
    o.hz = hz;
    o.midiFloat = hzToMidi(hz, this.a4);
    o.confidence = confidence;
    o.rms = rms;
    o.abstain = null;
  }

  /** Strongest local score maximum within +-4% of `tau` (at least +-2 samples), or -1. */
  private localBest(tau: number): number {
    const r = Math.max(2, Math.round(tau * 0.04));
    const lo = Math.max(this.tauMin, tau - r), hi = Math.min(this.tauMax, tau + r);
    let best = -1;
    let bv = -Infinity;
    for (let t = lo; t <= hi; t++) {
      if (this.score[t]! > bv && this.score[t]! >= this.score[t - 1]! && this.score[t]! >= this.score[t + 1]!) {
        bv = this.score[t]!;
        best = t;
      }
    }
    return best;
  }

  private pickYin(tauMin: number, tauMax: number): number {
    const { score } = this;
    const thr = 1 - this.yinThreshold;
    for (let t = tauMin; t <= tauMax; t++) {
      if (score[t]! > thr) {
        while (t + 1 <= tauMax && score[t + 1]! > score[t]!) t++;
        return t;
      }
    }
    let bt = -1, bv = -Infinity;
    for (let t = tauMin; t <= tauMax; t++) if (score[t]! > bv) { bv = score[t]!; bt = t; }
    return bt;
  }

  private pickMpm(tauMin: number, tauMax: number): number {
    const { score, peaks } = this;
    let t = 1;
    while (t < tauMax && score[t]! > 0) t++; // skip the lobe around tau = 0
    let n = 0;
    let top = -Infinity;
    while (t <= tauMax) {
      while (t <= tauMax && score[t]! <= 0) t++;
      let bt = -1, bv = -Infinity;
      while (t <= tauMax && score[t]! > 0) {
        if (score[t]! > bv) { bv = score[t]!; bt = t; }
        t++;
      }
      if (bt >= tauMin && bt <= tauMax && bt > 1 && n < peaks.length) {
        peaks[n++] = bt;
        if (bv > top) top = bv;
      }
    }
    for (let i = 0; i < n; i++) if (score[peaks[i]!]! >= this.mpmK * top) return peaks[i]!;
    return -1;
  }
}

/**
 * Tracker settings by use, for any sample rate. Measured in packages/realtime-bench (results/realtime.json):
 * - guitar: 2048/512 samples at 44.1 and 48 kHz, reaches the low E (82 Hz); 46 ms window, a new frame every 11.6 ms.
 * - voice: 1024/256 at those rates, lowest 90 Hz; 23 ms window follows vibrato better (median error on +-50 c
 *   vibrato about half that of the 46 ms window). Basses singing below F#2 need `minHz: 60` and the guitar's window.
 */
export const TRACKER_PRESETS = {
  guitar: { algorithm: 'mpm', windowSec: WINDOW_SEC, minHz: 60, maxHz: 1400 },
  voice: { algorithm: 'mpm', windowSec: WINDOW_SEC / 2, minHz: 90, maxHz: 1100 },
} as const satisfies Record<string, Omit<PitchTrackerOptions, 'sampleRate'>>;
