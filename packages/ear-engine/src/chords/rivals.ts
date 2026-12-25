/**
 * Is a bigger chord really a rival? Fmaj7 is Am with an F added, and D7 is D with a C. The identity model scores Fmaj7 high on a plain Am,
 * so Am could not out-score it. The added note settles it: when it can't be heard in any octave, the bigger chord was not played.
 * An overtone can stand in for it: a low E sounds a D, so E7 often stays a rival of E.
 */
import { SAL_MIDI_MIN } from './salience.js';
import { hz, peakIn, spectrum } from './third.js';
import type { StrumEvidence } from './listener.js';
import type { ChordTarget } from './voicings.js';

/** The added note counts as silent when its highest peak is below this share of the strum's strongest. */
const SILENT_PEAK = 0.08;
/** A shorter window can't separate the note from a neighbour a semitone away (F3 beside E3). */
const MIN_WINDOW_SEC = 0.15;
/** Highest octave looked at: E5, the top of the open shapes with a little room. */
const TOP_MIDI = 76;

/** True when `rival` holds every note of `target` plus at least one more, and one of those added notes is silent. */
export function ownNoteSilent(ev: StrumEvidence, target: ChordTarget, rival: ChordTarget): boolean {
  if (!ev.seg || !ev.fs || ev.seg.length < MIN_WINDOW_SEC * ev.fs) return false;
  if (!target.pcs.every((pc) => rival.pcs.includes(pc))) return false;
  const added = rival.pcs.filter((pc) => !target.pcs.includes(pc) && !rival.optionalPcs?.includes(pc));
  if (!added.length) return false;
  const fs = ev.fs, tune = ev.tuneCents ?? 0, mag = spectrum(ev.seg, fs), loudest = peakIn(mag, fs, 70, 1200);
  if (!loudest) return false;
  const heard = (m: number): boolean => (peakIn(mag, fs, hz(m - 0.5, tune), hz(m + 0.5, tune))?.a ?? 0) >= SILENT_PEAK * loudest.a;
  return added.some((pc) => {
    for (let m = SAL_MIDI_MIN; m <= TOP_MIDI; m++) if (m % 12 === pc && heard(m)) return false;
    return true;
  });
}
