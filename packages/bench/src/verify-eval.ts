/** Scoring + fitting for the chord-verification bench. */
import { StrumDecider, featuresFor, spellChord, targetFromName, type ChordTarget, type StrumVerdict, type VerifyModels, type VerifyOptions, GUITAR_SHAPES } from 'ear-engine';
import type { Item } from './verify-corpus.js';
import { median } from './metrics.js';

const ROOT_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const PC_VOCAB: ChordTarget[] = ROOT_NAMES.flatMap((r) => ['', 'm', '7'].map((q) => withOptionalFifth(targetFromName(r + q, { anyVoicing: true }))));
function withOptionalFifth(t: ChordTarget): ChordTarget {
  return { ...t, optionalPcs: t.pcs.length > 2 ? [t.pcs[2]!] : [] };
}
const VOICED_VOCAB: ChordTarget[] = Object.keys(GUITAR_SHAPES).map((n) => targetFromName(n));

const subset = (a: number[], b: number[]): boolean => a.every((x) => b.includes(x));
/** sup: target needs tones the played chord lacks (Em played, Em7 asked). sub: target is contained in what was played (E played, E5 asked). */
export type Rel = 'same' | 'sup' | 'sub' | 'far';
export function relation(truthPcs: number[], other: number[]): Rel {
  if (subset(truthPcs, other) && subset(other, truthPcs)) return 'same';
  if (subset(truthPcs, other)) return 'sup';
  if (subset(other, truthPcs)) return 'sub';
  return 'far';
}

export type Mode = 'voicing' | 'pc';
export interface Scenario { target: ChordTarget; rel: Rel; isTruth: boolean }

/** Targets a strum is scored against. voicing mode: shaped chords with their string pitches; pc mode: any voicing. */
export function scenarios(it: Item, mode: Mode, vocabNames?: readonly string[]): Scenario[] {
  const out: Scenario[] = [];
  const voiced = mode === 'voicing' && it.src === 'synth';
  const vocab = voiced ? VOICED_VOCAB : PC_VOCAB;
  for (const t of vocab) {
    if (vocabNames && !vocabNames.includes(t.name)) continue;
    const rel = relation(it.truth.pcs, t.pcs);
    if (rel === 'same') {
      if (voiced) { if (t.name === it.truth.name) out.push({ target: t, rel, isTruth: true }); }
      else if (t.root === it.truth.root) out.push({ target: t, rel, isTruth: true });
      continue;
    }
    out.push({ target: t, rel, isTruth: false });
  }
  if (!out.some((s) => s.isTruth)) {
    const sp = spellChord(it.truth.name.includes(':') ? 'C' : it.truth.name);
    void sp;
    out.push({ target: voiced ? targetFromName(it.truth.name) : { name: it.truth.name, pcs: it.truth.pcs, root: it.truth.root, optionalPcs: it.truth.name.endsWith('hdim7') ? [] : [it.truth.pcs[2]!] }, rel: 'same', isTruth: true });
  }
  return out;
}

export function decide(it: Item, target: ChordTarget, models: VerifyModels, vo: VerifyOptions = {}): StrumVerdict | null {
  if (!it.ev.length) return null;
  const d = new StrumDecider(target, { ...vo, models });
  for (const ev of it.ev) { const v = d.add(ev); if (v) return v; }
  return d.finish();
}

// ---------- logistic fit
export interface Row { x: number[]; yIdentity: number; yAccept: number; w: number }
export function rowsFor(items: Item[], mode: Mode, posWeight = 1, nearWeight = 1): Row[] {
  const rows: Row[] = [];
  for (const it of items) {
    if (!it.ev.length) continue;
    for (const sc of scenarios(it, mode)) {
      for (const ev of it.ev) {
        if (ev.weak) continue;
        const { f } = featuresFor(ev.act, ev.residual, ev.noiseShare, sc.target, ev.chroma);
        const yI = sc.isTruth ? 1 : 0;
        const complete = it.dropped.length === 0;
        rows.push({ x: f, yIdentity: yI, yAccept: sc.isTruth && complete ? 1 : 0, w: sc.isTruth ? posWeight : sc.rel === 'sup' ? nearWeight : 1 });
      }
    }
  }
  return rows;
}

export function fitLogistic(rows: Array<{ x: number[]; y: number; w: number }>, l2 = 1e-2, iters = 40): number[] {
  const d = rows[0]!.x.length;
  const wts = new Array<number>(d).fill(0);
  // Newton / IRLS
  for (let it = 0; it < iters; it++) {
    const g = new Array<number>(d).fill(0);
    const H = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    for (const r of rows) {
      let z = 0;
      for (let i = 0; i < d; i++) z += wts[i]! * r.x[i]!;
      const p = 1 / (1 + Math.exp(-z));
      const e = r.w * (p - r.y), h = r.w * p * (1 - p) + 1e-9;
      for (let i = 0; i < d; i++) { g[i] += e * r.x[i]!; for (let j = 0; j < d; j++) H[i]![j] += h * r.x[i]! * r.x[j]!; }
    }
    for (let i = 1; i < d; i++) { g[i] += l2 * wts[i]!; H[i]![i] += l2; }
    const dx = solve(H, g);
    let step = 0;
    for (let i = 0; i < d; i++) { wts[i] -= dx[i]!; step = Math.max(step, Math.abs(dx[i]!)); }
    if (step < 1e-6) break;
  }
  return wts;
}
function solve(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    [M[c], M[p]] = [M[p]!, M[c]!];
    const piv = M[c]![c]! || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r]![c]! / piv; for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!; }
  }
  return M.map((r, i) => r[n]! / (r[i]! || 1e-12));
}

// ---------- scoring
export interface Score {
  mode: Mode;
  nStrums: number; nDetected: number;
  /** true target, complete strums */
  accept: number; acceptOfDetected: number; unclear: number; rejectTrue: number; nPos: number;
  /** wrong-chord strums accepted: far / near */
  faFar: number; faSup: number; faSub: number; nFar: number; nSup: number; nSub: number;
  latMedMs: number | null; latP90Ms: number | null;
  onsetMedAbsMs: number | null; onsetP90AbsMs: number | null;
  /** per-string diagnosis on synthetic strums with dropped strings (voicing mode) */
  strP: number | null; strR: number | null; strTP: number; strFP: number; strFN: number;
  /** complete shapes wrongly called partial */
  partialOnComplete: number;
}
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const q = (v: number[], p: number): number | null => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };

export function scoreEngine(items: Item[], mode: Mode, models: VerifyModels, vo: VerifyOptions = {}, vocabNames?: readonly string[]): Score {
  let nPos = 0, acc = 0, unc = 0, rej = 0, faF = 0, faSup = 0, faSub = 0, nF = 0, nSup = 0, nSub = 0, nDet = 0, tp = 0, fp = 0, fn = 0, partialBad = 0, nComplete = 0;
  const lat: number[] = [], onsetAbs: number[] = [];
  for (const it of items) {
    if (it.onsetErr !== null) { nDet++; onsetAbs.push(Math.abs(it.onsetErr) * 1000); }
    const scs = scenarios(it, mode, vocabNames);
    const complete = it.dropped.length === 0;
    for (const sc of scs) {
      const v = decide(it, sc.target, models, vo);
      if (sc.isTruth) {
        if (!complete) {
          if (mode === 'voicing' && v) {
            const flagged = new Set(v.missing);
            for (const m of it.dropped) { if (flagged.has(m)) tp++; else fn++; }
            for (const m of flagged) if (!it.dropped.includes(m)) fp++;
          }
          continue;
        }
        nPos++; nComplete++;
        if (!v) continue; // never detected
        if (v.verdict === 'accept') { acc++; lat.push(v.latencySec * 1000); }
        else if (v.verdict === 'unclear') unc++;
        else { rej++; if (v.verdict === 'partial') partialBad++; }
        if (mode === 'voicing' && v.verdict !== 'unclear') for (const m of v.missing) { fp++; void m; }
      } else {
        if (sc.rel === 'far') nF++; else if (sc.rel === 'sup') nSup++; else nSub++;
        if (v && v.verdict === 'accept') { if (sc.rel === 'far') faF++; else if (sc.rel === 'sup') faSup++; else faSub++; }
      }
    }
  }
  void nComplete;
  return {
    mode, nStrums: items.length, nDetected: nDet, nPos,
    accept: r3(acc / Math.max(1, nPos)), acceptOfDetected: r3(acc / Math.max(1, items.filter((i) => i.ev.length && i.dropped.length === 0).length)),
    unclear: r3(unc / Math.max(1, nPos)), rejectTrue: r3(rej / Math.max(1, nPos)),
    faFar: r3(faF / Math.max(1, nF)), faSup: r3(faSup / Math.max(1, nSup)), faSub: r3(faSub / Math.max(1, nSub)), nFar: nF, nSup, nSub,
    latMedMs: median(lat) === null ? null : Math.round(median(lat)!), latP90Ms: q(lat, 0.9) === null ? null : Math.round(q(lat, 0.9)!),
    onsetMedAbsMs: onsetAbs.length ? Math.round(median(onsetAbs)!) : null, onsetP90AbsMs: q(onsetAbs, 0.9) === null ? null : Math.round(q(onsetAbs, 0.9)!),
    strP: tp + fp ? r3(tp / (tp + fp)) : null, strR: tp + fn ? r3(tp / (tp + fn)) : null, strTP: tp, strFP: fp, strFN: fn,
    partialOnComplete: partialBad,
  } as Score;
}
