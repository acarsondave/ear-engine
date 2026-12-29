/**
 * Two plucked strings can pass as a chord: open D and B as a G nobody played, low E and G as an Em made of overtones. This reads the
 * sound itself and says when two strings are all there is.
 */
import { FFT } from '../pitch/fft.js';
import type { StrumEvidence } from './listener.js';
import type { ChordTarget } from './voicings.js';

const SIZE = 16384;
const LOW_HZ = 70;
const HIGH_HZ = 1500;
/** Peaks weaker than this share of the strongest are noise. */
const FAINT = 0.02;
/** A chord note weaker than this share of the strongest peak wasn't played. */
const MISSING = 0.05;
/** With this many of its strings at their own pitch it is a chord, even when a muted string takes one of its notes away. */
const ENOUGH = 4;
const TOP_NOTE = 77;
/** A chord made of overtones: two strings make every one of its peaks above this share of the strongest, within their first few overtones. */
const HIDDEN = 0.035;
const LOW_OVERTONES = 6;
/** A third string's own overtones are looked for this far up. */
const OWN_OVERTONES = 5;
/** And they leave less than this of the whole sound to anything else. A rough attack or a loud room leaves more, and proves nothing. */
const UNEXPLAINED = 0.2;
const ALL_OVERTONES = 14;
const [LOWEST, HIGHEST] = [40, 76];
/** A string's overtones run slightly sharp. */
const STIFFNESS = 6e-5;

interface Peak { hz: number; size: number }

let fft: FFT | undefined;

function peaksOf(sound: Float32Array, rate: number): Peak[] {
  const n = Math.min(sound.length, SIZE);
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  for (let i = 0; i < n; i++) re[i] = (sound[sound.length - n + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));
  (fft ??= new FFT(SIZE)).transform(re, im);
  const size = (k: number) => Math.hypot(re[k] ?? 0, im[k] ?? 0) + 1e-12;
  const peaks: Peak[] = [];
  for (let k = Math.ceil((LOW_HZ * SIZE) / rate); k < (HIGH_HZ * SIZE) / rate; k++) {
    if (size(k) <= size(k - 1) || size(k) < size(k + 1)) continue;
    const [a, b, c] = [Math.log(size(k - 1)), Math.log(size(k)), Math.log(size(k + 1))];
    peaks.push({ hz: ((k + (0.5 * (a - c)) / (a - 2 * b + c || -1)) * rate) / SIZE, size: size(k) });
  }
  const top = Math.max(...peaks.map((p) => p.size));
  // A strong peak has weak ones of its own beside it, made by the window's edges.
  const edge = (p: Peak) => peaks.some((q) => q.size > p.size * 25 && Math.abs(q.hz - p.hz) < (5 * rate) / n);
  return peaks.filter((p) => p.size >= FAINT * top && !edge(p)).map((p) => ({ hz: p.hz, size: p.size / top }));
}

/** Which overtone of the string at `note` (tuned to `tune` semitones) lies at `hz`, or 0. `blur` is how far off a short sound can put a peak. */
function overtone(note: number, hz: number, tune: number, blur: number): number {
  const base = 440 * 2 ** ((note - 69 + tune) / 12);
  const k = Math.round(hz / base);
  const at = k * base * Math.sqrt(1 + STIFFNESS * k * k);
  return k >= 1 && k <= ALL_OVERTONES && Math.abs(hz - at) <= Math.max(at * 0.0175, blur) ? k : 0;
}

/** Whether two strings make the whole sound, every peak a string of the chord (`strings`) would add among their first overtones. */
function madeByTwo(peaks: Peak[], strings: readonly number[], tune: number, blur: number): boolean {
  const own = peaks.map((p) => p.size >= HIDDEN && strings.some((midi) => { const k = overtone(midi, p.hz, tune, blur); return k >= 1 && k <= OWN_OVERTONES; }));
  const plucks: number[][] = [];
  for (let note = LOWEST; note <= HIGHEST; note++) {
    const at = peaks.map((p) => overtone(note, p.hz, tune, blur));
    if (at.some((k) => k === 1 || k === 2)) plucks.push(at);
  }
  const enough = UNEXPLAINED * peaks.reduce((sum, p) => sum + p.size, 0);
  const low = (k = 0) => k >= 1 && k <= LOW_OVERTONES;
  return plucks.some((a) => plucks.some((b) => own.every((is, i) => !is || low(a[i]) || low(b[i])) && peaks.reduce((sum, p, i) => (a[i] || b[i] ? sum : sum + p.size), 0) < enough));
}

/**
 * True when a strum heard as `target` is two strings and their overtones: one of the chord's notes is missing and few of its strings
 * sound, or two strings make it all. `struck`: the evidence is a strike. By the ring a chord's high overtones are gone, and with them
 * the sign of a third string, so there only the missing note counts.
 *
 * Some two-string plucks still pass, and a chord whose muted strings leave only two of its notes doesn't.
 * Made for F, G, Am, Em and Dm: D7 and Fmaj7 with one string muted are often refused (docs/STRICTNESS-POLICY.md).
 */
export function onlyTwoStrings({ seg, fs, tuneCents }: Pick<StrumEvidence, 'seg' | 'fs' | 'tuneCents'>, { voicing }: Pick<ChordTarget, 'voicing'>, struck: boolean): boolean {
  if (!seg || !fs || !voicing?.length) return false;
  const tune = (tuneCents ?? 0) / 100;
  const peaks = peaksOf(seg, fs);
  const sounding = new Set<number>();
  for (const { hz, size } of peaks) {
    const note = 69 + 12 * Math.log2(hz / 440) - tune;
    if (size >= MISSING && note < TOP_NOTE + 0.5 && Math.abs(note - Math.round(note)) <= 0.4) sounding.add(Math.round(note));
  }
  const pitches = new Set([...sounding].map((note) => note % 12));
  if (voicing.some((midi) => !pitches.has(midi % 12)) && voicing.filter((midi) => sounding.has(midi)).length < ENOUGH) return true;
  return struck && madeByTwo(peaks, voicing, tune, (0.7 * fs) / seg.length);
}
