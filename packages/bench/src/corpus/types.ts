/** Shared corpus types. */
import type { StringSpec } from './synth.js';

export interface TruthStrum {
  /** onset of the first string hit, stream seconds */
  t: number;
  /** chord the player was attempting (name from GUITAR_SHAPES / GuitarSet label) */
  label: string;
  capo: number;
  /** synthetic ground truth: 6 strings with their states; absent for real audio */
  strings?: StringSpec[];
  /** real audio: the annotated notes (MIDI) of the strum */
  notes?: number[];
  /** real audio: strum is a pure rendering of its label (see verify-corpus.ts) */
  pure?: boolean;
  /** free-form tag: 'beat1', 'up', 'lift', 'control', 'fault', ... */
  tag: string;
  /** scenario sub-family used for grouping (e.g. 'mute-s3') */
  sub: string;
  /** this strum is judged (aux strums only absorb verdicts) */
  scored: boolean;
  /** seconds to the next strum (or to the end), bounds the matching window */
  gap: number;
  /** human description of what the learner did, for failure reports */
  note?: string;
}
export interface TargetEvent { t: number; name: string; capo: number }
export interface CaseSpec {
  id: string; family: string; sub: string; seed: number; quick: boolean;
  params: Record<string, unknown>;
}
export interface Built {
  spec: CaseSpec;
  fs: number;
  audio: Float32Array;
  durSec: number;
  truth: TruthStrum[];
  targets: TargetEvent[];
  /** chord names the verifier gets as rivals */
  pool: string[];
  /** 'counts': drill counts accepts (Chord Perfect / One-Minute Changes / Old Faithful) */
  counts: boolean;
  meta: Record<string, unknown>;
}
