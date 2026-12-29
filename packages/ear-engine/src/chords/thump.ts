/**
 * A hard strum thumps the guitar's body, at pitches of the body's own whatever the chord. Every window the verifier judges starts at the
 * attack, so the thump can read as a finger on the wrong fret. It is gone within a fifth of a second. A string at the wrong fret rings on,
 * and one that is stopped early still had overtones, higher than any thump.
 */
import { FFT } from '../pitch/fft.js';
import type { StrumEvidence } from './listener.js';
import type { SuspectString } from './strings.js';
import type { ChordTarget } from './voicings.js';

const SIZE = 8192;
const LOW_HZ = 75;
const HIGH_HZ = 1400;
/** The body thumps below this: measured at about 101, 175 and 275 Hz. A foreign note above it was a string. */
const THUMP_HZ = 360;
/** A thump loses at least this much by the ring; a string loses 0 to 8. dB. */
const FADED = 10;
/** Notes this far under the strum's loudest peak are its noise. dB. */
const QUIET = 23;
/** But a note the verifier named as a wrong finger is looked for this far down. dB. */
const NAMED_QUIET = 50;
/** Semitones from a string to its first ten overtones. */
const OVERTONES = Array.from({ length: 10 }, (_, k) => 12 * Math.log2(k + 1));
const NEAR = 0.45;
/** Bins to either side in which the ring's peak for the same note is looked for. */
const SLACK = 4;

type Sound = Pick<StrumEvidence, 'seg' | 'fs' | 'tuneCents'>;

let fft: FFT | undefined;

/** Levels in dB, on one scale for windows of any length. */
function levels(sound: Float32Array): Float64Array {
  const n = Math.min(sound.length, SIZE);
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
    sum += w;
    re[i] = (sound[i] ?? 0) * w;
  }
  (fft ??= new FFT(SIZE)).transform(re, im);
  return Float64Array.from({ length: SIZE / 2 }, (_, k) => 20 * Math.log10((2 * Math.hypot(re[k] ?? 0, im[k] ?? 0)) / sum + 1e-7));
}

/**
 * True when every note in `struck` that the chord doesn't hold is low and has died away in `ring`, the evidence of the same strum a moment
 * later: at most a thump spoiled the attack. False when one was a string's or still sounds, or when there is no sound to compare.
 */
export function onlyThumped(struck: Sound, ring: Sound, { voicing }: Pick<ChordTarget, 'voicing'>, suspects: readonly SuspectString[] = []): boolean {
  const { seg, fs, tuneCents } = struck;
  if (!seg?.length || !ring.seg?.length || !fs || ring.fs !== fs || !voicing?.length) return false;
  const [hit, after] = [levels(seg), levels(ring.seg)];
  const holds = (strings: readonly number[], overtones: readonly number[], note: number) => strings.some((s) => overtones.some((o) => Math.abs(note - s - o) < NEAR));
  const named = suspects.flatMap((s) => (s.altMidi === undefined ? [] : [s.altMidi]));
  const top = Math.max(...hit);
  for (let k = Math.ceil((LOW_HZ * SIZE) / fs); k < (HIGH_HZ * SIZE) / fs; k++) {
    const level = hit[k] ?? 0;
    if (level < top - NAMED_QUIET || level <= (hit[k - 1] ?? 0) || level < (hit[k + 1] ?? 0)) continue;
    const note = 69 + 12 * Math.log2((k * fs) / SIZE / 440) - (tuneCents ?? 0) / 100;
    // A named note is never put down to another string's overtone: an F sharp on the high e of an E is where the B string's third one lies.
    if (!holds(named, [0], note) && (holds(voicing, OVERTONES, note) || (level < top - QUIET && !holds(named, OVERTONES.slice(1, 3), note)))) continue;
    if ((k * fs) / SIZE > THUMP_HZ && level >= top - QUIET) return false;
    if (level - Math.max(...after.subarray(k - SLACK, k + SLACK + 1)) < FADED) return false;
  }
  return true;
}
