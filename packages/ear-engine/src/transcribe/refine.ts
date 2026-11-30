/**
 * Guitar-oriented post-processing of Basic Pitch decoder output. Every step is optional, individually
 * measured on GuitarSet (dev split tuned, held-out split confirmed: see README + bench), and keeps
 * upstream behaviour when its option is off. See docs/DECISIONS.md for what was tried and rejected.
 */
import {
  CONTOUR_BINS_PER_SEMITONE, FFT_HOP, MIDI_OFFSET, N_CONTOUR_BINS, SAMPLE_RATE, modelFramesToTime,
  type ModelOutput, type RawNote,
} from './decode.js';

export interface RefineOptions {
  /**
   * Onset gating by an independent onset detector (spectral flux). Candidates with onset-head strength in
   * [onsetWeak, onsetStrong) are kept only when a detector onset lies within `fluxTolSec`; candidates >= onsetStrong are kept.
   * Needs the decoder to run with onsetThreshold = onsetWeak (done by `transcribe`).
   */
  gate?: { onsetStrong: number; onsetWeak: number; fluxTolSec: number; keepNoOnset: boolean };
  /** Drop a note that is an octave/harmonic partial of a stronger simultaneous lower note. */
  harmonics?: {
    /** Interval classes (semitones above the fundamental) treated as partials, e.g. [12, 19, 24]. */
    intervals: number[];
    /** Drop if amplitude < ratio * fundamental amplitude. */
    ratio: number;
    onsetTolFrames: number;
    /** Minimum fraction of the upper note's frames that overlap the fundamental. */
    minOverlap: number;
  };
  /** Same idea for sub-octave ghosts: drop a note whose interval below a stronger note is in `intervals`. */
  subharmonics?: { intervals: number[]; ratio: number; onsetTolFrames: number; minOverlap: number };
  /** Drop notes shorter than this many model frames (after all other steps). */
  minFrames?: number;
}

export interface RefinedNote extends RawNote {
  /** Sub-bin pitch deviation from nominal MIDI, cents, per frame; bias-corrected. Replaces `bends` when present. */
  centsContour?: Float32Array;
}

export interface ContourOptions {
  /** Added to every cents value (fitted constant bias correction, negative = lower). */
  biasCents: number;
  /** Parabolic interpolation around the per-frame argmax instead of whole-bin steps. */
  interpolate: boolean;
}

/** Fraction of [a0,a1) that lies inside [b0,b1). */
function overlapFrac(a0: number, a1: number, b0: number, b1: number): number {
  const o = Math.min(a1, b1) - Math.max(a0, b0);
  return o <= 0 ? 0 : o / Math.max(1, a1 - a0);
}

export function gateByOnsets<T extends RawNote>(notes: T[], onsetTimesSec: number[], nFrames: number, g: NonNullable<RefineOptions['gate']>): T[] {
  const t = modelFramesToTime(nFrames);
  const on = [...onsetTimesSec].sort((a, b) => a - b);
  const near = (x: number) => {
    // binary search nearest detector onset
    let lo = 0, hi = on.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (on[m]! < x) lo = m + 1; else hi = m; }
    return Math.min(lo < on.length ? Math.abs(on[lo]! - x) : Infinity, lo > 0 ? Math.abs(on[lo - 1]! - x) : Infinity);
  };
  return notes.filter((n) => {
    if (n.onsetStrength === 0) return g.keepNoOnset; // found by the melodia trick: no onset evidence of its own
    if (n.onsetStrength >= g.onsetStrong) return true;
    return near(t[n.startFrame]!) <= g.fluxTolSec;
  });
}

export function suppressPartials<T extends RawNote>(notes: T[], h: NonNullable<RefineOptions['harmonics']>, below = false): T[] {
  const drop = new Set<number>();
  notes.forEach((n, i) => {
    for (let j = 0; j < notes.length; j++) {
      if (i === j || drop.has(j)) continue;
      const o = notes[j]!;
      const iv = below ? o.midi - n.midi : n.midi - o.midi; // semitones of n above (or below) the stronger note o
      if (!h.intervals.includes(iv)) continue;
      if (Math.abs(n.startFrame - o.startFrame) > h.onsetTolFrames) continue;
      if (overlapFrac(n.startFrame, n.endFrame, o.startFrame, o.endFrame) < h.minOverlap) continue;
      if (n.amplitude < h.ratio * o.amplitude) { drop.add(i); break; }
    }
  });
  return notes.filter((_, i) => !drop.has(i));
}

/** Apply the enabled steps in a fixed order: gate -> harmonics -> subharmonics -> min length. */
export function refineNotes<T extends RawNote>(notes: T[], out: ModelOutput, onsetTimesSec: number[] | null, o: RefineOptions): T[] {
  let r = notes;
  if (o.gate && onsetTimesSec) r = gateByOnsets(r, onsetTimesSec, out.nFrames, o.gate);
  if (o.harmonics) r = suppressPartials(r, o.harmonics, false);
  if (o.subharmonics) r = suppressPartials(r, o.subharmonics, true);
  if (o.minFrames) r = r.filter((n) => n.endFrame - n.startFrame >= o.minFrames!);
  return r;
}

/**
 * Per-frame pitch deviation in cents from the contour posteriorgram. Upstream picks the argmax bin (33.3 c steps)
 * inside a Gaussian-weighted window; with `interpolate`, a parabola through the argmax and its neighbours gives sub-bin values.
 * `biasCents` is the fitted constant correction for the known one-bin-high reading.
 */
export function refinedContour(out: ModelOutput, n: RawNote, c: ContourOptions): Float32Array {
  const TOL = 25;
  const centre = Math.round((n.midi - MIDI_OFFSET) * CONTOUR_BINS_PER_SEMITONE);
  const lo = Math.max(centre - TOL, 0), hi = Math.min(N_CONTOUR_BINS - 1, centre + TOL);
  const cents = new Float32Array(n.endFrame - n.startFrame);
  for (let t = n.startFrame; t < n.endFrame; t++) {
    const row = t * N_CONTOUR_BINS;
    let best = -Infinity, arg = lo;
    for (let b = lo; b <= hi; b++) {
      const v = out.contour[row + b]! * Math.exp(-0.5 * ((b - centre) / 5) ** 2);
      if (v > best) { best = v; arg = b; }
    }
    let pos = arg;
    if (c.interpolate && arg > lo && arg < hi) {
      const y0 = out.contour[row + arg - 1]!, y1 = out.contour[row + arg]!, y2 = out.contour[row + arg + 1]!;
      const den = y0 - 2 * y1 + y2;
      if (den < 0) pos = arg + Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
    }
    cents[t - n.startFrame] = ((pos - centre) * 100) / CONTOUR_BINS_PER_SEMITONE + c.biasCents;
  }
  return cents;
}

export const FRAME_SEC = FFT_HOP / SAMPLE_RATE;
