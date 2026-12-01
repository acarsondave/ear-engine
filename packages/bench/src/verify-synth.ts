/**
 * Synthetic strum-sequence corpus for the chord-verification bench: per "guitar" (a fixed colour + player style),
 * sequences of strummed open shapes with ringing overlap, damping, missing/muted strings. Deterministic by seed.
 * `ref` is exact ground truth (the synthesiser knows which strings sounded).
 */
import { GUITAR_SHAPES, STANDARD_TUNING } from 'ear-engine';
import { randomColour, renderStrums, rng, shapeNotes, type Colour } from './synth-guitar.js';

export const SYNTH_SR = 44100;
/** Chords Daily Fret drills can name today (its 9 detectable chords). */
export const DF_CHORDS = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
/** Everything shaped: the verifier is benchmarked against all of these as targets and as played chords. */
export const ALL_CHORDS = Object.keys(GUITAR_SHAPES);

export interface SynthStrum {
  t: number;
  chord: string;
  /** midi of strings that actually rang (after drops) */
  sounded: number[];
  /** midi of expected strings that were dropped (missing/dead) */
  dropped: number[];
  /** all strings of the shape */
  expected: number[];
  /** previous strum still ringing when this one lands */
  overlap: boolean;
  amp: number;
}
export interface SynthSeq { id: string; guitar: number; level: string; durSec: number; strums: SynthStrum[]; seed: number; colour: Colour }

export function makeSeq(guitar: number, idx: number, opts: { split: string; nStrums?: number; chords?: string[]; missingRate?: number }): { seq: SynthSeq; audio: Float32Array } {
  const gseed = (guitar + 1) * 7919 + (opts.split === 'dev' ? 0 : 500000);
  const grand = rng(gseed);
  const level = (['clean', 'typical', 'typical', 'hard'] as const)[Math.floor(grand() * 4)]!;
  const colour = randomColour(grand, level);
  const seed = gseed * 131 + idx * 17 + 3;
  const r = rng(seed);
  const n = opts.nStrums ?? 5;
  const pool = opts.chords ?? ALL_CHORDS;
  const strums: SynthStrum[] = [];
  const gen: Parameters<typeof renderStrums>[0] = [];
  let t = 0.35 + r() * 0.2;
  let prev: string | null = null;
  const missingRate = opts.missingRate ?? 0.25;
  for (let i = 0; i < n; i++) {
    let chord = pool[Math.floor(r() * pool.length)]!;
    if (chord === prev) chord = pool[(pool.indexOf(chord) + 1) % pool.length]!;
    prev = chord;
    const notes = shapeNotes(GUITAR_SHAPES[chord]!);
    const expected = notes.filter((m): m is number => m !== null);
    const dead = notes.map(() => false);
    let dropped: number[] = [];
    const played = notes.slice();
    if (r() < missingRate && expected.length >= 4) {
      const k = r() < 0.7 ? 1 : 2;
      const cand = notes.map((m, j) => [m, j] as const).filter(([m]) => m !== null);
      for (let q = 0; q < k; q++) {
        const [m, j] = cand.splice(Math.floor(r() * cand.length), 1)[0]!;
        dropped.push(m!);
        if (r() < 0.4) dead[j] = true; else played[j] = null;
      }
    }
    const gap = 0.9 + r() * 0.9;
    const amp = 0.55 + r() * 0.45;
    const damped = r() < 0.7;
    const sounded = played.filter((m, j): m is number => m !== null && !dead[j]);
    strums.push({ t, chord, sounded, dropped, expected, overlap: !!strums.length && !(strums[strums.length - 1] as SynthStrum & { stopped?: boolean }).stopped, amp });
    gen.push({ t0: t, notes: played, dead, down: r() < 0.6, amp, stopAt: damped ? t + gap * (0.75 + 0.2 * r()) : undefined });
    (strums[strums.length - 1] as SynthStrum & { stopped?: boolean }).stopped = damped;
    t += gap;
  }
  const durSec = t + 0.6;
  const audio = renderStrums(gen, durSec, SYNTH_SR, seed, colour);
  const id = `${opts.split}-g${guitar}-s${idx}`;
  for (const s of strums) delete (s as SynthStrum & { stopped?: boolean }).stopped;
  void STANDARD_TUNING;
  return { seq: { id, guitar, level, durSec, strums, seed, colour }, audio };
}
