import type { AbstainReason, PitchFrame } from '../events.js';
import { hzToMidi } from '../music.js';

export interface YinOptions {
  sampleRate: number;
  /** Analysis window in samples (even). Lowest trackable pitch ~ sampleRate / (frameSize/2). Default 2048. */
  frameSize?: number;
  /** Samples between analyses. Default 512. */
  hop?: number;
  minHz?: number; // default 50
  maxHz?: number; // default 1200
  /** YIN absolute threshold on the normalised difference (lower = stricter). Default 0.15. */
  threshold?: number;
  /** Below this RMS the frame is `silence`. Default 0.004 (~ -48 dBFS). */
  silenceRms?: number;
  /** Frames whose confidence (1 - dip) is below this abstain as `low-confidence`. Default 0.7. */
  minConfidence?: number;
  a4Hz?: number;
}

/**
 * Streaming YIN (de Cheveigné & Kawahara 2002) monophonic pitch tracker.
 *
 * - Pure TypeScript, no DOM/Node APIs, no allocation after construction in `push`: safe to run
 *   inside an AudioWorkletProcessor. Feed it whatever block size the host gives you.
 * - Direct O(W * tauMax) difference function (W = frameSize/2): ~1M multiply-adds per frame at the
 *   defaults. An FFT formulation (as Daily Fret's pitch.ts uses) is a future optimisation.
 * - It refuses rather than guesses: silence, aperiodic frames and weak dips come back with
 *   `abstain` set and hz = null. It tracks ONE pitch. Chords or two ringing strings are not
 *   detected as such; `confidence` measures periodicity, not correctness.
 */
export class YinPitchTracker {
  readonly sampleRate: number;
  readonly frameSize: number;
  readonly hop: number;
  /** Worst-case delay between a sound starting and the first frame that fully contains it, ms. */
  readonly algorithmicLatencyMs: number;
  private readonly W: number;
  private readonly tauMin: number;
  private readonly tauMax: number;
  private readonly threshold: number;
  private readonly silenceRms: number;
  private readonly minConfidence: number;
  private readonly a4: number;
  private readonly buf: Float32Array;
  private readonly d: Float64Array;
  private filled = 0;
  private framesEmitted = 0;
  private samplesConsumed = 0; // samples dropped off the front of the buffer so far
  private readonly out: PitchFrame = { time: 0, hz: null, midiFloat: null, confidence: 0, rms: 0, abstain: null };

  constructor(opts: YinOptions) {
    this.sampleRate = opts.sampleRate;
    this.frameSize = opts.frameSize ?? 2048;
    if (this.frameSize % 2 !== 0) throw new Error('frameSize must be even');
    this.hop = opts.hop ?? 512;
    if (this.hop < 1 || this.hop > this.frameSize) throw new Error('hop must be in [1, frameSize]');
    this.W = this.frameSize / 2;
    const minHz = opts.minHz ?? 50;
    const maxHz = opts.maxHz ?? 1200;
    this.tauMin = Math.max(2, Math.floor(this.sampleRate / maxHz));
    this.tauMax = Math.min(this.W - 1, Math.ceil(this.sampleRate / minHz));
    if (this.tauMax <= this.tauMin + 2) throw new Error('frameSize too small for the requested minHz/maxHz');
    this.threshold = opts.threshold ?? 0.15;
    this.silenceRms = opts.silenceRms ?? 0.004;
    this.minConfidence = opts.minConfidence ?? 0.7;
    this.a4 = opts.a4Hz ?? 440;
    this.buf = new Float32Array(this.frameSize);
    this.d = new Float64Array(this.tauMax + 2);
    this.algorithmicLatencyMs = ((this.frameSize + this.hop) / this.sampleRate) * 1000;
  }

  /** Lowest pitch this configuration can resolve, Hz. */
  get lowestHz(): number {
    return this.sampleRate / this.tauMax;
  }

  reset(): void {
    this.filled = 0;
    this.framesEmitted = 0;
    this.samplesConsumed = 0;
  }

  /**
   * Feed samples; `onFrame` is called once per completed hop. The frame object is REUSED between
   * calls: copy what you need (or use `pushCollect`).
   */
  push(samples: Float32Array, onFrame: (f: PitchFrame) => void): void {
    let i = 0;
    while (i < samples.length) {
      const room = this.frameSize - this.filled;
      const take = Math.min(room, samples.length - i);
      this.buf.set(samples.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;
      if (this.filled === this.frameSize) {
        this.analyse();
        onFrame(this.out);
        // keep the last (frameSize - hop) samples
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

  private abstain(reason: AbstainReason, confidence: number, rms: number): void {
    const o = this.out;
    o.hz = null;
    o.midiFloat = null;
    o.confidence = confidence;
    o.abstain = reason;
    o.rms = rms;
  }

  private analyse(): void {
    const { buf, W, d, tauMin, tauMax } = this;
    this.out.time = (this.samplesConsumed + this.frameSize / 2) / this.sampleRate;
    this.framesEmitted++;

    let energy = 0;
    for (let j = 0; j < this.frameSize; j++) energy += buf[j]! * buf[j]!;
    const rms = Math.sqrt(energy / this.frameSize);
    if (rms < this.silenceRms) return this.abstain('silence', 0, rms);

    // difference function d(tau)
    for (let tau = 1; tau <= tauMax + 1 && tau < W; tau++) {
      let s = 0;
      for (let j = 0; j < W; j++) {
        const x = buf[j]! - buf[j + tau]!;
        s += x * x;
      }
      d[tau] = s;
    }
    // cumulative mean normalised difference, in place
    let running = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax + 1 && tau < W; tau++) {
      running += d[tau]!;
      d[tau] = running > 0 ? (d[tau]! * tau) / running : 1;
    }

    // first dip below threshold, then walk to its local minimum
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau]! < this.threshold) {
        while (tau + 1 <= tauMax && d[tau + 1]! < d[tau]!) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      // nothing convincing: report the global minimum's depth as the (low) confidence, then abstain
      let m = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau]! < m) m = d[tau]!;
      return this.abstain('aperiodic', Math.max(0, 1 - m), rms);
    }

    const confidence = Math.max(0, Math.min(1, 1 - d[best]!));
    // parabolic interpolation around the minimum
    let tauF = best;
    if (best > tauMin && best < tauMax) {
      const a = d[best - 1]!, b = d[best]!, c = d[best + 1]!;
      const den = a - 2 * b + c;
      if (den > 1e-12) tauF = best + (a - c) / (2 * den);
    }
    const hz = this.sampleRate / tauF;
    if (confidence < this.minConfidence) return this.abstain('low-confidence', confidence, rms);
    const o = this.out;
    o.hz = hz;
    o.midiFloat = hzToMidi(hz, this.a4);
    o.confidence = confidence;
    o.rms = rms;
    o.abstain = null;
  }
}
