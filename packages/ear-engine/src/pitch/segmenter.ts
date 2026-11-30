import type { PitchFrame, PitchedNoteEvent } from '../events.js';

export interface SegmenterOptions {
  /** Consecutive consistent voiced frames needed to open a note. Default 3. */
  minFrames?: number;
  /** Consecutive non-matching frames that close a note. Default 3. */
  releaseFrames?: number;
  /** A voiced frame further than this from the note centre does not belong to it. Default 70 cents. */
  splitCents?: number;
  source?: string;
}

/**
 * Turns monophonic PitchFrames into PitchedNoteEvents. Onset/offset resolution is one analysis
 * hop (see YinPitchTracker.hop). The note's `midi` is the rounded median pitch; the cents
 * contour keeps the deviation, so a bend or vibrato is not flattened into one number.
 * Re-attacks of the same pitch with no gap are NOT split (needs an onset cue; known limitation).
 */
export class NoteSegmenter {
  private readonly minFrames: number;
  private readonly releaseFrames: number;
  private readonly splitCents: number;
  private readonly source: string;
  private cand: PitchFrame[] = [];
  private open: PitchFrame[] | null = null;
  private miss = 0;
  private lastFrameDt = 0;
  private lastTime = 0;

  constructor(opts: SegmenterOptions = {}) {
    this.minFrames = opts.minFrames ?? 3;
    this.releaseFrames = opts.releaseFrames ?? 3;
    this.splitCents = opts.splitCents ?? 70;
    this.source = opts.source ?? 'yin@0';
  }

  /** Feed one frame (copied). Returns notes that finished on this frame. */
  push(frame: PitchFrame): PitchedNoteEvent[] {
    const done: PitchedNoteEvent[] = [];
    const f = { ...frame };
    if (this.lastTime > 0) this.lastFrameDt = f.time - this.lastTime;
    this.lastTime = f.time;
    const voiced = f.abstain === null && f.midiFloat !== null;

    if (this.open) {
      const centre = median(this.open.map((x) => x.midiFloat!));
      if (voiced && Math.abs(f.midiFloat! - centre) * 100 <= this.splitCents) {
        this.open.push(f);
        this.miss = 0;
        return done;
      }
      this.miss++;
      if (this.miss < this.releaseFrames) return done;
      done.push(this.finish(this.open));
      this.open = null;
      this.miss = 0;
      this.cand = [];
      // fall through: this frame may start the next candidate
    }
    if (!voiced) {
      this.cand = [];
      return done;
    }
    if (this.cand.length > 0) {
      const centre = median(this.cand.map((x) => x.midiFloat!));
      if (Math.abs(f.midiFloat! - centre) * 100 > this.splitCents) this.cand = [];
    }
    this.cand.push(f);
    if (this.cand.length >= this.minFrames) {
      this.open = this.cand;
      this.cand = [];
      this.miss = 0;
    }
    return done;
  }

  /** The note currently sounding (offset: null), if any. */
  current(): PitchedNoteEvent | null {
    if (!this.open) return null;
    const n = this.finish(this.open);
    n.offset = null;
    return n;
  }

  /** End of stream: close any open note. */
  flush(): PitchedNoteEvent[] {
    const out: PitchedNoteEvent[] = [];
    if (this.open) out.push(this.finish(this.open));
    this.open = null;
    this.cand = [];
    this.miss = 0;
    return out;
  }

  private finish(frames: PitchFrame[]): PitchedNoteEvent {
    const midi = Math.round(median(frames.map((x) => x.midiFloat!)));
    const dt = this.lastFrameDt > 0 ? this.lastFrameDt : 0.01;
    return {
      kind: 'note',
      onset: frames[0]!.time,
      offset: frames[frames.length - 1]!.time,
      midi,
      contour: {
        startTime: frames[0]!.time,
        hopSec: dt,
        cents: frames.map((x) => (x.midiFloat! - midi) * 100),
        quantisationCents: null,
      },
      confidence: frames.reduce((s, x) => s + x.confidence, 0) / frames.length,
      confidenceKind: 'periodicity',
      source: this.source,
    };
  }
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}
