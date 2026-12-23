import { finite } from '../audio/finite.js';
import { FFT, nextPow2 } from '../pitch/fft.js';

export interface StrumDetectorOptions {
  sampleRate: number;
  /**
   * The tones of a sound the app plays itself while it listens, such as its metronome's click, Hz. What such a sound spills into the
   * strings' range is left out. They must be 2.5 kHz or more, or this throws: one of 2 kHz or lower can't be told from the strings. Default none.
   */
  clickHz?: number[];
}

/** A spectrum covers at least this long, seconds (43 ms at 48 kHz, 46 at 44.1), and there are four of them in that time. */
const FRAME_SEC = 0.032;
/** The range compared, Hz: the strings' fundamentals and first overtones, under where a metronome's click can sit. */
const LOW_HZ = 70;
const HIGH_HZ = 1700;
/** Levels are compared as log(1 + GAIN x level / the loudest lately): the further a sound lies under the playing, the less its changes count. */
const GAIN = 18;
/** The loudest lately falls by half in this time, seconds: soon enough that a knock on the phone does not hide the strums after it. */
const LOUDEST_HALVES_SEC = 4;
/** A strum's rise beats this much plus so many times the usual rise of the second before: steady noise moves by itself. */
const MIN_RISE = 0.5, OVER_USUAL = 3, USUAL_SEC = 1;
/** It also beats what is left of the rises before it, which fade to a third in this time, seconds: a strum out of silence ripples as it rings. */
const RIPPLE_SEC = 0.15;
/** Two rises closer than this are one strum, seconds: a slow one gets louder string by string. */
const SHORTEST_GAP_SEC = 0.1;
/**
 * A click spills into the range, more so the more a speaker or microphone distorts it, and as much above its tones as below. There, where a guitar has
 * next to nothing, it is measured, and counted 3 dB up; but never as more than 14 dB under the tones, or a strum's own pick noise would hide the strum.
 */
const SPILL_MARGIN = 10 ** (3 / 20), SPILL_MOST = 10 ** (-14 / 20);
/** The strum is where its rise passes this share of its top; SHIFT_SEC puts that about 5 ms after its first string. */
const START_SHARE = 0.4, SHIFT_SEC = 0.034;
/** Spectra before the first strum can be told from the start of the sound. */
const FIRST = 8;
/** A click at 2 kHz or lower is reported as a strum, being too close to the range compared. From 2.2 kHz it is not; this leaves some room. */
const LOWEST_CLICK_HZ = 2500;

/**
 * Streaming detector of strums, for timing them: the moments when many of the strings' partials get louder at once.
 *
 * - The scale follows the playing, so a quiet mic and a loud one give the same answer.
 * - A chord struck again while it still rings is found, where a detector of total level hears little change.
 * - It says when, not what: use `StrumListener` and the chord judges for the chord. Talking near the mic reads as strums.
 * - Any block size; the result does not depend on it. A strum is reported one spectrum (about 11 ms) after the top of its rise.
 */
export class StrumDetector {
  private readonly size: number;
  private readonly hop: number;
  private readonly sr: number;
  private readonly fft: FFT;
  private readonly win: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly buf: Float32Array;
  private readonly lo: number;
  private readonly hi: number;
  private readonly clickBins: number[];
  /** First and last bin of the mirror image of the range above the click's tones. */
  private readonly above: [number, number];
  private readonly fade: number;
  private readonly usualFrames: number;
  private readonly rippleFade: number;
  /** Levels of the last spectrum and of the one being taken, bins `lo - 1` to `hi + 1`. */
  private before: Float64Array;
  private now: Float64Array;
  private filled = 0;
  private frames = 0;
  private loudest = 0;
  /** Rises of the latest frames, the newest last: with a click's spill left out, and with it. */
  private rises: number[] = [];
  private withClick: number[] = [];
  private ripple = 0;
  private last = -Infinity;

  constructor(o: StrumDetectorOptions) {
    this.sr = o.sampleRate;
    this.size = nextPow2(FRAME_SEC * this.sr);
    this.hop = this.size >> 2;
    this.fft = new FFT(this.size);
    this.win = Float64Array.from({ length: this.size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / this.size));
    this.re = new Float64Array(this.size);
    this.im = new Float64Array(this.size);
    this.buf = new Float32Array(this.size);
    const bin = (hz: number): number => Math.round((hz * this.size) / this.sr);
    this.lo = Math.max(1, bin(LOW_HZ));
    this.hi = bin(HIGH_HZ);
    const tones = o.clickHz ?? [], ends = Math.min(...tones) + Math.max(...tones);
    if (tones.some((hz) => !(hz >= LOWEST_CLICK_HZ))) throw new RangeError(`clickHz must be ${LOWEST_CLICK_HZ} Hz or more: ${tones.join(', ')}`);
    this.clickBins = tones.map(bin).filter((k) => k + 2 < this.size / 2);
    this.above = tones.length ? [bin(ends - HIGH_HZ), Math.min(bin(ends - LOW_HZ), this.size / 2)] : [0, -1];
    this.fade = 0.5 ** (this.hop / this.sr / LOUDEST_HALVES_SEC);
    this.usualFrames = Math.round((USUAL_SEC * this.sr) / this.hop);
    this.rippleFade = Math.exp(-this.hop / this.sr / RIPPLE_SEC);
    this.before = new Float64Array(this.hi + 2);
    this.now = new Float64Array(this.hi + 2);
  }

  reset(): void {
    this.filled = 0;
    this.frames = 0;
    this.loudest = 0;
    this.rises = [];
    this.withClick = [];
    this.ripple = 0;
    this.last = -Infinity;
    this.before.fill(0);
  }

  /** Feed samples; `onStrum` gets the time of each strum, seconds from the first sample. */
  push(samples: Float32Array, onStrum: (at: number) => void): void {
    const x = finite(samples);
    for (let i = 0; i < x.length; ) {
      const take = Math.min(this.size - this.filled, x.length - i);
      this.buf.set(x.subarray(i, i + take), this.filled);
      this.filled += take;
      i += take;
      if (this.filled < this.size) continue;
      const at = this.analyse();
      if (at !== null) onStrum(at);
      this.buf.copyWithin(0, this.hop, this.size);
      this.filled = this.size - this.hop;
    }
  }

  private analyse(): number | null {
    const { re, im, before, now, rises, lo, hi } = this;
    for (let i = 0; i < this.size; i++) re[i] = this.buf[i]! * this.win[i]!;
    im.fill(0);
    this.fft.transform(re, im);
    const level = (k: number): number => Math.hypot(re[k]!, im[k]!);
    for (let k = lo - 1; k <= hi + 1; k++) now[k] = level(k);
    let click = 0, above = 0;
    for (const c of this.clickBins) for (let k = c - 2; k <= c + 2; k++) click = Math.max(click, level(k));
    for (let k = this.above[0]; k <= this.above[1]; k++) above = Math.max(above, level(k));
    const spill = Math.min(SPILL_MARGIN * above, SPILL_MOST * click);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += now[k]! * now[k]!;
    this.loudest = Math.max(Math.sqrt(sum), this.loudest * this.fade);
    const gain = GAIN / this.loudest;
    let rise = 0, withClick = 0;
    // each bin against its neighbours too: noise that wanders from one to the next is not a rise
    for (let k = lo; k <= hi; k++) {
      const was = Math.max(before[k - 1]!, before[k]!, before[k + 1]!);
      if (now[k]! <= was) continue;
      withClick += Math.log((1 + gain * now[k]!) / (1 + gain * was));
      if (now[k]! > spill) rise += Math.log((1 + gain * now[k]!) / (1 + gain * Math.max(was, spill)));
    }
    [this.before, this.now] = [now, before];
    this.frames++;
    rises.push(rise);
    this.withClick.push(withClick);
    if (rises.length > this.usualFrames + 2) {
      rises.shift();
      this.withClick.shift();
    }
    // The rise before this one is a strum when it tops its neighbours and stands out from the second before it.
    const n = rises.length, t = n - 2, top = rises[t] ?? 0, ripple = this.ripple;
    this.ripple = Math.max(ripple, top) * this.rippleFade;
    if (this.frames - 2 < FIRST || top < rises[t - 1]! || top <= rises[t + 1]! || top <= ripple) return null;
    // Usual counts the click: while its echo hides the strings' range the rises are 0, and next to those the noise of the room would stand out.
    const usual = this.withClick.slice(0, t).sort((a, b) => a - b);
    if (top <= MIN_RISE + OVER_USUAL * usual[usual.length >> 1]!) return null;
    const time = (i: number): number => ((this.frames - n + i) * this.hop) / this.sr + SHIFT_SEC;
    if (time(t) - this.last <= SHORTEST_GAP_SEC) return null;
    this.last = time(t);
    const start = START_SHARE * top;
    let b = t;
    while (b > 0 && rises[b - 1]! > start && rises[b - 1]! <= rises[b]!) b--;
    // between two frames, not on one
    if (b > 0 && rises[b - 1]! < start) b -= (rises[b]! - start) / (rises[b]! - rises[b - 1]!);
    return time(b);
  }
}
