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
import { FFT } from '../pitch/fft.js';
import { DfChroma, cosineVsVocab } from './chroma.js';
import { NoteSalience, SAL_MIDI_MIN, SAL_NOTES, type SalienceParams } from './salience.js';
import type { ChordTarget } from './voicings.js';
import { VERIFY_MODELS, type VerifyModels } from './verify-model.js';

// ---------------------------------------------------------------- evidence

export interface StrumEvidence {
  /** Strum onset, seconds from the first sample pushed. */
  onsetTime: number;
  /** When this evidence became available (end of the analysed window, or the next strum's onset). */
  time: number;
  /** Seconds of post-strum audio analysed. */
  windowSec: number;
  /** 0-based checkpoint index (0 = earliest). */
  checkpoint: number;
  act: Float64Array;
  /** Daily Fret-style 12-bin chroma of the same window (see chroma.ts). */
  chroma: Float64Array;
  residual: number;
  noiseShare: number;
  /** Window RMS over the running noise floor, dB. */
  snrDb: number;
  /** Window was cut short by the next strum. */
  cut: boolean;
  /** Too short or too quiet to judge: judge() returns unclear. */
  weak: boolean;
  /** Not triggered by a detected strike: a chord is sounding but no onset was found (sustain fallback). `onsetTime` is then when the analysed window began. */
  sustain?: boolean;
}

export interface StrumListenerOptions {
  sampleRate: number;
  salience?: Partial<SalienceParams>;
  /** Checkpoints after the strum onset, seconds. Default [0.12, 0.19, 0.28]. */
  checkpoints?: number[];
  /** Seconds skipped after the onset (pick transient). Default 0.012. */
  skipSec?: number;
  /** Minimum analysable window, seconds. Default 0.07. */
  minWindowSec?: number;
  /** Flux peak threshold = floor + k * running mean. Defaults fitted by the bench. */
  fluxK?: number;
  fluxFloor?: number;
  /** Seconds subtracted from detected onsets (flux frame lag). */
  onsetShiftSec?: number;
  /** Refractory period between strums, seconds. */
  refractorySec?: number;
  /** A strike must raise frame RMS by this factor over ~80 ms earlier (default 1.0 = off). */
  minRise?: number;
  /** Minimum window RMS over noise floor (dB) to be judgeable. */
  minSnrDb?: number;
  /**
   * Sustain fallback: when a chord is sounding (frame RMS >= activeRatio x noise floor) and no strike has been detected
   * for this many seconds, analyse the last window anyway and emit evidence flagged `sustain`. 0 disables. Catches strikes the
   * flux detector missed (soft, or inside the refractory period) and a chord already ringing when listening starts.
   */
  sustainSec?: number;
  activeRatio?: number;
}

export const DEFAULT_LISTENER = {
  checkpoints: [0.12, 0.19, 0.28], skipSec: 0.012, minWindowSec: 0.07, fluxK: 2.0, fluxFloor: 0.5, onsetShiftSec: 0.02, refractorySec: 0.15, minRise: 1, minSnrDb: 0, sustainSec: 0.5, activeRatio: 3,
};

const ODF_FRAME = 512, ODF_HOP = 128, ODF_GAMMA = 30;
const ODF_KEEP = 512, ODF_MASK = ODF_KEEP - 1; // frames of ODF history kept (~5.9 s at hop 128 / 11 kHz)

function median(v: number[]): number {
  const s = v.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
}

interface PendingStrum { onsetIdx: number; done: number; cut?: number; sustain?: boolean }

export class StrumListener {
  readonly fsInt: number;
  private readonly factor: number;
  private readonly fir: Float64Array;
  private readonly firBuf: Float64Array;
  private firPos = 0;
  private phase = 0;
  private readonly ring: Float32Array;
  private readonly ringMask: number;
  private n = 0; // internal samples written
  private readonly sal: NoteSalience;
  private readonly dfc: DfChroma;
  private readonly opts: Required<Omit<StrumListenerOptions, 'salience' | 'sampleRate'>>;
  private readonly fft = new FFT(ODF_FRAME);
  private readonly re = new Float64Array(ODF_FRAME);
  private readonly im = new Float64Array(ODF_FRAME);
  private readonly win = new Float64Array(ODF_FRAME);
  private readonly kLo: number;
  private readonly kHi: number;
  private prevMag: Float64Array;
  // Onset-detection function history: ring buffers (absolute frame index i lives at i & ODF_MASK), so a listener that
  // runs for hours holds a fixed ~4 KB instead of growing ~94 entries per second. Lookback needed: the 86-frame median
  // and the attack walk-back, both far inside ODF_KEEP frames.
  private readonly odfBuf = new Float64Array(ODF_KEEP);
  private readonly odfStartBuf = new Float64Array(ODF_KEEP);
  private odfCount = 0; // frames pushed so far
  private nextFrameAt = ODF_FRAME;
  private lastOnsetIdx = -1e9;
  private lastTrigIdx = 0;
  private pending: PendingStrum[] = [];
  private noise = 1e-3;
  /** Slow noise floor for the sustain fallback: drops at once, rises over ~25 s, so a steadily ringing chord stays 'active'. */
  private floorSlow = 1e-3;
  private rmsHist: number[] = [];

  constructor(o: StrumListenerOptions) {
    this.opts = { ...DEFAULT_LISTENER, ...o } as Required<Omit<StrumListenerOptions, 'salience' | 'sampleRate'>>;
    this.factor = Math.max(1, Math.round(o.sampleRate / 11000));
    this.fsInt = o.sampleRate / this.factor;
    const taps = this.factor === 1 ? 1 : 8 * this.factor + 1;
    this.fir = new Float64Array(taps);
    if (this.factor === 1) this.fir[0] = 1;
    else {
      const fc = 0.45 / this.factor, mid = (taps - 1) / 2;
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const x = i - mid;
        const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
        this.fir[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
        sum += this.fir[i]!;
      }
      for (let i = 0; i < taps; i++) this.fir[i] = this.fir[i]! / sum;
    }
    this.firBuf = new Float64Array(taps);
    this.ring = new Float32Array(1 << 15);
    this.ringMask = this.ring.length - 1;
    this.sal = new NoteSalience(this.fsInt, o.salience);
    this.dfc = new DfChroma(this.fsInt);
    for (let i = 0; i < ODF_FRAME; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / ODF_FRAME);
    this.kLo = Math.max(1, Math.round((70 * ODF_FRAME) / this.fsInt));
    this.kHi = Math.min(ODF_FRAME / 2 - 1, Math.round((3500 * ODF_FRAME) / this.fsInt));
    this.prevMag = new Float64Array(ODF_FRAME / 2);
    // first sustain check ~0.3 s after start, so a chord already ringing is judged promptly
    this.lastTrigIdx = Math.round((0.3 - this.opts.sustainSec) * this.fsInt);
  }

  get checkpointCount(): number { return this.opts.checkpoints.length; }
  /** ODF frames currently retained (bounded) and frames seen in total. */
  get odfHistory(): { retained: number; seen: number } { return { retained: Math.min(this.odfCount, ODF_KEEP), seen: this.odfCount }; }
  /** Seconds of audio consumed so far. */
  get now(): number { return this.n / this.fsInt; }
  /** Running estimate of the noise floor RMS. */
  get noiseFloor(): number { return this.noise; }
  private readonly at = (i: number): number => this.ring[i & this.ringMask]!;

  push(x: ArrayLike<number>): StrumEvidence[] {
    const out: StrumEvidence[] = [];
    const taps = this.fir.length;
    for (let i = 0; i < x.length; i++) {
      this.firBuf[this.firPos] = x[i]!;
      this.firPos = (this.firPos + 1) % taps;
      if (++this.phase === this.factor) {
        this.phase = 0;
        let s = 0;
        for (let k = 0; k < taps; k++) s += this.fir[k]! * this.firBuf[(this.firPos + k) % taps]!;
        this.ring[this.n & this.ringMask] = s;
        this.n++;
        if (this.n >= this.nextFrameAt) { this.nextFrameAt += ODF_HOP; this.onFrame(out); }
        this.service(out, false);
      }
    }
    return out;
  }

  /** Emit evidence for strums whose windows are still open (end of input). */
  flush(): StrumEvidence[] {
    const out: StrumEvidence[] = [];
    this.service(out, true);
    return out;
  }

  private onFrame(out: StrumEvidence[]): void {
    const start = this.n - ODF_FRAME;
    let e = 0;
    for (let i = 0; i < ODF_FRAME; i++) { const v = this.at(start + i); this.re[i] = v * this.win[i]!; e += v * v; this.im[i] = 0; }
    this.fft.transform(this.re, this.im);
    const rms = Math.sqrt(e / ODF_FRAME);
    this.rmsHist.push(rms); if (this.rmsHist.length > 150) this.rmsHist.shift();
    // noise floor: low percentile of the last ~1.7 s of frame RMS
    this.floorSlow = rms < this.floorSlow ? Math.max(rms, 1e-5) : this.floorSlow + (rms - this.floorSlow) * 0.0004;
    if (this.rmsHist.length >= 8) { const s = this.rmsHist.slice().sort((a, b) => a - b); this.noise = Math.max(1e-5, s[Math.floor(s.length * 0.15)]!); }
    let flux = 0;
    const mag = this.prevMag.slice();
    for (let k = this.kLo; k <= this.kHi; k++) {
      const m = Math.log(1 + ODF_GAMMA * Math.hypot(this.re[k]!, this.im[k]!) / ODF_FRAME * 8);
      mag[k] = m;
      const ref = Math.max(this.prevMag[k - 1]!, this.prevMag[k]!, this.prevMag[k + 1]!);
      if (m > ref) flux += m - ref;
    }
    this.prevMag = mag;
    this.maybeSustain(out);
    this.odfBuf[this.odfCount & ODF_MASK] = flux;
    this.odfStartBuf[this.odfCount & ODF_MASK] = start;
    this.odfCount++;
    const odf = (i: number): number => this.odfBuf[i & ODF_MASK]!;
    const oldest = Math.max(0, this.odfCount - ODF_KEEP); // first absolute index still held
    const t = this.odfCount - 2; // candidate frame; needs one future frame
    if (t >= 8) {
      const v = odf(t);
      if (v >= odf(t - 1) && v > odf(t + 1)) {
        const lo = Math.max(0, t - 86);
        const win: number[] = [];
        for (let i = lo; i < t; i++) win.push(odf(i));
        const mean = median(win);
        const thr = this.opts.fluxFloor + this.opts.fluxK * mean;
        const loud = rms > 1e-4 && this.energyRise();
        // onset sample: start of the attack = the flux frame start (frame covers [start, start+512)); shift by lag
        const idx = this.odfStartBuf[t & ODF_MASK]! + Math.round(this.opts.onsetShiftSec * this.fsInt) - 0;
        if (v > thr && loud && idx - this.lastOnsetIdx > this.opts.refractorySec * this.fsInt) {
          // walk back to where the rise began (first frame in the burst above half the peak)
          let tb = t;
          while (tb > 1 && tb - 1 >= oldest && odf(tb - 1) > 0.4 * v && odf(tb - 1) <= odf(tb)) tb--;
          const onsetIdx = this.odfStartBuf[tb & ODF_MASK]! + Math.round(this.opts.onsetShiftSec * this.fsInt);
          this.lastOnsetIdx = idx;
          this.lastTrigIdx = onsetIdx;
          // the new strum cuts any open one
          for (const p of this.pending) if (p.cut === undefined) p.cut = onsetIdx;
          this.pending.push({ onsetIdx, done: 0 });
          this.service(out, false);
        }
      }
    }
  }

  /** Chord sounding with no strike detected for sustainSec: judge the most recent window. */
  private maybeSustain(out: StrumEvidence[]): void {
    const o = this.opts;
    if (o.sustainSec <= 0 || this.pending.length || this.n - this.lastTrigIdx < o.sustainSec * this.fsInt) return;
    const h = this.rmsHist, n = h.length;
    if (n < 4) return;
    const rms = Math.max(h[n - 1]!, h[n - 2]!, h[n - 3]!, h[n - 4]!);
    if (rms < o.activeRatio * this.floorSlow || rms < 5e-4) return;
    const span = Math.round(0.3 * this.fsInt);
    const onsetIdx = Math.max(0, this.n - span);
    this.lastTrigIdx = this.n;
    this.pending.push({ onsetIdx, done: o.checkpoints.length - 1, sustain: true });
    this.service(out, false);
  }

  /** A real strike adds energy; spectral churn inside a ringing chord does not. Compares this frame's RMS with the quietest of the frames just before it. */
  private energyRise(): boolean {
    const h = this.rmsHist, n = h.length;
    if (n < 8 || this.opts.minRise <= 1) return true;
    const cur = Math.max(h[n - 1]!, h[n - 2]!, h[n - 3]!);
    return cur >= this.opts.minRise * Math.min(h[n - 6]!, h[n - 7]!, h[n - 8]!);
  }

  private service(out: StrumEvidence[], flush: boolean): void {
    const o = this.opts;
    const keep: PendingStrum[] = [];
    for (const p of this.pending) {
      let alive = true;
      while (p.done < o.checkpoints.length) {
        const cpIdx = p.onsetIdx + Math.round(o.checkpoints[p.done]! * this.fsInt);
        const endAvail = p.cut !== undefined ? Math.min(cpIdx, p.cut - Math.round(0.004 * this.fsInt)) : cpIdx;
        const ready = this.n >= cpIdx || (p.cut !== undefined && this.n >= p.cut) || flush;
        if (!ready) break;
        const end = Math.min(endAvail, this.n);
        out.push(this.evidence(p, p.done, end, end < cpIdx));
        p.done++;
        if (end < cpIdx) { alive = false; break; } // cut or flushed: remaining checkpoints would be identical
      }
      if (alive && p.done < o.checkpoints.length) keep.push(p);
    }
    this.pending = keep;
  }

  private evidence(p: PendingStrum, cp: number, end: number, cut: boolean): StrumEvidence {
    const o = this.opts;
    const start = p.onsetIdx + Math.round(o.skipSec * this.fsInt);
    let L = Math.min(4096, end - start);
    L = Math.floor(L / 128) * 128;
    const base = { onsetTime: p.onsetIdx / this.fsInt, time: end / this.fsInt, checkpoint: cp, cut, ...(p.sustain ? { sustain: true } : {}) };
    if (L < Math.round(o.minWindowSec * this.fsInt) || L < 512) {
      return { ...base, windowSec: Math.max(0, L) / this.fsInt, act: new Float64Array(SAL_NOTES), chroma: new Float64Array(12), residual: 1, noiseShare: 1, snrDb: -99, weak: true };
    }
    const seg = new Float32Array(L);
    let e = 0;
    for (let i = 0; i < L; i++) { const v = this.at(start + i); seg[i] = v; e += v * v; }
    const rms = Math.sqrt(e / L);
    const snrDb = 20 * Math.log10(Math.max(rms, 1e-9) / (p.sustain ? this.floorSlow : this.noise));
    const r = this.sal.analyze(seg);
    return { ...base, windowSec: L / this.fsInt, act: r.act, chroma: this.dfc.analyze(seg), residual: r.residual, noiseShare: r.noiseShare, snrDb, weak: snrDb < o.minSnrDb };
  }
}

// ---------------------------------------------------------------- judging

export const FEATURE_NAMES = ['bias', 'cov', 'foreign', 'oct', 'min', 'mean', 'absent', 'bass', 'lowBelow', 'wrongThird', 'noise', 'res', 'root', 'third', 'fifth', 'seventh', 'foreignMax', 'foreign2', 'nTones', 'min2', 'cosAct', 'cosActMargin', 'cosDf', 'cosDfMargin'] as const;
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
  const f: FeatureVector = [1, cov / A, foreign / A, oct / A, f4, mean, absent, bass, lowBelow / A, wrongThird, noiseShare, residual, share(0), share(1), share(2), share(3), fm1, fm1 + fm2, target.pcs.length - 3, min2, ca.cos, ca.margin, cd.cos, cd.margin];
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
   * out-score every rival, so it can accept on weaker absolute evidence (a rival that fits better vetoes it).
   */
  pool?: ChordTarget[];
  /** With a pool: minimum pIdentity to accept at each checkpoint (default 0.3). */
  poolAcceptAt?: number[];
  /** With a pool: target pIdentity must be at least this multiple of the best rival's (default 2). */
  poolRatio?: number;
}
export const DEFAULT_VERIFY = { acceptAt: [0.9, 0.85, 0.8], rejectBelow: 0.15, partialAt: 0.7, poolAcceptAt: [0.5, 0.35, 0.25], poolRatio: 2 };

export function judge(ev: Pick<StrumEvidence, 'act' | 'residual' | 'noiseShare' | 'chroma'>, target: ChordTarget, models: VerifyModels = VERIFY_MODELS): Judgement {
  const { f, strings, mode } = featuresFor(ev.act, ev.residual, ev.noiseShare, target, ev.chroma);
  const m = models[mode];
  let za = 0, zi = 0;
  for (let i = 0; i < f.length; i++) { za += (m.accept[i] ?? 0) * f[i]!; zi += (m.identity[i] ?? 0) * f[i]!; }
  return { pAccept: sigmoid(za), pIdentity: sigmoid(zi), strings, features: f, mode };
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
  reason: 'ok' | 'wrong-chord' | 'strings-missing' | 'too-quiet' | 'too-short' | 'ambiguous';
  /** 'strike': a detected strum; 'sustain': a chord sounding with no detected strike (see StrumListenerOptions.sustainSec). */
  source: 'strike' | 'sustain';
  /** Stream time (s) at which the player changed to / struck this chord: the detected strike time. null for 'sustain' verdicts (no strike was seen). */
  changeAt: number | null;
}

/** Per-strum decision over successive checkpoints; stops at the first confident one. */
export class StrumDecider {
  private last: { ev: StrumEvidence; j: Judgement | null } | null = null;
  private result: StrumVerdict | null = null;
  readonly target: ChordTarget;
  private readonly o: VerifyOptions;
  constructor(target: ChordTarget, o: VerifyOptions = {}) { this.target = target; this.o = o; }

  get decided(): StrumVerdict | null { return this.result; }

  private mk(ev: StrumEvidence, j: Judgement | null, verdict: Verdict, confidence: number, reason: StrumVerdict['reason']): StrumVerdict {
    const strings = j?.strings ?? [];
    return { verdict, confidence, onsetTime: ev.onsetTime, time: ev.time, latencySec: ev.time - ev.onsetTime, strings, missing: strings.filter((s) => s.status === 'missing').map((s) => s.midi), checkpoint: ev.checkpoint, reason, source: ev.sustain ? 'sustain' : 'strike', changeAt: ev.sustain ? null : ev.onsetTime };
  }

  /** Feed the next evidence. Returns the verdict the first time one is reached. */
  add(ev: StrumEvidence): StrumVerdict | null {
    if (this.result) return null;
    const d = { ...DEFAULT_VERIFY, ...Object.fromEntries(Object.entries(this.o).filter(([, v]) => v !== undefined)) } as typeof DEFAULT_VERIFY;
    const j = ev.weak ? null : judge(ev, this.target, this.o.models);
    this.last = { ev, j };
    if (j) {
      const acc = d.acceptAt[Math.min(ev.checkpoint, d.acceptAt.length - 1)]!;
      if (j.pAccept >= acc) return (this.result = this.mk(ev, j, 'accept', j.pAccept, 'ok'));
      const rivals = (this.o.pool ?? []).filter((r) => r.name !== this.target.name);
      if (rivals.length) {
        let rival = 0;
        for (const r of rivals) rival = Math.max(rival, judge(ev, r, this.o.models).pIdentity);
        const pa = d.poolAcceptAt[Math.min(ev.checkpoint, d.poolAcceptAt.length - 1)]!;
        if (j.pIdentity >= pa && j.pIdentity >= d.poolRatio * rival) return (this.result = this.mk(ev, j, 'accept', j.pIdentity, 'ok'));
        if (ev.checkpoint >= 1 && rival > 0.5 && rival >= d.poolRatio * j.pIdentity) return (this.result = this.mk(ev, j, 'reject', rival, 'wrong-chord'));
      }
      if (ev.checkpoint >= 1 || ev.cut) {
        if (j.mode === 'voicing' && j.pIdentity >= d.partialAt && j.strings.some((s) => s.status === 'missing')) return (this.result = this.mk(ev, j, 'partial', j.pIdentity, 'strings-missing'));
        if (j.pIdentity <= d.rejectBelow) return (this.result = this.mk(ev, j, 'reject', 1 - j.pIdentity, 'wrong-chord'));
      }
    }
    return null;
  }

  /** No more evidence is coming for this strum: settle on "unclear". */
  finish(): StrumVerdict {
    if (this.result) return this.result;
    const l = this.last;
    if (!l) throw new Error('finish() before any evidence');
    const reason = l.j === null ? (l.ev.snrDb < DEFAULT_LISTENER.minSnrDb && l.ev.windowSec >= DEFAULT_LISTENER.minWindowSec ? 'too-quiet' : 'too-short') : 'ambiguous';
    return (this.result = this.mk(l.ev, l.j, 'unclear', 0, reason));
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
  private readonly sustainHoldSec: number;
  private pendingSustain: Extract<VerifyEvent, { type: 'verdict' }> | null = null;
  /** Evidence whose strike began before this stream time was aimed at an earlier target and is dropped. */
  private cancelBefore = -Infinity;
  constructor(o: ChordVerifierOptions) {
    this.sustainHoldSec = o.sustainHoldSec ?? 0.2;
    this.listener = new StrumListener(o);
    this.target = o.target ?? null;
    this.vo = { models: o.models, acceptAt: o.acceptAt, rejectBelow: o.rejectBelow, partialAt: o.partialAt, pool: o.pool, poolAcceptAt: o.poolAcceptAt, poolRatio: o.poolRatio };
  }
  /**
   * Aim at a different chord. Checks already in flight were started for the old target, so they are cancelled: a strike that
   * began more than `graceSec` before this call is never judged (a strike inside the grace is reported late and belongs to the
   * new target). Without this a verdict for the old target could still arrive under its name after the switch.
   * Setting the target already in force changes nothing.
   */
  setTarget(t: ChordTarget | null, graceSec = RETARGET_GRACE_SEC): void {
    if (t && this.target && t.name === this.target.name) return;
    if (!t && !this.target) return;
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
      if (!d) { d = new StrumDecider(this.target, this.vo); this.deciders.set(key, d); }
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
