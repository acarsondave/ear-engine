/**
 * The ear-engine event representation (schema `ear-engine/events@0`).
 *
 * Design rules (from the research programme, see README):
 *  - Never quantise away information the signal carries: notes keep a continuous cents contour,
 *    not only a MIDI integer; unpitched onsets are first-class; pitch-class frames exist for
 *    harmony without forcing a note decision.
 *  - Never hide uncertainty: every event has a `confidence` (0..1) AND a `confidenceKind` saying
 *    what that number is. None of the kinds in M0 is a calibrated probability of correctness.
 *  - The engine may refuse: an `AbstainEvent` says "I do not know here, and why", which is
 *    different from "there is nothing here".
 *  - Times are seconds from the start of the supplied audio, as `number`.
 */

export const EVENT_SCHEMA = 'ear-engine/events@0';

/** What a confidence number actually measures. */
export type ConfidenceKind =
  /** Mean model frame activation over the note (Basic Pitch). Ranking signal, not a probability. */
  | 'model-activation'
  /** 1 - normalised YIN dip depth. Measures periodicity, not "is this the right pitch". */
  | 'periodicity'
  /** Strength of an energy rise against recent history. */
  | 'onset-strength'
  /** Peak of a pitch-class energy vector. */
  | 'chroma-peak';

export type AbstainReason =
  | 'silence' // signal below the noise gate
  | 'aperiodic' // energy present, no stable periodicity (noise, multiple notes, unvoiced)
  | 'low-confidence' // periodicity found but below the acceptance threshold
  | 'out-of-range' // candidate pitch outside the tracker's configured range
  | 'too-short' // not enough audio to decide
  | 'unsupported-input'; // e.g. sample rate / channel layout the module cannot handle

/** Pitch of a note over time, relative to the note's nominal MIDI number. */
export interface Contour {
  /** Time of the first sample, seconds. */
  startTime: number;
  /** Seconds between samples (approximate; model frames are ~11.6 ms). */
  hopSec: number;
  /** Deviation from `midi` in cents (100 cents = 1 semitone). May exceed +-50. */
  cents: number[];
  /** Smallest step the source can express, in cents (Basic Pitch contour bins are 33.3). null = continuous. */
  quantisationCents: number | null;
}

/** A sounded pitched note. */
export interface PitchedNoteEvent {
  kind: 'note';
  onset: number;
  /** null while the note is still sounding (streaming). */
  offset: number | null;
  /** Nominal equal-tempered MIDI number (A4 = 69 at the configured reference). */
  midi: number;
  /** Continuous pitch; null when the source produced none. */
  contour: Contour | null;
  confidence: number;
  confidenceKind: ConfidenceKind;
  /** Which module produced it, e.g. "yin@0" or "basic-pitch-onnx@0.4.0-pinned". */
  source: string;
}

/** A sound onset with no pitch claim (percussive hit, pick noise, clap). */
export interface UnpitchedOnsetEvent {
  kind: 'onset';
  time: number;
  /** Rise relative to recent level; unitless, > 1 means louder than before. */
  strength: number;
  confidence: number;
  confidenceKind: ConfidenceKind;
  source: string;
}

/** Pitch-class energy at an instant. No chord decision is made in M0 (`label` is always null). */
export interface PitchClassFrame {
  kind: 'pitch-class';
  time: number;
  /** 12 values, index 0 = C, normalised so max = 1 (all zero when `abstain` is set). */
  chroma: number[];
  /** Reserved for chord recognition (M1). */
  label: string | null;
  confidence: number;
  confidenceKind: ConfidenceKind;
  abstain: AbstainReason | null;
  source: string;
}

/** "No claim made between start and end, because reason." */
export interface AbstainEvent {
  kind: 'abstain';
  start: number;
  end: number;
  reason: AbstainReason;
  source: string;
}

export type EngineEvent = PitchedNoteEvent | UnpitchedOnsetEvent | PitchClassFrame | AbstainEvent;

/** One analysis frame of the monophonic tracker. */
export interface PitchFrame {
  /** Centre of the analysed window, seconds. */
  time: number;
  /** Fundamental in Hz; null when abstaining. */
  hz: number | null;
  /** Fractional MIDI number (69 = A4); null when abstaining. */
  midiFloat: number | null;
  confidence: number;
  rms: number;
  abstain: AbstainReason | null;
}

export interface ModelProvenance {
  name: string;
  sha256: string;
  licence: string;
  sourceCommit?: string;
}

/** What `transcribe` returns and the CLI prints with --json. */
export interface TranscriptionResult {
  schema: typeof EVENT_SCHEMA;
  durationSec: number;
  inputSampleRate: number;
  /** Rate the model actually saw (audio is resampled). */
  analysisSampleRate: number;
  events: EngineEvent[];
  provenance: {
    engine: string;
    model: ModelProvenance;
    runtime: string;
    params: Record<string, number | boolean | string>;
    notes: string[];
  };
}
