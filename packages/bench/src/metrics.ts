/**
 * Scoring primitives, following mir_eval's transcription/onset/chord conventions
 * (Raffel et al. 2014; transcription.py, onset.py). One-to-one maximum-cardinality matching,
 * not greedy-nearest, so strummed clusters are not penalised by matching order.
 */
export interface Note { onset: number; offset: number; midi: number }
export interface Counts { tp: number; fp: number; fn: number }

/** Maximum bipartite matching via augmenting paths (Kuhn). adj[i] = candidate right nodes of left node i. */
export function maxMatching(nLeft: number, nRight: number, adj: number[][]): Array<[number, number]> {
  const matchR = new Int32Array(nRight).fill(-1);
  const tryAugment = (u: number, seen: Uint8Array): boolean => {
    for (const v of adj[u]!) {
      if (seen[v]) continue;
      seen[v] = 1;
      if (matchR[v] < 0 || tryAugment(matchR[v]!, seen)) { matchR[v] = u; return true; }
    }
    return false;
  };
  for (let u = 0; u < nLeft; u++) tryAugment(u, new Uint8Array(nRight));
  const out: Array<[number, number]> = [];
  for (let v = 0; v < nRight; v++) if (matchR[v]! >= 0) out.push([matchR[v]!, v]);
  return out;
}

export interface NoteMatchOptions {
  onsetTolSec?: number; // default 0.05
  pitchTolCents?: number; // default 50
  /** Require offset within max(offsetMinTolSec, offsetRatio * refDuration). */
  useOffset?: boolean;
  offsetRatio?: number; // 0.2
  offsetMinTolSec?: number; // 0.05
}

/** Pitch of `ref` may be fractional MIDI; `est` is compared as its nominal MIDI (cents = 100 * semitones). */
export function matchNotes(ref: Note[], est: Note[], o: NoteMatchOptions = {}): { counts: Counts; pairs: Array<[number, number]> } {
  const onsetTol = o.onsetTolSec ?? 0.05, pitchTol = (o.pitchTolCents ?? 50) / 100;
  const ratio = o.offsetRatio ?? 0.2, minTol = o.offsetMinTolSec ?? 0.05;
  const adj: number[][] = ref.map((r) => {
    const c: number[] = [];
    est.forEach((e, j) => {
      if (Math.abs(r.onset - e.onset) > onsetTol) return;
      if (Math.abs(r.midi - e.midi) > pitchTol) return;
      if (o.useOffset && Math.abs(r.offset - e.offset) > Math.max(minTol, ratio * (r.offset - r.onset))) return;
      c.push(j);
    });
    return c;
  });
  const pairs = maxMatching(ref.length, est.length, adj);
  return { counts: { tp: pairs.length, fp: est.length - pairs.length, fn: ref.length - pairs.length }, pairs };
}

/** Event-time matching (mir_eval.onset): window +-tol. */
export function matchTimes(ref: number[], est: number[], tol = 0.05): Counts {
  const adj = ref.map((r) => { const c: number[] = []; est.forEach((e, j) => { if (Math.abs(r - e) <= tol) c.push(j); }); return c; });
  const n = maxMatching(ref.length, est.length, adj).length;
  return { tp: n, fp: est.length - n, fn: ref.length - n };
}

/** Merge times closer than `gap` to the first of their cluster (strummed chords are one musical event). */
export function clusterTimes(times: number[], gap: number): number[] {
  const t = [...times].sort((a, b) => a - b), out: number[] = [];
  for (const x of t) if (!out.length || x - out[out.length - 1]! > gap) out.push(x);
  return out;
}

export const addCounts = (a: Counts, b: Counts): Counts => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn });
export const zeroCounts = (): Counts => ({ tp: 0, fp: 0, fn: 0 });
export function prf(c: Counts): { precision: number; recall: number; f1: number } {
  const p = c.tp + c.fp ? c.tp / (c.tp + c.fp) : 0, r = c.tp + c.fn ? c.tp / (c.tp + c.fn) : 0;
  return { precision: p, recall: r, f1: p + r ? (2 * p * r) / (p + r) : 0 };
}
export const median = (x: number[]): number | null => (x.length ? [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)]! : null);
export const r3 = (v: number | null): number | null => (v === null ? null : Math.round(v * 1000) / 1000);
