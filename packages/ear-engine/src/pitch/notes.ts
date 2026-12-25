import { finite } from '../audio/finite.js';
import { CHECK_PROFILES, StableNoteDetector } from '../checks.js';
import type { PitchFrame } from '../events.js';
import { midiToHz } from '../music.js';
import { AttackDetector } from '../onset/attack.js';
import { nextPow2 } from './fft.js';
import { PitchTracker, TRACKER_PRESETS } from './tracker.js';

export interface NoteListenerOptions {
  sampleRate: number;
  /** Tuning reference, Hz. Default 440. */
  a4Hz?: number;
  /**
   * The tones of a sound the app plays itself while it listens, such as its metronome's click, Hz. In a room that echoes they last long enough
   * to be taken for a note. They must be over 1400 Hz, or this throws: a lower one can't be told from a string. Default none.
   */
  clickHz?: number[];
}

export interface HeardNote {
  /** The nearest note, MIDI. */
  midi: number;
  /** How far from it the string rang, cents (minus is flat). */
  cents: number;
  /** When it was played, seconds from the first sample fed: its attack, or for a note without one (a hammer-on, a slide, a bend) where its pitch arrived. */
  at: number;
}

const GUITAR = CHECK_PROFILES.guitar;
/** A struck note is read from this long after its attack, and given up on after `STRUCK_WITHIN_SEC`. */
const SETTLE_SEC = 0.015, STRUCK_WITHIN_SEC = 0.25;
/** It is named once this many pitch frames in a row are this sure and agree within this many cents. A string holds its pitch; a voice slides. */
const STRUCK_FRAMES = 6, STRUCK_CONFIDENCE = 0.8, STRUCK_CENTS = 12;
/** The note already ringing may wobble this much when it is struck again: the new pluck starts on a string that is still moving. */
const AGAIN_CENTS = 20;
/**
 * A guitar can be out of tune as a whole. How far is read from the last `TUNED_OF` struck pitches, from `TUNED_FROM` of them on, if they agree
 * (`TUNED_AGREE`: 1 is exactly, 0 not at all). Over `TUNED_CENTS` it can't be told whether it is that sharp or nearly as flat, so nothing is read.
 */
const TUNED_FROM = 3, TUNED_OF = 8, TUNED_AGREE = 0.6, TUNED_CENTS = 40;
/** A note without an attack also needs this many of the last `LEGATO_OF` frames to agree, on top of the guitar profile's steadiness. */
const LEGATO_FRAMES = 8, LEGATO_OF = 12, LEGATO_CENTS = 15;
/** Noise makes a held pitch jitter. They may be further apart once the sound is less than this many times (20 dB) over the room, up to so many cents. */
const CLEAR_OF_ROOM = 10, LEGATO_NOISY_CENTS = 40;
/** The same note again, or one without an attack, must have grown by this much, dB: otherwise it is the old one still ringing. */
const NEW_DB = 3;
/** A bend does not grow. It is known by its pitch, which got there from the last note in steps under this many cents a frame, over at most this many semitones. */
const BEND_STEP_CENTS = 70, BEND_SEMITONES = 2;
/** A string shaken or bent this little, in semitones, is still on the same note. */
const SAME_NOTE = 0.6;
/** A note is compared just before and just after its attack over windows this long; its partials are read over a longer one. */
const RISE_SEC = 0.045, PARTIALS_SEC = 0.06;
/** Partials this far under the loudest don't count, as power. */
const AUDIBLE = 1e-3, AUDIBLE_PAIR = 3e-3;
/** A note whose pitch took long to settle may still have started at an attack this long ago, if no other note has claimed it. */
const CLAIM_SEC = 0.4;
/** Attacks this close together are one note and something else: a metronome's click, a knock. The note started at the one where it grew most. */
const TOGETHER_SEC = 0.07;
/** Reads reach back this far: the oldest attack, the window before it, and half a pitch frame. */
const KEEP_SEC = 0.6;
/** A partial this close to one of the click's tones, Hz, can't be told from it. */
const CLICK_NEAR_HZ = 80;
/** A pitch is the click's when its other partials all have less than this share of the power of the click's tones. A speaker that distorts makes some. */
const CLICK_SHARE = 0.5;
/** A click spills as much below its tones as above them. There, where a guitar has next to nothing, it is measured, and counted 9 dB up, as power. */
const SPILL_MARGIN = 8;
/** The click is taken to be sounding when its tones have this many times the power measured there. A dull pluck can look like that too, but then there is little to count. */
const CLICK_CLEAR = 100;
/** A click that is the attack, or came before it, already sounds in this short window around it: its tones have at least this share of the power they have just after. */
const ATTACK_SEC = 0.02, CLICK_STARTED = 0.5;

/**
 * Two strings ringing together repeat at a period they share, and a pitch tracker names that: a low note nobody played.
 * It gives itself away by having no partials of its own, only the multiples [a, b] the real notes sit on ([a, a]: one real
 * note, an octave or a twelfth up).
 */
const SHARED: readonly (readonly [number, number])[] = [[2, 2], [3, 3], [2, 3], [3, 4], [4, 4], [4, 5], [3, 5], [2, 5], [5, 6], [4, 6], [4, 7], [5, 7], [5, 8], [3, 8], [6, 8]];
/** How far under the loudest partial its own must all be, dB: for one real note, and for two. */
const NO_OWN_ONE_DB = -20, NO_OWN_TWO_DB = -17;
/** One string can have weak partials there too. They came with its pluck, so they grew by more than this, dB: then it is no pair, unless it is the app's click. */
const OWN_GREW_DB = 15;
/**
 * The pick and the body of an acoustic thump at the pluck, up to this many Hz. With a room's echo that can pass for a note up to this many times
 * lower than the string for its first 0.1 s. The thump only reaches such a note's first two partials: while the others are all this far under the
 * string's, dB, the note is in doubt. It is named when they stand out or, like a note without a pluck, when its pitch has held.
 */
const THUMP_HZ = 200, THUMP_TIMES = 6, THUMP_DB = -30;

const db = (power: number) => 10 * Math.log10(power);
const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

/** The middle value. Of an even number it is the higher of the two in the middle, or with `low` the lower. */
const middle = (values: number[], low = false): number | undefined => values.sort((a, b) => a - b)[(values.length - Number(low)) >> 1];

/** An attack, and the pitch just before it. */
interface Start {
  at: number;
  before: number | undefined;
}
/** What the sound at a pitch did at an attack: how much it grew, and how much it has to, dB. */
interface Growth {
  at: number;
  pitch: number;
  rise: number;
  needs: number;
}
const most = (a: Growth, b: Growth): Growth => (b.rise > a.rise ? b : a);

/** The middle of the `count` closest pitches among `frames`, or null when even those are more than `cents` apart. */
function agreed(frames: readonly (number | null)[], count: number, cents: number): number | null {
  const pitches = frames.filter((m) => m !== null).sort((a, b) => a - b);
  let middle: number | null = null, width = cents / 100 + 1e-9;
  for (let i = 0; i + count <= pitches.length; i++) {
    const w = pitches[i + count - 1]! - pitches[i]!;
    if (w > width) continue;
    width = w;
    middle = pitches[i + (count >> 1)]!;
  }
  return middle;
}

/**
 * Hears single guitar notes in a live signal and reports each once, when it is played.
 *
 * - A struck note is named from the first pitch frames that agree after its attack, about 0.1 s after the pluck. The same
 *   note struck again counts again, even while the first still rings.
 * - A note without an attack (hammer-on, pull-off, slide, bend) is named once its pitch has held for 0.15 s. Vibrato is
 *   not a new note.
 * - A note already ringing when listening starts is not a note played, so it is not reported.
 * - A pitch between two semitones is not a note, unless the guitar as a whole turns out to be tuned about that far off.
 * - Talk and strummed chords do get reported as notes: docs/NOTE-LISTENER.md says how often.
 * - Feed blocks of any size; the result does not depend on it. Works from 8 to 192 kHz.
 */
export class NoteListener {
  private readonly sr: number;
  private readonly a4: number;
  private readonly clickHz: number[];
  private readonly tracker: PitchTracker;
  private readonly attacks: AttackDetector;
  private readonly steady = new StableNoteDetector(GUITAR);
  /** The last `KEEP_SEC` of audio, as a ring. */
  private readonly audio: Float32Array;
  private readonly riseWindow: Float64Array;
  private readonly attackWindow: Float64Array;
  private readonly partialsWindow: Float64Array;
  private fed = 0;
  /** The pitch of the last frames, fractional MIDI, null where there was none; and their levels, RMS. */
  private pitches: (number | null)[] = [];
  private levels: number[] = [];
  /** The attack still waiting for its note, how many sure pitch frames in a row it has now, and whether its pitch has been read for the tuning. */
  private struck: { at: number; sure: number; read: boolean } | null = null;
  /** The last attack no note has claimed, and any just before it. */
  private unclaimed: Start[] = [];
  private ringing: number | null = null;
  /** How far from the nearest semitone the last struck pitches were, cents, and the guitar's tuning they give. */
  private offsets: number[] = [];
  private tuning = 0;
  /** The pitch has not broken off or jumped since the last note. */
  private unbroken = false;
  /** The note the pitch is on, from when it got there. */
  private on: HeardNote | null = null;
  /** Nothing yet but what was ringing when listening started. */
  private opening = true;

  constructor(o: NoteListenerOptions) {
    this.sr = o.sampleRate;
    this.a4 = o.a4Hz ?? 440;
    const tones = o.clickHz ?? [], { maxHz } = TRACKER_PRESETS.guitar;
    if (tones.some((hz) => !(hz > maxHz))) throw new RangeError(`clickHz must be over ${maxHz} Hz: ${tones.join(', ')}`);
    this.clickHz = tones.filter((hz) => hz < this.sr / 2);
    this.tracker = new PitchTracker({ ...TRACKER_PRESETS.guitar, sampleRate: o.sampleRate, a4Hz: this.a4, followRoom: true });
    this.attacks = new AttackDetector({ sampleRate: o.sampleRate });
    this.audio = new Float32Array(nextPow2(KEEP_SEC * o.sampleRate));
    this.riseWindow = hann(Math.round(RISE_SEC * o.sampleRate));
    this.attackWindow = hann(Math.round(ATTACK_SEC * o.sampleRate));
    this.partialsWindow = hann(Math.round(PARTIALS_SEC * o.sampleRate));
  }

  /** Forget everything heard; time starts again at 0. */
  reset(): void {
    this.tracker.reset();
    this.attacks.reset();
    this.steady.reset();
    this.fed = 0;
    this.pitches = [];
    this.levels = [];
    this.claim();
    this.ringing = null;
    this.offsets = [];
    this.tuning = 0;
    this.unbroken = false;
    this.on = null;
    this.opening = true;
  }

  /** Feed samples; `onNote` gets each note as soon as it is sure of it. */
  push(samples: Float32Array, onNote: (note: HeardNote) => void): void {
    const { audio, attacks, tracker } = this, grid = attacks.hop;
    samples = finite(samples);
    // In steps on the attack detector's own grid, so an attack is always known before the pitch frames that follow it.
    for (let i = 0; i < samples.length; ) {
      const step = samples.subarray(i, i + grid - (this.fed % grid));
      for (let j = 0; j < step.length; j++) audio[(this.fed + j) % audio.length] = step[j]!;
      this.fed += step.length;
      i += step.length;
      attacks.push(step, (at) => {
        this.unclaimed = [...this.unclaimed.filter((s) => at - s.at < STRUCK_WITHIN_SEC), { at, before: middle(this.pitches.slice(-3).filter((m) => m !== null)) }];
        this.struck = { at, sure: 0, read: false };
        this.opening = false;
      });
      tracker.push(step, (frame) => {
        const note = this.hear(frame);
        if (!note) return;
        this.ringing = note.midi;
        this.unbroken = true;
        this.opening = false;
        onNote(note);
      });
    }
  }

  private hear(frame: PitchFrame): HeardNote | null {
    const steady = this.steady.push(frame);
    this.follow(frame);
    const struck = this.hearStruck(frame);
    if (struck) return struck;

    if (!steady.stable) {
      if (steady.reason === 'too-much-abstention') this.opening = false;
      return null;
    }
    const pitch = steady.medianMidiFloat!, from = frame.time - GUITAR.windowSec, note = this.named(pitch, from);
    if (!note || note.midi === this.ringing) return null;
    const bent = this.unbroken && this.ringing !== null && Math.abs(note.midi - this.ringing) <= BEND_SEMITONES;
    if ((!bent && agreed(this.pitches, LEGATO_FRAMES, this.legatoCents()) === null) || this.realNotes(pitch, from) || this.isClick(pitch)) return null;
    if (this.opening) {
      this.ringing = note.midi;
      return null;
    }
    // It grew where its pitch settled, or else at an earlier attack that no note has claimed. An attack makes one note.
    const starts = this.unclaimed.filter(({ at }) => at <= from + GUITAR.windowSec / 2 && frame.time - at <= CLAIM_SEC);
    const start = starts.length ? starts.map(({ at }) => ({ at, pitch, rise: this.riseOf(pitch, at), needs: NEW_DB })).reduce(most) : null;
    if (!bent && this.riseOf(pitch, from - 0.02) < NEW_DB) {
      if (!start || start.rise < NEW_DB) return null;
    } else if (!start || !this.struck) return bent && this.on?.midi === note.midi ? { ...note, at: this.on.at } : note;
    this.claim();
    return { ...note, at: start.at };
  }

  /** Take in one more frame. */
  private follow({ midiFloat: pitch, rms, time }: PitchFrame): void {
    const was = this.pitches[this.pitches.length - 1] ?? null;
    this.pitches.push(pitch);
    this.levels.push(rms);
    if (this.pitches.length > LEGATO_OF) {
      this.pitches.shift();
      this.levels.shift();
    }
    if (pitch === null || was === null || Math.abs(pitch - was) * 100 > BEND_STEP_CENTS) this.unbroken = false;
    const note = pitch === null ? null : this.named(pitch, time);
    if (pitch === null || (note && note.midi !== this.on?.midi)) this.on = note;
  }

  /** How far apart the pitches of a held note may be, cents: noise moves them by its share of the sound. */
  private legatoCents(): number {
    const overRoom = middle([...this.levels])! / this.tracker.roomRms;
    return Math.min(LEGATO_NOISY_CENTS, LEGATO_CENTS * Math.max(1, CLEAR_OF_ROOM / overRoom));
  }

  private claim(): void {
    this.struck = null;
    this.unclaimed = [];
  }

  /** The note the last attack started, once enough frames agree on it. */
  private hearStruck({ time, confidence }: PitchFrame): HeardNote | null {
    const { struck } = this;
    if (!struck || time < struck.at + SETTLE_SEC) return null;
    if (time > struck.at + STRUCK_WITHIN_SEC) {
      this.struck = null;
      return null;
    }
    struck.sure = confidence >= STRUCK_CONFIDENCE ? struck.sure + 1 : 0;
    if (struck.sure < STRUCK_FRAMES) return null;
    const last = this.pitches.slice(-STRUCK_FRAMES), again = agreed(last, STRUCK_FRAMES, AGAIN_CENTS);
    const heard = agreed(last, STRUCK_FRAMES, STRUCK_CENTS) ?? (again !== null && this.struckNote(again, 0)?.midi === this.ringing ? again : null);
    if (heard === null || this.isClick(heard) || this.inDoubt(heard)) return null;
    const { at, pitch, rise, needs } = this.grewMost(heard), note = this.struckNote(pitch, at);
    if (!struck.read && rise >= NEW_DB) {
      struck.read = true;
      this.readTuning(pitch);
    }
    if (!note || rise < (note.midi === this.ringing ? NEW_DB : needs)) return null;
    this.claim();
    return note;
  }

  /** Where `pitch` grew most: at the last attack or one close to it, or if it did not grow there at an earlier one. A click may come before the note is named. */
  private grewMost(pitch: number): Growth {
    const starts = this.unclaimed, last = starts[starts.length - 1]!.at;
    const among = (some: Start[]): Growth => some.map((start) => this.growth(pitch, start)).reduce(most);
    const close = among(starts.filter(({ at }) => last - at < TOGETHER_SEC));
    return close.rise < NEW_DB ? among(starts) : close;
  }

  private growth(pitch: number, { at, before }: Start): Growth {
    // Of the notes really ringing, the one just struck is the one that grew.
    const real = this.realNotes(pitch, at);
    if (real) return real.map((own) => ({ at, pitch: own, rise: this.riseOf(own, at), needs: 1 })).reduce(most);
    const same = before !== undefined && Math.abs(before - pitch) < SAME_NOTE;
    return { at, pitch, rise: this.riseOf(pitch, at, same ? before : pitch), needs: 0 };
  }

  /** Whether `pitch` is now only what the tones of the app's click share. */
  private isClick(pitch: number): boolean {
    const { clickHz, riseWindow } = this, hz = midiToHz(pitch, this.a4), start = this.fed - riseWindow.length;
    const power = (at: number): number => this.power(start, riseWindow, at), click = Math.max(0, ...clickHz.map(power));
    for (let h = 1; h <= 10 && hz * h < 6000; h++) {
      if (!this.nearClick(hz * h) && power(hz * h) >= click * CLICK_SHARE) return false;
    }
    return true;
  }

  /** `pitch` as a note, or null when it sits between two or is higher than a guitar goes. `tuning`: how far off the whole guitar is, cents. */
  private named(pitch: number, at: number, tuning = 0): HeardNote | null {
    const midi = Math.round(pitch - tuning / 100), cents = (pitch - midi) * 100;
    return Math.abs(cents - tuning) <= GUITAR.toleranceCents && midiToHz(midi, this.a4) < TRACKER_PRESETS.guitar.maxHz ? { midi, cents, at } : null;
  }

  /**
   * A struck pitch as a note: by the guitar's own tuning when the plain reading fails. Not for a held pitch: bent or shaken on a guitar tuned
   * sharp, that would swing between two names.
   */
  private struckNote(pitch: number, at: number): HeardNote | null {
    return this.named(pitch, at) ?? this.named(pitch, at, this.tuning);
  }

  /** Take one more struck pitch into the guitar's tuning, also one that sits between two notes: those say the most. */
  private readTuning(pitch: number): void {
    this.offsets = [...this.offsets, (pitch - Math.round(pitch)) * 100].slice(-TUNED_OF);
    // An average round the circle: 48 cents sharp and 48 flat are 4 apart, not 96.
    const angles = this.offsets.map((cents) => (cents / 100) * 2 * Math.PI), sum = (f: (a: number) => number) => angles.reduce((s, a) => s + f(a), 0) / angles.length;
    const x = sum(Math.cos), y = sum(Math.sin), cents = (Math.atan2(y, x) / (2 * Math.PI)) * 100;
    this.tuning = angles.length >= TUNED_FROM && Math.hypot(x, y) >= TUNED_AGREE && Math.abs(cents) <= TUNED_CENTS ? cents : 0;
  }

  /**
   * How much a note's audible partials grew across `at`, dB (their median). `was` is its pitch before `at`: read at one
   * pitch, a string that is only being shaken would seem to grow as its partials move into place. When the app's click
   * sounds at `at`, what it can have added to a partial does not count as growth, and where that decides it the median is
   * the lower one. A string picked just before the click has an attack of its own without the click in it: nothing is taken off there.
   */
  private riseOf(pitch: number, at: number, was = pitch): number {
    const window = this.riseWindow, hz = midiToHz(pitch, this.a4), hzWas = midiToHz(was, this.a4);
    const after = Math.round((at + 0.01) * this.sr), around = Math.round((at - 0.005) * this.sr), before = around - window.length;
    const clicking = this.clicksAt(around, after, hz), partials: { now: number; then: number; spilled: boolean }[] = [];
    for (let h = 1; h <= 6 && hz * h < 5000; h++) {
      if (clicking && this.nearClick(hz * h)) continue;
      const old = this.power(before, window, hzWas * h), spill = clicking ? SPILL_MARGIN * this.spillAt(after, hz * h) : 0;
      partials.push({ now: this.power(after, window, hz * h), then: Math.max(old, spill), spilled: spill > old });
    }
    const top = Math.max(...partials.map((p) => p.now)), quiet = top * 1e-4 + 1e-9, audible = partials.filter((p) => p.now > top * AUDIBLE);
    return middle(audible.map((p) => db((p.now + quiet) / (p.then + quiet))), audible.some((p) => p.spilled)) ?? 0;
  }

  /** Does the app's click sound just after an attack on `hz`, from sample `after`, and does it already in the short window from sample `around`? */
  private clicksAt(around: number, after: number, hz: number): boolean {
    const spill = this.spillAt(after, hz);
    return spill > 0 && this.clickHz.some((tone) => {
      const click = this.power(after, this.riseWindow, tone);
      return click > CLICK_CLEAR * spill && this.power(around, this.attackWindow, tone) > CLICK_STARTED * click;
    });
  }

  private nearClick(hz: number): boolean {
    return this.clickHz.some((tone) => Math.abs(tone - hz) < CLICK_NEAR_HZ);
  }

  /** What the click's tones spill onto `hz`, in the window of the rise from sample `start`: read as far above the tones as `hz` is below them. */
  private spillAt(start: number, hz: number): number {
    const top = Math.max(...this.clickHz), mirrored = this.clickHz.map((tone) => top + Math.abs(tone - hz)).filter((f) => f < this.sr / 2);
    return Math.max(0, ...mirrored.map((f) => this.power(start, this.riseWindow, f)));
  }

  /** The notes really ringing when `pitch` is only the period they share, else null. */
  private realNotes(pitch: number, at: number): number[] | null {
    const hz = midiToHz(pitch, this.a4), partials = this.partialsOf(hz, Math.round((at + 0.01) * this.sr)), top = Math.max(...partials) + 1e-12;
    for (const [a, b] of SHARED) {
      if (!(partials[a]! > top * AUDIBLE_PAIR && partials[b]! > top * AUDIBLE_PAIR)) continue;
      const own = partials.reduce((best, p, h) => (h % a && h % b && p > partials[best]! ? h : best), 1), power = partials[own]! + 1e-12;
      if (db(power / top) >= (a === b ? NO_OWN_ONE_DB : NO_OWN_TWO_DB)) continue;
      if (a === b) return [pitch + 12 * Math.log2(a)];
      const old = this.power(Math.round((at - 0.005) * this.sr) - this.partialsWindow.length, this.partialsWindow, hz * own), click = this.nearClick(hz * a) && this.nearClick(hz * b);
      if (click || db(power / (old + top * 1e-4)) <= OWN_GREW_DB) return [a, b].map((h) => pitch + 12 * Math.log2(h));
    }
    return null;
  }

  /** Whether `pitch` may be no more than the thump under a string plucked higher up: see `THUMP_TIMES`. */
  private inDoubt(pitch: number): boolean {
    const hz = midiToHz(pitch, this.a4);
    if (hz > THUMP_HZ) return false;
    const partials = this.partialsOf(hz, this.fed - this.partialsWindow.length), top = Math.max(...partials);
    for (let times = 2; times <= THUMP_TIMES; times++) {
      if (partials[times]! > top * AUDIBLE_PAIR && partials.every((p, h) => h < 3 || h % times === 0 || p < top * 10 ** (THUMP_DB / 10))) return true;
    }
    return false;
  }

  /** The power of the first ten partials of `hz`, from index 1, in the audio from sample `start`. */
  private partialsOf(hz: number, start: number): number[] {
    const partials = [0];
    for (let h = 1; h <= 10 && hz * h < 6000; h++) partials.push(this.power(start, this.partialsWindow, hz * h));
    return partials;
  }

  /** Power at `hz` in one window of the audio from sample `start` (Goertzel's algorithm); 0 before the first sample. */
  private power(start: number, window: Float64Array, hz: number): number {
    if (start < 0) return 0;
    const { audio } = this, turn = 2 * Math.cos((2 * Math.PI * hz) / this.sr);
    let a = 0, b = 0;
    for (let i = 0, k = start % audio.length; i < window.length; i++, k = k + 1 === audio.length ? 0 : k + 1) {
      const next = audio[k]! * window[i]! + turn * a - b;
      b = a;
      a = next;
    }
    return a * a + b * b - turn * a * b;
  }
}
