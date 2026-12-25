/**
 * Real-time closed-set chord VERIFICATION: "is the player producing the expected chord, cleanly, and when did it land?"
 *
 * Unlike open-vocabulary recognition this knows the target (and optionally the exact voicing), so it asks narrow,
 * checkable questions of the audio: is each expected string's pitch sounding (per-string diagnosis), is energy
 * present at pitches the chord does not contain (wrong chord / ringing open strings), is the bass right. It
 * answers per strum with a calibrated confidence and an explicit "unclear" instead of guessing.
 *
 * Pipeline (browser-safe, any sample rate):
 *   samples -> FIR decimate to ~11 kHz -> multi-frame spectral-flux strum detector
 *   -> at 3 checkpoints after each strum, fit the post-strum window with NNLS note activations (salience.ts)
 *   -> StrumEvidence (target-independent; the bench scores many targets on the same evidence)
 *   -> judge(evidence, target): features -> two logistic models (accept = right chord and every string present;
 *      identity = right chord, strings may be missing) -> verdict accept | partial | reject | unclear.
 * Models are fitted on dev data by packages/bench (see docs/DECISIONS.md); `calibration` can rescale per guitar.
 */
import { cosineVsVocab } from './chroma.js';
import { SAL_MIDI_MIN, SAL_NOTES } from './salience.js';
import { StrumListener, DEFAULT_LISTENER, type StrumEvidence, type StrumListenerOptions } from './listener.js';
export { StrumListener, DEFAULT_LISTENER, type StrumEvidence, type StrumListenerOptions } from './listener.js';
import type { ChordTarget } from './voicings.js';
import { StringVeto, extraCandidates, type SuspectString, type StringModel } from './strings.js';
import { STRING_MODEL } from './strings-model.js';
import { VERIFY_MODELS, type VerifyModels } from './verify-model.js';
import { lowNote, lowSuspect, ringsOpen, type LowNote } from './open-string.js';
import { ownNoteSilent, thirdIsOvertone } from './rivals.js';
import { thirdTieBreak, type ThirdTieBreakOptions, type DetunedNote } from './third.js';
export { thirdTieBreak, parallelStep, DEFAULT_THIRD_TIE_BREAK, type ThirdTieBreakOptions, type DetunedNote } from './third.js';

// ---------------------------------------------------------------- judging

export const FEATURE_NAMES = ['bias', 'cov', 'foreign', 'oct', 'min', 'mean', 'absent', 'bass', 'lowBelow', 'wrongThird', 'noise', 'res', 'root', 'third', 'fifth', 'seventh', 'foreignMax', 'foreign2', 'nTones', 'min2', 'cosAct', 'cosActMargin', 'cosDf', 'cosDfMargin', 'contra', 'nbr'] as const;
export type FeatureVector = number[];

export type StringStatus = 'ok' | 'weak' | 'missing';
export interface StringReport { midi: number; status: StringStatus; /** presence relative to the chord's own strings, 1 = typical */ presence: number }

export interface Judgement {
  /** P(right chord and every expected string sounding). */
  pAccept: number;
  /** P(right chord), allowing missing strings. */
  pIdentity: number;
  /** Per expected string (voicing mode only). */
  strings: StringReport[];
  features: FeatureVector;
  mode: 'voicing' | 'pc';
}

const midiIdx = (m: number): number => m - SAL_MIDI_MIN;
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

export const STRING_MISSING_BELOW = 0.1;
export const STRING_WEAK_BELOW = 0.45;

/** Features of a note-activation vector against a target. Exposed for the bench's model fitting. */
export function featuresFor(act: ArrayLike<number>, residual: number, noiseShare: number, target: ChordTarget, dfChroma?: ArrayLike<number>): { f: FeatureVector; strings: StringReport[]; mode: 'voicing' | 'pc' } {
  // Sub-octave fold: a chord's partials line up with a harmonic series rooted an octave under its bass, and the NNLS fit puts
  // part of the bass note there. That is the bass sounding, not a foreign/extra-low note, so credit it to the bass. Only
  // reachable when bass >= C3 (capo 3+, C, D, Dm...): the dictionary starts at C2.
  const sub = target.voicing && target.voicing.length ? Math.min(...target.voicing) : -1;
  if (sub - 12 >= SAL_MIDI_MIN && sub < SAL_MIDI_MIN + SAL_NOTES) {
    const a2 = Array.from(act as ArrayLike<number>);
    a2[midiIdx(sub)]! += a2[midiIdx(sub - 12)]!;
    a2[midiIdx(sub - 12)] = 0;
    act = a2;
  }
  let A = 0;
  for (let i = 0; i < SAL_NOTES; i++) A += act[i]!;
  A = Math.max(A, 1e-12);
  const pcSet = new Set(target.pcs);
  const optional = new Set(target.optionalPcs ?? []);
  const voicing = target.voicing ? [...new Set(target.voicing)].filter((m) => m >= SAL_MIDI_MIN && m <= SAL_MIDI_MIN + SAL_NOTES - 1).sort((a, b) => a - b) : null;
  const chroma = new Float64Array(12);
  for (let i = 0; i < SAL_NOTES; i++) chroma[(i + SAL_MIDI_MIN) % 12]! += act[i]!;
  let foreign = 0, oct = 0, cov = 0, lowBelow = 0;
  const strings: StringReport[] = [];
  let f4 = 1.5, mean = 0, absent = 0, bass = 1, min2 = 1.5;
  // contradiction evidence (voicing mode): a strong pitch the voicing does not contain and that is not a partial of a voiced note
  // (contra), and a voiced string whose neighbouring semitone sounds louder than it does (nbr: the finger is one fret off)
  let contra = 0, nbr = 0;
  const mode: 'voicing' | 'pc' = voicing && voicing.length ? 'voicing' : 'pc';
  if (mode === 'voicing') {
    const E = new Set(voicing!);
    const ae = voicing!.map((m) => act[midiIdx(m)]!);
    const sorted = ae.slice().sort((a, b) => b - a);
    const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)));
    const ref = Math.max(top.reduce((a, b) => a + b, 0) / top.length, 1e-12);
    const lowest = voicing![0]!;
    for (let i = 0; i < SAL_NOTES; i++) {
      const m = i + SAL_MIDI_MIN, a = act[i]!;
      if (E.has(m)) cov += a;
      else if (!pcSet.has(m % 12)) foreign += a;
      else oct += a;
      if (m < lowest - 0.5) lowBelow += a;
    }
    voicing!.forEach((m, k) => {
      const p = ae[k]! / ref;
      const status: StringStatus = p < STRING_MISSING_BELOW ? 'missing' : p < STRING_WEAK_BELOW ? 'weak' : 'ok';
      strings.push({ midi: m, status, presence: p });
      if (p < f4) { min2 = Math.min(min2, f4); f4 = p; } else min2 = Math.min(min2, p);
      f4 = Math.min(f4, 1.5);
      mean += Math.min(p, 1.5);
      if (p < STRING_WEAK_BELOW) absent++;
    });
    f4 = Math.min(f4, 1.5);
    const partial = new Set<number>();
    for (const v of voicing!) for (const k of [12, 19, 24, 28, 31, 34, 36]) partial.add(v + k);
    for (let i = 0; i < SAL_NOTES; i++) {
      const m = i + SAL_MIDI_MIN;
      if (!E.has(m) && !partial.has(m)) contra = Math.max(contra, act[i]! / ref);
    }
    for (let k = 0; k < voicing!.length; k++) {
      const m = voicing![k]!;
      const side = Math.max(E.has(m - 1) ? 0 : (act[midiIdx(m - 1)] ?? 0), E.has(m + 1) ? 0 : (act[midiIdx(m + 1)] ?? 0));
      nbr = Math.max(nbr, Math.max(0, side - ae[k]!) / ref);
    }
    contra = Math.min(contra, 1.5); nbr = Math.min(nbr, 1.5);
    mean /= voicing!.length; absent /= voicing!.length;
    bass = Math.min(1.5, ae[0]! / ref);
  } else {
    const req = target.pcs.filter((p) => !optional.has(p));
    const cvals = req.map((p) => chroma[p]!);
    const top = cvals.slice().sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(cvals.length / 2)));
    const ref = Math.max(top.reduce((a, b) => a + b, 0) / top.length, 1e-12);
    for (const p of req) { const v = Math.min(chroma[p]! / ref, 1.5); if (v < f4) { min2 = Math.min(min2, f4); f4 = v; } else min2 = Math.min(min2, v); mean += v; if (v < STRING_WEAK_BELOW) absent++; }
    mean /= req.length; absent /= req.length;
    for (let pc = 0; pc < 12; pc++) { if (pcSet.has(pc)) cov += chroma[pc]!; else foreign += chroma[pc]!; }
    // bass: lowest note carrying at least 35% of the strongest low-register activation
    let mx = 0;
    for (let i = 0; i < 24; i++) mx = Math.max(mx, act[i]!);
    let lowI = -1;
    for (let i = 0; i < SAL_NOTES; i++) if (act[i]! >= 0.35 * mx && mx > 0) { lowI = i; break; }
    if (lowI >= 0) {
      const pc = (lowI + SAL_MIDI_MIN) % 12;
      bass = pc === target.root ? 1 : pcSet.has(pc) ? 0.5 : 0;
      for (let i = 0; i < lowI; i++) lowBelow += act[i]!;
    } else bass = 0;
  }
  // third confusion: energy at the other third relative to the chord's own third
  let wrongThird = 0;
  const hasMaj3 = target.pcs.includes((target.root + 4) % 12), hasMin3 = target.pcs.includes((target.root + 3) % 12);
  if (hasMaj3 !== hasMin3 || (!hasMaj3 && !hasMin3 && false)) {
    const own = chroma[(target.root + (hasMaj3 ? 4 : 3)) % 12]!, other = chroma[(target.root + (hasMaj3 ? 3 : 4)) % 12]!;
    wrongThird = Math.min(1.5, other / Math.max(own, 1e-12));
  }
  const share = (k: number): number => (k < target.pcs.length ? chroma[target.pcs[k]!]! / A : 0);
  let fm1 = 0, fm2 = 0;
  for (let pc = 0; pc < 12; pc++) {
    if (pcSet.has(pc)) continue;
    const v = chroma[pc]! / A;
    if (v > fm1) { fm2 = fm1; fm1 = v; } else if (v > fm2) fm2 = v;
  }
  // fusion: Daily Fret's template cosine on the NNLS-derived chroma and on the DF-style chroma of the raw window
  const ca = cosineVsVocab(chroma, target.pcs), cd = dfChroma ? cosineVsVocab(dfChroma, target.pcs) : { cos: 0, margin: 0 };
  const f: FeatureVector = [1, cov / A, foreign / A, oct / A, f4, mean, absent, bass, lowBelow / A, wrongThird, noiseShare, residual, share(0), share(1), share(2), share(3), fm1, fm1 + fm2, target.pcs.length - 3, min2, ca.cos, ca.margin, cd.cos, cd.margin, contra, nbr];
  return { f, strings, mode };
}

export interface VerifyOptions {
  models?: VerifyModels;
  /** Confidence needed to accept at each checkpoint (later checkpoints can be looser). */
  acceptAt?: number[];
  /** Below this identity probability the strum is rejected as a different chord. */
  rejectBelow?: number;
  /** Identity needed to call "partial" (right chord, strings missing). */
  partialAt?: number;
  /**
   * The other chords this drill can ask for (its pool). With a pool the decision is relative: the target must also
   * out-score every rival, so it can accept on weaker absolute evidence (a rival that fits better vetoes it). A bigger
   * chord whose added note is silent is no rival (`ownNoteSilent`), and neither is one that only a ringing string's overtone
   * suggests (`thirdIsOvertone`).
   */
  pool?: ChordTarget[];
  /** With a pool: minimum pIdentity to accept at each checkpoint (default 0.3). */
  poolAcceptAt?: number[];
  /** With a pool: target pIdentity must be at least this multiple of the best rival's (default 2). */
  poolRatio?: number;
  /** With a pool and a voiced target: a pool accept also needs pAccept at least this (default 0 = off; a known shape's strings must not contradict it). */
  poolMinAccept?: number;
  /** With a pool: a 'wrong-chord' reject on a dominant rival (rival > 0.5 and >= poolRatio x the target's identity) is only issued from this checkpoint on (default 2, or any that hears 0.28 s of the strum). A half-heard slow strum can show a rival at checkpoint 1 that the full strum rules out. */
  rejectFromCheckpoint?: number;
  /**
   * With a pool: "clear-margin" accept for quiet playing. When every rival is nearly ruled out (target pIdentity >= `poolClearRatio` x the
   * best rival's) a lower identity floor `poolClearMin` is enough, from the second checkpoint on, but only for a CLEAN spectrum: the voiced
   * target explains it (coverage >= `poolCleanCov`) and nothing foreign or contradicting is there (foreign <= `poolCleanForeign`, contra <=
   * `poolCleanContra`). A very quiet or nylon-soft string drags the absolute identity down while the rest of the spectrum stays clean; a
   * wrong shape that merely lacks a string (lifted finger, extra note) leaves foreign/contra energy. Voiced targets only. poolClearMin 0 = off.
   * See "Quiet and slow strums" in docs/DECISIONS.md.
   */
  poolClearMin?: number;
  poolClearRatio?: number;
  poolCleanCov?: number;
  poolCleanForeign?: number;
  poolCleanContra?: number;
  /**
   * Per-string presence gate for the clear-margin accept: a voiced string counts as absent when its presence (StringReport.presence) is under
   * `poolCleanFloor`, and the accept needs fewer than `poolCleanAbsent` (a fraction of the voiced strings) absent. A quiet string leaves one or two
   * strings low; a subset or power chord (C5 x35xxx for C) leaves most strings absent while the few notes it does play explain the sound.
   */
  poolCleanFloor?: number;
  poolCleanAbsent?: number;
  /**
   * Pitch-class check for the clear-margin accept: every distinct pitch class of the voiced chord (root, third, fifth...) needs at least one string
   * whose presence reaches this floor. Catches a shape whose third is missing even though the fret repeats another chord note (C5 x355xx for C).
   * 0 = off.
   */
  poolCleanPcFloor?: number;
  /**
   * String-level veto (strings.ts): before an accept is issued for a target with a known voicing, every string is checked for a wrong
   * note (one to three semitones off) and every silent low string for an unwanted extra ring. A flagged strum becomes 'partial' (reason 'wrong-string',
   * `suspectStrings` says which) instead of 'accept'. false = off. Default: on.
   */
  stringVeto?: false | { model?: StringModel; wrongAt?: number; extraAt?: number; /** A note two or three semitones from the one asked for (Cadd9 for C); above 1 = off. */ movedAt?: number; deferWrongAt?: number; deferExtraAt?: number };
  /**
   * Third tie-break (third.ts): with a voiced target whose pool holds its parallel major/minor, a third string measured out of tune toward
   * the rival's third but still nearer its own is judged as the target's third (and the string veto does not call that string a wrong
   * note); the verdict then carries `detuned`. One nearer the rival's third is judged as the rival's (the parallel chord, out of tune
   * toward the target, is not the target). false = off. Default: on.
   */
  thirdTieBreak?: false | ThirdTieBreakOptions;
}
export const DEFAULT_VERIFY = { acceptAt: [0.9, 0.85, 0.8], rejectBelow: 0.15, partialAt: 0.7, poolAcceptAt: [0.5, 0.35, 0.25], poolRatio: 2, poolMinAccept: 0, rejectFromCheckpoint: 2, poolClearMin: 0.1, poolClearRatio: 10, poolCleanCov: 0.72, poolCleanForeign: 0.15, poolCleanContra: 0.5, poolCleanFloor: 0.1, poolCleanAbsent: 0.3, poolCleanPcFloor: 0, vetoWrongAt: 0.9, vetoExtraAt: 0.6, vetoMovedAt: 0.9, deferFrac: 0.4 };

export function judge(ev: Pick<StrumEvidence, 'act' | 'residual' | 'noiseShare' | 'chroma'>, target: ChordTarget, models: VerifyModels = VERIFY_MODELS): Judgement {
  const { f, strings, mode } = featuresFor(ev.act, ev.residual, ev.noiseShare, target, ev.chroma);
  const m = models[mode];
  let za = 0, zi = 0;
  for (let i = 0; i < f.length; i++) { za += (m.accept[i] ?? 0) * f[i]!; zi += (m.identity[i] ?? 0) * f[i]!; }
  return { pAccept: sigmoid(za), pIdentity: sigmoid(zi), strings, features: f, mode };
}

/** Each rival's identity on one strum's evidence. Every candidate chord meets the same rivals, so they are judged once per evidence, not once per candidate. Evidence is not changed after it is emitted. */
const rivalScores = new WeakMap<StrumEvidence, { models: VerifyModels; ids: Map<ChordTarget, number> }>();
function rivalIdentity(ev: StrumEvidence, rival: ChordTarget, models: VerifyModels = VERIFY_MODELS): number {
  let s = rivalScores.get(ev);
  if (!s || s.models !== models) rivalScores.set(ev, (s = { models, ids: new Map() }));
  let p = s.ids.get(rival);
  if (p === undefined) s.ids.set(rival, (p = judge(ev, rival, models).pIdentity));
  return p;
}

export type Verdict = 'accept' | 'partial' | 'reject' | 'unclear';
export interface StrumVerdict {
  verdict: Verdict;
  /** Confidence in the verdict itself (accept: pAccept; reject: 1-pIdentity; partial: pIdentity; unclear: 0). */
  confidence: number;
  onsetTime: number;
  /** When the verdict became available. */
  time: number;
  /** Seconds from strum onset to the verdict. */
  latencySec: number;
  strings: StringReport[];
  missing: number[];
  checkpoint: number;
  reason: 'ok' | 'wrong-chord' | 'strings-missing' | 'wrong-string' | 'too-quiet' | 'too-short' | 'ambiguous';
  /** String-level suspects (strings.ts), most confident first; present on 'wrong-string' partials (and on accepts that carried a sub-threshold suspect is NOT reported). */
  suspectStrings?: SuspectString[];
  /** 'strings-missing' only: a string looks wrong or extra, or another chord of the pool fits about as well, so the strum may be another chord. */
  contested?: boolean;
  /** Accepts only: voiced third strings the third tie-break measured out of tune (a "tune this string" hint). */
  detuned?: DetunedNote[];
  /** Accepts only: strings the shape leaves silent that rang (the open A under D, or the low E), measured to be open. */
  ringing?: SuspectString[];
  /** 'strike': a detected strum; 'sustain': a chord sounding with no detected strike (see StrumListenerOptions.sustainSec). */
  source: 'strike' | 'sustain';
  /** Stream time (s) at which the player changed to / struck this chord: the detected strike time. null for 'sustain' verdicts (no strike was seen). */
  changeAt: number | null;
}

/** As much of the strum was heard as the default listener's last checkpoint gives, whatever the checkpoints are (1 ms for rounding to samples). */
const heardInFull = (ev: StrumEvidence): boolean => ev.time - ev.onsetTime > DEFAULT_LISTENER.checkpoints.at(-1)! - 0.001;

/** The most of a strum that may be noise (`noiseShare`) for an open string outside the chord to be let ring. One player's real strums had 0.21 to 0.32, a chord cut off dead 0.86. */
const RINGING_NOISE = 0.5;

/** How sure a wrong note must be to refuse a strum whose ringing open strings would otherwise be let through. Lower than the usual limit, because those strings' overtones hide it. */
const RINGING_WRONG = 0.8;

/** Semitones from a string up to its second to sixth partial. */
const PARTIALS = [12, 19, 24, 28, 31];

/** Per-strum decision for ONE voicing over successive checkpoints; stops at the first confident one. */
class VoicingDecider {
  private last: { ev: StrumEvidence; j: Judgement | null } | null = null;
  private result: StrumVerdict | null = null;
  readonly target: ChordTarget;
  private readonly o: VerifyOptions;
  private readonly veto: StringVeto | null;
  constructor(target: ChordTarget, o: VerifyOptions = {}, veto: StringVeto | null = null) { this.target = target; this.o = o; this.veto = veto; }

  get decided(): StrumVerdict | null { return this.result; }

  private mk(ev: StrumEvidence, j: Judgement | null, verdict: Verdict, confidence: number, reason: StrumVerdict['reason']): StrumVerdict {
    const strings = j?.strings ?? [];
    return { verdict, confidence, onsetTime: ev.onsetTime, time: ev.time, latencySec: ev.time - ev.onsetTime, strings, missing: strings.filter((s) => s.status === 'missing').map((s) => s.midi), checkpoint: ev.checkpoint, reason, source: ev.sustain ? 'sustain' : 'strike', changeAt: ev.sustain ? null : ev.onsetTime };
  }

  /** String-level suspects for this evidence: `hard` are at/above the veto thresholds, `soft` only at/above the (lower) defer thresholds. */
  private vetoed(ev: StrumEvidence): { hard: SuspectString[]; soft: boolean } | null {
    const v = this.veto, cfg = this.o.stringVeto === false ? null : (this.o.stringVeto ?? {});
    if (!v || !cfg || !this.target.voicing || !ev.spec || !ev.specL) return null;
    const wAt = cfg.wrongAt ?? DEFAULT_VERIFY.vetoWrongAt, eAt = cfg.extraAt ?? DEFAULT_VERIFY.vetoExtraAt;
    if (wAt > 1 && eAt > 1 && (cfg.movedAt ?? DEFAULT_VERIFY.vetoMovedAt) > 1) return null;
    const a = v.analyze(ev.spec, ev.specL, this.target);
    if (!a) return null;
    const dw = cfg.deferWrongAt ?? wAt * DEFAULT_VERIFY.deferFrac, de = cfg.deferExtraAt ?? eAt * DEFAULT_VERIFY.deferFrac; // defaults: 0.36 / 0.24
    const hard = a.suspects.filter((s) => s.confidence >= (s.kind === 'extra' ? eAt : wAt));
    const soft = a.suspects.some((s) => s.confidence >= (s.kind === 'extra' ? de : dw));
    const mAt = cfg.movedAt ?? DEFAULT_VERIFY.vetoMovedAt;
    if (mAt <= 1) {
      // One suspect per string: its likeliest other note.
      const moved = v.moved(ev.spec, ev.specL, this.target).filter((m) => m.moved >= mAt).sort((x, y) => y.moved - x.moved);
      for (const m of moved) if (!hard.some((s) => s.string === m.string && s.midi === m.midi)) hard.push({ string: m.string, midi: m.midi, kind: 'wrong-note', altMidi: m.alt, confidence: m.moved });
      hard.sort((x, y) => y.confidence - x.confidence);
    }
    return { hard, soft };
  }

  /**
   * An extra open string's third harmonic can pass for a wrong note on another string: the open A under D sounds E4, which reads as the high e
   * let go. So when both are flagged, the wrong notes are asked about again with the extra string counted as part of the shape, and only those
   * still flagged stay. It also decides whether a ringing open string is all that is wrong (onlyRinging).
   */
  private withoutOvertones(ev: StrumEvidence, hard: SuspectString[]): SuspectString[] {
    const extras = hard.filter((s) => s.kind === 'extra');
    if (!this.veto || !ev.spec || !ev.specL || !extras.length || extras.length === hard.length) return hard;
    const wrong = this.wrongBeside(ev, extras);
    return hard.filter((s) => s.kind === 'extra' || wrong.some((w) => w.midi === s.midi));
  }

  /** The shape's own strings that read as wrong notes when `extras`, strings it leaves silent, are counted as part of it. The likeliest first, one per string. `sure` can only lower the limits, and leaves a check that is off (a limit above 1) off. */
  private wrongBeside(ev: StrumEvidence, extras: readonly SuspectString[], sure = 1): SuspectString[] {
    const v = this.veto, spec = ev.spec, winLen = ev.specL, t = this.target, own = t.voicing;
    if (!v || !spec || !winLen || !own) return [];
    const cfg = this.o.stringVeto || {}, limit = (at: number): number => (at > 1 ? at : Math.min(at, sure));
    const wAt = limit(cfg.wrongAt ?? DEFAULT_VERIFY.vetoWrongAt), mAt = limit(cfg.movedAt ?? DEFAULT_VERIFY.vetoMovedAt);
    const all: ChordTarget = { ...t, voicing: [...own, ...extras.map((s) => s.altMidi ?? s.midi)], strings: undefined };
    const found = (v.analyze(spec, winLen, all)?.strings ?? []).filter((s) => s.wrong >= wAt).map((s) => ({ midi: s.midi, altMidi: s.midi + s.side, confidence: s.wrong }));
    if (mAt <= 1) for (const m of v.moved(spec, winLen, all)) if (m.moved >= mAt) found.push({ midi: m.midi, altMidi: m.alt, confidence: m.moved });
    found.sort((x, y) => y.confidence - x.confidence);
    return found.filter((s, i) => own.includes(s.midi) && found.findIndex((o) => o.midi === s.midi) === i)
      .map((s) => ({ string: t.strings?.[own.indexOf(s.midi)] ?? -1, kind: 'wrong-note' as const, ...s }));
  }

  /**
   * The suspects, when all that is wrong is strings the shape leaves silent; null otherwise. An open string outside the chord, such as the
   * low E under D, also needs a strum that is mostly notes: a chord cut off dead is an attack too, and its thud reads as a low string.
   */
  private onlyRinging(ev: StrumEvidence, hard: SuspectString[]): SuspectString[] | null {
    const adds = (s: SuspectString): boolean => s.kind === 'extra' && (this.target.pcs.includes(s.midi % 12) || ev.noiseShare <= RINGING_NOISE);
    if (!hard.some(adds)) return null;
    const left = this.withoutOvertones(ev, hard);
    return left.every(adds) ? left : null;
  }

  /**
   * The longest window of this strum so far. The next strum can cut the last one shorter, too short to measure a low string.
   * A window longer than the last one has run into the start of that next strum.
   */
  private longest: StrumEvidence | null = null;
  /**
   * The wrong low note of a strum heard to its end. When the last window is too short to be sure of one, a longer one before it may
   * refuse the strum, never credit it. The last window must hint at the same note, or it could belong to the next strum.
   * Both rules must also agree in the longer window: a thump under the note can lead them to different ones.
   */
  private lowAtEnd(ev: StrumEvidence, open: readonly SuspectString[] = []): LowNote | null {
    const low = lowNote(ev, this.target, true, open), before = this.longest;
    if (low || !before || before === ev) return low;
    const known = [...open, ...extraCandidates(this.target).filter((s) => ringsOpen(before, this.target, s.midi))];
    const heard = lowNote(before, this.target, true, known);
    return heard && [before, ev].every((w) => lowNote(w, this.target, false, known)?.midi === heard.midi) ? heard : null;
  }
  private deferred = false;
  /** The refusal a strum over a ringing open string gets if the longer window it waits for settles nothing. */
  private held: StrumVerdict | null = null;
  /** The credit a strum gets if the longer window its low string waits for settles nothing. */
  private waiting: StrumVerdict | null = null;
  /** Third strings the tie-break re-labelled for the evidence being judged (see VerifyOptions.thirdTieBreak). */
  private detuned: DetunedNote[] | null = null;
  /** Accept, unless the string veto objects. Suspicious evidence waits for a longer window, until the strum was heard in full or was cut short: then a little doubt passes. A hard suspect never does: it turns the accept into 'partial' there, or from the second checkpoint on. A strum cut short in its first 0.12 s (the default first checkpoint) is never credited: that little sound can't show whether every string is right. */
  private accept(ev: StrumEvidence, j: Judgement, confidence: number): StrumVerdict | null {
    if (ev.cut && ev.checkpoint === 0 && ev.time - ev.onsetTime < DEFAULT_LISTENER.checkpoints[0]!) { this.deferred = true; return null; }
    const vt = this.vetoed(ev);
    const dt = this.detuned;
    // the tie-break measured this string nearer the right fret than the one-off neighbour: out of tune, not a wrong note
    if (vt && dt) vt.hard = vt.hard.filter((s) => !(s.kind === 'wrong-note' && dt.some((d) => d.string === s.string && d.midi === s.midi)));
    const last = ev.cut || heardInFull(ev);
    // Strums and their own ring only: any other sustain window may hold a strum nobody detected, or the chord before one.
    const ringing = vt && (!ev.sustain || ev.afterStrike) ? this.onlyRinging(ev, vt.hard) : null;
    let open: SuspectString[] = [];
    if (vt && ringing) {
      // The longest window places the string's pitch best.
      if (!last) {
        this.deferred = true;
        if (ev.checkpoint >= 1) this.held = { ...this.mk(ev, j, 'partial', j.pIdentity, 'wrong-string'), suspectStrings: ringing };
        return null;
      }
      if (ringing.every((s) => ringsOpen(ev, this.target, s.midi))) {
        // A wrong note can show only once the ringing strings are accounted for. A string measured out of tune is not one, and neither is a
        // ringing string's overtone beside the string's own note. Further off it may be a finger let go: a low E's overtone is also the open B string.
        const overtone = (s: SuspectString): boolean => Math.abs(s.altMidi! - s.midi) <= 2 && ringing.some((r) => PARTIALS.includes(s.altMidi! - r.midi));
        vt.hard = this.wrongBeside(ev, ringing, RINGING_WRONG).filter((s) => !overtone(s) && !dt?.some((d) => d.string === s.string && d.midi === s.midi));
        open = ringing;
      }
    }
    if (vt) {
      if (!last && !vt.hard.length && lowNote(ev, this.target, false)) {
        this.deferred = true;
        // Only the low note held this one back: it counts if no longer window finds that note or refuses the strum.
        if (!vt.soft) this.waiting ??= { ...this.mk(ev, j, 'accept', confidence, 'ok'), ...(dt ? { detuned: dt } : {}) };
        return null;
      }
      const low = last ? this.lowAtEnd(ev, open) : null;
      // The string model names an extra string by its open pitch; the note measured on it replaces that.
      if (low) vt.hard = [lowSuspect(low), ...vt.hard.filter((s) => s.string !== low.string)];
    }
    if (vt && vt.hard.length && (ev.checkpoint >= 1 || last)) { const r = this.mk(ev, j, 'partial', j.pIdentity, 'wrong-string'); r.suspectStrings = this.withoutOvertones(ev, vt.hard); return (this.result = r); }
    if (vt && (vt.hard.length || vt.soft) && !last) { this.deferred = true; return null; }
    const r = this.mk(ev, j, 'accept', confidence, 'ok');
    if (dt) r.detuned = dt;
    if (ringing) r.ringing = ringing;
    return (this.result = r);
  }

  /** Feed the next evidence. Returns the verdict the first time one is reached. */
  add(ev: StrumEvidence): StrumVerdict | null {
    if (this.result) return null;
    this.deferred = false;
    this.detuned = null;
    if (this.o.thirdTieBreak !== false && this.o.pool?.length) {
      const tb = thirdTieBreak(ev, this.target, this.o.pool, this.o.thirdTieBreak ?? {});
      if (tb) { ev = tb.ev; this.detuned = tb.detuned.length ? tb.detuned : null; }
    }
    const d = { ...DEFAULT_VERIFY, ...Object.fromEntries(Object.entries(this.o).filter(([, v]) => v !== undefined)) } as typeof DEFAULT_VERIFY;
    if (ev.windowSec >= (this.longest?.windowSec ?? 0)) this.longest = ev;
    const j = ev.weak ? null : judge(ev, this.target, this.o.models);
    this.last = { ev, j };
    if (j) {
      const acc = d.acceptAt[Math.min(ev.checkpoint, d.acceptAt.length - 1)]!;
      if (j.pAccept >= acc) { const r = this.accept(ev, j, j.pAccept); if (r || this.deferred) return r; }
      let rival = 0;
      const others = (this.o.pool ?? []).filter((r) => r.name !== this.target.name);
      if (others.length) {
        for (const r of others) if (!ownNoteSilent(ev, this.target, r) && !thirdIsOvertone(ev, this.target, r)) rival = Math.max(rival, rivalIdentity(ev, r, this.o.models));
        const pa = d.poolAcceptAt[Math.min(ev.checkpoint, d.poolAcceptAt.length - 1)]!;
        const clear = d.poolClearMin > 0 && ev.checkpoint >= 1 && j.pIdentity >= d.poolClearMin && j.pIdentity >= d.poolClearRatio * rival
          && j.mode === 'voicing' && j.features[1]! >= d.poolCleanCov && j.features[2]! <= d.poolCleanForeign && j.features[24]! <= d.poolCleanContra
          && j.strings.filter((s) => s.presence < d.poolCleanFloor).length < d.poolCleanAbsent * j.strings.length
          && (d.poolCleanPcFloor <= 0 || [...new Set(j.strings.map((s) => s.midi % 12))].every((pc) => j.strings.some((s) => s.midi % 12 === pc && s.presence >= d.poolCleanPcFloor)));
        if ((j.pIdentity >= pa || clear) && j.pIdentity >= d.poolRatio * rival && (j.mode !== 'voicing' || j.pAccept >= d.poolMinAccept)) { const r = this.accept(ev, j, j.pIdentity); if (r || this.deferred) return r; }
        if ((ev.checkpoint >= d.rejectFromCheckpoint || (this.o.rejectFromCheckpoint === undefined && heardInFull(ev))) && rival > 0.5 && rival >= d.poolRatio * j.pIdentity) return (this.result = this.mk(ev, j, 'reject', rival, 'wrong-chord'));
      }
      if (ev.checkpoint >= 1 || ev.cut || heardInFull(ev)) {
        if (j.mode === 'voicing' && j.pIdentity >= d.partialAt && j.strings.some((s) => s.status === 'missing')) {
          const r = this.mk(ev, j, 'partial', j.pIdentity, 'strings-missing');
          // An accept meets the string veto, the low-note check and the rivals. This verdict has met none of them yet.
          const vt = this.vetoed(ev);
          if (vt?.hard.length || vt?.soft || j.pIdentity < d.poolRatio * rival || (vt && this.lowAtEnd(ev))) r.contested = true;
          return (this.result = r);
        }
        if (j.pIdentity <= d.rejectBelow) return (this.result = this.mk(ev, j, 'reject', 1 - j.pIdentity, 'wrong-chord'));
      }
    }
    return null;
  }

  /** No more evidence is coming for this strum: settle on the verdict held back, else "unclear". */
  finish(): StrumVerdict {
    if (this.result) return this.result;
    const l = this.last;
    const kept = this.held ?? this.waiting;
    if (kept && l) {
      const low = this.lowAtEnd(l.ev);
      if (!low) return (this.result = { ...kept, time: l.ev.time, latencySec: l.ev.time - l.ev.onsetTime });
      const others = (kept.suspectStrings ?? []).filter((s) => s.string !== low.string);
      return (this.result = { ...this.mk(l.ev, l.j, 'partial', l.j?.pIdentity ?? 0, 'wrong-string'), suspectStrings: [lowSuspect(low), ...others] });
    }
    if (!l) throw new Error('finish() before any evidence');
    const reason = l.j === null ? (l.ev.snrDb < DEFAULT_LISTENER.minSnrDb && l.ev.windowSec >= DEFAULT_LISTENER.minWindowSec ? 'too-quiet' : 'too-short') : 'ambiguous';
    return (this.result = this.mk(l.ev, l.j, 'unclear', 0, reason));
  }
}

/**
 * Per-strum decision. A target with `alternatives` (other accepted grips) is judged once per grip: the strum is accepted as soon as any
 * grip accepts it. Otherwise the verdict waits until every grip has decided, then: an 'accept' one had held back, else any 'partial' (the most identity-confident one, so
 * the hint names the strings of the grip the player is closest to), else 'reject' only if every grip rejects, else 'unclear'.
 */
export class StrumDecider {
  readonly target: ChordTarget;
  private readonly variants: VoicingDecider[];
  private result: StrumVerdict | null = null;
  constructor(target: ChordTarget, o: VerifyOptions = {}, veto: StringVeto | null = null) {
    this.target = target;
    const alts = target.alternatives ?? [];
    const { alternatives: _a, ...base } = target;
    this.variants = [new VoicingDecider(base, o, veto), ...alts.map((a) => new VoicingDecider({ ...base, voicing: a.voicing, strings: a.strings }, o, veto))];
  }
  get decided(): StrumVerdict | null { return this.result; }
  add(ev: StrumEvidence): StrumVerdict | null {
    if (this.result) return null;
    const rs = this.variants.map((d) => d.add(ev));
    if (this.variants.length === 1) return (this.result = rs[0] ?? null);
    const acc = rs.find((r) => r?.verdict === 'accept');
    if (acc) return (this.result = acc);
    return this.variants.every((d) => d.decided) ? (this.result = this.pick()) : null;
  }
  finish(): StrumVerdict {
    if (this.result) return this.result;
    for (const d of this.variants) if (!d.decided) d.finish();
    return (this.result = this.pick());
  }
  private pick(): StrumVerdict {
    const all = this.variants.map((d) => d.decided!);
    const acc = all.find((r) => r.verdict === 'accept');
    if (acc) return acc;
    const partials = all.filter((r) => r.verdict === 'partial').sort((a, b) => b.confidence - a.confidence);
    if (partials.length) return partials[0]!;
    if (all.every((r) => r.verdict === 'reject')) return all.sort((a, b) => b.confidence - a.confidence)[0]!;
    return all.find((r) => r.verdict === 'unclear') ?? all[0]!;
  }
}

// ---------------------------------------------------------------- streaming verifier

export type VerifyEvent =
  | { type: 'strum'; time: number }
  | ({ type: 'verdict' } & StrumVerdict & { target: string });

export interface ChordVerifierOptions extends StrumListenerOptions, VerifyOptions {
  target?: ChordTarget;
  /**
   * A 'sustain' accept is held this many stream seconds before it is emitted (default 0.2; 0 = immediately). The sustain check
   * runs on a timer and can land just before a strike the flux detector has not reported yet (strike events trail the strike by
   * ~0.12 s), in which case the window it judged is mostly the previous sound. A strike that arrives inside the hold cancels it.
   */
  sustainHoldSec?: number;
}

/** A strike whose onset is this close before a held sustain verdict's window end belongs to the window and cancels the verdict. */
const SUSTAIN_CANCEL_SEC = 0.06;
/** setTarget drops checks whose strike began more than this long before the switch (strikes are reported ~0.12 s late). */
export const RETARGET_GRACE_SEC = 0.15;

/** Streaming verifier for one target at a time (switch with setTarget when a drill moves on). */
export class ChordVerifier {
  readonly listener: StrumListener;
  private target: ChordTarget | null;
  private deciders = new Map<number, StrumDecider>();
  private lastVerdictAt = -1e9;
  private readonly vo: VerifyOptions;
  private readonly veto: StringVeto | null;
  private readonly sustainHoldSec: number;
  private pendingSustain: Extract<VerifyEvent, { type: 'verdict' }> | null = null;
  /** Evidence whose strike began before this stream time was aimed at an earlier target and is dropped. */
  private cancelBefore = -Infinity;
  constructor(o: ChordVerifierOptions) {
    this.sustainHoldSec = o.sustainHoldSec ?? 0.2;
    this.listener = new StrumListener(o);
    this.target = o.target ?? null;
    this.vo = { ...o };
    this.veto = o.stringVeto === false ? null : new StringVeto(this.listener.fsInt, o.stringVeto?.model ?? STRING_MODEL);
  }
  /**
   * Aim at a different chord. Checks already in flight were started for the old target, so they are cancelled: a strike that
   * began more than `graceSec` before this call is never judged (a strike inside the grace is reported late and belongs to the
   * new target). Without this a verdict for the old target could still arrive under its name after the switch.
   * Setting the target already in force changes nothing; the same name with another capo or grip is a different target.
   * The `pool` stays as it was given: after a change of capo, use a new verifier with a pool built for that capo.
   */
  setTarget(t: ChordTarget | null, graceSec = RETARGET_GRACE_SEC): void {
    if (JSON.stringify(t) === JSON.stringify(this.target)) return;
    this.target = t;
    this.deciders.clear();
    this.pendingSustain = null;
    this.cancelBefore = this.listener.now - graceSec;
  }
  private handle(evs: StrumEvidence[]): VerifyEvent[] {
    const out: VerifyEvent[] = [];
    for (const ev of evs) {
      if (ev.checkpoint === 0) {
        out.push({ type: 'strum', time: ev.onsetTime });
        const ps = this.pendingSustain;
        if (ps && !ev.sustain && ev.onsetTime >= ps.time - SUSTAIN_CANCEL_SEC) this.pendingSustain = null;
      }
      if (!this.target || ev.onsetTime < this.cancelBefore) continue;
      const key = Math.round(ev.onsetTime * 1e4);
      let d = this.deciders.get(key);
      if (!d) { d = new StrumDecider(this.target, this.vo, this.veto); this.deciders.set(key, d); }
      const final = ev.cut || ev.checkpoint >= this.listener.checkpointCount - 1;
      const v = d.add(ev) ?? (final && !d.decided ? d.finish() : null);
      // A ringing chord is re-examined every sustainSec; only let those through when they say something new
      // (an accept) or nothing was said recently, so a good strum is not followed by a stream of 'unclear'.
      if (v && (v.source === 'strike' || v.verdict === 'accept' || ev.time - this.lastVerdictAt > 2)) {
        const e: VerifyEvent = { type: 'verdict', ...v, target: d.target.name };
        if (v.source === 'sustain' && v.verdict === 'accept' && this.sustainHoldSec > 0) this.pendingSustain = e;
        else out.push(e);
        this.lastVerdictAt = ev.time;
      }
      if (final) this.deciders.delete(key);
    }
    return out;
  }
  private release(out: VerifyEvent[], force: boolean): VerifyEvent[] {
    const ps = this.pendingSustain;
    if (ps && (force || this.listener.now >= ps.time + this.sustainHoldSec)) { this.pendingSustain = null; out.push(ps); }
    return out;
  }
  push(x: ArrayLike<number>): VerifyEvent[] { return this.release(this.handle(this.listener.push(x)), false); }
  flush(): VerifyEvent[] { return this.release(this.handle(this.listener.flush()), true); }
}
