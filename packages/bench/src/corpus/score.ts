/**
 * Runs a verifier over a built case and turns its events into per-strum outcomes against ground truth.
 *
 * Ground-truth class of a strum against the target in force at its onset (pitch classes of what actually rang):
 *  - ok:       every string of the target voicing rings (buzz-free, player tuning error <= 25 c), nothing else
 *  - degraded: right chord tones but not the full voicing (a muted string, a buzz, 30 c off, extra inversion note, partial up-strum,
 *              ambiguous real-audio label); reported, never counted as an accept/false-accept
 *  - wrong:    a sounded pitch class outside the target or a required (non-fifth) chord tone missing
 */
import { ChordVerifier, targetFromName, type ChordTarget, type VerifyEvent } from 'ear-engine';
import type { Built, TargetEvent, TruthStrum } from './types.js';

export type Cls = 'ok' | 'degraded' | 'wrong';
export interface VerifierLike { push(x: Float32Array): VerifyEvent[]; flush(): VerifyEvent[]; setTarget(t: ChordTarget | null): void }
export type VerifierFactory = (a: { sampleRate: number; target: ChordTarget; pool: ChordTarget[] }) => VerifierLike;
export const defaultFactory: VerifierFactory = (a) => new ChordVerifier({ sampleRate: a.sampleRate, target: a.target, pool: a.pool });

const pcOf = (m: number): number => ((Math.round(m) % 12) + 12) % 12;
/** EAR_TARGET=pc: any-voicing targets (what Daily Fret passes); default: the known open shape with its voicing. */
export const targetOf = (e: { name: string; capo: number }): ChordTarget => targetFromName(e.name, { capo: e.capo, anyVoicing: process.env.EAR_TARGET === 'pc' });
/** Ground truth is always judged against the full voicing, whatever the verifier was told. */
const truthTargetOf = (e: { name: string; capo: number }): ChordTarget => targetFromName(e.name, { capo: e.capo });

export function targetAt(targets: TargetEvent[], t: number): TargetEvent {
  let cur = targets[0]!;
  for (const e of targets) if (e.t <= t + 1e-9) cur = e; else break;
  return cur;
}

export function soundedMidis(s: TruthStrum): number[] {
  if (s.notes) return s.notes;
  return (s.strings ?? []).filter((x) => x.state === 'ring' || x.state === 'buzz').map((x) => x.midi + x.cents / 100);
}
export function classify(s: TruthStrum, tg: ChordTarget): Cls {
  const midis = soundedMidis(s);
  const pcs = new Set(midis.map(pcOf));
  if (!pcs.size) return 'wrong';
  if (s.notes) { // real audio: labels are the truth; impure strums are ambiguous, never "wrong"
    return s.pure ? 'ok' : 'degraded';
  }
  const fifth = (tg.root + 7) % 12;
  const required = tg.pcs.filter((p) => !(p === fifth && tg.pcs.length >= 3));
  const foreign = [...pcs].some((p) => !tg.pcs.includes(p));
  if (foreign || required.some((p) => !pcs.has(p))) return 'wrong';
  const strs = s.strings!;
  const voic = tg.voicing ? new Set(tg.voicing) : null;
  const full = voic
    ? strs.every((x) => (x.state === 'ring' ? voic.has(Math.round(x.midi)) : x.state === 'skipped')) && [...voic].every((m) => strs.some((x) => x.state === 'ring' && Math.round(x.midi) === m))
    : true;
  const tuned = strs.every((x) => x.state !== 'ring' || Math.abs(x.cents) <= 25);
  return full && tuned ? 'ok' : 'degraded';
}

/** truth: target-voicing pitches that do not ring in the strum (muted, skipped, buzz-free substitute, wrong note) */
export function truthMissing(s: TruthStrum, tg: ChordTarget): number[] {
  if (!tg.voicing || !s.strings) return [];
  const ringing = s.strings.filter((x) => x.state === 'ring').map((x) => x.midi + x.cents / 100);
  return tg.voicing.filter((m) => !ringing.some((x) => Math.abs(x - m) < 0.7));
}

export type Outcome = 'accept' | 'partial' | 'reject' | 'unclear' | 'none';
export interface StrumRec {
  case: string; family: string; sub: string; i: number; t: number; label: string; target: string; capo: number;
  cls: Cls; tag: string; scored: boolean; note?: string;
  outcome: Outcome; conf: number | null; latency: number | null; reason: string | null; source: string | null;
  onsetErr: number | null; stale: boolean; extraAccepts: number;
  /** per-string: truth-missing vs predicted-missing midis (null = not evaluated) */
  strTP: number; strFP: number; strFN: number;
}
export interface CaseResult {
  id: string; family: string; sub: string; seed: number; durSec: number; cpuMs: number; fs: number;
  strums: StrumRec[];
  /** accept events (all), matched to an ok strum for the first time, duplicates, and phantoms (no ok strum) */
  accepts: number; trueOk: number; hits: number; dup: number; phantom: number;
  phantomTimes: number[]; meta: Record<string, unknown>; counts: boolean;
}

const CHUNK = 512;
export function runVerifier(b: Built, factory: VerifierFactory): { events: VerifyEvent[]; cpuMs: number } {
  // rivals are transposed by the capo of the drill, like Daily Fret's pool (EAR_POOL=legacy: capo-unaware names, the m3-corpus behaviour)
  const poolCapo = process.env.EAR_POOL === 'legacy' ? 0 : b.targets[0]!.capo;
  const poolT = b.pool.map((n) => targetFromName(n, { anyVoicing: true, capo: poolCapo }));
  const first = targetOf(b.targets[0]!);
  const v = factory({ sampleRate: b.fs, target: first, pool: poolT });
  const tgt = (e: TargetEvent): ChordTarget | null => (e.name ? targetOf(e) : null);
  const events: VerifyEvent[] = [];
  let ti = 1;
  const t0 = performance.now();
  for (let i = 0; i < b.audio.length; i += CHUNK) {
    const tNow = i / b.fs;
    while (ti < b.targets.length && b.targets[ti]!.t <= tNow) { v.setTarget(tgt(b.targets[ti++]!)); }
    events.push(...v.push(b.audio.subarray(i, Math.min(b.audio.length, i + CHUNK))));
  }
  events.push(...v.flush());
  return { events, cpuMs: performance.now() - t0 };
}

type VerdictEv = Extract<VerifyEvent, { type: 'verdict' }>;

export function scoreCase(b: Built, events: VerifyEvent[], cpuMs: number): CaseResult {
  const verdicts = events.filter((e): e is VerdictEv => e.type === 'verdict');
  const truth = b.truth;
  const used = new Set<number>();
  const match = new Map<number, number>(); // truth idx -> verdict idx
  // strikes: global greedy nearest
  const pairs: Array<{ ti: number; vi: number; d: number }> = [];
  verdicts.forEach((v, vi) => { if (v.source !== 'strike') return; truth.forEach((s, ti) => { const tol = Math.min(0.25, 0.5 * s.gap); const d = Math.abs(v.onsetTime - s.t); if (d <= tol) pairs.push({ ti, vi, d }); }); });
  pairs.sort((a, b2) => a.d - b2.d);
  for (const p of pairs) if (!match.has(p.ti) && !used.has(p.vi)) { match.set(p.ti, p.vi); used.add(p.vi); }
  // sustain verdicts fill strums with no strike verdict
  verdicts.forEach((v, vi) => {
    if (used.has(vi) || v.source !== 'sustain') return;
    const ti = truth.findIndex((s, k) => !match.has(k) && v.onsetTime >= s.t - 0.05 && v.onsetTime <= s.t + Math.max(0.4, s.gap));
    if (ti >= 0) { match.set(ti, vi); used.add(vi); }
  });
  // remaining verdicts attach to the nearest strum window as extras (accepts) or are stray
  const extraFor = new Map<number, number>();
  const strayAccepts: VerdictEv[] = [];
  verdicts.forEach((v, vi) => {
    if (used.has(vi)) return;
    const ti = truth.findIndex((s) => v.onsetTime >= s.t - 0.05 && v.onsetTime <= s.t + Math.max(0.4, s.gap));
    if (ti >= 0 && match.has(ti)) { if (v.verdict === 'accept') extraFor.set(ti, (extraFor.get(ti) ?? 0) + 1); } else if (v.verdict === 'accept') strayAccepts.push(v);
  });

  const strums: StrumRec[] = [];
  const strayCounts = b.spec.family !== 'real-comp'; // GuitarSet's strum annotations are incomplete: unmatched strikes there are not provable phantoms
  let trueOk = 0, hits = 0, dup = 0, phantom = strayCounts ? strayAccepts.length : 0;
  const phantomTimes = strayCounts ? strayAccepts.map((v) => v.time) : [];
  truth.forEach((s, i) => {
    const tgEv = targetAt(b.targets, s.t);
    const tg = truthTargetOf(tgEv);
    const cls = classify(s, tg);
    const vi = match.get(i);
    const v = vi !== undefined ? verdicts[vi]! : null;
    const ex = extraFor.get(i) ?? 0;
    let tp = 0, fp = 0, fn = 0;
    if (v && s.strings && s.label === tgEv.name && s.capo === tgEv.capo && tg.voicing && v.strings.length) {
      const tm = truthMissing(s, tg), pm = v.missing;
      tp = pm.filter((m) => tm.includes(m)).length; fp = pm.length - tp; fn = tm.filter((m) => !pm.includes(m)).length;
    }
    strums.push({
      case: b.spec.id, family: b.spec.family, sub: s.sub, i, t: s.t, label: s.label, target: tgEv.name, capo: s.capo, cls, tag: s.tag, scored: s.scored, note: s.note,
      outcome: v ? v.verdict : 'none', conf: v ? v.confidence : null, latency: v ? v.time - s.t : null, reason: v ? v.reason : null, source: v ? v.source : null,
      onsetErr: v && v.source === 'strike' ? v.onsetTime - s.t : null, stale: !!v && v.target !== tgEv.name, extraAccepts: ex,
      strTP: tp, strFP: fp, strFN: fn,
    });
    const acc = (v && v.verdict === 'accept' ? 1 : 0) + ex;
    if (cls === 'ok' && s.scored) { trueOk++; if (acc) { hits++; dup += acc - 1; } } else if (s.scored && cls === 'wrong') phantom += acc;
  });
  const accepts = verdicts.filter((v) => v.verdict === 'accept').length;
  return { id: b.spec.id, family: b.spec.family, sub: b.spec.sub, seed: b.spec.seed, durSec: b.durSec, cpuMs, fs: b.fs, strums, accepts, trueOk, hits, dup, phantom, phantomTimes, meta: b.meta, counts: b.counts };
}
