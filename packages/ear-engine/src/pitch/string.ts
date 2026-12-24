import { finite } from '../audio/finite.js';
import type { AbstainReason, PitchFrame } from '../events.js';
import { hzToMidi } from '../music.js';
import { FFT, nextPow2 } from './fft.js';

export interface StringTrackerOptions {
  sampleRate: number;
  /** Lowest and highest open string it names. Defaults 52 and 720 Hz: a drop-tuned low string to a capo well up the neck. */
  minHz?: number;
  maxHz?: number;
  a4Hz?: number;
}

/** Analysis rate, about: partials up to 2.6 kHz are enough for every string. */
const RATE = 8000, TOP_HZ = 2600;
/** The window grows from the pluck to this, seconds: the neighbours of a low E's partials part at 62 ms, and 128 ms gives each to a cent. */
const WINDOW_SEC = 0.128, FIRST_SEC = 0.06, HOP_SEC = 0.0107;
const PARTIALS = 12, PEAKS = 40;
/** A peak counts from this far over the noise beside it, and at most this far under the loudest one, dB. */
const OVER_NOISE = 10, UNDER_TOP = 42;
/** Below this RMS there is nothing to measure whatever the noise (-88 dBFS): dither, a muted input. */
const FLOOR_RMS = 0.00004;
/** A pluck: the level this many times over its loudest of the 0.1 s before, in power, and this long after the last one. */
const PLUCK = 2, REPLUCK_SEC = 0.09;
/**
 * While a string is followed, a pluck is also no fainter than this share of the last one's power, which is forgotten at
 * this many dB a second. As a ring sinks into the room, any bump in the room doubles the level, and it is not a string.
 */
const AS_LOUD = 10 ** -1.8, FORGET = 2;
/** How far a partial may sit from its place, cents, to be the string's: at first and once followed. */
const FIT = 38, FOLLOW = 32;
/** Share of what was heard that one string must explain to be named, and to be kept against another. */
const NAME = 0.62, BEAT = 0.12;
/** The followed string explains less than this of what is heard: it is gone, and what is heard is another. */
const GONE = 0.3;
/** How far under the loudest partial of the last plucks another string's may be, dB. Softer, it is an open string humming along. */
const NEAR = 20;
/** A pluck this many times the power of what was followed starts from nothing: that was the room, or a string long gone. */
const AFRESH = 10;
/** Without a pluck, a sound under this RMS is never a string. */
const UNPLUCKED_RMS = 0.0005;
/** How long after a pluck a string is named on trust, seconds. */
const FRESH_SEC = 0.4;
/** A pluck this well explained, by this many partials, is named in two frames; a doubtful one has to hold for longer. */
const CLEAR = 0.8, CLEAR_PARTIALS = 3, DOUBTFUL = 6;
/**
 * In a noisy room, or over a string still ringing loudly, a pluck may not show in the level at all. This many partials of
 * one string up this much together, dB, is one too: when nothing is followed, and over a string that is.
 */
const RISEN = 5, RISEN_OVER = 6, RISE = 12;
/** How long after a pluck its own rise is still in the last 0.15 s of spectra, seconds. */
const RISING_SEC = 0.25;
/** Frames of spectra kept: more than the longest window, so the oldest holds nothing of a sound that has just begun. */
const PAST = 14;
/**
 * Mains hum has perfect partials too, but it never fades. This close to it, cents, a sound nobody plucked has first to have
 * lost this share of its power, and a plucked one is let go if it has not by then, seconds: that was hum being switched on.
 */
const MAINS = [60, 100, 120], MAINS_NEAR = 16, FADED = 0.3, FADED_SEC = 1;
/** Frames in a row another string must be heard before it takes over with no pluck. */
const TAKEOVER = 7;
/** The same when nothing is followed: a string already ringing when the tuner opens is worth a wait, a tune on the TV is not. */
const UNPLUCKED = 24;
/** Seconds without one clear partial before the string is let go. */
const LET_GO_SEC = 1.5;
/** How fast a partial's expected level may fall, dB a second. */
const FADE = 40;
/** The levels are learned this long after the pluck, seconds, and this long after the naming when that comes late. */
const LEARN_SEC = 0.3, LEARN_LATE_SEC = 0.1;
/** How closely a ringing string's partials move together, cents. */
const AGREE = 7;
/** How long a partial's jumping about is remembered, seconds. */
const JITTER_SEC = 0.15;
/** How fast a partial's known place goes stale while it is not heard, cents per root second: what comes back may be the room's. */
const STALE = 12;
/** Together the partials heard must place the string to within this, cents, or the last answer stands. */
const UNSURE = 12;
/** And all that was heard of it, to within this, cents: as a string sinks into the room its last partials are swapped for the room's. */
const SURE = 4;

const cents = (ratio: number) => 1200 * Math.log2(ratio);
/** The value `rank` places from the smallest of the first `n`, which it reorders. A full sort is most of a frame's work. */
function nth(a: Float64Array, n: number, rank: number): number {
  for (let lo = 0, hi = n - 1; lo < hi; ) {
    const pivot = a[(lo + hi) >> 1]!;
    let i = lo, j = hi;
    while (i <= j) {
      while (a[i]! < pivot) i++;
      while (a[j]! > pivot) j--;
      if (i <= j) {
        const v = a[i]!;
        a[i++] = a[j]!;
        a[j--] = v;
      }
    }
    if (rank <= j) hi = j;
    else if (rank >= i) lo = i;
    else break;
  }
  return a[rank]!;
}
const mains = (hz: number) => MAINS.some((m) => Math.abs(cents(hz / m)) < MAINS_NEAR);

/**
 * The pitch of one plucked string for as long as it rings: a tuner's ear.
 *
 * `PitchTracker` asks every 46 ms window afresh what repeats in it. As a string dies its partials go one by one, and with
 * them that answer: a few cents while two of them trade places (a real string's partials are not in tune with each other),
 * a twelfth when only the third is left, which on a low E is a B. This one names the string at the pluck and then follows
 * its partials, each with its own offset learned while all of them rang, so losing one does not move the reading and what
 * is left can not rename the string. Only a new pluck does, or another string heard for a while.
 *
 * Same frames as `PitchTracker`. `aperiodic` means several strings at once, `low-confidence` a ring too faint to measure.
 */
export class StringTracker {
  readonly sampleRate: number;
  /** Spacing between frames, ms. */
  readonly hopMs: number;
  private readonly minHz: number;
  private readonly maxHz: number;
  private readonly a4: number;

  private readonly factor: number;
  private readonly fs: number;
  private readonly fir: Float64Array;
  private readonly line: Float64Array;
  private lineAt = 0;
  private phase = 0;

  private readonly size: number;
  private readonly hop: number;
  private readonly buf: Float64Array;
  private sinceHop = 0;
  private samples = 0;

  /** Points of the spectrum's transform, and the half-size one it is done with. */
  private readonly points: number;
  private readonly fft: FFT;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly hann: Float64Array;
  private hannLen = 0;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly bins: number;
  private readonly db: Float64Array;
  private readonly noise: Float64Array;
  private readonly scratch: Float64Array;

  /** This frame's peaks, by frequency: Hz, dB, dB over the noise, and how much they say about what is being played. */
  private peaks = 0;
  private readonly pHz = new Float64Array(PEAKS);
  private readonly pDb = new Float64Array(PEAKS);
  private readonly pSnr = new Float64Array(PEAKS);
  private readonly pSay = new Float64Array(PEAKS);
  /** The spectrum just before the last pluck: what already rang does not name the new string. */
  private readonly before: Float64Array;
  /** The last 0.15 s of spectra. A pluck is noticed a frame or two late, and its own attack must not count as what rang before it. */
  private readonly past: Float64Array[];

  private readonly powers = new Float64Array(10);
  private frames = 0;
  /** Seconds since the last pluck; long ago when there has been none. */
  private since = 60;
  /** Until when, on that clock, the followed string's levels are learned. */
  private learn = LEARN_SEC;
  /** The power of the last pluck, fading slowly. */
  private struck = 0;
  /** What `struck` was before the last pluck. */
  private wasStruck = 0;
  /** The loudest partial of the plucks so far, dB, forgotten slowly. */
  private loudest = -200;
  /** The loudest partial this pluck has had, dB. */
  private loud = -200;
  /** The most power there was since the last pluck, four hops of it, and whether a good part of that has gone. */
  private crest = 0;
  private faded = false;

  /** The string being followed: the pitch its state is measured from, 0 when there is none. */
  private ref = 0;
  private quiet = 0;
  private rival = 0;
  private rivalHz = 0;
  /** Partials the last string asked about had among the peaks. */
  private matched = 0;
  private mess = 0;
  /** Kalman state: [pitch, stretch per h^2, each partial's own offset], cents from `ref`, and its covariance. */
  private readonly n = 2 + PARTIALS;
  private readonly s = new Float64Array(this.n);
  private readonly P = new Float64Array(this.n * this.n);
  private readonly gain = new Float64Array(this.n);
  /** Where each partial's level may be at most, dB: it falls with the partial. -200 before it was heard. */
  private readonly level = new Float64Array(PARTIALS + 1);
  /** How much each partial has jumped about lately, cents squared: a string's keeps still, the room's does not. */
  private readonly jitter = new Float64Array(PARTIALS + 1);
  /** Where each partial has sat lately against its place, cents. */
  private readonly lean = new Float64Array(PARTIALS + 1);
  /** What each partial's word is worth on where the string is. */
  private readonly vote = new Float64Array(PARTIALS + 1);
  private readonly seen = new Float64Array(PARTIALS + 1);
  private readonly at = new Float64Array(PARTIALS + 1);
  private readonly err = new Float64Array(PARTIALS + 1);
  private readonly dev = new Float64Array(PARTIALS + 1);

  private readonly out: PitchFrame = { time: 0, hz: null, midiFloat: null, confidence: 0, rms: 0, abstain: null };

  constructor(opts: StringTrackerOptions) {
    this.sampleRate = opts.sampleRate;
    this.minHz = opts.minHz ?? 52;
    this.maxHz = opts.maxHz ?? 720;
    this.a4 = opts.a4Hz ?? 440;
    this.factor = Math.max(1, Math.floor(this.sampleRate / RATE));
    this.fs = this.sampleRate / this.factor;
    const taps = this.factor === 1 ? 1 : 16 * this.factor + 1, fc = 0.42 / this.factor;
    this.fir = new Float64Array(taps);
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const x = i - (taps - 1) / 2;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      this.fir[i] = taps === 1 ? 1 : sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
      sum += this.fir[i]!;
    }
    for (let i = 0; i < taps; i++) this.fir[i]! /= sum;
    this.line = new Float64Array(taps);
    this.size = Math.round(WINDOW_SEC * this.fs);
    this.hop = Math.max(1, Math.round(HOP_SEC * this.fs));
    this.hopMs = (this.hop / this.fs) * 1000;
    this.buf = new Float64Array(this.size);
    const M = nextPow2(this.size * 2);
    this.points = M;
    this.fft = new FFT(M / 2);
    this.re = new Float64Array(M / 2);
    this.im = new Float64Array(M / 2);
    this.hann = new Float64Array(this.size);
    this.bins = Math.min(M / 2 - 1, Math.ceil((TOP_HZ / this.fs) * M));
    this.cos = Float64Array.from({ length: this.bins + 1 }, (_, k) => Math.cos((2 * Math.PI * k) / M));
    this.sin = Float64Array.from({ length: this.bins + 1 }, (_, k) => Math.sin((2 * Math.PI * k) / M));
    this.db = new Float64Array(this.bins + 1);
    this.before = new Float64Array(this.bins + 1).fill(-200);
    this.past = Array.from({ length: PAST }, () => new Float64Array(this.bins + 1).fill(-200));
    this.noise = new Float64Array(this.bins + 1);
    this.scratch = new Float64Array(this.bins + 1);
  }

  reset(): void {
    this.line.fill(0);
    this.buf.fill(0);
    this.before.fill(-200);
    for (const p of this.past) p.fill(-200);
    this.lineAt = this.phase = this.sinceHop = this.samples = this.frames = this.ref = this.wasStruck = 0;
    this.since = 60;
    this.learn = LEARN_SEC;
    this.quiet = this.rival = this.rivalHz = this.mess = this.struck = 0;
    this.loud = this.loudest = -200;
    this.crest = 0;
  }

  /** Feed samples of any length; `onFrame` is called once a hop. The frame object is REUSED between calls. */
  push(samples: Float32Array, onFrame: (f: PitchFrame) => void): void {
    samples = finite(samples);
    const { line, fir, factor, buf, size, hop } = this;
    const taps = fir.length;
    for (let i = 0; i < samples.length; i++) {
      line[this.lineAt] = samples[i]!;
      this.lineAt = this.lineAt + 1 === taps ? 0 : this.lineAt + 1;
      if (++this.phase < factor) continue;
      this.phase = 0;
      let v = 0;
      for (let k = 0, p = this.lineAt; k < taps; k++) {
        v += fir[k]! * line[p]!;
        p = p + 1 === taps ? 0 : p + 1;
      }
      // The buffer slides a hop at a time, so new samples land in its last hop.
      buf[size - hop + this.sinceHop] = v;
      this.samples++;
      if (++this.sinceHop < hop) continue;
      this.sinceHop = 0;
      this.analyse();
      onFrame(this.out);
      buf.copyWithin(0, hop, size);
    }
  }

  /** Convenience for tests/offline use: allocates. */
  pushCollect(samples: Float32Array): PitchFrame[] {
    const frames: PitchFrame[] = [];
    this.push(samples, (f) => frames.push({ ...f }));
    return frames;
  }

  private say(hz: number | null, confidence: number, abstain: AbstainReason | null): void {
    const o = this.out;
    o.hz = hz;
    o.midiFloat = hz === null ? null : hzToMidi(hz, this.a4);
    o.confidence = confidence;
    o.abstain = abstain;
  }

  private analyse(): void {
    const { buf, size, hop, powers } = this;
    const dt = hop / this.fs;
    // Over two hops and against the loudest just before: one hop is shorter than a low E's cycle, so its level wobbles as
    // the string rings, and a wobble taken for a pluck throws away the window and lets the string be renamed.
    // Nor is the sound that was already there when the microphone opened.
    // Of the slope, not the signal: a pluck is bright, while a knock on the body or a rumbling room is all bass.
    let e = 0, now = 0;
    for (let i = size - 2 * hop; i < size; i++) {
      e += (buf[i]! - buf[i - 1]!) ** 2;
      now += buf[i]! ** 2;
    }
    e /= 2 * hop;
    let high = 0;
    for (let i = 0; i < Math.min(this.frames, powers.length); i++) high = Math.max(high, powers[i]!);
    const pluck = this.frames > powers.length && now > 2 * hop * FLOOR_RMS ** 2 && e > PLUCK * high && this.since > REPLUCK_SEC && (this.ref === 0 || e > AS_LOUD * this.struck);
    if (pluck) this.wasStruck = this.struck;
    this.struck = Math.max(this.struck * 10 ** ((-FORGET * dt) / 10), this.since < 0.2 || pluck ? e : 0);
    powers[this.frames++ % powers.length] = e;
    if (pluck) this.begin(this.past[(this.frames + PAST - 4) % PAST]!, 0);
    let bright = 0;
    for (let i = 1; i <= 4; i++) bright += powers[(this.frames + powers.length - i) % powers.length]!;
    this.crest = Math.max(this.crest, bright);
    this.faded = bright < (1 - FADED) * this.crest;
    this.since = Math.min(this.since + dt, 60);
    this.loudest -= FORGET * dt;

    const len = Math.min(size, Math.max(Math.round(FIRST_SEC * this.fs), Math.round((this.since + dt) * this.fs)));
    let sum = 0;
    for (let i = size - len; i < size; i++) sum += buf[i]! * buf[i]!;
    this.out.rms = Math.sqrt(sum / len);
    // The middle of the shortest window, whatever this one's length, so time runs evenly while the window grows.
    this.out.time = this.samples / this.fs - FIRST_SEC / 2;
    if (this.out.rms < FLOOR_RMS) {
      this.lose(dt);
      return this.say(null, 0, 'silence');
    }
    this.spectrum(len);
    this.past[this.frames % PAST]!.set(this.db);
    this.findPeaks(len);
    if (this.since + dt < FIRST_SEC) {
      if (e > AFRESH * this.wasStruck) this.ref = 0;
      // A fresh pluck: the string that rang is still up on the screen, and this one can't be told yet.
      return this.say(null, 0, 'too-short');
    }
    this.name();
    if (this.ref === 0) return this.say(null, 0, this.mess > 3 ? 'aperiodic' : 'low-confidence');
    const heard = this.follow(dt, len / this.fs);
    if (heard === 0) {
      this.lose(dt);
      return this.say(null, 0.5, this.mess > 3 ? 'aperiodic' : 'low-confidence');
    }
    this.quiet = 0;
    // Heard but not placed: still the same one string, only faint, so it is neither forgotten nor called several.
    if (this.since > FRESH_SEC && this.P[0]! > SURE ** 2) return this.say(null, 0.5, 'low-confidence');
    this.say(this.ref * 2 ** ((this.s[0]! + this.s[1]! + this.s[2]!) / 1200), Math.min(1, heard), null);
  }

  /** A pluck, `since` seconds ago, on top of what `before` holds. */
  private begin(before: Float64Array, since: number): void {
    this.before.set(before);
    this.since = since;
    this.loud = -200;
    this.crest = 0;
    this.level.fill(-200);
    this.learn = LEARN_SEC;
    this.jitter.fill(0);
    this.lean.fill(0);
    // Every partial rings again, so none is less known than on the first pluck. Left to grow through each pause, the doubt
    // would outlast the start of the next pluck and silence the rest of it.
    this.doubt();
  }

  /** What is known of a string just plucked: its pitch to 30 cents, its stretch, and each partial's own offset to 3. */
  private doubt(): void {
    const { P, n } = this;
    P.fill(0);
    P[0] = 30 ** 2;
    P[n + 1] = 0.15 ** 2;
    for (let i = 2; i < n; i++) P[i * n + i] = 3 ** 2;
  }

  /** Nothing to follow this frame: after a while the string is forgotten, so the next sound is named afresh. */
  private lose(dt: number): void {
    this.quiet += dt;
    if (this.quiet > LET_GO_SEC) this.ref = 0;
  }

  /** Level of every bin in dB (a Hann window over the last `len` samples), and the noise under it. */
  private spectrum(len: number): void {
    const { re, im, buf, size, db, bins, noise, scratch, hann, cos, sin } = this;
    re.fill(0);
    im.fill(0);
    if (len !== this.hannLen) {
      this.hannLen = len;
      for (let i = 0; i < len; i++) hann[i] = 0.5 - 0.5 * Math.cos(((2 * Math.PI) / len) * (i + 0.5));
    }
    const from = size - len, half = re.length;
    let sum = 0;
    for (let i = 0; i < len; i++) sum += buf[from + i]!;
    const mean = sum / len;
    // The samples are real, so half the transform does: even ones as its real part, odd ones as its imaginary part.
    for (let i = 0; i < len; i++) (i & 1 ? im : re)[i >> 1] = (buf[from + i]! - mean) * hann[i]!;
    this.fft.transform(re, im);
    const scale = 4 / (len * len);
    for (let k = 0; k <= bins; k++) {
      const m = k === 0 ? 0 : half - k;
      const er = re[k]! + re[m]!, ei = im[k]! - im[m]!, or = im[k]! + im[m]!, oi = re[m]! - re[k]!;
      const xr = er + cos[k]! * or + sin[k]! * oi, xi = ei + cos[k]! * oi - sin[k]! * or;
      db[k] = 10 * Math.log10((xr * xr + xi * xi) * scale + 1e-20);
    }
    // A low quantile of a stretch a couple of partials wide, so it falls between them. No wider than the window needs: a
    // room's rumble climbs steeply towards the bass, and judged by the quiet 300 Hz above it, it looks like a low string.
    const span = 2 * Math.round((10 / len) * this.points);
    for (let a = 0; a <= bins; a += span >> 1) {
      const lo = Math.max(0, a - (span >> 1)), hi = Math.min(bins + 1, a + (span >> 1));
      for (let k = lo; k < hi; k++) scratch[k - lo] = db[k]!;
      noise[a] = nth(scratch, hi - lo, Math.floor((hi - lo) * 0.3)) + 4;
      if (a > 0) for (let k = a - (span >> 1) + 1; k < a; k++) noise[k] = noise[a - (span >> 1)]! + ((noise[a]! - noise[a - (span >> 1)]!) * (k - a + (span >> 1))) / (span >> 1);
      if (a + (span >> 1) > bins) noise.fill(noise[a]!, a, bins + 1);
    }
  }

  private findPeaks(len: number): void {
    const { db, bins, noise, before } = this;
    const M = this.points, hzPerBin = this.fs / M, from = Math.ceil((this.minHz * 0.95) / hzPerBin);
    let top = -200;
    for (let k = from; k < bins; k++) if (db[k]! > top) top = db[k]!;
    const width = (M / len) * 2;
    let n = 0;
    for (let k = from; k < bins && n < PEAKS; k++) {
      const b = db[k]!;
      if (b < db[k - 1]! || b <= db[k + 1]! || b < noise[k]! + OVER_NOISE || b < top - UNDER_TOP) continue;
      // The window's own side lobes are not partials.
      let lobe = false;
      for (let j = Math.max(from, Math.round(k - width * 1.6)); j < Math.min(bins, k + width * 1.6); j++) if (db[j]! > b + 26) lobe = true;
      if (lobe) continue;
      const a = db[k - 1]!, c = db[k + 1]!, d = a - 2 * b + c, shift = d < -1e-9 ? (0.5 * (a - c)) / d : 0;
      this.pHz[n] = (k + shift) * hzPerBin;
      this.pDb[n] = b;
      this.pSnr[n] = b - noise[k]!;
      let old = -200;
      for (let j = Math.max(0, k - 1); j <= Math.min(bins, k + 1); j++) old = Math.max(old, before[j]!);
      // In dB, so the weak ones count: they are what tells a low E heard through a small microphone from a B.
      const say = Math.min(b - noise[k]! - OVER_NOISE + 3, b - top + UNDER_TOP);
      this.pSay[n] = this.since < FRESH_SEC && b < old + 3 ? 0.15 * say : say;
      n++;
    }
    this.peaks = n;
  }

  /** How well one string at `hz` explains the peaks: what share of them is its, less what it should have and hasn't. */
  private explains(hz: number): number {
    const { pHz, pSay, peaks } = this;
    let all = 0, mine = 0, last = 0, hits = 0, slots = 0, hit = 0;
    for (let i = 0; i < peaks; i++) {
      const say = pSay[i]!, h = Math.round(pHz[i]! / hz);
      all += say;
      if (h < 1 || h > 24) continue;
      const off = cents(pHz[i]! / (h * hz));
      if (Math.abs(off - 0.12 * h * h) > FIT + 0.12 * h * h || Math.abs(pHz[i]! - h * hz) > 0.3 * hz) continue;
      mine += say;
      if (h !== last) {
        for (let m = last + 1; m < h; m++) slots += 1 / Math.sqrt(m);
        slots += 1 / Math.sqrt(h);
        hits += 1 / Math.sqrt(h);
        hit++;
        last = h;
      }
    }
    this.matched = hit;
    return all > 0 && hit > 0 ? (mine / all) * (0.45 + (0.55 * hits) / slots) : 0;
  }

  /** Name the string: at a pluck the one that explains the sound best, later only another string that stays. */
  private name(): void {
    const { pHz, pSay, peaks } = this;
    // First, and whatever the string explains: an octave above it hides among its partials.
    if (this.ref !== 0 && this.since > RISING_SEC && this.joined()) this.begin(this.past[(this.frames + 1) % PAST]!, WINDOW_SEC);
    if (this.ref !== 0 && this.since > FADED_SEC && !this.faded && mains(this.ref)) this.ref = 0;
    const now = this.ref * 2 ** (this.s[0]! / 1200), still = this.ref === 0 ? 0 : this.explains(now);
    // Another string must explain BEAT more, and none can explain more than all of it.
    if (still > 1 - BEAT) {
      this.mess = this.rival = 0;
      return;
    }
    let best = 0, bestHz = 0, partials = 0;
    // Every loud peak as each of the string's first partials in turn.
    for (let i = 0; i < peaks; i++) {
      if (pSay[i]! < 6) continue;
      for (let h = 1; h <= 6; h++) {
        const hz = pHz[i]! / h;
        if (hz < this.minHz || hz > this.maxHz) continue;
        const v = this.explains(hz);
        if (v > best) { best = v; bestHz = hz; partials = this.matched; }
      }
    }
    if (this.since > FRESH_SEC && !this.faded && mains(bestHz)) best = 0;
    if (this.ref === 0 && this.since > FRESH_SEC && this.frames > 10 && best >= NAME && this.risen(bestHz) >= RISEN) this.begin(this.past[(this.frames + 1) % PAST]!, WINDOW_SEC);
    // Long after a pluck only something about as loud as a string can be one: the room has peaks of its own.
    if (this.since > FRESH_SEC && !this.strong(bestHz)) best = 0;
    if (best < NAME) {
      this.mess = peaks > 2 ? this.mess + 1 : 0;
      this.rival = 0;
      return;
    }
    this.mess = 0;
    const fresh = best >= CLEAR && partials >= CLEAR_PARTIALS ? 2 : DOUBTFUL;
    if (this.ref === 0) {
      this.rival = this.rival > 0 && Math.abs(cents(bestHz / this.rivalHz)) < 40 ? this.rival + 1 : 1;
      this.rivalHz = bestHz;
      if (this.rival >= (this.since < FRESH_SEC ? fresh : UNPLUCKED)) this.start(bestHz);
      return;
    }
    const off = Math.abs(cents(bestHz / now));
    if (off < FOLLOW - 7) { this.rival = 0; return; }
    // What is left of a dying string is one of its own partials, or one with the room's hum for company, which a lower
    // string would explain too. Neither is a new string without a pluck.
    if (this.since > 0.25 && still > GONE && this.related(bestHz / now)) { this.rival = 0; return; }
    if (!this.ownVoice(bestHz, now)) { this.rival = 0; return; }
    if (best < still + BEAT) { this.rival = 0; return; }
    if (this.rival > 0 && Math.abs(cents(bestHz / this.rivalHz)) < 40) this.rival++;
    else this.rival = 1;
    this.rivalHz = bestHz;
    if (this.rival >= (this.since < FRESH_SEC ? fresh : TAKEOVER)) this.start(bestHz);
  }

  /** Has this peak come up in the last 0.15 s? Not when it only moved here: a turning peg takes its partials along. */
  private rose(i: number): boolean {
    const old = this.past[(this.frames + 1) % PAST]!, k = (this.pHz[i]! * this.points) / this.fs, by = Math.max(1, k * (2 ** (FOLLOW / 1200) - 1));
    for (let j = Math.max(0, Math.round(k - by)); j <= Math.min(this.bins, Math.round(k + by)); j++) if (this.pDb[i]! < old[j]! + RISE) return false;
    return true;
  }

  /** How many partials of the string at `hz` have come up in the last 0.15 s. */
  private risen(hz: number): number {
    let n = 0;
    for (let i = 0; i < this.peaks; i++) {
      const f = this.pHz[i]!, h = Math.round(f / hz);
      if (h >= 1 && h <= PARTIALS && Math.abs(cents(f / (h * hz))) < FIT && this.rose(i)) n++;
    }
    return n;
  }

  /** Has another string, about as loud as a plucked one, come up over the one being followed? */
  private joined(): boolean {
    for (let i = 0; i < this.peaks; i++) {
      if (this.pDb[i]! < this.loudest - NEAR || !this.rose(i)) continue;
      for (let h = 1; h <= 6; h++) {
        const hz = this.pHz[i]! / h;
        if (hz >= this.minHz && hz <= this.maxHz && this.risen(hz) >= RISEN_OVER) return true;
      }
    }
    return false;
  }

  /** Has the string at `hz` a partial that stands clear of the noise and near the level of the last pluck? */
  private strong(hz: number): boolean {
    if (this.out.rms < UNPLUCKED_RMS) return false;
    for (let i = 0; i < this.peaks; i++) {
      const h = Math.round(this.pHz[i]! / hz);
      if (h >= 1 && Math.abs(cents(this.pHz[i]! / (h * hz))) < FIT && this.pSnr[i]! > 20 && this.pDb[i]! > this.loud - 25) return true;
    }
    return false;
  }

  /** Has the string at `hz` a partial that is not also `other`'s, about as loud as a plucked string's? */
  private ownVoice(hz: number, other: number): boolean {
    for (let i = 0; i < this.peaks; i++) {
      const f = this.pHz[i]!, h = Math.round(f / hz), o = Math.max(1, Math.round(f / other));
      if (h >= 1 && Math.abs(cents(f / (h * hz))) < FIT && Math.abs(cents(f / (o * other))) > FOLLOW && this.pDb[i]! > this.loudest - NEAR) return true;
    }
    return false;
  }

  /** Do two pitches this far apart share a low partial (a/b, both up to 6)? */
  private related(ratio: number): boolean {
    for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a !== b && Math.abs(cents((ratio * b) / a)) < 60) return true;
    return false;
  }

  private start(hz: number): void {
    this.ref = hz;
    this.rival = 0;
    this.quiet = 0;
    this.s.fill(0);
    this.s[1] = 0.1;
    this.doubt();
    this.learn = Math.max(LEARN_SEC, this.since + LEARN_LATE_SEC);
  }

  /** Fold this frame's partials into the string's pitch. Returns how sure it is, 0 when none was clear enough. */
  private follow(dt: number, window: number): number {
    const { s, P, n, gain, seen, level, jitter, lean, vote, at, err, dev, pHz, pDb, pSnr, peaks } = this;
    P[0]! += 18 ** 2 * dt;
    const now = this.ref * 2 ** (s[0]! / 1200);
    let count = 0, best = 0;
    const mids: number[] = [];
    for (let h = 1; h <= PARTIALS; h++) {
      seen[h] = 0;
      const want = h * now * 2 ** ((s[1]! * h * h + s[1 + h]!) / 1200);
      let p = -1;
      for (let i = 0; i < peaks; i++) if (Math.abs(cents(pHz[i]! / want)) < FOLLOW && (p < 0 || pDb[i]! > pDb[p]!)) p = i;
      if (p < 0) {
        P[(1 + h) * n + 1 + h]! += STALE ** 2 * dt;
        continue;
      }
      // A partial only fades between plucks. One that comes up louder than it was, or out of nothing, is the room.
      if (this.since > this.learn && pDb[p]! > level[h]! + 5) continue;
      level[h] = this.since <= this.learn ? Math.max(level[h]!, pDb[p]!) : Math.max(pDb[p]!, level[h]! - FADE * dt);
      this.loud = Math.max(this.loud, pDb[p]!);
      this.loudest = Math.max(this.loudest, pDb[p]!);
      seen[h] = 1;
      at[h] = cents(pHz[p]! / (h * this.ref));
      err[h] = cents(pHz[p]! / want);
      // Cramer-Rao for a Hann window, and frames that share most of their audio count as one.
      const hzDev = (0.55 / window) * 10 ** (-pSnr[p]! / 20);
      dev[h] = Math.hypot(1731 * hzDev / want, 0.8) * Math.sqrt(window / dt / 2);
      mids.push(h);
      count++;
      best = Math.max(best, pSnr[p]!);
    }
    // One faint partial is as likely the room's: better the last answer than that.
    if (count === 0 || (count === 1 && best < 18) || best < 13) return 0;
    // The middle by what each can say of the string, not by count: a few partials deep in the noise must not outvote the
    // two that ring, and one never placed on this string says little however finely it is measured. It may be the room's.
    mids.sort((a, b) => err[a]! - err[b]!);
    let votes = 0;
    for (const h of mids) {
      const c = 1 + h, hh = h * h;
      vote[h] = 1 / (dev[h]! ** 2 + hh * hh * P[n + 1]! + 2 * hh * P[n + c]! + P[c * n + c]!);
      votes += vote[h]!;
    }
    if (votes < 1 / UNSURE ** 2) return 0;
    let mid = 0, below = 0;
    for (const h of mids) {
      below += vote[h]!;
      mid = err[h]!;
      if (below * 2 >= votes) break;
    }
    // A string's partials move together to a few cents. When most of what is heard disagrees, the string is gone and
    // these are the room's own peaks: following them would walk the needle anywhere, the green included.
    let together = 0, calm = Infinity;
    for (let h = 1; h <= PARTIALS; h++) {
      if (!seen[h]) continue;
      // Around its own recent average, and against the others when there are any: a turning peg moves them all, and
      // leaves the reading a steady few cents behind, and neither is jitter.
      const off = count > 2 ? err[h]! - mid : err[h]!, share = Math.min(1, dt / JITTER_SEC);
      lean[h] = lean[h]! + (off - lean[h]!) * share;
      jitter[h] = jitter[h]! + ((off - lean[h]!) ** 2 - jitter[h]!) * share;
      if (Math.abs(err[h]! - mid) < AGREE) together += vote[h]!;
      calm = Math.min(calm, jitter[h]!);
    }
    if (this.since > FRESH_SEC && ((count > 2 && together * 2 <= votes) || calm > AGREE ** 2)) return 0;
    // All of them moved together: the peg turned, not the noise.
    let w = 0, m = 0, agree = 0;
    for (let h = 1; h <= PARTIALS; h++) if (seen[h]! && Math.abs(err[h]! - mid) < 12) { const g = vote[h]!; w += g; m += g * err[h]!; agree++; }
    // One partial alone says so only when it is loud and clear: the last one of a dying string is often the room's.
    if (agree > 1 || (agree === 1 && best > 28)) { const move = m / w, sure = Math.sqrt(1 / w + P[0]!); if (Math.abs(move) > 2 * sure) P[0]! += move * move; }
    for (let h = 1; h <= PARTIALS; h++) {
      if (!seen[h]) continue;
      dev[h] = Math.hypot(dev[h]!, 3 * Math.sqrt(jitter[h]!));
      if (Math.abs(err[h]! - mid) > 14) continue;
      // One observation: where it is = the pitch + h^2 of stretch + this partial's own offset.
      const c = 1 + h, hh = h * h;
      for (let i = 0; i < n; i++) gain[i] = P[i * n]! + hh * P[i * n + 1]! + P[i * n + c]!;
      const S = dev[h]! ** 2 + gain[0]! + hh * gain[1]! + gain[c]!;
      const r = at[h]! - (s[0]! + hh * s[1]! + s[c]!);
      for (let i = 0; i < n; i++) s[i]! += (gain[i]! / S) * r;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) P[i * n + j]! -= (gain[i]! * gain[j]!) / S;
    }
    return 0.7 + 0.3 * Math.min(1, best / 30);
  }
}
