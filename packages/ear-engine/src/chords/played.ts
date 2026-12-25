/**
 * Was it a chord, or only two strings? A plucked string also sounds its overtones, and those can pass for higher strings of a shape:
 * the low E alone rings the pitches of the open B and high E, so with the open G it reads as Em.
 */
import type { StrumVerdict } from './verify.js';

/** Semitones from a string up to its overtones, second to sixth. */
const OVERTONES = [12, 19, 24, 28, 31];
/** Enough strings to call it a chord. */
const CHORD_STRINGS = 3;
/**
 * Strings that are only overtones read fainter than plucked ones. Below this average presence they are taken for overtones. Em with
 * its A string muted is also two notes and their overtones by pitch, but its strings read about 0.7 and up.
 */
const ECHO_PRESENCE = 0.6;

/** The pitches that are not an overtone of a lower one. */
function unexplained(midis: readonly number[]): Set<number> {
  const all = new Set(midis);
  return new Set([...all].filter((m) => !OVERTONES.some((o) => all.has(m - o))));
}

/**
 * True when three or more strings seem to ring but two are enough to explain them, and the rest are as faint as overtones. For an app
 * that names a chord nobody asked for; a verdict on an asked-for chord doesn't use it. False can also mean it can't tell: a target
 * with no voicing has no strings to count.
 *
 * A weak string may be there or be an echo an octave under a real one, so the strum is read both with and without the weak ones and gets
 * the benefit of the doubt. A real strum can also leave only two strings clear, so this stays false unless three are clear, or four
 * counting weak ones.
 */
export function onlyTwoStrings(v: Pick<StrumVerdict, 'strings' | 'ringing'>): boolean {
  const extra = (v.ringing ?? []).map((s) => s.midi);
  const clear = [...v.strings.filter((s) => s.status === 'ok').map((s) => s.midi), ...extra];
  const sounding = v.strings.filter((s) => s.status !== 'missing');
  const all = [...sounding.map((s) => s.midi), ...extra];
  if (clear.length < CHORD_STRINGS && all.length <= CHORD_STRINGS) return false;
  const plucked = unexplained(all);
  if (Math.max(unexplained(clear).size, plucked.size) >= CHORD_STRINGS) return false;
  const echoes = sounding.filter((s) => !plucked.has(s.midi));
  return echoes.reduce((sum, s) => sum + s.presence, 0) < ECHO_PRESENCE * echoes.length;
}
