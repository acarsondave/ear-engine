import type { EngineEvent, PitchFrame } from '../events.js';
import { YinPitchTracker, type YinOptions } from './yin.js';
import { NoteSegmenter, type SegmenterOptions } from './segmenter.js';
import { EnergyOnsetDetector } from './onset.js';

export interface MonophonicStreamOptions extends YinOptions {
  segmenter?: SegmenterOptions;
  /** Also emit unpitched onsets. Default true. */
  onsets?: boolean;
}

/** YIN + note segmentation + onset detection behind one push() call. */
export class MonophonicStream {
  readonly tracker: YinPitchTracker;
  private readonly seg: NoteSegmenter;
  private readonly onset: EnergyOnsetDetector | null;

  constructor(opts: MonophonicStreamOptions) {
    this.tracker = new YinPitchTracker(opts);
    this.seg = new NoteSegmenter(opts.segmenter);
    this.onset = opts.onsets === false ? null : new EnergyOnsetDetector({ sampleRate: opts.sampleRate });
  }

  /** Returns frames (copies) and events completed by this chunk. */
  push(chunk: Float32Array): { frames: PitchFrame[]; events: EngineEvent[] } {
    const events: EngineEvent[] = [];
    const frames = this.tracker.pushCollect(chunk);
    for (const f of frames) events.push(...this.seg.push(f));
    if (this.onset) events.push(...this.onset.push(chunk));
    return { frames, events };
  }

  flush(): EngineEvent[] {
    return this.seg.flush();
  }
}
