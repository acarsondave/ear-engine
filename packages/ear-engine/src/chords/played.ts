/**
 * How many strings a strum needed. A plucked string also sounds its overtones, and those can pass for higher strings of a shape:
 * the low E alone rings the pitches of the open B and high E, so with the G it reads as Em on four strings.
 */
import type { StrumVerdict } from './verify.js';

/** Semitones from a string up to its overtones, second to sixth. */
const OVERTONES = [12, 19, 24, 28, 31];

/** The pitches that are not an overtone of a lower one. */
function roots(midis: readonly number[]): number {
  const all = new Set(midis);
  return [...all].filter((m) => !OVERTONES.some((o) => all.has(m - o))).length;
}

/**
 * Of the strings that sounded, extra open ones included, those that no lower one's overtones could stand in for. A weak string may be
 * there or be an echo an octave under a real one, so both readings are counted and the higher one is given. It is a lower bound: a
 * full Em needs three. An app with no asked-for chord to check against can refuse a chord that took only two.
 */
export function stringsPlayed(v: Pick<StrumVerdict, 'strings' | 'ringing'>): number {
  const clear = [...v.strings.filter((s) => s.status === 'ok').map((s) => s.midi), ...(v.ringing ?? []).map((s) => s.altMidi ?? s.midi)];
  const weak = v.strings.filter((s) => s.status === 'weak').map((s) => s.midi);
  return Math.max(roots(clear), roots([...clear, ...weak]));
}
