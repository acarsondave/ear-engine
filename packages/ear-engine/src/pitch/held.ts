import { CHECK_PROFILES, StableNoteDetector } from '../checks.js';
import type { PitchFrame } from '../events.js';
import { PitchTracker } from './tracker.js';

/** Who made a held note. 'unsure' is a real answer: a far, noisy microphone hides the difference. */
export type MadeBy = 'voice' | 'string' | 'unsure';

export interface HeldNote {
  /** Its middle pitch so far, fractional MIDI. */
  midi: number;
  /** When it began, seconds from the first sample fed. */
  start: number;
  /** How long it has been held, seconds. */
  sec: number;
  by: MadeBy;
  /** 0 is surely a plucked string, 1 surely a voice. */
  voice: number;
}

export interface HeldState {
  time: number;
  /** The pitch right now, fractional MIDI; null when there is none to tell. */
  midi: number | null;
  rms: number;
  /** The note being held, or null. The same object grows while the note lasts. */
  note: Readonly<HeldNote> | null;
}

export interface HeldNotesOptions {
  sampleRate: number;
  /** Tuning reference, Hz. Default 440. */
  a4Hz?: number;
}

const { windowSec, maxSpreadCents, minVoicedFraction, minConfidence } = CHECK_PROFILES.voice;
/** The window and step the voice-or-string numbers below were measured with, seconds; another sample rate keeps the time, not the samples. */
const FRAME_SEC = 2048 / 48_000, HOP_SEC = 512 / 48_000;
/** Further than this from the held pitch, in semitones, is another note. */
const SAME_NOTE = 0.8;
/** A held note survives a gap this long, seconds: a wobble or a consonant is not its end. */
const GAP_SEC = 0.12;
/** A string struck again jumps by this much, dB, inside `STRUCK_SEC`. */
const STRUCK_DB = 5, STRUCK_SEC = 0.05;
/** The same, for a string struck on the pitch just sung. It takes more, because a voice has accents of its own. */
const OVER_VOICE_DB = 7;
/** The attack is skipped, then up to this much of the note is read to say who made it. */
const ATTACK_SEC = 0.05, READ_SEC = 0.35, LEAST_FRAMES = 14;
/**
 * A string's pitch is smooth from frame to frame and its level falls; a voice trembles by several cents. Logistic weights for the log of the median
 * step, the log of the median change of step (both in cents, +0.1) and the level's slope (20 dB a second). Fitted on VocalSet, Vocadito and MTG-QBH
 * singing against Guitar-TECHS notes on four microphones; docs/HELD-NOTES.md has the counts on singers and players left out of the fit.
 */
const W_STEP = 10.184, W_CHANGE = -7.708, W_SLOPE = 0.691, W_0 = -1.735;
const SURE = 0.9;

const median = (v: number[]) => {
  const s = v.sort((a, b) => a - b);
  return s[s.length >> 1]!;
};

/** The odds, as a logit, that these frames of one held note are a voice; null when they are too few. */
export function voiceLogit(frames: readonly Pick<PitchFrame, 'time' | 'midiFloat' | 'rms'>[]): number | null {
  if (frames.length < LEAST_FRAMES) return null;
  const steps = frames.slice(1).map((f, i) => (f.midiFloat! - frames[i]!.midiFloat!) * 100);
  const n = frames.length;
  const db = frames.map((f) => 20 * Math.log10(f.rms + 1e-7));
  const t0 = frames.reduce((s, f) => s + f.time, 0) / n, d0 = db.reduce((s, d) => s + d, 0) / n;
  let tt = 0, td = 0;
  frames.forEach((f, i) => { tt += (f.time - t0) ** 2; td += (f.time - t0) * (db[i]! - d0); });
  const slope = Math.max(-40, Math.min(40, td / tt)) / 20;
  const step = Math.log(median(steps.map(Math.abs)) + 0.1);
  const change = Math.log(median(steps.slice(1).map((s, i) => Math.abs(s - steps[i]!))) + 0.1);
  return W_STEP * step + W_CHANGE * change + W_SLOPE * slope + W_0;
}

/**
 * Streaming: the note being held, sung or played, and which of the two it is. For exercises that ask for both, such as singing a note and
 * then finding it on the guitar.
 *
 * - One note at a time. A voice and a string sounding together read as whichever is louder, or as nothing.
 * - Slides, wobbles and vibrato are let through; a note counts once it has been steady for a quarter of a second.
 * - Any block size; the result does not depend on it.
 */
export class HeldNotes {
  /**
   * Set it while a string is what is waited for: a string struck on the very pitch just sung is then a note of its own, as long as the level
   * rises. Leave it off while listening for singing, where the same rule would cut one sung note in two at an accent.
   */
  expectString = false;
  private readonly tracker: PitchTracker;
  private readonly steady = new StableNoteDetector({ windowSec, maxSpreadCents, minVoicedFraction, minConfidence });
  /** Pitched frames of the note, or of what may become one. */
  private frames: PitchFrame[] = [];
  private levels: { time: number; rms: number }[] = [];
  private note: HeldNote | null = null;
  private lastHeld = 0;
  private logits = 0;
  private reads = 0;

  constructor(o: HeldNotesOptions) {
    this.tracker = new PitchTracker({
      sampleRate: o.sampleRate, a4Hz: o.a4Hz ?? 440, algorithm: 'mpm', minHz: 60, maxHz: 1400,
      frameSize: Math.round(FRAME_SEC * o.sampleRate), hop: Math.round(HOP_SEC * o.sampleRate),
    });
  }

  reset(): void {
    this.tracker.reset();
    this.steady.reset();
    this.frames = [];
    this.levels = [];
    this.note = null;
  }

  push(samples: Float32Array, onFrame: (state: HeldState) => void): void {
    this.tracker.push(samples, (frame) => {
      this.take(frame);
      onFrame({ time: frame.time, midi: frame.midiFloat !== null && frame.confidence >= minConfidence ? frame.midiFloat : null, rms: frame.rms, note: this.note });
    });
  }

  private take(reused: Readonly<PitchFrame>): void {
    const frame = { ...reused };
    this.levels.push({ time: frame.time, rms: frame.rms });
    while (this.levels[0]!.time < frame.time - STRUCK_SEC) this.levels.shift();
    const rise = this.note?.by === 'string' ? STRUCK_DB : this.expectString ? OVER_VOICE_DB : Infinity;
    if (this.note && frame.rms > Math.min(...this.levels.map((l) => l.rms)) * 10 ** (rise / 20)) {
      this.note = null;
      this.frames = [];
      this.steady.reset();
    }
    const now = this.steady.push(frame);
    const pitch = now.stable ? now.medianMidiFloat! : null;
    if (this.note && pitch !== null && Math.abs(pitch - this.note.midi) >= SAME_NOTE) this.note = null;
    const near = pitch ?? this.note?.midi ?? null;
    if (frame.midiFloat !== null && frame.confidence >= minConfidence) this.frames.push(frame);
    if (!this.note) {
      while (this.frames.length && this.frames[0]!.time < frame.time - windowSec) this.frames.shift();
      if (pitch === null) return;
      this.frames = this.frames.filter((f) => Math.abs(f.midiFloat! - pitch) < SAME_NOTE);
      this.note = { midi: pitch, start: this.frames[0]?.time ?? frame.time, sec: 0, by: 'unsure', voice: 0.5 };
      this.logits = 0;
      this.reads = 0;
    } else if (near !== null && frame.midiFloat !== null && Math.abs(frame.midiFloat - near) >= SAME_NOTE) this.frames.pop();
    if (pitch !== null) this.lastHeld = frame.time;
    else if (frame.time - this.lastHeld > GAP_SEC) {
      this.note = null;
      return;
    }
    const note = this.note;
    if (pitch === null) return;
    note.sec = frame.time - note.start;
    note.midi = median(this.frames.map((f) => f.midiFloat!));
    const from = Math.max(note.start + ATTACK_SEC, frame.time - READ_SEC);
    const logit = voiceLogit(this.frames.filter((f) => f.time >= from));
    if (logit === null) return;
    this.logits += Math.max(-6, Math.min(6, logit));
    this.reads++;
    note.voice = 1 / (1 + Math.exp(-this.logits / this.reads));
    note.by = note.voice >= SURE ? 'voice' : note.voice <= 1 - SURE ? 'string' : 'unsure';
  }
}
