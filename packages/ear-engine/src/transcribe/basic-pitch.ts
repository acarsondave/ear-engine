import {
  CONTOUR_BINS_PER_SEMITONE, DEFAULT_DECODE_PARAMS, FFT_HOP, FRAMES_PER_WINDOW, MIDI_OFFSET, N_CONTOUR_BINS,
  N_NOTE_BINS, OVERLAP_FRAMES, SAMPLE_RATE, WINDOW_SAMPLES, decodeNotes, modelFramesToTime,
  type DecodeParams, type ModelOutput,
} from './decode.js';
import { resample } from '../audio/resample.js';
import { refineNotes, refinedContour, type ContourOptions, type RefineOptions } from './refine.js';
import {
  EVENT_SCHEMA, type AbstainEvent, type EngineEvent, type ModelProvenance, type PitchClassFrame,
  type PitchedNoteEvent, type TranscriptionResult,
} from '../events.js';

/** Pinned model identity. `loadNodeRuntime` refuses other bytes unless told to allow them. */
export const BASIC_PITCH_MODEL: ModelProvenance = {
  name: 'basic-pitch icassp_2022 nmp.onnx',
  sha256: '2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec',
  licence: 'Apache-2.0 (code + model file as published in spotify/basic-pitch; training-data terms not separately cleared)',
  sourceCommit: 'fa5997af0a8210982619003269994a1be25eddf3',
};

/** Anything that can run the Basic Pitch network on one window. ONNX Runtime (node/web) adapters implement this. */
export interface BasicPitchRuntime {
  /** `window` holds WINDOW_SAMPLES (43844) samples at 22.05 kHz. Returns FRAMES_PER_WINDOW rows. */
  run(window: Float32Array): Promise<{ note: Float32Array; onset: Float32Array; contour: Float32Array }>;
  readonly description: string;
}

/**
 * Parameter bundles. `upstream` = Basic Pitch's own decoder defaults (parity-tested against the Python code).
 * `guitar` = values chosen on the GuitarSet dev players (player-disjoint from the held-out players that confirm them):
 * no melodia trick, higher onset threshold, shorter min note, tight end-of-note tolerance, octave-partial suppression,
 * and a sub-bin contour with the fitted -27.4 cent bias correction. Numbers: README / docs/DECISIONS.md.
 */
export type Profile = 'upstream' | 'guitar';
export const GUITAR_PROFILE: { decode: Partial<DecodeParams>; refine: RefineOptions; contour: ContourOptions } = {
  decode: { onsetThreshold: 0.6, frameThreshold: 0.3, minNoteLen: 7, energyTol: 3, melodiaTrick: false },
  refine: { harmonics: { intervals: [12, 24], ratio: 0.8, onsetTolFrames: 6, minOverlap: 0.3 } },
  contour: { biasCents: -27.4, interpolate: true },
};

export interface TranscribeOptions extends Partial<DecodeParams> {
  /** Parameter bundle; explicit options below override it. Default 'upstream'. */
  profile?: Profile;
  /** Extra post-processing steps (merged over the profile's). */
  refine?: RefineOptions;
  /** Sub-bin contour + fitted bias (replaces `contourOffsetBins` when set). */
  contour?: ContourOptions;
  /** Drop notes whose confidence is below this. Default 0 (keep everything; filter downstream). */
  minConfidence?: number;
  /**
   * Added to contour bins before converting to cents. 0 = upstream behaviour. -1 applies the
   * "minus one bin" correction from research experiment E1 (a ~33 cent upward bias was measured on
   * synthetic tones and two vocal clips). Experimental: not a validated general fix.
   */
  contourOffsetBins?: number;
  /** Emit pitch-class frames every N seconds (0 = off). Default 0. */
  chromaStepSec?: number;
  /** Emit `silence` abstain events for quiet stretches at least this long (s). 0 = off. Default 0.5. */
  silenceMinSec?: number;
  /** Silence threshold, RMS. Default 1e-4 (-80 dBFS). */
  silenceRms?: number;
  /** Model identity to record in provenance. */
  model?: ModelProvenance;
}

/** Run the network over the whole signal with upstream's overlapping-window schedule and unwrap. */
export async function runBasicPitch(audio22k: Float32Array, runtime: BasicPitchRuntime): Promise<ModelOutput> {
  const overlapLen = OVERLAP_FRAMES * FFT_HOP;
  const hop = WINDOW_SAMPLES - overlapLen;
  const padded = new Float32Array(overlapLen / 2 + audio22k.length);
  padded.set(audio22k, overlapLen / 2);
  const keep = FRAMES_PER_WINDOW - OVERLAP_FRAMES;
  const nWin = Math.ceil(padded.length / hop);
  const note = new Float32Array(nWin * keep * N_NOTE_BINS);
  const onset = new Float32Array(nWin * keep * N_NOTE_BINS);
  const contour = new Float32Array(nWin * keep * N_CONTOUR_BINS);
  const half = OVERLAP_FRAMES / 2;
  for (let w = 0; w < nWin; w++) {
    const win = new Float32Array(WINDOW_SAMPLES); // zero padded tail
    win.set(padded.subarray(w * hop, w * hop + WINDOW_SAMPLES));
    const r = await runtime.run(win);
    note.set(r.note.subarray(half * N_NOTE_BINS, (half + keep) * N_NOTE_BINS), w * keep * N_NOTE_BINS);
    onset.set(r.onset.subarray(half * N_NOTE_BINS, (half + keep) * N_NOTE_BINS), w * keep * N_NOTE_BINS);
    contour.set(r.contour.subarray(half * N_CONTOUR_BINS, (half + keep) * N_CONTOUR_BINS), w * keep * N_CONTOUR_BINS);
  }
  // trim exactly as upstream unwrap_output (pinned commit): int(len / hop * frames_per_window)
  const nFrames = Math.min(nWin * keep, Math.floor((audio22k.length / hop) * keep));
  return {
    nFrames,
    note: note.subarray(0, nFrames * N_NOTE_BINS),
    onset: onset.subarray(0, nFrames * N_NOTE_BINS),
    contour: contour.subarray(0, nFrames * N_CONTOUR_BINS),
  };
}

export function notesToEvents(raw: ReturnType<typeof decodeNotes>, nFrames: number, opts: TranscribeOptions = {}, out?: ModelOutput): PitchedNoteEvent[] {
  const t = modelFramesToTime(nFrames);
  const offsetBins = opts.contourOffsetBins ?? 0;
  const minConf = opts.minConfidence ?? 0;
  const events: PitchedNoteEvent[] = [];
  for (const n of raw) {
    if (n.amplitude < minConf) continue;
    const onset = t[n.startFrame]!;
    const offset = t[Math.min(n.endFrame, nFrames - 1)]!;
    const len = n.endFrame - n.startFrame;
    const fine = opts.contour && out ? refinedContour(out, n, opts.contour) : null;
    events.push({
      kind: 'note',
      onset,
      offset,
      midi: n.midi,
      contour: {
        startTime: onset,
        hopSec: len > 1 ? (offset - onset) / len : FFT_HOP / SAMPLE_RATE,
        cents: fine ? Array.from(fine) : Array.from(n.bends, (b) => ((b + offsetBins) * 100) / CONTOUR_BINS_PER_SEMITONE),
        quantisationCents: fine ? null : 100 / CONTOUR_BINS_PER_SEMITONE,
      },
      confidence: n.amplitude,
      confidenceKind: 'model-activation',
      source: 'basic-pitch-onnx',
    });
  }
  return events;
}

/** Fold the note-activation posteriorgram into 12 pitch classes at a coarse step. No chord labels in M0. */
export function chromaFrames(out: ModelOutput, stepSec: number): PitchClassFrame[] {
  const t = modelFramesToTime(out.nFrames);
  const frames: PitchClassFrame[] = [];
  const step = Math.max(1, Math.round(stepSec / (FFT_HOP / SAMPLE_RATE)));
  for (let i = 0; i < out.nFrames; i += step) {
    const chroma = new Array<number>(12).fill(0);
    for (let f = 0; f < N_NOTE_BINS; f++) chroma[(f + MIDI_OFFSET) % 12]! += out.note[i * N_NOTE_BINS + f]!;
    const peak = Math.max(...chroma);
    const quiet = peak < 0.3;
    frames.push({
      kind: 'pitch-class',
      time: t[i]!,
      chroma: quiet ? chroma.map(() => 0) : chroma.map((c) => c / peak),
      label: null,
      confidence: Math.min(1, peak),
      confidenceKind: 'chroma-peak',
      abstain: quiet ? 'silence' : null,
      source: 'basic-pitch-onnx-fold',
    });
  }
  return frames;
}

export function silenceEvents(x: Float32Array, sr: number, minSec: number, rmsThreshold: number): AbstainEvent[] {
  const blk = Math.max(1, Math.round(sr * 0.1));
  const events: AbstainEvent[] = [];
  let runStart = -1;
  const nBlocks = Math.ceil(x.length / blk);
  for (let b = 0; b <= nBlocks; b++) {
    let quiet = false;
    if (b < nBlocks) {
      let s = 0;
      const end = Math.min(x.length, (b + 1) * blk);
      for (let i = b * blk; i < end; i++) s += x[i]! * x[i]!;
      quiet = Math.sqrt(s / (end - b * blk)) < rmsThreshold;
    }
    if (quiet && runStart < 0) runStart = b;
    if (!quiet && runStart >= 0) {
      const start = (runStart * blk) / sr;
      const end = Math.min(x.length, b * blk) / sr;
      if (end - start >= minSec) events.push({ kind: 'abstain', start, end, reason: 'silence', source: 'level-gate@0' });
      runStart = -1;
    }
  }
  return events;
}

/**
 * Polyphonic transcription of a whole mono signal (any sample rate; resampled to 22.05 kHz).
 * Offline: the network needs full 2 s windows, so this is "near-real-time by chunks", not a
 * causal streaming transcriber (see README, M0 limits).
 */
export async function transcribe(
  mono: Float32Array,
  sampleRate: number,
  runtime: BasicPitchRuntime,
  opts: TranscribeOptions = {},
): Promise<TranscriptionResult> {
  const notesLog: string[] = [];
  const duration = mono.length / sampleRate;
  const model = opts.model ?? BASIC_PITCH_MODEL;
  const prof = opts.profile === 'guitar' ? GUITAR_PROFILE : null;
  const params: DecodeParams = { ...DEFAULT_DECODE_PARAMS, ...prof?.decode };
  const refine: RefineOptions = { ...prof?.refine, ...opts.refine };
  const contour = opts.contour ?? prof?.contour;
  for (const k of ['onsetThreshold', 'frameThreshold', 'minNoteLen', 'inferOnsets', 'melodiaTrick', 'energyTol', 'minFreqHz', 'maxFreqHz'] as const)
    if (opts[k] !== undefined) (params as unknown as Record<string, unknown>)[k] = opts[k];

  const result = (events: EngineEvent[]): TranscriptionResult => ({
    schema: EVENT_SCHEMA,
    durationSec: duration,
    inputSampleRate: sampleRate,
    analysisSampleRate: SAMPLE_RATE,
    events,
    provenance: {
      engine: 'ear-engine M1',
      model,
      runtime: runtime.description,
      params: {
        ...params, profile: opts.profile ?? 'upstream', contourOffsetBins: opts.contourOffsetBins ?? 0, minConfidence: opts.minConfidence ?? 0,
        ...(contour ? { contourBiasCents: contour.biasCents, contourInterpolate: contour.interpolate } : {}),
        ...(refine.harmonics ? { harmonicRatio: refine.harmonics.ratio } : {}),
      } as Record<string, number | boolean | string>,
      notes: notesLog,
    },
  });

  if (duration < 0.25) {
    notesLog.push('input shorter than 0.25 s: no analysis attempted');
    return result([{ kind: 'abstain', start: 0, end: duration, reason: 'too-short', source: 'input-gate@0' }]);
  }
  const x = sampleRate === SAMPLE_RATE ? mono : resample(mono, sampleRate, SAMPLE_RATE);
  if (sampleRate !== SAMPLE_RATE)
    notesLog.push(`resampled ${sampleRate} -> ${SAMPLE_RATE} Hz with ear-engine windowed-sinc (not librosa/soxr)`);
  const out = await runBasicPitch(x, runtime);
  const raw = refineNotes(decodeNotes(out, params), out, null, refine);
  const events: EngineEvent[] = notesToEvents(raw, out.nFrames, { ...opts, contour }, out);
  if ((opts.silenceMinSec ?? 0.5) > 0) events.push(...silenceEvents(x, SAMPLE_RATE, opts.silenceMinSec ?? 0.5, opts.silenceRms ?? 1e-4));
  if ((opts.chromaStepSec ?? 0) > 0) events.push(...chromaFrames(out, opts.chromaStepSec!));
  const start = (e: EngineEvent) => (e.kind === 'abstain' ? e.start : e.kind === 'note' ? e.onset : e.time);
  events.sort((a, b) => start(a) - start(b));
  return result(events);
}
