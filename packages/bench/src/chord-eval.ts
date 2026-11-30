/** Frame-level chord scoring against GuitarSet *instructed* chords (vocabulary: maj, min, 7). */
import type { ChordEvent, ChordQuality } from 'ear-engine';
import type { ChordSeg, Excerpt } from './data.js';

const PC: Record<string, number> = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
export interface TruthChord { root: number; quality: ChordQuality }
/** Returns null for chords outside the scored vocabulary (e.g. hdim7): those frames are excluded and counted separately. */
export function parseTruth(label: string): TruthChord | 'N' | null {
  if (label === 'N') return 'N';
  const m = /^([A-G][#b]?):([^/(]*)/.exec(label);
  if (!m) return null;
  const q = m[2]!;
  const quality: ChordQuality | null = q === 'maj' ? 'maj' : q === 'min' ? 'min' : q === '7' ? '7' : null;
  return quality ? { root: PC[m[1]!]!, quality } : null;
}
export function truthAt(segs: ChordSeg[], t: number): string | null {
  for (const s of segs) if (t >= s.start && t < s.end) return s.label;
  return null;
}

export interface ChordScore {
  frames: number; oov: number; scored: number;
  correct: number; rootCorrect: number; abstained: number; correctAnswered: number; answered: number;
  /** (confidence, correct) for answered frames, for calibration. */
  conf: Array<[number, number]>;
  /** events segments matching the truth chord / total scored segments handled at frame level only */
}
export const emptyChord = (): ChordScore => ({ frames: 0, oov: 0, scored: 0, correct: 0, rootCorrect: 0, abstained: 0, correctAnswered: 0, answered: 0, conf: [] });

export function scoreChords(e: Excerpt, events: ChordEvent[], stepSec = 0.1): ChordScore {
  const s = emptyChord();
  for (let t = stepSec / 2; t < e.durationSec; t += stepSec) {
    s.frames++;
    const tl = truthAt(e.chords.instructed, t);
    const tr = tl === null ? null : parseTruth(tl);
    if (tr === null || tr === 'N') { s.oov++; continue; }
    s.scored++;
    const ev = events.find((x) => t >= x.start && t < x.end);
    if (!ev || ev.abstain) { s.abstained++; continue; }
    s.answered++;
    const ok = ev.root === tr.root && ev.quality === tr.quality;
    if (ok) { s.correct++; s.correctAnswered++; }
    if (ev.root === tr.root) s.rootCorrect++;
    s.conf.push([ev.confidence, ok ? 1 : 0]);
  }
  return s;
}
export function addChord(a: ChordScore, b: ChordScore): ChordScore {
  return {
    frames: a.frames + b.frames, oov: a.oov + b.oov, scored: a.scored + b.scored, correct: a.correct + b.correct, rootCorrect: a.rootCorrect + b.rootCorrect,
    abstained: a.abstained + b.abstained, correctAnswered: a.correctAnswered + b.correctAnswered, answered: a.answered + b.answered, conf: [...a.conf, ...b.conf],
  };
}
/** Expected calibration error with 10 equal-width bins over answered frames. */
export function ece(conf: Array<[number, number]>): number | null {
  if (!conf.length) return null;
  let tot = 0;
  for (let b = 0; b < 10; b++) {
    const bin = conf.filter(([c]) => (b === 9 ? c >= 0.9 : c >= b / 10 && c < (b + 1) / 10));
    if (!bin.length) continue;
    const acc = bin.reduce((a, [, k]) => a + k, 0) / bin.length, cf = bin.reduce((a, [c]) => a + c, 0) / bin.length;
    tot += (bin.length / conf.length) * Math.abs(acc - cf);
  }
  return tot;
}
export function summariseChord(s: ChordScore) {
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return {
    scoredFrames: s.scored, oovFrames: s.oov,
    chordAcc: r3(s.correct / s.scored), rootAcc: r3(s.rootCorrect / Math.max(1, s.answered)),
    coverage: r3(s.answered / s.scored), accWhenAnswered: r3(s.correctAnswered / Math.max(1, s.answered)),
    ece: ece(s.conf) === null ? null : r3(ece(s.conf)!),
  };
}
