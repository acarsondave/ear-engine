/**
 * Was it a chord, or only two strings? A plucked string also sounds its overtones, and those can pass for higher strings of a shape:
 * the low E alone rings the pitches of the open B and high E, so with the open G it reads as Em on four strings.
 */
import type { StrumVerdict } from './verify.js';

/** Semitones from a string up to its overtones, second to sixth. */
const OVERTONES = [12, 19, 24, 28, 31];
/** Enough strings to call it a chord. */
const CHORD_STRINGS = 3;

/** How many of these pitches are not an overtone of a lower one. */
function roots(midis: readonly number[]): number {
  const all = new Set(midis);
  return [...all].filter((m) => !OVERTONES.some((o) => all.has(m - o))).length;
}

/**
 * True when three or more strings seem to ring but two are enough to explain them all. For an app that names a chord nobody asked for;
 * a verdict on an asked-for chord doesn't use it.
 *
 * A weak string may be there or be an echo an octave under a real one, so the strum is read both with and without the weak ones and gets
 * the benefit of the doubt. A real strum can also leave two strings clear. Little then passes for the others, so it takes three clear
 * strings, or four counting weak ones, before this says anything.
 */
export function onlyTwoStrings(v: Pick<StrumVerdict, 'strings' | 'ringing'>): boolean {
  const clear = [...v.strings.filter((s) => s.status === 'ok').map((s) => s.midi), ...(v.ringing ?? []).map((s) => s.altMidi ?? s.midi)];
  const all = [...clear, ...v.strings.filter((s) => s.status === 'weak').map((s) => s.midi)];
  if (clear.length < CHORD_STRINGS && all.length <= CHORD_STRINGS) return false;
  return Math.max(roots(clear), roots(all)) < CHORD_STRINGS;
}
