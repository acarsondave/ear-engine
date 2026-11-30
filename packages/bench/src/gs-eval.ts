/** GuitarSet scoring: notes (onset-only / onset+offset), onsets, contour bias, per split and per kind. */
import { clusterTimes, addCounts, matchNotes, matchTimes, median, prf, zeroCounts, type Counts, type Note } from './metrics.js';
import type { Excerpt } from './data.js';

export interface EstNote extends Note { contourCentsMean?: number | null }
export interface NoteSystemResult { notes: EstNote[]; onsets?: number[] }

export interface GroupScore {
  nExcerpts: number; refNotes: number; estNotes: number;
  noteOnset: Counts; noteOnsetOffset: Counts; onsets: Counts;
  /** signed cents error of est contour mean vs ref fractional pitch, for onset-matched notes (nominal pitch matched). */
  centsErr: number[];
}
export const emptyGroup = (): GroupScore => ({ nExcerpts: 0, refNotes: 0, estNotes: 0, noteOnset: zeroCounts(), noteOnsetOffset: zeroCounts(), onsets: zeroCounts(), centsErr: [] });

export function scoreExcerpt(e: Excerpt, r: NoteSystemResult): GroupScore {
  const g = emptyGroup();
  g.nExcerpts = 1; g.refNotes = e.notes.length; g.estNotes = r.notes.length;
  const a = matchNotes(e.notes, r.notes);
  g.noteOnset = a.counts;
  g.noteOnsetOffset = matchNotes(e.notes, r.notes, { useOffset: true }).counts;
  for (const [ri, ej] of a.pairs) {
    const c = r.notes[ej]!.contourCentsMean;
    if (c !== null && c !== undefined) g.centsErr.push(r.notes[ej]!.midi * 100 + c - e.notes[ri]!.midi * 100);
  }
  const refOn = refOnsets(e);
  const estOn = clusterTimes(r.onsets ?? r.notes.map((n) => n.onset), ONSET_CLUSTER_SEC);
  g.onsets = matchTimes(refOn, estOn, 0.05);
  return g;
}
/** Strummed chords are one musical event: ref onsets (all strings) closer than this are merged. */
export const ONSET_CLUSTER_SEC = 0.03;
export const refOnsets = (e: Excerpt): number[] => clusterTimes(e.notes.map((n) => n.onset), ONSET_CLUSTER_SEC);

export function addGroup(a: GroupScore, b: GroupScore): GroupScore {
  return {
    nExcerpts: a.nExcerpts + b.nExcerpts, refNotes: a.refNotes + b.refNotes, estNotes: a.estNotes + b.estNotes,
    noteOnset: addCounts(a.noteOnset, b.noteOnset), noteOnsetOffset: addCounts(a.noteOnsetOffset, b.noteOnsetOffset),
    onsets: addCounts(a.onsets, b.onsets), centsErr: [...a.centsErr, ...b.centsErr],
  };
}
export function summarise(g: GroupScore) {
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const n = prf(g.noteOnset), no = prf(g.noteOnsetOffset), o = prf(g.onsets);
  return {
    n: g.nExcerpts, refNotes: g.refNotes, estNotes: g.estNotes,
    noteP: r3(n.precision), noteR: r3(n.recall), noteF1: r3(n.f1), noteOffF1: r3(no.f1),
    onsetP: r3(o.precision), onsetR: r3(o.recall), onsetF1: r3(o.f1),
    medianCentsErr: g.centsErr.length ? Math.round((median(g.centsErr) ?? 0) * 10) / 10 : null,
  };
}
