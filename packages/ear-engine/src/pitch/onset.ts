import type { UnpitchedOnsetEvent } from '../events.js';

export interface OnsetOptions {
  sampleRate: number;
  /** Block length for the level estimate, samples. Default 256. */
  block?: number;
  /** Rise over the recent level that counts as an onset. Default 3 (about +9.5 dB). */
  ratio?: number;
  /** Ignore blocks below this RMS. Default 0.01. */
  floorRms?: number;
  /** Minimum seconds between onsets. Default 0.08. */
  refractorySec?: number;
}

/**
 * Crude broadband energy-rise onset detector. Emits `UnpitchedOnsetEvent`s: it makes no claim
 * about pitch and cannot tell a re-attack from a swell inside a ringing note. It is the minimal
 * placeholder for the unpitched-onset slot of the event model; a spectral-flux detector with
 * measured behaviour is an M1 item.
 */
export class EnergyOnsetDetector {
  private readonly block: number;
  private readonly ratio: number;
  private readonly floor: number;
  private readonly refractory: number;
  private readonly sr: number;
  private acc = 0;
  private n = 0;
  private blocks = 0;
  private hist: number[] = [];
  private lastOnset = -Infinity;

  constructor(opts: OnsetOptions) {
    this.sr = opts.sampleRate;
    this.block = opts.block ?? 256;
    this.ratio = opts.ratio ?? 3;
    this.floor = opts.floorRms ?? 0.01;
    this.refractory = opts.refractorySec ?? 0.08;
  }

  push(samples: Float32Array): UnpitchedOnsetEvent[] {
    const out: UnpitchedOnsetEvent[] = [];
    for (let i = 0; i < samples.length; i++) {
      this.acc += samples[i]! * samples[i]!;
      if (++this.n === this.block) {
        const rms = Math.sqrt(this.acc / this.block);
        this.acc = 0;
        this.n = 0;
        const t = (this.blocks * this.block) / this.sr;
        this.blocks++;
        const recent = this.hist.length ? Math.max(...this.hist) : 0;
        if (rms >= this.floor && t - this.lastOnset >= this.refractory && this.hist.length >= 2) {
          const strength = rms / Math.max(recent, 1e-6);
          if (strength >= this.ratio) {
            this.lastOnset = t;
            out.push({
              kind: 'onset',
              time: t,
              strength,
              confidence: Math.min(1, (strength - 1) / (this.ratio * 3)),
              confidenceKind: 'onset-strength',
              source: 'energy-onset@0',
            });
          }
        }
        this.hist.push(rms);
        if (this.hist.length > 6) this.hist.shift();
      }
    }
    return out;
  }
}
