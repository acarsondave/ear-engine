/**
 * TypeScript port of the note decoding in Spotify's Basic Pitch (Apache-2.0):
 * `output_to_notes_polyphonic`, `get_infered_onsets`, `get_pitch_bends`, `model_frames_to_time`
 * from basic_pitch/note_creation.py at commit fa5997af0a8210982619003269994a1be25eddf3.
 * See NOTICE. Behaviour is checked against the Python code in test/parity.test.ts.
 *
 * Deviations from upstream (all deliberate, listed so nobody is surprised):
 *  1. Silence: upstream divides by max(frame_diff)=0 -> NaN; here the inferred-onset term is zero.
 *  2. Output notes are sorted by (onset, midi); upstream returns them in decode order.
 *  3. Pitch-bend sampling is kept in contour bins (1/3 semitone) exactly as upstream; the cents
 *     conversion and the optional one-bin offset live in basic-pitch.ts, not here.
 */

export const SAMPLE_RATE = 22050;
export const FFT_HOP = 256;
export const N_NOTE_BINS = 88;
export const CONTOUR_BINS_PER_SEMITONE = 3;
export const N_CONTOUR_BINS = N_NOTE_BINS * CONTOUR_BINS_PER_SEMITONE;
export const MIDI_OFFSET = 21;
export const WINDOW_SAMPLES = SAMPLE_RATE * 2 - FFT_HOP; // 43844
export const FRAMES_PER_WINDOW = Math.floor(SAMPLE_RATE / FFT_HOP) * 2; // 172
export const OVERLAP_FRAMES = 30;
const MAGIC_ALIGNMENT_OFFSET = 0.0018;

/** Row-major matrices: value (t, f) at t * cols + f. */
export interface ModelOutput {
  nFrames: number;
  note: Float32Array; // nFrames x 88
  onset: Float32Array; // nFrames x 88
  contour: Float32Array; // nFrames x 264
}

export interface DecodeParams {
  onsetThreshold: number;
  frameThreshold: number;
  /** Minimum note length in model frames (11 = 127.7 ms). */
  minNoteLen: number;
  inferOnsets: boolean;
  melodiaTrick: boolean;
  energyTol: number;
  minFreqHz?: number;
  maxFreqHz?: number;
}

export const DEFAULT_DECODE_PARAMS: DecodeParams = {
  onsetThreshold: 0.5,
  frameThreshold: 0.3,
  minNoteLen: 11,
  inferOnsets: true,
  melodiaTrick: true,
  energyTol: 11,
};

export interface RawNote {
  startFrame: number;
  endFrame: number;
  midi: number;
  amplitude: number;
  /** Onset-head value (after inferred-onset fusion) at the start frame; 0 for notes found by the melodia trick (no onset peak). */
  onsetStrength: number;
  /** Per-frame pitch bend in contour bins (1/3 semitone) relative to the note's own bin. */
  bends: Int32Array;
}

export function modelFramesToTime(nFrames: number): Float64Array {
  const times = new Float64Array(nFrames);
  const annotNFrames = Math.floor(SAMPLE_RATE / FFT_HOP) * 2;
  const windowOffset = (FFT_HOP / SAMPLE_RATE) * (annotNFrames - WINDOW_SAMPLES / FFT_HOP) + MAGIC_ALIGNMENT_OFFSET;
  for (let i = 0; i < nFrames; i++) {
    const original = (i * FFT_HOP) / SAMPLE_RATE;
    times[i] = original - windowOffset * Math.floor(i / annotNFrames);
  }
  return times;
}

function hzToMidiRounded(hz: number): number {
  return Math.round(69 + 12 * Math.log2(hz / 440));
}

export function decodeNotes(out: ModelOutput, p: DecodeParams = DEFAULT_DECODE_PARAMS): RawNote[] {
  const T = out.nFrames;
  const F = N_NOTE_BINS;
  const frames = Float32Array.from(out.note);
  let onsets: Float32Array = Float32Array.from(out.onset);

  // constrain_frequency
  const minIdx = p.minFreqHz !== undefined ? hzToMidiRounded(p.minFreqHz) - MIDI_OFFSET : 0;
  const maxIdx = p.maxFreqHz !== undefined ? hzToMidiRounded(p.maxFreqHz) - MIDI_OFFSET : F;
  for (let t = 0; t < T; t++)
    for (let f = 0; f < F; f++)
      if (f < minIdx || f >= maxIdx) {
        onsets[t * F + f] = 0;
        frames[t * F + f] = 0;
      }

  if (p.inferOnsets) onsets = inferredOnsets(onsets, frames, T);

  // onset peaks: strict local maxima along time (edges excluded, as scipy argrelmax mode='clip')
  const onsetList: Array<[number, number]> = [];
  for (let t = 1; t < T - 1; t++)
    for (let f = 0; f < F; f++) {
      const v = onsets[t * F + f]!;
      if (v > onsets[(t - 1) * F + f]! && v > onsets[(t + 1) * F + f]! && v >= p.onsetThreshold) onsetList.push([t, f]);
    }
  onsetList.reverse(); // upstream walks backwards in time (row-major order reversed)

  const remaining = Float32Array.from(frames);
  const notes: Array<{ s: number; e: number; f: number; amp: number; on: number }> = [];
  const zeroNeighbours = (t: number, f: number) => {
    remaining[t * F + f] = 0;
    if (f < F - 1) remaining[t * F + f + 1] = 0;
    if (f > 0) remaining[t * F + f - 1] = 0;
  };

  for (const [start, f] of onsetList) {
    if (start >= T - 1) continue;
    let i = start + 1;
    let k = 0;
    while (i < T - 1 && k < p.energyTol) {
      if (remaining[i * F + f]! < p.frameThreshold) k++;
      else k = 0;
      i++;
    }
    i -= k;
    if (i - start <= p.minNoteLen) continue;
    for (let t = start; t < i; t++) zeroNeighbours(t, f);
    let sum = 0;
    for (let t = start; t < i; t++) sum += frames[t * F + f]!;
    notes.push({ s: start, e: i, f, amp: sum / (i - start), on: onsets[start * F + f]! });
  }

  if (p.melodiaTrick) {
    for (;;) {
      let max = -Infinity, arg = -1;
      for (let j = 0; j < remaining.length; j++)
        if (remaining[j]! > max) {
          max = remaining[j]!;
          arg = j;
        }
      if (!(max > p.frameThreshold)) break;
      const iMid = Math.floor(arg / F);
      const f = arg % F;
      remaining[iMid * F + f] = 0;

      let i = iMid + 1;
      let k = 0;
      while (i < T - 1 && k < p.energyTol) {
        if (remaining[i * F + f]! < p.frameThreshold) k++;
        else k = 0;
        zeroNeighbours(i, f);
        i++;
      }
      const iEnd = i - 1 - k;

      i = iMid - 1;
      k = 0;
      while (i > 0 && k < p.energyTol) {
        if (remaining[i * F + f]! < p.frameThreshold) k++;
        else k = 0;
        zeroNeighbours(i, f);
        i--;
      }
      const iStart = i + 1 + k;
      if (iEnd - iStart <= p.minNoteLen) continue;
      let sum = 0;
      for (let t = iStart; t < iEnd; t++) sum += frames[t * F + f]!;
      notes.push({ s: iStart, e: iEnd, f, amp: sum / (iEnd - iStart), on: 0 });
    }
  }

  return notes
    .map((n) => ({
      startFrame: n.s,
      endFrame: n.e,
      midi: n.f + MIDI_OFFSET,
      amplitude: n.amp,
      onsetStrength: n.on,
      bends: pitchBends(out.contour, n.s, n.e, n.f + MIDI_OFFSET),
    }))
    .sort((a, b) => a.startFrame - b.startFrame || a.midi - b.midi);
}

/** get_infered_onsets with n_diff = 2. */
function inferredOnsets(onsets: Float32Array, frames: Float32Array, T: number): Float32Array {
  const F = N_NOTE_BINS;
  const diff = new Float32Array(T * F);
  let maxDiff = 0;
  let maxOnset = -Infinity;
  for (let j = 0; j < onsets.length; j++) if (onsets[j]! > maxOnset) maxOnset = onsets[j]!;
  for (let t = 0; t < T; t++)
    for (let f = 0; f < F; f++) {
      const cur = frames[t * F + f]!;
      const d1 = cur - (t >= 1 ? frames[(t - 1) * F + f]! : 0);
      const d2 = cur - (t >= 2 ? frames[(t - 2) * F + f]! : 0);
      let m = Math.min(d1, d2);
      if (m < 0 || t < 2) m = 0;
      diff[t * F + f] = m;
      if (m > maxDiff) maxDiff = m;
    }
  const res = new Float32Array(onsets.length);
  const scale = maxDiff > 0 ? maxOnset / maxDiff : 0; // deviation 1: silence -> no inferred onsets
  for (let j = 0; j < res.length; j++) res[j] = Math.max(onsets[j]!, diff[j]! * scale);
  return res;
}

/** get_pitch_bends with n_bins_tolerance = 25. */
function pitchBends(contour: Float32Array, start: number, end: number, midi: number): Int32Array {
  const TOL = 25;
  const WIN = TOL * 2 + 1;
  const gauss = new Float64Array(WIN);
  for (let i = 0; i < WIN; i++) gauss[i] = Math.exp(-0.5 * ((i - (WIN - 1) / 2) / 5) ** 2);
  const freqIdx = Math.round((midi - MIDI_OFFSET) * CONTOUR_BINS_PER_SEMITONE);
  const freqStart = Math.max(freqIdx - TOL, 0);
  const freqEnd = Math.min(N_CONTOUR_BINS, freqIdx + TOL + 1);
  const gStart = Math.max(0, TOL - freqIdx);
  const pbShift = TOL - gStart;
  const bends = new Int32Array(end - start);
  for (let t = start; t < end; t++) {
    let best = -Infinity, arg = 0;
    for (let b = freqStart; b < freqEnd; b++) {
      const v = contour[t * N_CONTOUR_BINS + b]! * gauss[gStart + (b - freqStart)]!;
      if (v > best) {
        best = v;
        arg = b - freqStart;
      }
    }
    bends[t - start] = arg - pbShift;
  }
  return bends;
}
