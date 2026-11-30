/**
 * Chord recognition on pitch-class evidence, with a calibrated-by-measurement confidence and abstention.
 *
 * Pipeline: evidence frames (12-bin chroma + energy, from decoded notes or the Basic Pitch posteriorgram)
 *   -> template cosine scores for {maj, min, 7, sus2, sus4, 5(power)} x 12 roots (+ N.C. from low energy)
 *   -> softmax (temperature fitted on a dev split, see bench) = per-frame "posterior-like" scores
 *   -> sticky Viterbi smoothing -> segments. A segment whose mean posterior is below `abstainBelow`
 *      is emitted as an abstain (label null) instead of a guess.
 *
 * Honesty notes: the temperature/thresholds are fitted on GuitarSet's dev players; `confidence` is only as
 * calibrated as the bench's reliability table says. Templates for sus2/sus4/5 are untested on real data
 * (GuitarSet's instructed chords are maj/min/7/hdim7 only); they are exercised by synthetic tests.
 */
import type { PitchedNoteEvent } from '../events.js';
import { NOTE_NAMES } from '../music.js';

export type ChordQuality = 'maj' | 'min' | '7' | 'sus2' | 'sus4' | '5';

/** Pitch-class intervals and relative importance (root counts most; the 5th is often omitted on guitar). */
const TEMPLATES: Record<ChordQuality, Array<[number, number]>> = {
  maj: [[0, 1], [4, 0.9], [7, 0.7]],
  min: [[0, 1], [3, 0.9], [7, 0.7]],
  '7': [[0, 1], [4, 0.9], [7, 0.5], [10, 0.8]],
  sus2: [[0, 1], [2, 0.9], [7, 0.7]],
  sus4: [[0, 1], [5, 0.9], [7, 0.7]],
  '5': [[0, 1], [7, 0.9]],
};
export const DEFAULT_QUALITIES: ChordQuality[] = ['maj', 'min', '7', 'sus2', 'sus4', '5'];

export interface ChordEvidenceFrame {
  time: number; // centre, seconds
  chroma: Float64Array; // 12, C = 0, unnormalised non-negative
  /** Index of the pitch class of the lowest strongly-sounding note, or -1. Optional bass evidence. */
  bass?: number;
}

export interface ChordOptions {
  qualities?: ChordQuality[];
  /** Softmax temperature on cosine scores. Smaller = more confident. */
  temperature?: number;
  /** Probability of staying in the same chord between frames (Viterbi). */
  stay?: number;
  /** Chroma sum below this is "no chord" (silence / no harmonic evidence). */
  noChordEnergy?: number;
  /** Segments with mean posterior below this are reported as abstain (label null). */
  abstainBelow?: number;
  /** Bonus added to the score of the chord whose root is the bass pitch class. */
  bassBonus?: number;
  /** Power compression of chroma before matching (1 = none). */
  compress?: number;
  /** Segments shorter than this are merged into the neighbour. */
  minSegmentSec?: number;
}
export const DEFAULT_CHORD_OPTIONS: Required<ChordOptions> = {
  qualities: ['maj', 'min', '7'], temperature: 0.1, stay: 0.97, noChordEnergy: 0.05, abstainBelow: 0.4, bassBonus: 0.1, compress: 0.3, minSegmentSec: 0.3,
};

export interface ChordLabel { root: number; quality: ChordQuality }
export const chordName = (c: ChordLabel): string => `${NOTE_NAMES[c.root]}${c.quality === 'maj' ? '' : c.quality === 'min' ? 'm' : c.quality}`;

export interface ChordFrameResult {
  time: number;
  /** Best state after smoothing; null = N.C. */
  chord: ChordLabel | null;
  /** Unsmoothed posterior of the best state (0..1). */
  posterior: number;
  /** Posterior mass of N.C. */
  noChordPosterior: number;
}

/** A chord over a time span. label === null with abstain set means "no decision", not "no chord". */
export interface ChordEvent {
  kind: 'chord';
  start: number;
  end: number;
  /** e.g. "Am", "G7", "Dsus4", "E5", or "N.C." (no harmonic evidence). null when abstaining. */
  label: string | null;
  root: number | null;
  quality: ChordQuality | null;
  confidence: number;
  confidenceKind: 'chord-posterior';
  abstain: 'low-confidence' | null;
  /** Runner-up hypotheses, best first (label, posterior). Lets a UI/drill accept alternates. */
  alternatives: Array<{ label: string; posterior: number }>;
  source: string;
}

interface State { name: string; root: number; quality: ChordQuality | null }

function buildStates(qualities: ChordQuality[]): { states: State[]; vecs: Float64Array[] } {
  const states: State[] = [], vecs: Float64Array[] = [];
  for (const q of qualities)
    for (let r = 0; r < 12; r++) {
      const v = new Float64Array(12);
      for (const [iv, w] of TEMPLATES[q]) v[(r + iv) % 12] = w;
      let n = 0; for (const x of v) n += x * x;
      n = Math.sqrt(n); for (let i = 0; i < 12; i++) v[i]! /= n;
      states.push({ name: chordName({ root: r, quality: q }), root: r, quality: q }); vecs.push(v);
    }
  return { states, vecs };
}

/** Per-frame posteriors over [states..., N.C.] (last entry). */
export function chordPosteriors(f: ChordEvidenceFrame, st: { states: State[]; vecs: Float64Array[] }, o: Required<ChordOptions>): Float64Array {
  const K = st.states.length;
  const out = new Float64Array(K + 1);
  let energy = 0; for (let i = 0; i < 12; i++) energy += f.chroma[i]!;
  if (energy < o.noChordEnergy) { out[K] = 1; return out; }
  const c = new Float64Array(12); let n = 0;
  for (let i = 0; i < 12; i++) { c[i] = Math.pow(f.chroma[i]!, o.compress); n += c[i]! * c[i]!; }
  n = Math.sqrt(n) || 1;
  const s = new Float64Array(K);
  let max = -Infinity;
  for (let k = 0; k < K; k++) {
    let d = 0; for (let i = 0; i < 12; i++) d += c[i]! * st.vecs[k]![i]!;
    d /= n;
    if (f.bass !== undefined && f.bass >= 0 && st.states[k]!.root === f.bass) d += o.bassBonus;
    s[k] = d; if (d > max) max = d;
  }
  let z = 0;
  for (let k = 0; k < K; k++) { out[k] = Math.exp((s[k]! - max) / o.temperature); z += out[k]!; }
  for (let k = 0; k < K; k++) out[k]! /= z;
  return out;
}

/** Smooth with a sticky Viterbi and return per-frame results and merged segments. */
export function recognizeChords(frames: ChordEvidenceFrame[], opts: ChordOptions = {}): { frames: ChordFrameResult[]; events: ChordEvent[] } {
  const o = { ...DEFAULT_CHORD_OPTIONS, ...opts };
  const st = buildStates(o.qualities);
  const K = st.states.length + 1;
  const T = frames.length;
  if (!T) return { frames: [], events: [] };
  const post = frames.map((f) => chordPosteriors(f, st, o));
  const stay = Math.log(o.stay), move = Math.log((1 - o.stay) / (K - 1));
  const delta = new Float64Array(K), prev = new Float64Array(K);
  const back: Uint16Array[] = [];
  for (let k = 0; k < K; k++) delta[k] = Math.log(post[0]![k]! + 1e-9);
  for (let t = 1; t < T; t++) {
    let bestK = 0, best = -Infinity;
    for (let k = 0; k < K; k++) if (delta[k]! > best) { best = delta[k]!; bestK = k; }
    prev.set(delta);
    const bp = new Uint16Array(K);
    for (let k = 0; k < K; k++) {
      const a = prev[k]! + stay, b = best + move; // best other state (moving from the argmax is optimal for uniform moves)
      if (a >= b || bestK === k) { delta[k] = a; bp[k] = k; } else { delta[k] = b; bp[k] = bestK; }
      delta[k]! += Math.log(post[t]![k]! + 1e-9);
    }
    back.push(bp);
  }
  const path = new Uint16Array(T);
  let kk = 0, bv = -Infinity;
  for (let k = 0; k < K; k++) if (delta[k]! > bv) { bv = delta[k]!; kk = k; }
  path[T - 1] = kk;
  for (let t = T - 1; t >= 1; t--) { kk = back[t - 1]![kk]!; path[t - 1] = kk; }

  const step = T > 1 ? frames[1]!.time - frames[0]!.time : 0.1;
  const label = (k: number): ChordLabel | null => (k === K - 1 ? null : { root: st.states[k]!.root, quality: st.states[k]!.quality! });
  const results: ChordFrameResult[] = frames.map((f, t) => ({ time: f.time, chord: label(path[t]!), posterior: Math.max(...post[t]!.subarray(0, K - 1)), noChordPosterior: post[t]![K - 1]! }));

  // merge into segments
  const events: ChordEvent[] = [];
  let s = 0;
  const flush = (a: number, b: number) => {
    const k = path[a]!;
    const meanPost = new Float64Array(K);
    for (let t = a; t < b; t++) for (let j = 0; j < K; j++) meanPost[j]! += post[t]![j]! / (b - a);
    const ranked = [...meanPost.keys()].sort((x, y) => meanPost[y]! - meanPost[x]!);
    const nm = (j: number) => (j === K - 1 ? 'N.C.' : st.states[j]!.name);
    const conf = meanPost[k]!;
    const abstain = k !== K - 1 && conf < o.abstainBelow;
    const c = label(k);
    events.push({
      kind: 'chord', start: frames[a]!.time - step / 2, end: frames[b - 1]!.time + step / 2,
      label: abstain ? null : nm(k), root: abstain ? null : c?.root ?? null, quality: abstain ? null : c?.quality ?? null,
      confidence: conf, confidenceKind: 'chord-posterior', abstain: abstain ? 'low-confidence' : null,
      alternatives: ranked.filter((j) => j !== k).slice(0, 3).map((j) => ({ label: nm(j), posterior: meanPost[j]! })),
      source: 'chords@0',
    });
  };
  for (let t = 1; t <= T; t++) if (t === T || path[t] !== path[s]) { flush(s, t); s = t; }
  // merge very short segments into the previous one by re-labelling (keeps boundaries honest, drops flicker)
  const minLen = o.minSegmentSec;
  const merged: ChordEvent[] = [];
  for (const e of events) {
    const last = merged[merged.length - 1];
    if (last && e.end - e.start < minLen) { last.end = e.end; continue; }
    merged.push({ ...e });
  }
  events.length = 0; events.push(...merged);
  events[0]!.start = Math.max(0, events[0]!.start);
  return { frames: results, events };
}

// ---------- evidence builders ----------

export interface ChromaOptions { stepSec?: number; windowSec?: number; minMidi?: number; maxMidi?: number }

/** Chroma from decoded notes: each note contributes (overlap seconds x confidence) to its pitch class. */
export function chromaFromNotes(notes: Array<Pick<PitchedNoteEvent, 'onset' | 'offset' | 'midi' | 'confidence'>>, durationSec: number, o: ChromaOptions = {}): ChordEvidenceFrame[] {
  const step = o.stepSec ?? 0.1, win = o.windowSec ?? 0.5;
  const frames: ChordEvidenceFrame[] = [];
  const nFr = Math.max(1, Math.ceil(durationSec / step));
  for (let i = 0; i < nFr; i++) {
    const t = (i + 0.5) * step, a = t - win / 2, b = t + win / 2;
    const chroma = new Float64Array(12);
    let bass = -1, bassMidi = Infinity;
    for (const n of notes) {
      const off = n.offset ?? durationSec;
      const ov = Math.min(b, off) - Math.max(a, n.onset);
      if (ov <= 0) continue;
      if (o.minMidi !== undefined && n.midi < o.minMidi) continue;
      if (o.maxMidi !== undefined && n.midi > o.maxMidi) continue;
      chroma[((n.midi % 12) + 12) % 12]! += (ov / win) * n.confidence;
      if (n.midi < bassMidi && ov / win > 0.3) { bassMidi = n.midi; bass = ((n.midi % 12) + 12) % 12; }
    }
    frames.push({ time: t, chroma, bass });
  }
  return frames;
}

/** Chroma window fitted on the GuitarSet dev players (1 s beat-ish context; 0.5 s was worse). */
export const GUITAR_CHROMA: ChromaOptions = { stepSec: 0.1, windowSec: 1 };

/** Convenience: notes (e.g. from `transcribe({profile:'guitar'})`) -> chord events with the dev-fitted defaults. */
export function chordsFromNotes(
  notes: Array<Pick<PitchedNoteEvent, 'onset' | 'offset' | 'midi' | 'confidence'>>,
  durationSec: number,
  opts: ChordOptions = {},
  chroma: ChromaOptions = GUITAR_CHROMA,
): ChordEvent[] {
  return recognizeChords(chromaFromNotes(notes, durationSec, chroma), opts).events;
}
