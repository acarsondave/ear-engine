/** Strum detection + evidence extraction (samples -> StrumEvidence). Split from verify.ts so the bench can fingerprint evidence-producing code. See verify.ts for the pipeline overview. */
import { FFT } from '../pitch/fft.js';
import { DfChroma } from './chroma.js';
import { LowCut } from './low-cut.js';
import { LevelRise, MID_HZ } from './rise.js';
import { NoteSalience, SAL_NOTES, type SalienceParams } from './salience.js';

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
  /** Compressed magnitude spectrum the NNLS fit used and its window length in samples (input of the string-level veto, strings.ts). Absent on `weak` evidence. */
  spec?: Float32Array;
  specL?: number;
  /** Daily Fret-style 12-bin chroma of the same window (see chroma.ts). */
  chroma: Float64Array;
  /** Instrument tuning offset (cents from A=440) the NNLS fit settled on. Absent on `weak` evidence. */
  tuneCents?: number;
  /** The analysed window itself (decimated audio at `fs`), so a judge can measure a pitch more finely (verify.ts third tie-break). Absent on `weak` evidence. */
  seg?: Float32Array;
  /** As much audio again, ending just before the strike: what was already ringing. Absent on `sustain` evidence, when the window is too short to judge, and too soon after the start. */
  before?: Float32Array;
  /** Sample rate of `seg` and `before` (the listener's internal rate). */
  fs?: number;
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
  /** On `sustain` evidence: the first look after a detected strike, taken on time, so it usually holds only that strum's own ring. */
  afterStrike?: boolean;
  /** How far the level jumped at the strike (loudest just after over loudest just before): near 1 for a swell in a ringing chord. Absent on `sustain` evidence and with nothing before the strike. */
  rise?: number;
  /** The same from 250 Hz up only, where a strum jumps and a thump on the guitar's body hardly does. After dead silence it can be absent when `rise` is not. */
  midRise?: number;
}

export interface StrumListenerOptions {
  sampleRate: number;
  salience?: Partial<SalienceParams>;
  /** Checkpoints after the strum onset, seconds, rising. Default [0.12, 0.19, 0.28]. A list that ends sooner leaves more strums 'unclear'. */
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
  /** Where the cut of drowning lows starts, dB: `lowCutDb` of an earlier listener on the same microphone. 0 to 24, default 0, and it follows the playing from there. */
  lowCutDb?: number;
}

export const DEFAULT_LISTENER = {
  checkpoints: [0.12, 0.19, 0.28], skipSec: 0.012, minWindowSec: 0.07, fluxK: 2.0, fluxFloor: 0.5, onsetShiftSec: 0.02, refractorySec: 0.15, minRise: 1, minSnrDb: 0, sustainSec: 0.5, activeRatio: 3, lowCutDb: 0,
};

const ODF_FRAME = 512, ODF_HOP = 128, ODF_GAMMA = 30;
/**
 * The strike test compares compressed levels, so on a quiet mic every strum looks small. When the loudest frame lately (it halves in `HALVES_SEC`) is
 * under `QUIET`, levels are lifted to it, `MOST_LIFT` times (20 dB) at most: a silent room's hiss must stay small. Normal playing is nearly always over it.
 */
const QUIET = 0.1, MOST_LIFT = 10, HALVES_SEC = 4;
/** Frames in the running median behind the onset threshold (~1 s), and the first frame the detector will call an onset. */
const ODF_MEDIAN = 86, ODF_FIRST = 8;
const ODF_KEEP = 512, ODF_MASK = ODF_KEEP - 1; // frames of ODF history kept (~5.9 s at hop 128 / 11 kHz)

function median(v: number[]): number {
  const s = v.slice().sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0;
}

/** How long after it is due the first look at a strum's ring still counts as that strum's own. */
const SUSTAIN_LATE_SEC = 0.03;

interface PendingStrum { onsetIdx: number; done: number; cut?: number; sustain?: boolean; afterStrike?: boolean }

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
  private readonly lowCut: LowCut;
  private readonly rise: LevelRise;
  private readonly midRise: LevelRise;
  private readonly opts: Required<Omit<StrumListenerOptions, 'salience' | 'sampleRate'>>;
  private readonly fft = new FFT(ODF_FRAME);
  private readonly re = new Float64Array(ODF_FRAME);
  private readonly im = new Float64Array(ODF_FRAME);
  private readonly win = new Float64Array(ODF_FRAME);
  private readonly kLo: number;
  private readonly kHi: number;
  /** Levels of the last frame's bins, before compression. */
  private prevMag: Float64Array;
  private loudest = 0;
  // Onset-detection function history: ring buffers (absolute frame index i lives at i & ODF_MASK), so a listener that
  // runs for hours holds a fixed ~4 KB instead of growing ~94 entries per second. Lookback needed: the 86-frame median
  // and the attack walk-back, both far inside ODF_KEEP frames.
  private readonly odfBuf = new Float64Array(ODF_KEEP);
  private readonly odfStartBuf = new Float64Array(ODF_KEEP);
  private odfCount = 0; // frames pushed so far
  private nextFrameAt = ODF_FRAME;
  private lastOnsetIdx = -1e9;
  private lastTrigIdx = 0;
  private lastStrikeIdx = -1;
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
    this.lowCut = new LowCut(this.fsInt, this.opts.lowCutDb);
    this.rise = new LevelRise(o.sampleRate);
    this.midRise = new LevelRise(o.sampleRate, MID_HZ);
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
  /** How far the lows are turned down now, dB. It takes seconds of playing to learn: hand it to the next listener on the same microphone. */
  get lowCutDb(): number { return this.lowCut.db; }
  /**
   * The onset detector on the newest frame: its spectral flux and the threshold a strike there must beat (fluxFloor + fluxK x the
   * median flux of the ~1 s before). For diagnostics traces, where a missed strum shows as flux under its threshold. Worked out on
   * read, so the audio path pays nothing; the rise and refractory gates are not included.
   */
  get onsetStrength(): { flux: number; threshold: number } { return this.onsetAt(this.odfCount - 1); }
  private onsetTaken = 0;
  /**
   * The strongest onset frame (flux over its threshold) since the last call, or flux 0 when no frame has finished since. A block can
   * span several frames, and onsetStrength, read once per block, misses a peak between two reads. Skips the start-up
   * frames the detector never calls an onset, and frames whose median window has left the buffer (seconds without a call).
   */
  takeOnsetPeak(): { flux: number; threshold: number } {
    let best = { flux: 0, threshold: this.opts.fluxFloor };
    for (let t = Math.max(this.onsetTaken, this.odfCount - ODF_KEEP + ODF_MEDIAN, ODF_FIRST); t < this.odfCount; t++) {
      const o = this.onsetAt(t);
      if (o.flux > 0 && (best.flux === 0 || o.flux * best.threshold > best.flux * o.threshold)) best = o;
    }
    this.onsetTaken = this.odfCount;
    return best;
  }
  private onsetAt(t: number): { flux: number; threshold: number } {
    const win: number[] = [];
    for (let i = Math.max(0, t - ODF_MEDIAN); i < t; i++) win.push(this.odfBuf[i & ODF_MASK]!);
    return { flux: t < 0 ? 0 : this.odfBuf[t & ODF_MASK]!, threshold: this.opts.fluxFloor + this.opts.fluxK * median(win) };
  }
  private readonly at = (i: number): number => this.ring[i & this.ringMask]!;

  push(x: ArrayLike<number>): StrumEvidence[] {
    const out: StrumEvidence[] = [];
    const taps = this.fir.length;
    for (let i = 0; i < x.length; i++) {
      const v = Number.isFinite(x[i]!) ? x[i]! : 0; // a NaN would stay in the running levels for good
      this.firBuf[this.firPos] = v;
      this.rise.sample(v);
      this.midRise.sample(v);
      this.firPos = (this.firPos + 1) % taps;
      if (++this.phase === this.factor) {
        this.phase = 0;
        let s = 0;
        for (let k = 0; k < taps; k++) s += this.fir[k]! * this.firBuf[(this.firPos + k) % taps]!;
        this.ring[this.n & this.ringMask] = this.lowCut.sample(s);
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
    let flux = 0, sum = 0;
    const mag = this.prevMag.slice();
    for (let k = this.kLo; k <= this.kHi; k++) { mag[k] = Math.hypot(this.re[k]!, this.im[k]!); sum += mag[k]! * mag[k]!; }
    this.loudest = Math.max((Math.sqrt(sum) / ODF_FRAME) * 8, this.loudest * 0.5 ** (ODF_HOP / this.fsInt / HALVES_SEC));
    const gamma = ODF_GAMMA * Math.min(MOST_LIFT, Math.max(1, QUIET / this.loudest));
    const loud = (level: number): number => Math.log(1 + gamma * level / ODF_FRAME * 8);
    for (let k = this.kLo; k <= this.kHi; k++) {
      const m = loud(mag[k]!), ref = loud(Math.max(this.prevMag[k - 1]!, this.prevMag[k]!, this.prevMag[k + 1]!));
      if (m > ref) flux += m - ref;
    }
    this.prevMag = mag;
    if (rms > 3 * this.noise && rms > 5e-4) this.lowCut.follow(mag, this.kLo, this.fsInt / ODF_FRAME, ODF_HOP / this.fsInt);
    this.maybeSustain(out);
    this.odfBuf[this.odfCount & ODF_MASK] = flux;
    this.odfStartBuf[this.odfCount & ODF_MASK] = start;
    this.odfCount++;
    const odf = (i: number): number => this.odfBuf[i & ODF_MASK]!;
    const oldest = Math.max(0, this.odfCount - ODF_KEEP); // first absolute index still held
    const t = this.odfCount - 2; // candidate frame; needs one future frame
    if (t >= ODF_FIRST) {
      const v = odf(t);
      if (v >= odf(t - 1) && v > odf(t + 1)) {
        const lo = Math.max(0, t - ODF_MEDIAN);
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
          this.lastTrigIdx = this.lastStrikeIdx = onsetIdx;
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
    // A late check was held back by quiet, and the attack of a strum not yet detected may be what woke it.
    const onTime = this.n - this.lastStrikeIdx < (o.sustainSec + SUSTAIN_LATE_SEC) * this.fsInt;
    const afterStrike = onTime && this.lastTrigIdx === this.lastStrikeIdx && onsetIdx >= this.lastStrikeIdx;
    this.lastTrigIdx = this.n;
    this.pending.push({ onsetIdx, done: o.checkpoints.length - 1, sustain: true, afterStrike });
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
    const onsetTime = p.onsetIdx / this.fsInt, rise = p.sustain ? undefined : this.rise.at(onsetTime), midRise = p.sustain ? undefined : this.midRise.at(onsetTime);
    const base = { onsetTime, time: end / this.fsInt, checkpoint: cp, cut, ...(p.sustain ? { sustain: true, ...(p.afterStrike ? { afterStrike: true } : {}) } : {}), ...(rise !== undefined ? { rise } : {}), ...(midRise !== undefined ? { midRise } : {}) };
    if (L < Math.round(o.minWindowSec * this.fsInt) || L < 512) {
      return { ...base, windowSec: Math.max(0, L) / this.fsInt, act: new Float64Array(SAL_NOTES), chroma: new Float64Array(12), residual: 1, noiseShare: 1, snrDb: -99, weak: true };
    }
    const seg = new Float32Array(L);
    let e = 0;
    for (let i = 0; i < L; i++) { const v = this.at(start + i); seg[i] = v; e += v * v; }
    const rms = Math.sqrt(e / L);
    const snrDb = 20 * Math.log10(Math.max(rms, 1e-9) / (p.sustain ? this.floorSlow : this.noise));
    let before: Float32Array | null = null;
    const p0 = p.onsetIdx - Math.round(0.02 * this.fsInt) - L;
    if (p0 >= 0 && this.n - p0 < this.ring.length && !p.sustain) { before = new Float32Array(L); for (let i = 0; i < L; i++) before[i] = this.at(p0 + i); }
    const r = this.sal.analyze(seg, this.sal.params.ringGamma > 0 ? before : null);
    return { ...base, windowSec: L / this.fsInt, act: r.act, spec: r.spec, specL: r.winLen, chroma: this.dfc.analyze(seg, r.tuneCents), tuneCents: r.tuneCents, seg, ...(before ? { before } : {}), fs: this.fsInt, residual: r.residual, noiseShare: r.noiseShare, snrDb, weak: snrDb < o.minSnrDb };
  }
}

