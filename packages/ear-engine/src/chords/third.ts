/**
 * Third tie-break: a detuned third must not turn a chord into its parallel major/minor.
 *
 * The NNLS fit (salience.ts) uses semitone atoms and only a GLOBAL tuning search, so ONE string far out of tune is split between two
 * neighbouring semitones. For most notes that costs a little coverage. For the third it decides the chord's quality: D's F# on the high E
 * string 45 cents flat is fitted as part F, part F#, and the parallel minor Dm (same root and fifth, F for F#) out-scores D: a correct D
 * on a guitar with a flat high E is rejected as 'wrong-chord'.
 *
 * The tie-break measures the actual pitch of each third string on the strike window (zero-padded Hann FFT, parabolic peak
 * interpolation on the log magnitude) and, ONLY when the target's pool holds the parallel chord and the third measures between the two
 * semitones but nearer the target's own third, re-labels it: the activation the fit gave the rival's third (same octave) moves to the
 * target's third and the Daily Fret chroma is re-read with that pitch class shifted by the measured offset. Judging then runs as usual on
 * the corrected evidence. A third that measures nearer the rival's third (the parallel chord played, out of tune toward the target) is
 * re-labelled the other way, onto the rival's third, so the tie-break never credits the wrong quality and also stops the fit from
 * crediting the target for a parallel chord whose third went sharp/flat toward it. Nothing changes for a third within `minCents` of
 * pitch, drifted away from the rival, or within 100 - 2*maxCents cents of the midpoint between the two thirds.
 */
import { FFT } from '../pitch/fft.js';
import { DfChroma } from './chroma.js';
import { SAL_MIDI_MIN, SAL_NOTES } from './salience.js';
import type { StrumEvidence } from './listener.js';
import type { ChordTarget } from './voicings.js';

export interface ThirdTieBreakOptions {
  /** A third measured closer to pitch than this (cents) is left alone (default 12). */
  minCents?: number;
  /** The measured peak must reach this fraction of the window's strongest spectral peak (70 Hz..1.2 kHz) to count (default 0.03). */
  minPeak?: number;
  /** Shorter windows are left alone: their spectral peaks are too wide to place a note between two semitones (default 0.15 s). */
  minWindowSec?: number;
  /** Any-voicing targets: an octave of the third is examined when its activation plus the rival third's reaches this fraction of the strongest note (default 0.05). */
  minAct?: number;
  /** A third measured this far off or more is not re-labelled (default 48: a hair inside the 50-cent midpoint, so measurement error cannot hand the parallel chord, played sharp or flat, to the target). */
  maxCents?: number;
  /**
   * A third string is examined only when the measured window holds at least this many of its periods (default 60). Fewer cycles bias the
   * peak toward the middle of two semitones (a G string 45 cents sharp read 45-47 cents below G# on a 0.17 s window), so low thirds
   * (E/Em's G string, C's E on the D string) are left to the plain fit; D's F# and Dm's F on the high E string (~350-370 Hz) qualify from
   * the 0.17 s checkpoint on, and the B-string thirds (A, Am, G) from 0.25 s.
   */
  minCycles?: number;
}
export const DEFAULT_THIRD_TIE_BREAK: Required<ThirdTieBreakOptions> = { minCents: 12, minPeak: 0.03, minWindowSec: 0.15, minAct: 0.05, maxCents: 48, minCycles: 60 };

export interface DetunedNote {
  /** String index (0 = low E ... 5 = high E) when the target knows its shape, else -1. */
  string: number;
  /** The pitch the target expects on that string. */
  midi: number;
  /** Measured offset from that pitch (after the instrument's global tuning), cents. Negative = flat. */
  cents: number;
}

const mod12 = (x: number): number => ((x % 12) + 12) % 12;

/**
 * The semitone step from the target's third to the parallel rival's (-1: major target, minor rival; +1: minor target, major rival), or 0
 * when `rival` is not the target's parallel chord (same root, same tones except the third, which moved by one semitone).
 */
export function parallelStep(target: Pick<ChordTarget, 'pcs' | 'root'>, rival: Pick<ChordTarget, 'pcs' | 'root'>): number {
  if (target.root !== rival.root || target.pcs.length < 2 || target.pcs.length !== rival.pcs.length) return 0;
  const t3 = target.pcs[1]!, r3 = rival.pcs[1]!;
  const iv = mod12(t3 - target.root);
  if (iv !== 3 && iv !== 4) return 0; // only major/minor thirds
  const step = mod12(r3 - t3) === 11 ? -1 : mod12(r3 - t3) === 1 ? 1 : 0;
  if (!step) return 0;
  const a = target.pcs.slice(2).map(mod12).sort().join(','), b = rival.pcs.slice(2).map(mod12).sort().join(',');
  return a === b ? step : 0;
}

const SIZE = 8192;
/**
 * Work buffers per sample rate. A strum is judged against every candidate chord on the same window, so `spectra` and `chromaOf` name
 * the windows they hold and the next chord reads them instead of transforming them again. `spectra` keeps the last two windows read, newest
 * first: a strum, and the sound before it. A window is never written after the listener emits it.
 */
interface Tools { fft: FFT; re: Float64Array; im: Float64Array; dfc: DfChroma; spectra: { of: Float32Array | null; mag: Float64Array }[]; chromaOf: Float32Array | null }
const caches = new Map<number, Tools>();
function tools(fs: number): Tools {
  let t = caches.get(fs);
  if (!t) { t = { fft: new FFT(SIZE), re: new Float64Array(SIZE), im: new Float64Array(SIZE), dfc: new DfChroma(fs), spectra: [0, 1].map(() => ({ of: null, mag: new Float64Array(SIZE / 2 + 1) })), chromaOf: null }; caches.set(fs, t); }
  return t;
}

export const hz = (m: number, tune: number): number => 440 * 2 ** ((m - 69 + tune / 100) / 12);

/** Magnitude spectrum of `seg` (Hann, zero-padded to 8192), in a shared buffer: it holds until two other windows have been read. */
export function spectrum(seg: Float32Array, fs: number): Float64Array {
  const t = tools(fs), L = Math.min(seg.length, SIZE);
  if (t.spectra[0]!.of !== seg) t.spectra.reverse();
  const s = t.spectra[0]!;
  if (s.of === seg) return s.mag;
  t.re.fill(0); t.im.fill(0);
  for (let j = 0; j < L; j++) t.re[j] = seg[seg.length - L + j]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * (j + 0.5)) / L));
  t.fft.transform(t.re, t.im);
  for (let i = 0; i < s.mag.length; i++) s.mag[i] = Math.hypot(t.re[i]!, t.im[i]!);
  s.of = seg;
  return s.mag;
}

/**
 * Strongest local spectral maximum between `loHz` and `hiHz`, refined by parabolic interpolation on the log magnitude.
 * Returns its frequency and magnitude, or null when the band holds no local maximum.
 */
export function peakIn(mag: Float64Array, fs: number, loHz: number, hiHz: number): { f: number; a: number } | null {
  const bw = fs / SIZE, lo = Math.max(1, Math.ceil(loHz / bw)), hi = Math.min(mag.length - 2, Math.floor(hiHz / bw));
  let best = -1;
  for (let k = lo; k <= hi; k++) if (mag[k]! >= mag[k - 1]! && mag[k]! >= mag[k + 1]! && (best < 0 || mag[k]! > mag[best]!)) best = k;
  if (best < 0) return null;
  const a = Math.log(mag[best - 1]! + 1e-12), b = Math.log(mag[best]! + 1e-12), c = Math.log(mag[best + 1]! + 1e-12);
  const den = a - 2 * b + c, d = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  return { f: (best + d) * bw, a: mag[best]! };
}

/**
 * Corrected evidence for `target` when its pool holds the parallel chord and a third string measures between the two thirds (null when
 * nothing applies: no parallel rival / no audio / short window / third within `minCents` of pitch or drifted away from the rival).
 * Nearest semitone decides: nearer the target's third -> `detuned` lists it and its activation moves off the rival's third; nearer the
 * rival's third (by more than 100 - maxCents) -> `rival` lists it (cents from the rival's third) and the activation moves to the rival's
 * third, so a parallel chord played out of tune toward the target reads as the parallel chord. Between the two bands nothing moves.
 */
export function thirdTieBreak(ev: StrumEvidence, target: ChordTarget, pool: readonly ChordTarget[], o: ThirdTieBreakOptions = {}): { ev: StrumEvidence; detuned: DetunedNote[]; rival: DetunedNote[] } | null {
  const opt = { ...DEFAULT_THIRD_TIE_BREAK, ...o };
  if (ev.weak || !ev.seg || !ev.fs || ev.seg.length < opt.minWindowSec * ev.fs) return null;
  let step = 0;
  for (const r of pool) if (r.name !== target.name) { step = parallelStep(target, r); if (step) break; }
  if (!step) return null;
  const third = mod12(target.pcs[1]!), tune = ev.tuneCents ?? 0, fs = ev.fs;
  // the third's octaves to examine: a voiced target's third strings; an any-voicing target's octaves where the fit put the third or the rival's
  const cands: Array<{ midi: number; string: number }> = [];
  if (target.voicing?.length) target.voicing.forEach((m, i) => { if (mod12(m) === third && !target.voicing!.includes(m + step)) cands.push({ midi: m, string: target.strings?.[i] ?? -1 }); });
  else {
    let amax = 0;
    for (let i = 0; i < SAL_NOTES; i++) amax = Math.max(amax, ev.act[i]!);
    for (let m = SAL_MIDI_MIN; m < SAL_MIDI_MIN + SAL_NOTES; m++) {
      const r = m + step - SAL_MIDI_MIN;
      if (mod12(m) === third && r >= 0 && r < SAL_NOTES && ev.act[m - SAL_MIDI_MIN]! + ev.act[r]! >= opt.minAct * amax && amax > 0) cands.push({ midi: m, string: -1 });
    }
  }
  if (!cands.length) return null;
  const mag = spectrum(ev.seg, fs);
  const top = peakIn(mag, fs, 70, 1200);
  if (!top) return null;
  const detuned: DetunedNote[] = [];
  const rivals: DetunedNote[] = []; // offsets here are from the RIVAL's third (its pitch is midi + step)
  const winSec = Math.min(ev.seg.length, SIZE) / fs;
  for (const { midi: m, string } of cands) {
    if (winSec * hz(m, tune) < opt.minCycles) continue;
    // search from the far side of the target's third to the far side of the rival's third (each +-50 cents)
    const a = hz(m - 0.5 * step, tune), b = hz(m + 1.5 * step, tune);
    const p = peakIn(mag, fs, Math.min(a, b), Math.max(a, b));
    if (!p || p.a < opt.minPeak * top.a) continue;
    const cents = 1200 * Math.log2(p.f / hz(m, tune));
    if (cents * step <= 0 || Math.abs(cents) < opt.minCents) continue; // in tune, or drifted away from the rival: nothing to settle
    // still nearer the target's third: it is the target's third, out of tune
    if (Math.abs(cents) < opt.maxCents) detuned.push({ string, midi: m, cents: Math.round(cents) });
    // nearer the rival's third (the parallel chord played, perhaps out of tune toward the target): it is the RIVAL's third
    else if (Math.abs(cents) > 100 - opt.maxCents) rivals.push({ string, midi: m + step, cents: Math.round(cents - 100 * step) });
  }
  // Any third string nearer the rival's wins: the tie-break never helps the target when one of its thirds measures as the other chord's.
  const moveTo = rivals.length ? rivals : detuned;
  if (!moveTo.length) return null;
  const toRival = rivals.length > 0;
  const act = Float64Array.from(ev.act);
  for (const d of moveTo) {
    const ti = (toRival ? d.midi - step : d.midi) - SAL_MIDI_MIN, ri = (toRival ? d.midi : d.midi + step) - SAL_MIDI_MIN;
    if (ti < 0 || ti >= SAL_NOTES || ri < 0 || ri >= SAL_NOTES) continue;
    if (toRival) { act[ri] = act[ri]! + act[ti]!; act[ti] = 0; } else { act[ti] = act[ti]! + act[ri]!; act[ri] = 0; }
  }
  const pcCents = new Float64Array(12);
  pcCents[toRival ? mod12(third + step) : third] = moveTo.reduce((t, d) => t + d.cents, 0) / moveTo.length;
  const t = tools(fs);
  if (t.chromaOf !== ev.seg) { t.dfc.load(ev.seg); t.chromaOf = ev.seg; }
  const chroma = t.dfc.read(tune, pcCents);
  return { ev: { ...ev, act, chroma }, detuned: toRival ? [] : detuned, rival: toRival ? rivals : [] };
}
