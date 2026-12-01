/**
 * Guitar voicings and chord spelling for the verifier. Pure, browser-safe.
 *
 * A voicing is the list of MIDI pitches that sound when the shape is strummed (muted strings are absent).
 * Shapes use the usual chord-box order: low E first, `-1` = muted, `0` = open.
 */
import { NOTE_NAMES } from '../music.js';

/** Standard tuning, low E to high E. */
export const STANDARD_TUNING: readonly number[] = [40, 45, 50, 55, 59, 64];

export type ShapeFrets = readonly number[];

/** MIDI pitches of the sounding strings of a shape. `capo` raises every open string. Throws on a malformed shape. */
export function voicingFromFrets(frets: ShapeFrets, capo = 0, tuning: readonly number[] = STANDARD_TUNING): number[] {
  if (frets.length !== tuning.length) throw new Error(`shape needs ${tuning.length} strings, got ${frets.length}`);
  const out: number[] = [];
  frets.forEach((f, i) => { if (f >= 0) out.push(tuning[i]! + capo + f); });
  if (!out.length) throw new Error('shape has no sounding strings');
  return out;
}

/**
 * Open and common shapes. The first nine are the chords Daily Fret's drills use; the rest are the confusable
 * set the verifier is benchmarked against (7ths, sus, power chords).
 */
export const GUITAR_SHAPES: Readonly<Record<string, ShapeFrets>> = {
  A: [-1, 0, 2, 2, 2, 0], Am: [-1, 0, 2, 2, 1, 0], C: [-1, 3, 2, 0, 1, 0], D: [-1, -1, 0, 2, 3, 2],
  Dm: [-1, -1, 0, 2, 3, 1], E: [0, 2, 2, 1, 0, 0], Em: [0, 2, 2, 0, 0, 0], G: [3, 2, 0, 0, 0, 3],
  F: [1, 3, 3, 2, 1, 1],
  A7: [-1, 0, 2, 0, 2, 0], Am7: [-1, 0, 2, 0, 1, 0], Asus2: [-1, 0, 2, 2, 0, 0], Asus4: [-1, 0, 2, 2, 3, 0],
  B7: [-1, 2, 1, 2, 0, 2], Bm: [-1, 2, 4, 4, 3, 2], C7: [-1, 3, 2, 3, 1, 0], Cadd9: [-1, 3, 2, 0, 3, 0],
  D7: [-1, -1, 0, 2, 1, 2], Dm7: [-1, -1, 0, 2, 1, 1], Dsus2: [-1, -1, 0, 2, 3, 0], Dsus4: [-1, -1, 0, 2, 3, 3],
  E7: [0, 2, 0, 1, 0, 0], Em7: [0, 2, 0, 0, 0, 0], Esus4: [0, 2, 2, 2, 0, 0], Fmaj7: [-1, -1, 3, 2, 1, 0],
  G7: [3, 2, 0, 0, 0, 1],
  E5: [0, 2, 2, -1, -1, -1], A5: [-1, 0, 2, 2, -1, -1], D5: [-1, -1, 0, 2, 3, -1], G5: [3, 5, 5, -1, -1, -1],
  C5: [-1, 3, 5, 5, -1, -1],
};

const ROOTS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const QUALITIES: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11],
  sus2: [0, 2, 7], sus4: [0, 5, 7], '5': [0, 7], add9: [0, 2, 4, 7],
};

export interface ChordSpelling { root: number; quality: string; pcs: number[] }

/** "Am", "F#7", "Bbsus4", "E5" -> root + pitch classes. Throws on an unknown symbol. */
export function spellChord(name: string): ChordSpelling {
  const m = /^([A-G])([#b]?)(.*)$/.exec(name.trim());
  if (!m) throw new Error(`not a chord symbol: ${JSON.stringify(name)}`);
  const root = (ROOTS[m[1]!]! + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
  const q = m[3]!;
  const iv = QUALITIES[q];
  if (!iv) throw new Error(`unknown chord quality ${JSON.stringify(q)} in ${name}`);
  return { root, quality: q, pcs: iv.map((i) => (root + i) % 12) };
}

export const pcName = (pc: number): string => NOTE_NAMES[((pc % 12) + 12) % 12]!;

/**
 * What the verifier is asked to confirm. Give `voicing` when the shape is known (exact string pitches: enables
 * per-string diagnosis and the bass check); give only `pcs` to accept any voicing/octave of the chord.
 */
export interface ChordTarget {
  name: string;
  /** Pitch classes of the chord (chord tones). */
  pcs: number[];
  root: number;
  /** Sounding string pitches (MIDI), low to high. Absent = any voicing. */
  voicing?: number[];
  /** String index (0 = low E ... 5 = high E) of each `voicing` entry, same order; set by targetFromName. Lets the verdict name the suspect string. */
  strings?: number[];
  /** Capo fret the voicing was built with (open-string pitches of strings the shape leaves silent are STANDARD_TUNING + capo). */
  capo?: number;
  /** Pitch classes the player may legitimately omit (e.g. the fifth). */
  optionalPcs?: number[];
}

/** Target for a chord symbol; uses the built-in open shape for the voicing unless `opts.anyVoicing`. */
export function targetFromName(name: string, opts: { capo?: number; anyVoicing?: boolean; frets?: ShapeFrets } = {}): ChordTarget {
  const sp = spellChord(name);
  const frets = opts.frets ?? GUITAR_SHAPES[name];
  const capo = opts.capo ?? 0;
  const t: ChordTarget = { name, pcs: sp.pcs.map((p) => (p + capo) % 12), root: (sp.root + capo) % 12 };
  if (frets && !opts.anyVoicing) {
    t.voicing = voicingFromFrets(frets, capo);
    t.strings = frets.map((f, i) => (f >= 0 ? i : -1)).filter((i) => i >= 0);
    t.capo = capo;
  }
  return t;
}
