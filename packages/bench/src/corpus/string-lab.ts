/**
 * String-level veto lab/trainer data. Builds corpus cases from a TRAINING base seed (>=100), runs the listener, and for each strum computes
 * per-string features (strings.ts) against: the intended target (labels from synthetic per-string truth) and virtual one-fret-off targets
 * made from correctly played strums (label: that string wrong). Rows are written as JSONL (features only; no audio).
 *   node packages/bench/dist/src/corpus/string-lab.js collect --base 101 [--reps 1] [--family learner,synth] [--case sub] --out rows.jsonl
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringVeto, STRING_MODEL, extraCandidates, targetFromName, type ChordTarget, type StrumEvidence } from 'ear-engine';
import { runListener } from '../verify-data.js';
import { groupByOnset, matchEvidence } from '../verify-corpus.js';
import { buildCase, hash, listCases } from './scenarios.js';
import { targetAt } from './score.js';
import type { CaseSpec, TruthStrum } from './types.js';

export interface StrRow { kind: 'wrong' | 'extra'; f: number[]; y: number; cp: number; fam: string; sub: string; virt: boolean; string: number; midi: number; strum: string; side: number }
const arg = (n: string, d: string | null = null): string | null => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : d; };
const ZERO = { wrong: STRING_MODEL.wrong.map(() => 0), extra: STRING_MODEL.extra.map(() => 0) };

/** truth labels of a strum against its intended target: per voiced string 'ok' | 'wrong' | 'missing', per silent candidate 'extra'|'quiet' */
export function truthFor(s: TruthStrum, tg: ChordTarget): { voiced: Array<'ok' | 'wrong' | 'missing'>; extra: Map<number, boolean> } | null {
  if (!s.strings || !tg.voicing || !tg.strings) return null;
  const voiced = tg.voicing.map((p, k) => {
    const st = s.strings![tg.strings![k]!]!;
    if (st.state === 'skipped' || st.state === 'muted' || st.state === 'dead') return 'missing' as const;
    return Math.abs(st.midi + st.cents / 100 - p) < 0.7 ? ('ok' as const) : ('wrong' as const);
  });
  const extra = new Map<number, boolean>();
  for (const e of extraCandidates(tg)) { const st = s.strings[e.string]!; extra.set(e.string, st.state === 'ring' || st.state === 'buzz'); }
  return { voiced, extra };
}

export function rowsForStrum(veto: StringVeto, evs: StrumEvidence[], tg: ChordTarget, s: TruthStrum, fam: string, sub: string, key: string): StrRow[] {
  const out: StrRow[] = [];
  const tr = truthFor(s, tg);
  if (!tr) return out;
  const clean = tr.voiced.every((v) => v !== 'wrong') && [...tr.extra.values()].every((v) => !v);
  for (const ev of evs) {
    if (ev.weak || !ev.spec) continue;
    const a = veto.analyze(ev.spec, ev.specL!, tg);
    if (!a) continue;
    a.strings.forEach((st, k) => { if (tr.voiced[k] !== 'missing') out.push({ kind: 'wrong', f: st.f, y: tr.voiced[k] === 'wrong' ? 1 : 0, cp: ev.checkpoint, fam, sub, virt: false, string: st.string, midi: st.midi, strum: key, side: st.side }); });
    for (const e of a.extras) out.push({ kind: 'extra', f: e.f, y: tr.extra.get(e.string) ? 1 : 0, cp: ev.checkpoint, fam, sub, virt: false, string: e.string, midi: e.midi, strum: key, side: 0 });
    // virtual one-fret-off targets from a cleanly played, full strum (a deterministic ~40% of the (string, side) pairs per strum, to bound the work)
    if (clean && tr.voiced.every((v) => v === 'ok')) {
      const v0 = tg.voicing!;
      for (let k = 0; k < v0.length; k++) for (const sd of [-1, 1]) {
        if (v0.includes(v0[k]! + sd) || hash(`${key}|${k}|${sd}`) % 100 >= 40) continue;
        const vv = v0.slice(); vv[k] = v0[k]! + sd;
        const t2: ChordTarget = { ...tg, voicing: vv.slice().sort((x, y) => x - y), strings: tg.strings };
        // keep string order aligned with the sorted voicing
        const order = vv.map((m, i) => ({ m, st: tg.strings![i]! })).sort((x, y) => x.m - y.m);
        t2.voicing = order.map((o) => o.m); t2.strings = order.map((o) => o.st);
        const b = veto.analyze(ev.spec, ev.specL!, t2);
        if (!b) continue;
        b.strings.forEach((st) => { out.push({ kind: 'wrong', f: st.f, y: st.string === tg.strings![k] ? 1 : 0, cp: ev.checkpoint, fam, sub, virt: true, string: st.string, midi: st.midi, strum: key + `~${k}${sd}`, side: st.side }); });
      }
    }
  }
  return out;
}

export async function collectCase(spec: CaseSpec, veto: Map<number, StringVeto>): Promise<StrRow[]> {
  const b = await buildCase(spec);
  if (!b.truth.some((s) => s.strings)) return [];
  const groups = groupByOnset(runListener(b.audio, b.fs, {}));
  const used = new Set<number>();
  let v = veto.get(b.fs);
  const out: StrRow[] = [];
  for (const s of b.truth) {
    if (!s.strings) continue;
    const m = matchEvidence(groups, s.t, used, Math.min(0.25, 0.5 * s.gap));
    if (!m || !m.ev.length) continue;
    const te = targetAt(b.targets, s.t);
    if (!te.name || te.name !== s.label || te.capo !== s.capo) continue;
    if (!v) { const fsInt = b.fs / Math.max(1, Math.round(b.fs / 11000)); v = new StringVeto(fsInt, ZERO); veto.set(b.fs, v); }
    const tg = targetFromName(te.name, { capo: te.capo });
    out.push(...rowsForStrum(v, m.ev, tg, s, spec.family, s.sub, `${spec.id}@${s.t.toFixed(2)}`));
  }
  return out;
}

/** Extra training cases: many more wrong-finger and extra-open-string strums (all chords, capo 0-7), same builders as the corpus learner family. */
export function augSpecs(base: number, reps: number): CaseSpec[] {
  const out: CaseSpec[] = [];
  const mkSpec = (id: string, sub: string, params: Record<string, unknown>): CaseSpec => ({ id, family: 'learner', sub, seed: (hash(id) ^ Math.imul(base, 0x9e3779b1)) >>> 0, quick: false, params });
  const chords = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
  for (let r = 0; r < reps; r++) for (const c of chords) for (let capo = 0; capo <= 7; capo += 1) {
    if ((hash(`${c}${capo}${r}`) % 3) !== 0) continue;
    out.push(mkSpec(`learner/aug-wf/${c}-c${capo}-r${r}`, 'wrong-finger', { kind: 'wrongfinger', chord: c, faultCapo: capo }));
  }
  const free: Record<string, number> = { A: 1, Am: 1, C: 1, D: 2, Dm: 2 };
  for (let r = 0; r < reps; r++) for (const [c, nmax] of Object.entries(free)) for (let capo = 0; capo <= 7; capo++) for (let n = 1; n <= nmax; n++) {
    if ((hash(`x${c}${capo}${n}${r}`) % 2) !== 0) continue;
    out.push(mkSpec(`learner/aug-extra/${c}-c${capo}-n${n}-r${r}`, `extra-low-${n}`, { kind: 'extra', chord: c, n, faultCapo: capo }));
  }
  return out;
}

if (process.argv[1]?.endsWith('string-lab.js') && process.argv[2] === 'collect') {
  const base = Number(arg('base', '101')), reps = Number(arg('reps', '1'));
  const fams = (arg('family', 'learner') as string).split(','), only = arg('case');
  let specs = process.argv.includes('--aug-only') ? augSpecs(base, reps) : listCases(base, reps).filter((s) => fams.includes(s.family));
  if (process.argv.includes('--aug')) specs.push(...augSpecs(base, reps));
  if (only) specs = specs.filter((s) => only.split(',').some((o) => s.id.includes(o)));
  const out = arg('out', join(tmpdir(), 'string-rows.jsonl'))!;
  writeFileSync(out, '');
  const veto = new Map<number, StringVeto>();
  let n = 0, rows = 0;
  for (const spec of specs) {
    const r = await collectCase(spec, veto);
    if (r.length) appendFileSync(out, r.map((x) => JSON.stringify(x)).join('\n') + '\n');
    rows += r.length;
    if (++n % 20 === 0) process.stderr.write(`\r${n}/${specs.length} cases ${rows} rows`);
  }
  console.log(`\n${specs.length} cases, ${rows} rows -> ${out}`);
}

/** Per-string identification on the eval seed: for strums with a truly wrong / extra string, is the top suspect that string? */
if (process.argv[1]?.endsWith('string-lab.js') && process.argv[2] === 'ident') {
  const { readFileSync } = await import('node:fs');
  const model = process.env.EAR_VETO_MODEL ? JSON.parse(readFileSync(process.env.EAR_VETO_MODEL, 'utf8')) : STRING_MODEL;
  const wAt = Number(arg('w', '0.6')), eAt = Number(arg('e', '0.6')), seed = Number(arg('base', '1'));
  const specs = listCases(seed, 1).filter((c) => c.family === 'learner');
  const veto = new Map<number, StringVeto>();
  const st = { wrongN: 0, wrongTop1: 0, wrongFlag: 0, wrongFlagAny: 0, extraN: 0, extraTop1: 0, extraFlag: 0, cleanN: 0, cleanFlag: 0 };
  for (const spec of specs) {
    const b = await buildCase(spec);
    if (!b.truth.some((x) => x.strings)) continue;
    const groups = groupByOnset(runListener(b.audio, b.fs, {}));
    const used = new Set<number>();
    for (const s of b.truth) {
      if (!s.strings) continue;
      const m = matchEvidence(groups, s.t, used, Math.min(0.25, 0.5 * s.gap));
      const te = targetAt(b.targets, s.t);
      if (!m || !m.ev.length || !te.name || te.name !== s.label || te.capo !== s.capo) continue;
      const ev = [...m.ev].reverse().find((e) => !e.weak && e.spec);
      if (!ev) continue;
      let v = veto.get(b.fs);
      if (!v) { v = new StringVeto(b.fs / Math.max(1, Math.round(b.fs / 11000)), model); veto.set(b.fs, v); }
      const tg = targetFromName(te.name, { capo: te.capo });
      const tr = truthFor(s, tg);
      const a = v.analyze(ev.spec!, ev.specL!, tg);
      if (!tr || !a) continue;
      const flags = a.suspects.filter((x) => x.confidence >= (x.kind === 'extra' ? eAt : wAt));
      const wrongStr = tg.strings!.filter((_, k) => tr.voiced[k] === 'wrong');
      const extraStr = [...tr.extra.entries()].filter(([, on]) => on).map(([k]) => k);
      if (wrongStr.length) { st.wrongN++; if (a.suspects.find((x) => x.kind === 'wrong-note')?.string !== undefined && wrongStr.includes(a.suspects.filter((x) => x.kind === 'wrong-note')[0]!.string)) st.wrongTop1++; if (flags.some((x) => x.kind === 'wrong-note' && wrongStr.includes(x.string))) st.wrongFlag++; if (flags.length) st.wrongFlagAny++; }
      else if (extraStr.length) { st.extraN++; const ex = a.suspects.filter((x) => x.kind === 'extra'); if (ex.length && extraStr.includes(ex[0]!.string)) st.extraTop1++; if (flags.some((x) => x.kind === 'extra' && extraStr.includes(x.string))) st.extraFlag++; }
      else if (tr.voiced.every((x) => x === 'ok')) { st.cleanN++; if (flags.length) st.cleanFlag++; }
    }
  }
  console.log(JSON.stringify(st));
}
