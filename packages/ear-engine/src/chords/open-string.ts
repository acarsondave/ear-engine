/**
 * Does a string the shape leaves silent really ring open? The string model (strings.ts) names an extra string by its open pitch, whatever
 * fret it is held at, so Bbmaj7's A# and Fmaj7's low F read as the open A under Dm and the open low E under Am. This finds the lowest
 * string's actual pitch from its fundamental, the one partial no string of the shape shares.
 */
import { hz, peakIn, spectrum } from './third.js';
import { SAL_MIDI_MIN } from './salience.js';
import type { StrumEvidence } from './listener.js';
import { extraCandidates, type SuspectString } from './strings.js';
import { STANDARD_TUNING, type ChordTarget } from './voicings.js';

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

/** A note on a string the shape leaves silent, below its lowest note, that isn't in the chord. */
export interface LowNote { string: number; open: number; midi: number }

/** Below this share of the strongest peak, a low peak is a hum, or the skirt of a louder one. */
const LOW_PEAK = 0.08;
/** The fit must hear the note too, as a share of the chord's strongest string: a little to wait for a longer window, more to refuse. */
const LOW_ACT_WAIT = 0.05, LOW_ACT = 0.1;
/** To refuse, this many overtones no string of the shape shares must stand this high and sit this close to the note's own series. */
const OWN_PARTIALS = 2, OWN_PEAK = 0.05, OWN_CENTS = 30;
/** Semitones from a note to its first eight partials. */
const PARTIALS = [0, 12, 19, 24, 28, 31, 34, 36];

/** The low E string's fundamental is often too weak to measure, so its partials are also read together: up to this one, clear of the shape's. */
const SERIES = 9, SHAPE_PARTIALS = 10;
/** A partial counts as clear when it is this many spectrum lines (1 / window length), and this share of its frequency, from the shape's. */
const CLEAR_LINES = 2.2, CLEAR_SHARE = 0.03;
/** Partials of one string are all off pitch by the same amount: within this many cents of one of them. Chance peaks are not. */
const SERIES_CENTS = 12;
/** To refuse: this many partials at SERIES_LOW, two of them at SERIES_HIGH, as fractions of the strongest peak. To wait: two at SERIES_WAIT, or enough to refuse.
 * Either way one of them is among the first SERIES_FIRST: a string that shows only high partials is other notes lining up. */
const SERIES_COUNT = 3, SERIES_LOW = 0.05, SERIES_HIGH = 0.1, SERIES_FIRST = 3, SERIES_WAIT = 0.08;

/** A low note was left ringing by the last chord, not played now, when its own partials together fell below this share of their level just
 * before the strike and none of them grew. The last chord's other strings share some of those partials, so the total can fall even when the note
 * is played again; a partial that grew shows it was. Partials under RANG_PEAK of the loudest peak are too faint to say. */
const RANG_ON = 0.5, RANG_PEAK = 0.03;
/** Mains buzz: overtones on exact multiples of the mains, within MAINS_HZ, at least MAINS_STEADY as loud before the strike as during it,
 * and more than MAINS_CENTS from where the note itself would be: on some detunings a real low note falls on those multiples too. */
const MAINS = [50, 60], MAINS_HZ = 1, MAINS_STEADY = 0.7, MAINS_CENTS = 15;
const onMains = (f: number): boolean => MAINS.some((h) => Math.abs(f - h * Math.round(f / h)) <= MAINS_HZ);

const clearOf = (f: number, sec: number): number => Math.max(CLEAR_LINES / sec, CLEAR_SHARE * f);

interface OwnPartial { k: number; f: number; peaks: { cents: number; level: number }[] }

/** Every local maximum near each partial of `midi` that stands clear of the shape's own: cents off that partial, and level against `loudest`. */
function ownPeaks(mag: Float64Array, fs: number, sec: number, tune: number, midi: number, shape: readonly number[], loudest: number): OwnPartial[] {
  const bw = fs / (2 * (mag.length - 1)), out: OwnPartial[] = [];
  for (let k = 1; k <= SERIES; k++) {
    const f = k * hz(midi, tune), clear = clearOf(f, sec);
    if (shape.some((line) => Math.abs(line - f) < clear)) continue;
    const peaks: OwnPartial['peaks'] = [];
    for (let b = Math.ceil((f * 2 ** (-0.45 / 12)) / bw); b <= (f * 2 ** (0.45 / 12)) / bw; b++) {
      const p = peakIn(mag, fs, (b - 0.4) * bw, (b + 0.4) * bw);
      if (p) peaks.push({ cents: 1200 * Math.log2(p.f / f), level: p.a / loudest });
    }
    out.push({ k, f, peaks });
  }
  return out;
}

/**
 * Is there one offset, near pitch, at which `count` partials reach `low` and two reach `high`? `chordTones` holds the partials of each chord
 * note those strings could play: a set of peaks that any one of them explains is no wrong note (a low F's 3rd, 6th and 9th are a C's 2nd, 4th and 6th).
 */
function oneSeries(own: readonly OwnPartial[], count: number, low: number, high: number, sec: number, chordTones: readonly (readonly number[])[]): boolean {
  return own.flatMap((o) => o.peaks).some(({ cents }) => {
    if (Math.abs(cents) > NEAR_CENTS) return false;
    const at = own.map((o) => ({ k: o.k, f: o.f, a: Math.max(0, ...o.peaks.filter((p) => Math.abs(p.cents - cents) <= SERIES_CENTS).map((p) => p.level)) })).filter((p) => p.a >= low);
    if (!at.some((p) => p.k <= SERIES_FIRST) || at.length < count || at.filter((p) => p.a >= high).length < 2) return false;
    return chordTones.every((lines) => at.some(({ f }) => lines.every((line) => Math.abs(line - f) >= clearOf(f, sec))));
  });
}

/**
 * A wrong note sounding on a string the shape leaves silent: the A# that makes Dm a Bbmaj7, the F that makes Am an Fmaj7. The chord's
 * own notes are all there, so the whole-strum check passes. `sure` false: a sign of one, worth waiting for a longer window. `sure` true: its
 * pitch and its own overtones are both measured, or, where the fundamental is weak, enough partials that agree on one pitch. A note
 * already ringing before the strum and not played again, steady mains buzz, and a faint open low E are never sure. `open`: strings already
 * measured to ring open, which must not hide a fretted note above them.
 */
export function lowNote(ev: Pick<StrumEvidence, 'seg' | 'before' | 'fs' | 'tuneCents' | 'act'>, target: ChordTarget, sure: boolean, open: readonly Pick<SuspectString, 'string'>[] = []): LowNote | null {
  if (!ev.seg || !ev.fs || !target.voicing?.length) return null;
  const fs = ev.fs, tune = ev.tuneCents ?? 0, sec = ev.seg.length / fs, low = Math.min(...target.voicing);
  const opens = STANDARD_TUNING.map((m) => m + (target.capo ?? 0)), silent = extraCandidates(target).filter((s) => !open.some((o) => o.string === s.string));
  const act = (m: number): number => ev.act[m - SAL_MIDI_MIN] ?? 0, ref = Math.max(...target.voicing.map(act));
  const mag = spectrum(ev.seg, fs), loudest = peakIn(mag, fs, 70, 1200);
  if (!loudest || ref <= 0) return null;
  const shared = new Set(target.voicing.flatMap((v) => PARTIALS.map((p) => v + p)));
  const lines = (v: number): number[] => Array.from({ length: SHAPE_PARTIALS }, (_, i) => (i + 1) * hz(v, tune));
  const shape = target.voicing.flatMap(lines), chordTones: number[][] = [];
  for (let m = opens[0]!; m < low; m++) if (target.pcs.includes(((m % 12) + 12) % 12)) chordTones.push(lines(m));
  const byFundamental = (m: number): boolean => {
    const p = peakIn(mag, fs, hz(m - 0.5, tune), hz(m + 0.5, tune));
    if (!p || p.a < LOW_PEAK * loudest.a) return false;
    if (!sure) return true;
    if (sec * p.f < MIN_CYCLES || Math.abs(1200 * Math.log2(p.f / hz(m, tune))) > NEAR_CENTS) return false;
    let own = 0;
    for (let k = 2; k <= 7; k++) {
      const at = m + 12 * Math.log2(k);
      if (shared.has(Math.round(at))) continue;
      const q = peakIn(mag, fs, hz(at - 0.4, tune), hz(at + 0.4, tune));
      if (q && q.a >= OWN_PEAK * loudest.a && Math.abs(1200 * Math.log2(q.f / (k * p.f))) <= OWN_CENTS) own++;
    }
    return own >= OWN_PARTIALS;
  };
  const bySeries = (m: number): boolean => {
    if (sure && sec * hz(m, tune) < MIN_CYCLES) return false;
    const own = ownPeaks(mag, fs, sec, tune, m, shape, loudest.a);
    // Partials good enough to refuse on are always worth waiting for.
    return oneSeries(own, SERIES_COUNT, SERIES_LOW, SERIES_HIGH, sec, chordTones) || (!sure && oneSeries(own, 2, SERIES_WAIT, SERIES_WAIT, sec, chordTones));
  };
  const notPlayed = (m: number): boolean => {
    if (!ev.before) return false;
    const was = spectrum(ev.before, fs);
    let now = 0, then = 0, buzz = 0, grew = false;
    for (let k = 1; k <= SERIES; k++) {
      const f = k * hz(m, tune);
      if (shape.some((line) => Math.abs(line - f) < clearOf(f, sec))) continue;
      const lo = hz(m - 0.45, tune) * k, hi = hz(m + 0.45, tune) * k, p = peakIn(mag, fs, lo, hi), q = peakIn(was, fs, lo, hi);
      now += p?.a ?? 0;
      then += q?.a ?? 0;
      if (p && p.a >= RANG_PEAK * loudest.a && p.a > (q?.a ?? 0)) grew = true;
      if (p && q && onMains(p.f) && onMains(q.f) && q.a >= MAINS_STEADY * p.a && Math.abs(1200 * Math.log2(p.f / f)) > MAINS_CENTS) buzz += p.a;
    }
    return (now < RANG_ON * then && !grew) || buzz > now / 2;
  };
  for (let m = opens[0]!; m < low; m++) {
    let string = 0;
    while (string < 5 && opens[string + 1]! <= m) string++;
    // A string the shape uses has its own check, and its own advice: fret it right, not silence it.
    if (!silent.some((s) => s.string === string)) continue;
    if (target.pcs.includes(((m % 12) + 12) % 12) || act(m) < (sure ? LOW_ACT : LOW_ACT_WAIT) * ref) continue;
    // The low E string left open under a chord is loose strumming, not a wrong shape: heard this faintly it can only be a reason to wait.
    const faintOpen = sure && m === opens[0];
    if (!byFundamental(m) && (faintOpen || !bySeries(m))) continue;
    if (sure && notPlayed(m)) continue;
    return { string, open: opens[string]!, midi: m };
  }
  return null;
}

/** How a verdict names that note: the string by its open pitch, with the note itself when it isn't the open one. */
export const lowSuspect = (n: LowNote): SuspectString => ({ string: n.string, midi: n.open, kind: 'extra', ...(n.midi === n.open ? {} : { altMidi: n.midi }), confidence: 1 });
