/** Player model: chord shapes -> per-string strum specs, with learner mistakes applied as explicit, ground-truthed modifications. */
import { GUITAR_SHAPES, STANDARD_TUNING } from 'ear-engine';
import { gauss, type Rand } from './dsp.js';
import type { StringSpec, StrumSpec } from './synth.js';

export interface PlayerStyle { spreadTotal: number; ampBase: number; velSigma: number; jitterSd: number; downProb: number }
export function randomStyle(r: Rand): PlayerStyle {
  return { spreadTotal: 0.01 + r() * 0.05, ampBase: 0.5 + r() * 0.5, velSigma: 0.12 + r() * 0.15, jitterSd: 0.01 + r() * 0.02, downProb: 0.6 };
}

/** The nine chords Daily Fret teaches. */
export const DF9 = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
export const CONFUSABLE = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G', 'A7', 'D7', 'E7', 'G7', 'C7', 'B7', 'Fmaj7', 'Cadd9', 'Asus2', 'Dsus2', 'Dsus4', 'Esus4', 'E5', 'A5', 'D5', 'G5', 'C5'];

export interface Mods {
  /** strings that get hit but are fretboard-muted (thud) */ mute?: number[];
  dead?: number[]; skip?: number[]; buzz?: number[];
  /** semitone shift of the note on a string (wrong finger) */ shift?: Record<number, number>;
  /** open strings that ring although the shape does not use them (strummed extra strings) */ extra?: number[];
  /** all strings off by this many cents */ tuneAll?: number;
  /** one string off */ tuneOne?: { idx: number; cents: number };
  /** barre missing: strings held by the barre ring open ('open'), are muted ('mute') or buzz ('buzz') */ barreOff?: 'open' | 'mute' | 'buzz';
  /** upstroke / partial strum: only the top k sounding strings are hit */ topK?: number;
}

export interface Shape { frets: readonly number[]; capo: number }
export const shapeOf = (name: string, capo = 0): Shape => {
  const frets = GUITAR_SHAPES[name];
  if (!frets) throw new Error(`no shape for ${name}`);
  return { frets, capo };
};

export function shapeStrings(sh: Shape, mods: Mods, style: PlayerStyle, r: Rand): StringSpec[] {
  const out: StringSpec[] = sh.frets.map((f, i) => ({
    midi: STANDARD_TUNING[i]! + sh.capo + Math.max(0, f), cents: 0, state: f >= 0 ? 'ring' : 'skipped', vel: Math.exp(style.velSigma * gauss(r)), fret: f >= 0 ? f : undefined,
  }));
  if (mods.barreOff) {
    const pos = sh.frets.filter((f) => f > 0);
    const bf = Math.min(...pos);
    if (sh.frets.filter((f) => f === bf).length >= 2) sh.frets.forEach((f, i) => {
      if (f !== bf) return;
      const s = out[i]!;
      if (mods.barreOff === 'open') { s.midi = STANDARD_TUNING[i]! + sh.capo; s.fret = 0; }
      else if (mods.barreOff === 'mute') s.state = 'muted';
      else s.state = 'buzz';
    });
  }
  for (const i of mods.mute ?? []) out[i]!.state = 'muted';
  for (const i of mods.dead ?? []) out[i]!.state = 'dead';
  for (const i of mods.skip ?? []) out[i]!.state = 'skipped';
  for (const i of mods.buzz ?? []) if (out[i]!.state === 'ring') out[i]!.state = 'buzz';
  for (const [i, d] of Object.entries(mods.shift ?? {})) out[+i]!.midi += d;
  for (const i of mods.extra ?? []) { const s = out[i]!; s.state = 'ring'; s.midi = STANDARD_TUNING[i]! + sh.capo; s.fret = 0; s.vel = 0.9 + 0.2 * r(); }
  if (mods.tuneAll) for (const s of out) s.cents += mods.tuneAll;
  if (mods.tuneOne) out[mods.tuneOne.idx]!.cents += mods.tuneOne.cents;
  if (mods.topK !== undefined) {
    const sounding = out.map((s, i) => [s, i] as const).filter(([s]) => s.state !== 'skipped');
    for (const [s] of sounding.slice(0, Math.max(0, sounding.length - mods.topK))) s.state = 'skipped';
  }
  return out;
}

export function makeStrum(t: number, strings: StringSpec[], style: PlayerStyle, r: Rand, o: { down?: boolean; amp?: number; label: string; palm?: boolean }): StrumSpec {
  const hit = strings.filter((s) => s.state !== 'skipped').length;
  return {
    t, down: o.down ?? r() < style.downProb, spreadSec: style.spreadTotal / Math.max(1, hit - 1),
    amp: (o.amp ?? 1) * style.ampBase, strings, palm: o.palm, label: o.label,
  };
}

/** fingers lift at `tr`: fretted strings stop (`mode` 'fretted'), or every string (hand mute, 'all'); 'ring' keeps everything ringing. */
export function release(sp: StrumSpec, tr: number, mode: 'ring' | 'fretted' | 'all'): void {
  if (mode === 'ring') return;
  sp.stopAtString = sp.strings.map((s) => (mode === 'all' || (s.fret ?? 0) > 0 ? tr : undefined));
}

export const midiToPc = (m: number): number => ((Math.round(m) % 12) + 12) % 12;
