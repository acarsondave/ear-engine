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

/** A live report may come this long before a note's labelled start and after its labelled end (label error, and the string's ring), seconds. */
const REPORT_EARLY_SEC = 0.1, REPORT_LATE_SEC = 0.15;
/** A listener may stamp a report with the attack or with the moment it was sure: up to this long after the start is equally good, seconds. */
const REPORT_SURE_SEC = 0.15;
/** A labelled note shorter than this is a pickup ghost or a passing slide: reporting it is fine, missing it is not counted. Seconds. */
const GHOST_SEC = 0.1;

export interface ReportScore {
  /** Notes long enough to count, and how many of them were reported. */
  played: number; heard: number;
  /** Those at the same pitch as the note played before them, and how many of these were reported. */
  repeats: number; repeatsHeard: number;
  /** Reports of a note already reported, and of a note nobody was playing. */
  again: number; wrong: number;
  /** [note, report] for each note heard: its first report. */
  pairs: Array<[number, number]>;
}

/** Score a live note listener. Each report is about the one note it fits best: a real one before a ghost, one not reported yet, then the nearest start. */
export function scoreReports(ref: Note[], reports: readonly { at: number; midi: number }[]): ReportScore {
  const ghost = ref.map((n) => n.offset - n.onset < GHOST_SEC), first = new Map<number, number>();
  let again = 0, wrong = 0;
  reports.forEach((r, j) => {
    let best = -1, bestFit: number[] = [];
    ref.forEach((n, i) => {
      if (Math.round(n.midi) !== r.midi || r.at < n.onset - REPORT_EARLY_SEC || r.at > n.offset + REPORT_LATE_SEC) return;
      const after = r.at - n.onset;
      const fit = [ghost[i] ? 1 : 0, first.has(i) ? 1 : 0, after < 0 ? -after : Math.max(0, after - REPORT_SURE_SEC), Math.abs(after)];
      if (best < 0 || fit.reduce((d, v, k) => d || v - bestFit[k]!, 0) < 0) { best = i; bestFit = fit; }
    });
    if (best < 0) wrong++;
    else if (!first.has(best)) first.set(best, j);
    else if (!ghost[best]) again++;
  });
  const pairs = [...first].filter(([i]) => !ghost[i]);
  const played = ref.map((_, i) => i).filter((i) => !ghost[i]).sort((a, b) => ref[a]!.onset - ref[b]!.onset);
  const repeats = played.filter((i, k) => k > 0 && Math.round(ref[i]!.midi) === Math.round(ref[played[k - 1]!]!.midi));
  return { played: played.length, heard: pairs.length, repeats: repeats.length, repeatsHeard: repeats.filter((i) => first.has(i)).length, again, wrong, pairs };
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
