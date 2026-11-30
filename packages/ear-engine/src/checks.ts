import type { PitchFrame } from './events.js';
import { wrapCentsToPitchClass } from './music.js';
import { median } from './pitch/segmenter.js';

/**
 * Module 3: pitch-check helpers for apps ("did they sing/play the target?").
 * Pure functions over PitchFrame-like input; no audio, no DOM.
 */

export interface PitchTarget {
  /** Exact note (octave matters unless `octave: 'any'`). MIDI number, 69 = A4. */
  midi?: number;
  /** Pitch class only (0 = C ... 11 = B). Octave is ignored. */
  pitchClass?: number;
}

export interface PitchCheckOptions {
  /** Accept within +- this many cents. Default 50. */
  toleranceCents?: number;
  /** 'exact' needs the right octave; 'any' accepts any octave (e.g. a voice an octave lower). Default: 'exact' for `midi` targets, 'any' for `pitchClass` targets. */
  octave?: 'exact' | 'any';
  /** Frames below this confidence abstain. Default 0. */
  minConfidence?: number;
}

export type PitchVerdict = 'match' | 'miss' | 'abstain';

export interface PitchCheck {
  verdict: PitchVerdict;
  /** Signed deviation from the target in cents (positive = sharp). With octave 'any', measured to the nearest octave of the target. null on abstain. */
  centsOff: number | null;
  /** Octaves away from the target (only with octave 'any'; 0 = same octave). */
  octaveShift: number | null;
  /** Why we abstained, or a short explanation of a miss. */
  reason: string | null;
}

type PitchLike = Pick<PitchFrame, 'midiFloat' | 'confidence' | 'abstain'>;

export function checkPitch(frame: PitchLike, target: PitchTarget, opts: PitchCheckOptions = {}): PitchCheck {
  if (target.midi === undefined && target.pitchClass === undefined) throw new Error('target needs midi or pitchClass');
  const tol = opts.toleranceCents ?? 50;
  const mode = opts.octave ?? (target.midi !== undefined ? 'exact' : 'any');
  if (frame.abstain !== null || frame.midiFloat === null) {
    return { verdict: 'abstain', centsOff: null, octaveShift: null, reason: frame.abstain ?? 'no-pitch' };
  }
  if (frame.confidence < (opts.minConfidence ?? 0)) {
    return { verdict: 'abstain', centsOff: null, octaveShift: null, reason: 'low-confidence' };
  }
  const targetMidi = target.midi ?? target.pitchClass! + 60; // pitchClass: reference octave is irrelevant under 'any'
  const raw = (frame.midiFloat - targetMidi) * 100;
  if (mode === 'exact') {
    const ok = Math.abs(raw) <= tol;
    return { verdict: ok ? 'match' : 'miss', centsOff: raw, octaveShift: null, reason: ok ? null : 'off-pitch' };
  }
  const centsOff = wrapCentsToPitchClass(raw);
  const ok = Math.abs(centsOff) <= tol;
  return {
    verdict: ok ? 'match' : 'miss',
    centsOff,
    octaveShift: Math.round((raw - centsOff) / 1200),
    reason: ok ? null : 'off-pitch',
  };
}

/** Is the interval from `fromMidi` to `toMidi` the expected number of semitones, within tolerance? Inputs may be fractional. */
export function checkInterval(
  fromMidi: number,
  toMidi: number,
  expectedSemitones: number,
  toleranceCents = 50,
): { match: boolean; centsOff: number } {
  const centsOff = (toMidi - fromMidi - expectedSemitones) * 100;
  return { match: Math.abs(centsOff) <= toleranceCents, centsOff };
}

export interface StableNoteOptions {
  /** Window the pitch must be steady over, seconds. Default 0.3. */
  windowSec?: number;
  /** 90th-percentile deviation from the window median allowed, cents. Default 35. */
  maxSpreadCents?: number;
  /** Fraction of window frames that must be pitched (not abstaining). Default 0.8. */
  minVoicedFraction?: number;
  minConfidence?: number; // default 0.7
  /** Frames needed in the window at all. Default 3. */
  minFrames?: number;
}

export interface StableNoteStatus {
  stable: boolean;
  /** Why not stable: 'too-few-frames' | 'window-short' | 'too-much-abstention' | 'unsteady'. */
  reason: string | null;
  midi: number | null;
  /** Median pitch over the window, fractional MIDI. */
  medianMidiFloat: number | null;
  /** Median's offset from `midi`, cents. */
  centsFromNearest: number | null;
  spreadCents: number | null;
  voicedFraction: number;
}

/** Pure form: judge a list of frames already restricted to the window of interest. */
export function stableNoteStatus(frames: PitchFrame[], opts: StableNoteOptions = {}): StableNoteStatus {
  const windowSec = opts.windowSec ?? 0.3;
  const minFrames = opts.minFrames ?? 3;
  const minConf = opts.minConfidence ?? 0.7;
  const none = (reason: string, voicedFraction = 0): StableNoteStatus => ({
    stable: false, reason, midi: null, medianMidiFloat: null, centsFromNearest: null, spreadCents: null, voicedFraction,
  });
  if (frames.length < minFrames) return none('too-few-frames');
  const span = frames[frames.length - 1]!.time - frames[0]!.time;
  if (span < windowSec * 0.8) return none('window-short');
  const voiced = frames.filter((f) => f.abstain === null && f.midiFloat !== null && f.confidence >= minConf);
  const voicedFraction = voiced.length / frames.length;
  if (voicedFraction < (opts.minVoicedFraction ?? 0.8)) return none('too-much-abstention', voicedFraction);
  const med = median(voiced.map((f) => f.midiFloat!));
  const devs = voiced.map((f) => Math.abs(f.midiFloat! - med) * 100).sort((a, b) => a - b);
  const spread = devs[Math.min(devs.length - 1, Math.floor(devs.length * 0.9))]!;
  if (spread > (opts.maxSpreadCents ?? 35)) {
    return { ...none('unsteady', voicedFraction), medianMidiFloat: med, spreadCents: spread };
  }
  const midi = Math.round(med);
  return { stable: true, reason: null, midi, medianMidiFloat: med, centsFromNearest: (med - midi) * 100, spreadCents: spread, voicedFraction };
}

/** Streaming form: keeps the trailing window itself. */
export class StableNoteDetector {
  private frames: PitchFrame[] = [];
  private readonly windowSec: number;
  constructor(private readonly opts: StableNoteOptions = {}) {
    this.windowSec = opts.windowSec ?? 0.3;
  }
  push(frame: PitchFrame): StableNoteStatus {
    this.frames.push({ ...frame });
    const t0 = frame.time - this.windowSec;
    while (this.frames.length > 1 && this.frames[0]!.time < t0 - 1e-9) this.frames.shift();
    return stableNoteStatus(this.frames, this.opts);
  }
  reset(): void {
    this.frames = [];
  }
}

export interface HoldOptions extends StableNoteOptions, PitchCheckOptions {
  /** How long the target must be held (stable AND matching), seconds. Default 0.5. */
  holdSec?: number;
}

export interface HoldState {
  state: 'idle' | 'holding' | 'achieved';
  heldSec: number;
  check: PitchCheck | null;
  stable: StableNoteStatus;
}

/**
 * "Sing/play this note and hold it": achieved once the pitch has been stable and within
 * tolerance of the target continuously for holdSec. A single non-matching or abstaining frame
 * resets the hold (no hidden grace period; wrap the input yourself if you want one).
 */
export class TargetHoldTracker {
  private readonly stableDet: StableNoteDetector;
  private holdStart: number | null = null;
  private done = false;
  constructor(private readonly target: PitchTarget, private readonly opts: HoldOptions = {}) {
    this.stableDet = new StableNoteDetector({ windowSec: opts.windowSec ?? 0.2, ...opts });
  }
  push(frame: PitchFrame): HoldState {
    const stable = this.stableDet.push(frame);
    const check = stable.stable
      ? checkPitch({ midiFloat: stable.medianMidiFloat, confidence: 1, abstain: null }, this.target, this.opts)
      : null;
    if (check?.verdict === 'match') {
      if (this.holdStart === null) this.holdStart = frame.time;
    } else {
      this.holdStart = null;
      this.done = false;
    }
    const heldSec = this.holdStart === null ? 0 : frame.time - this.holdStart;
    if (heldSec >= (this.opts.holdSec ?? 0.5)) this.done = true;
    return { state: this.done ? 'achieved' : this.holdStart === null ? 'idle' : 'holding', heldSec, check, stable };
  }
  reset(): void {
    this.stableDet.reset();
    this.holdStart = null;
    this.done = false;
  }
}
