/**
 * String-level wrong-note / extra-string analysis for a KNOWN voicing (browser-safe, no Node imports).
 *
 * The accept model (verify.ts) looks at the whole strum. It cannot tell "G with the B string fretted one semitone off"
 * from G: every chord tone is still there, one partial series is just 6% off. This stage asks the string-level question
 * on the same spectrum the NNLS fit used (`StrumEvidence.spec`):
 *
 *   1. The model is one harmonic-comb atom (h1..h10, flat-topped by the tuning tolerance) per voiced pitch + two noise atoms,
 *      amplitudes >= 0, so a string that is simply not sounding costs nothing (a treble-only strum is fine).
 *      A global tuning offset is estimated first: the offset in a +-40 cent grid that leaves it with the least residual.
 *   2. For each voiced string k the competing hypotheses are fitted by the same non-negative least squares:
 *        - k omitted                    -> how much the string's own comb explains ("own")
 *        - k moved to p+1 and to p-1     -> how much better the one-fret-off note explains the spectrum ("swap")
 *      Harmonic overlap is handled by the least squares itself: a neighbour semitone whose partials coincide with another
 *      voiced string's partials cannot explain anything those strings already explain. `uniq` reports how much of the
 *      neighbour's comb is NOT shared with the other voiced atoms, and the swap gain is discounted by it in the features.
 *   3. For each string the shape does not use but that could be strummed open (open pitches below the lowest voiced note,
 *      capo-aware) an "extra" atom is added to the model; its gain and its energy in the residual spectrum are the evidence.
 *      Works through harmonics when a phone high-pass has killed the fundamental (the comb's h2..h6 carry the evidence).
 *   4. Per-string features -> two tiny logistic models (wrong-note, extra), fitted by packages/bench on corpus training
 *      seeds. Output: a score in [0,1] per string and the suspect list.
 *   5. moved(): the same swap question two and three semitones away (Cadd9 against C), with its own logistic models: one for notes up to
 *      the chord's top one, one for notes above it.
 *
 * Allocation: everything here runs once per checkpoint of a strum that is about to be accepted (never per audio frame);
 * atoms are cached per (window length, tuning step, pitch).
 */
import { noteAtom, DEFAULT_SALIENCE, type SalienceParams } from './salience.js';
import { STANDARD_TUNING, type ChordTarget } from './voicings.js';

export type SuspectKind = 'wrong-note' | 'extra' | 'missing';
export interface SuspectString {
  /** 0 = low E ... 5 = high E when the target knows its shape (ChordTarget.strings), else -1. */
  string: number;
  /** The pitch the target expects on this string (for 'extra': the open pitch of the string that should be silent). */
  midi: number;
  kind: SuspectKind;
  /** 'wrong-note' only: the pitch one to three semitones away that fits the spectrum better than `midi`. A caller can tell a note still ringing from the previous chord from a real wrong fret. On an 'extra': the string was measured fretted at this note, not ringing open. */
  altMidi?: number;
  /** P(this string is wrong) from the fitted per-string model, 0..1. */
  confidence: number;
}

export const STRING_FEATURE_NAMES = ['bias', 'own', 'swap', 'swapLoss', 'nbr', 'nbrRel', 'uniq', 'ownRel', 'tuneAbs', 'ownU', 'nbrU', 'fracU', 'gainU', 'nU', 'dU', 'low', 'mid', 'dUlow', 'dUmid', 'fracLow', 'fracNU', 'noU', 'gainLow', 'swapLow', 'pitch'] as const;
export const EXTRA_FEATURE_NAMES = ['bias', 'gain', 'amp', 'gainU', 'ampU', 'residU', 'nU', 'wU', 'low', 'tuneAbs'] as const;

export interface StringModel { wrong: number[]; extra: number[]; /** moved(); a model without it never flags a moved note. */ moved?: number[]; /** moved() for a note above the chord's top one; without it those notes are not tried. */ movedUp?: number[] }

export interface StringScore {
  string: number; midi: number;
  /** P(wrong note on this string) */ wrong: number;
  /** side the better-fitting alternative lies on: +1 = p+1, -1 = p-1, 0 none */ side: number;
  f: number[];
}
export interface ExtraScore { string: number; midi: number; extra: number; f: number[] }
export interface StringAnalysis {
  tuningCents: number;
  strings: StringScore[];
  extras: ExtraScore[];
  /** max over wrong-note scores and extra scores */
  score: number;
  suspects: SuspectString[];
}

/** How far moved() looks for a string's real note, semitones. One semitone is the swap test's job. */
const MOVED_STEPS = [-3, -2, 2, 3];
export interface MovedScore { string: number; midi: number; alt: number; /** P(the string holds `alt`, not `midi`), 0 without a fitted model. */ moved: number; f: number[] }

interface Atom { bins: Int32Array; vals: Float64Array; self: number; /** Overlap with other kept atoms (see overlap()); absent on one-off atoms. */ dots?: Map<Atom, number> }
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));
export const TUNE_GRID_CENTS = [-40, -30, -20, -10, 0, 10, 20, 30, 40];

/** Open-string MIDI of the strings below the target's lowest voiced note and (when known) their string index. */
export function extraCandidates(t: ChordTarget): Array<{ midi: number; string: number }> {
  const v = t.voicing;
  if (!v || !v.length) return [];
  const capo = t.capo ?? 0;
  const lo = Math.min(...v);
  const out: Array<{ midi: number; string: number }> = [];
  // without the shape's string map a string counts as silent only when its open pitch is 3+ semitones under the lowest voiced note
  STANDARD_TUNING.forEach((o, i) => { const m = o + capo; if (t.strings ? !t.strings.includes(i) && m < lo : m <= lo - 3) out.push({ midi: m, string: i }); });
  return out;
}

export class StringVeto {
  readonly fs: number;
  readonly params: SalienceParams;
  private readonly kLo: number;
  private readonly kHi: number;
  private readonly atoms = new Map<number, Atom>();
  private noise: Atom[] | null = null;
  private noiseNb = -1;
  models: StringModel;

  constructor(fs: number, models: StringModel, params: Partial<SalienceParams> = {}) {
    this.fs = fs;
    this.params = { ...DEFAULT_SALIENCE, ...params };
    const n = this.params.nfft;
    this.kLo = Math.max(1, Math.floor((this.params.bandLoHz * n) / fs));
    this.kHi = Math.min(n / 2 - 1, Math.ceil((this.params.bandHiHz * n) / fs));
    this.models = models;
  }

  private atom(L: number, ti: number, midi: number): Atom {
    const key = (L * 16 + ti) * 128 + midi;
    let a = this.atoms.get(key);
    if (!a) {
      const f0 = 440 * Math.pow(2, (TUNE_GRID_CENTS[ti]! / 1200) + (midi - 69) / 12);
      const r = noteAtom(this.params, this.fs, L, this.kLo, this.kHi, f0);
      let s = 0;
      for (let j = 0; j < r.vals.length; j++) s += r.vals[j]! * r.vals[j]!;
      a = { bins: r.bins, vals: r.vals, self: s, dots: new Map() };
      this.atoms.set(key, a);
    }
    return a;
  }

  private noiseAtoms(nb: number): Atom[] {
    if (this.noise && this.noiseNb === nb) return this.noise;
    const bins = Int32Array.from({ length: nb }, (_, k) => k);
    const flat = new Float64Array(nb).fill(0.5), tilt = new Float64Array(nb);
    const binHz = this.fs / this.params.nfft;
    for (let k = 0; k < nb; k++) tilt[k] = 0.5 * Math.min(1, 400 / ((k + this.kLo) * binHz));
    const mk = (v: Float64Array): Atom => { let s = 0; for (let i = 0; i < nb; i++) s += v[i]! * v[i]!; return { bins, vals: v, self: s, dots: new Map() }; };
    this.noise = [mk(flat), mk(tilt)]; this.noiseNb = nb;
    return this.noise;
  }

  // ---- tiny NNLS on a set of atoms (cached per call in scratch arrays)
  private static dot(a: Atom, b: Atom): number {
    let i = 0, j = 0, s = 0;
    const ab = a.bins, bb = b.bins;
    while (i < ab.length && j < bb.length) {
      const x = ab[i]!, y = bb[j]!;
      if (x === y) { s += a.vals[i]! * b.vals[j]!; i++; j++; } else if (x < y) i++; else j++;
    }
    return s;
  }

  /** dot() remembered between atoms that are themselves kept: the fits below pair the same few dozen again and again. */
  private static overlap(a: Atom, b: Atom): number {
    if (!a.dots || !b.dots) return StringVeto.dot(a, b);
    let s = a.dots.get(b);
    if (s === undefined) { s = StringVeto.dot(a, b); a.dots.set(b, s); }
    return s;
  }

  /** Fit amplitudes; returns residual energy (|b|^2 - 2 x.c + x'Gx) and fills x. */
  private fit(set: Atom[], spec: Float32Array, bb: number, x: Float64Array): number {
    const n = set.length;
    const c = new Float64Array(n), G = new Float64Array(n * n);
    let cmax = 0;
    for (let a = 0; a < n; a++) {
      let s = 0;
      const A = set[a]!;
      for (let j = 0; j < A.bins.length; j++) s += A.vals[j]! * spec[A.bins[j]!]!;
      c[a] = s;
      if (a < n - 2 && s > cmax) cmax = s; // last two are the noise atoms
    }
    for (let a = 0; a < n; a++) { G[a * n + a] = set[a]!.self + 1e-9; for (let b = a + 1; b < n; b++) { const g = StringVeto.overlap(set[a]!, set[b]!); G[a * n + b] = g; G[b * n + a] = g; } }
    const lam = this.params.lambda * cmax;
    x.fill(0, 0, n);
    for (let sweep = 0; sweep < 80; sweep++) {
      let mx = 0;
      for (let a = 0; a < n; a++) {
        let gx = 0;
        for (let j = 0; j < n; j++) gx += G[a * n + j]! * x[j]!;
        const pen = a < n - 2 ? lam : 0;
        const nx = Math.max(0, x[a]! + (c[a]! - pen - gx) / G[a * n + a]!);
        const st = Math.abs(nx - x[a]!);
        if (st > mx) mx = st;
        x[a] = nx;
      }
      if (mx < 1e-5) break;
    }
    let xc = 0, xgx = 0;
    for (let a = 0; a < n; a++) { xc += x[a]! * c[a]!; let gx = 0; for (let j = 0; j < n; j++) gx += G[a * n + j]! * x[j]!; xgx += x[a]! * gx; }
    return Math.max(0, bb - 2 * xc + xgx);
  }

  /** Atom of note `midi` restricted to partials that no voiced partial in `others` (Hz list) lies within a lobe width of. */
  private uniqueAtom(winLen: number, cents: number, midi: number, others: number[]): { atom: Atom; n: number } {
    const sep = (1.6 * this.fs) / winLen;
    let n = 0;
    const keep = (_h: number, f: number): boolean => {
      for (let i = 0; i < others.length; i++) if (Math.abs(others[i]! - f) <= sep + 0.004 * f) return false;
      n++;
      return true;
    };
    const r = noteAtom(this.params, this.fs, winLen, this.kLo, this.kHi, 440 * Math.pow(2, (midi - 69) / 12 + cents / 1200), keep);
    let s = 0;
    for (let j = 0; j < r.vals.length; j++) s += r.vals[j]! * r.vals[j]!;
    return { atom: { bins: r.bins, vals: r.vals, self: s }, n };
  }

  private lastTuning: { spec: Float32Array; winLen: number; target: ChordTarget; ti: number } | null = null;
  /** The tuning step that leaves the target's own notes the least residual. moved() asks right after analyze() on the same window, so the last answer is kept. */
  private tuning(spec: Float32Array, winLen: number, target: ChordTarget, pitches: number[], nz: Atom[], bb: number): number {
    const l = this.lastTuning;
    if (l && l.spec === spec && l.winLen === winLen && l.target === target) return l.ti;
    const x = new Float64Array(pitches.length + 2);
    let ti = 4, best = Infinity;
    for (let i = 0; i < TUNE_GRID_CENTS.length; i++) {
      const r = this.fit([...pitches.map((m) => this.atom(winLen, i, m)), ...nz], spec, bb, x);
      if (r < best - 1e-12) { best = r; ti = i; }
    }
    this.lastTuning = { spec, winLen, target, ti };
    return ti;
  }

  /**
   * Analyse one strum window against a voiced target. `spec`/`winLen` are StrumEvidence.spec / .specL.
   * Returns null when the target has no voicing or the window carries no energy.
   */
  analyze(spec: Float32Array, winLen: number, target: ChordTarget): StringAnalysis | null {
    const voicing = target.voicing;
    if (!voicing || !voicing.length || spec.length === 0) return null;
    const pitches = [...new Set(voicing)].sort((a, b) => a - b);
    const strIdx = (m: number): number => { const k = voicing.indexOf(m); return target.strings && k >= 0 ? target.strings[k] ?? -1 : -1; };
    let bb = 0;
    for (let k = 0; k < spec.length; k++) bb += spec[k]! * spec[k]!;
    if (bb <= 0) return null;
    const nz = this.noiseAtoms(spec.length);
    const x = new Float64Array(pitches.length + 16);
    // 1. global tuning offset
    const ti = this.tuning(spec, winLen, target, pitches, nz, bb);
    const at = (m: number): Atom => this.atom(winLen, ti, m);
    const base = pitches.map(at);
    const R0 = this.fit([...base, ...nz], spec, bb, x);
    const amp0 = Array.from(x.subarray(0, pitches.length));
    const sorted = amp0.slice().sort((a, b) => b - a);
    const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)));
    const ref = Math.max(top.reduce((a, b) => a + b, 0) / top.length, 1e-9);
    // fitted model spectrum (for the residual-energy feature of extras)
    const model = new Float64Array(spec.length);
    for (let a = 0; a < base.length; a++) { const A = base[a]!; for (let j = 0; j < A.bins.length; j++) model[A.bins[j]!]! += amp0[a]! * A.vals[j]!; }
    const tuneAbs = Math.abs(TUNE_GRID_CENTS[ti]!) / 40;
    const strings: StringScore[] = [], extras: ExtraScore[] = [];
    const set = new Set(pitches);
    const M = this.models;
    for (let k = 0; k < pitches.length; k++) {
      const p = pitches[k]!;
      const rest = base.filter((_, i) => i !== k);
      const Rdrop = this.fit([...rest, ...nz], spec, bb, x);
      let bestGain = -1, side = 0, swapLoss = 0, nbrAmp = 0, uniq = 1;
      for (const sd of [-1, 1]) {
        const q = p + sd;
        if (set.has(q)) continue;
        const aq = at(q);
        const Rswap = this.fit([...rest, aq, ...nz], spec, bb, x);
        const gain = (R0 - Rswap) / bb;
        // joint model: own and neighbour together -> neighbour amplitude relative to the reference string
        this.fit([...base, aq, ...nz], spec, bb, x);
        const an = x[base.length]! / ref;
        // uniqueness: share of the neighbour comb NOT already carried by the other voiced strings (harmonic overlap bookkeeping)
        let shared = 0;
        for (const o of rest) shared = Math.max(shared, StringVeto.overlap(aq, o) / Math.sqrt(aq.self * o.self + 1e-12));
        if (gain > bestGain) { bestGain = gain; side = sd; swapLoss = (Rdrop - Rswap) / bb; nbrAmp = an; uniq = 1 - shared; }
      }
      if (side === 0) bestGain = 0;
      const own = (Rdrop - R0) / bb;
      const ownAmp = amp0[k]! / ref;
      // unique-partial hypotheses: own note vs the better neighbour, each through the partials the other voiced strings do not carry
      let ownU = 0, nbrU = 0, gainU = 0, nU = 0;
      if (side !== 0) {
        const cts = TUNE_GRID_CENTS[ti]!;
        const oth: number[] = [];
        for (const o of pitches) if (o !== p) for (let h = 1; h <= this.params.partials; h++) oth.push(440 * Math.pow(2, (o - 69) / 12 + cts / 1200) * h);
        const uo = this.uniqueAtom(winLen, cts, p, oth), un = this.uniqueAtom(winLen, cts, p + side, oth);
        nU = Math.min(uo.n, un.n);
        if (uo.atom.bins.length && un.atom.bins.length) {
          const R1 = this.fit([...rest, uo.atom, un.atom, ...nz], spec, bb, x);
          ownU = x[rest.length]! / ref; nbrU = x[rest.length + 1]! / ref;
          const R2 = this.fit([...rest, uo.atom, ...nz], spec, bb, x);
          gainU = (R2 - R1) / bb;
        }
      }
      const fracU = nbrU / (ownU + nbrU + 0.05), dU = nbrU - ownU, nU8 = nU / 8;
      const low = p < 52 ? 1 : 0, mid = p >= 52 && p < 60 ? 1 : 0;
      const f = [1, own, bestGain, swapLoss, nbrAmp, nbrAmp / (ownAmp + 0.2), uniq, ownAmp, tuneAbs, ownU, nbrU, fracU, gainU, nU8, dU,
        low, mid, dU * low, dU * mid, fracU * low, nU8 > 0.2 ? fracU : 0, nU8 < 0.05 ? 1 : 0, gainU * low, swapLoss * low, (p - 60) / 12];
      const z = dotp(M.wrong, f);
      strings.push({ string: strIdx(p), midi: p, wrong: sigmoid(z), side, f });
    }
    // partials of the voiced strings (Hz), for the overlap bookkeeping of the extras
    const cents = TUNE_GRID_CENTS[ti]!;
    const voicedPartials: number[] = [];
    for (const p of pitches) for (let h = 1; h <= this.params.partials; h++) voicedPartials.push(440 * Math.pow(2, (p - 69) / 12 + cents / 1200) * h);
    const sep = (1.6 * this.fs) / winLen;
    for (const e of extraCandidates(target)) {
      if (set.has(e.midi)) continue;
      const ae = at(e.midi);
      const Rx = this.fit([...base, ae, ...nz], spec, bb, x);
      const amp = x[base.length]! / ref;
      const gain = (R0 - Rx) / bb;
      // the same string through its UNIQUE partials only (those not within a lobe width of any voiced string's partial)
      const f0 = 440 * Math.pow(2, (e.midi - 69) / 12 + cents / 1200);
      let nU = 0, wU = 0, wAll = 0;
      const keep = (h: number, f: number): boolean => {
        const w = h === 1 ? this.params.beta : Math.pow(h, -this.params.alpha);
        wAll += w;
        for (let i = 0; i < voicedPartials.length; i++) if (Math.abs(voicedPartials[i]! - f) <= sep + 0.004 * f) return false;
        nU++; wU += w;
        return true;
      };
      const au0 = noteAtom(this.params, this.fs, winLen, this.kLo, this.kHi, f0, keep);
      let ampU = 0, gainU = 0, residU = 0;
      if (au0.bins.length) {
        let s = 0;
        for (let j = 0; j < au0.vals.length; j++) s += au0.vals[j]! * au0.vals[j]!;
        const au: Atom = { bins: au0.bins, vals: au0.vals, self: s };
        const Ru = this.fit([...base, au, ...nz], spec, bb, x);
        ampU = x[base.length]! / ref; gainU = (R0 - Ru) / bb;
        let res = 0, tot = 0;
        for (let j = 0; j < au.bins.length; j++) { const bi = au.bins[j]!; res += Math.max(0, spec[bi]! - model[bi]!) * au.vals[j]!; tot += spec[bi]! * au.vals[j]!; }
        residU = tot > 0 ? res / tot : 0;
      }
      const f = [1, gain, amp, gainU, ampU, residU, nU / 8, wAll > 0 ? wU / wAll : 0, e.midi < 45 ? 1 : 0, tuneAbs];
      extras.push({ string: e.string, midi: e.midi, extra: sigmoid(dotp(M.extra, f)), f });
    }
    const suspects: SuspectString[] = [];
    let score = 0;
    for (const s of strings) { score = Math.max(score, s.wrong); suspects.push({ string: s.string, midi: s.midi, kind: 'wrong-note', ...(s.side !== 0 ? { altMidi: s.midi + s.side } : {}), confidence: s.wrong }); }
    for (const e of extras) { score = Math.max(score, e.extra); suspects.push({ string: e.string, midi: e.midi, kind: 'extra', confidence: e.extra }); }
    suspects.sort((a, b) => b.confidence - a.confidence);
    return { tuningCents: TUNE_GRID_CENTS[ti]!, strings, extras, score, suspects };
  }
  /**
   * A string holding a note two or three semitones from the one asked for (C with the B string on D is Cadd9, Am with the G string open is Am7).
   * The swap test in analyze() only looks one fret either way. Notes of the chord itself are not tried: those are doublings, not another chord.
   * Returns one entry per string and foreign note, with the features the moved-note model reads.
   */
  moved(spec: Float32Array, winLen: number, target: ChordTarget): MovedScore[] {
    const voicing = target.voicing;
    if (!voicing || !voicing.length || spec.length === 0) return [];
    const pitches = [...new Set(voicing)].sort((a, b) => a - b);
    let bb = 0;
    for (let k = 0; k < spec.length; k++) bb += spec[k]! * spec[k]!;
    if (bb <= 0) return [];
    const nz = this.noiseAtoms(spec.length), x = new Float64Array(pitches.length + 4);
    const ti = this.tuning(spec, winLen, target, pitches, nz, bb);
    const base = pitches.map((m) => this.atom(winLen, ti, m));
    const R0 = this.fit([...base, ...nz], spec, bb, x);
    const amp0 = Array.from(x.subarray(0, pitches.length)), top = amp0.slice().sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(amp0.length / 2)));
    const ref = Math.max(top.reduce((a, b) => a + b, 0) / top.length, 1e-9);
    const cents = TUNE_GRID_CENTS[ti]!, out: MovedScore[] = [], highest = pitches[pitches.length - 1]!;
    pitches.forEach((p, k) => {
      const rest = base.filter((_, i) => i !== k), others = pitches.filter((_, i) => i !== k);
      const partials: number[] = [];
      for (const o of others) for (let h = 1; h <= this.params.partials; h++) partials.push(440 * Math.pow(2, (o - 69) / 12 + cents / 1200) * h);
      const up = this.uniqueAtom(winLen, cents, p, partials);
      for (const d of MOVED_STEPS) {
        const q = p + d;
        // Above the chord's top note the strings' own overtones read as a higher note on clean strums, so those notes have their own model.
        const w = q > highest ? this.models.movedUp : this.models.moved;
        if ((q > highest && !w) || target.pcs.includes(((q % 12) + 12) % 12)) continue;
        const aq = this.atom(winLen, ti, q);
        const Rswap = this.fit([...rest, aq, ...nz], spec, bb, x);
        const Radd = this.fit([...base, aq, ...nz], spec, bb, x);
        const own = x[k]! / ref, amp = x[base.length]! / ref;
        const uq = this.uniqueAtom(winLen, cents, q, partials);
        let ampU = 0, ownU = 0;
        if (uq.atom.bins.length) {
          this.fit([...rest, up.atom, uq.atom, ...nz], spec, bb, x);
          ownU = x[rest.length]! / ref; ampU = x[rest.length + 1]! / ref;
        }
        const f = [1, 10 * Math.min((R0 - Rswap) / bb, 0.1), 10 * Math.min((R0 - Radd) / bb, 0.1), Math.min(amp, 2), Math.min(own, 2), amp / (amp + own + 0.05), Math.min(ampU, 2), Math.min(ownU, 2), ampU / (ampU + ownU + 0.05), Math.min(uq.n, up.n) / 8, Math.abs(cents) / 40, (p - 60) / 12];
        out.push({ string: target.strings?.[voicing.indexOf(p)] ?? -1, midi: p, alt: q, moved: w ? sigmoid(dotp(w, f)) : 0, f });
      }
    });
    return out;
  }
}

function dotp(w: number[], f: number[]): number { let s = 0; for (let i = 0; i < f.length; i++) s += (w[i] ?? 0) * f[i]!; return s; }
