/**
 * Does a string the shape leaves silent really ring open? The string model (strings.ts) names an extra string by its open pitch, whatever
 * fret it is held at, so Bbmaj7's A# and Fmaj7's low F read as the open A under Dm and the open low E under Am. This finds the lowest
 * string's actual pitch from its fundamental, the one partial no string of the shape shares.
 */
import { hz, peakIn, spectrum } from './third.js';
import type { StrumEvidence } from './listener.js';
import type { ChordTarget } from './voicings.js';

/** Notes this far above the open pitch are looked at too, in semitones: a fretted one there must win over the open string. */
const FRETS = 4;
/** The loudest note found must be this close to the open pitch, cents after the guitar's own tuning. The first fret is 100 away. */
const NEAR_CENTS = 40;
/** The fundamental must reach this fraction of the window's strongest peak, so a hum or a mic that drops the lows proves nothing. */
const MIN_PEAK = 0.03;
/** Fewer periods than this place the peak too loosely. One string sounds one note, so two frets never have to be told apart in one window. */
const MIN_CYCLES = 14;

/** True when the loudest note on that string, from its open pitch to a few frets up, is the open one. */
export function ringsOpen(ev: Pick<StrumEvidence, 'seg' | 'fs' | 'tuneCents'>, target: Pick<ChordTarget, 'voicing'>, open: number): boolean {
  if (!ev.seg || !ev.fs || !target.voicing?.length) return false;
  const tune = ev.tuneCents ?? 0;
  if ((ev.seg.length / ev.fs) * hz(open, tune) < MIN_CYCLES) return false;
  const top = Math.min(open + FRETS + 0.5, Math.min(...target.voicing) - 0.7);
  const mag = spectrum(ev.seg, ev.fs);
  const p = peakIn(mag, ev.fs, hz(open - 0.7, tune), hz(top, tune)), loudest = peakIn(mag, ev.fs, 70, 1200);
  return !!p && !!loudest && p.a >= MIN_PEAK * loudest.a && Math.abs(1200 * Math.log2(p.f / hz(open, tune))) <= NEAR_CENTS;
}
