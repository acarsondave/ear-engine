/** Aggregation, table and markdown rendering of corpus results. Every number printed is computed here from CaseResult records. */
import type { CaseResult, StrumRec } from './score.js';

export interface Agg {
  name: string; cases: number; audioSec: number;
  okN: number; accept: number; partial: number; reject: number; unclear: number; none: number;
  wrongN: number; fa: number; degN: number; degAccept: number;
  latMedMs: number | null; latP90Ms: number | null; onsetMedAbsMs: number | null;
  trueOk: number; counted: number; phantom: number; dup: number; countCases: number;
  strP: number | null; strR: number | null; strTP: number; strFP: number; strFN: number;
  cpuMsPerSec: number;
}
const q = (a: number[], p: number): number | null => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };

export function aggregate(name: string, rs: CaseResult[], strumFilter?: (s: StrumRec) => boolean): Agg {
  const st = rs.flatMap((r) => r.strums).filter((s) => s.scored && (!strumFilter || strumFilter(s)));
  const ok = st.filter((s) => s.cls === 'ok'), wr = st.filter((s) => s.cls === 'wrong'), dg = st.filter((s) => s.cls === 'degraded');
  const c = (a: StrumRec[], o: string): number => a.filter((s) => s.outcome === o).length;
  const lat = ok.filter((s) => s.outcome === 'accept' && s.latency !== null).map((s) => s.latency! * 1000);
  const onset = st.filter((s) => s.onsetErr !== null).map((s) => Math.abs(s.onsetErr!) * 1000);
  const cnt = rs.filter((r) => r.counts);
  const strTP = st.reduce((a, s) => a + s.strTP, 0), strFP = st.reduce((a, s) => a + s.strFP, 0), strFN = st.reduce((a, s) => a + s.strFN, 0);
  const aud = rs.reduce((a, r) => a + r.durSec, 0);
  return {
    name, cases: rs.length, audioSec: aud,
    okN: ok.length, accept: c(ok, 'accept'), partial: c(ok, 'partial'), reject: c(ok, 'reject'), unclear: c(ok, 'unclear'), none: c(ok, 'none'),
    wrongN: wr.length, fa: c(wr, 'accept'), degN: dg.length, degAccept: c(dg, 'accept'),
    latMedMs: q(lat, 0.5), latP90Ms: q(lat, 0.9), onsetMedAbsMs: q(onset, 0.5),
    trueOk: cnt.reduce((a, r) => a + r.trueOk, 0), counted: cnt.reduce((a, r) => a + r.accepts, 0), phantom: rs.reduce((a, r) => a + r.phantom, 0), dup: cnt.reduce((a, r) => a + r.dup, 0), countCases: cnt.length,
    strP: strTP + strFP ? strTP / (strTP + strFP) : null, strR: strTP + strFN ? strTP / (strTP + strFN) : null, strTP, strFP, strFN,
    cpuMsPerSec: aud ? rs.reduce((a, r) => a + r.cpuMs, 0) / aud : 0,
  };
}

const pct = (n: number, d: number): string => (d ? `${((100 * n) / d).toFixed(1)}%` : '-');
const ms = (v: number | null): string => (v === null ? '-' : String(Math.round(v)));

export function row(a: Agg): string[] {
  return [
    a.name, String(a.cases), String(a.okN), pct(a.accept, a.okN), pct(a.partial + a.reject, a.okN), pct(a.unclear + a.none, a.okN),
    String(a.wrongN), pct(a.fa, a.wrongN), a.degN ? `${a.degN}:${pct(a.degAccept, a.degN)}` : '-', `${ms(a.latMedMs)}/${ms(a.latP90Ms)}`,
    a.countCases ? `${a.counted}/${a.trueOk} (ph ${a.phantom}, dup ${a.dup})` : (a.phantom ? `ph ${a.phantom}` : '0 ph'),
    a.strP === null || a.strR === null ? '-' : `${a.strP.toFixed(2)}/${a.strR.toFixed(2)}`, a.cpuMsPerSec.toFixed(1),
  ];
}
export const HEAD = ['scenario', 'cases', 'ok n', 'accept', 'false-rej', 'unclear', 'wrong n', 'false-acc', 'degr n:acc', 'lat med/p90 ms', 'counted/true', 'str P/R', 'cpu ms/s'];

export function table(rows: string[][], head = HEAD): string {
  const all = [head, ...rows], w = head.map((_, i) => Math.max(...all.map((r) => (r[i] ?? '').length)));
  const line = (r: string[]): string => r.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join('  ');
  return [line(head), w.map((x) => '-'.repeat(x)).join('  '), ...rows.map(line)].join('\n');
}
export function mdTable(rows: string[][], head = HEAD, leftCols: number[] = [0]): string {
  return [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (leftCols.includes(i) ? ':---' : '---:')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

export interface Failure { severity: number; kind: string; case: string; seed: number; t: number; what: string; conf: number | null; family: string }
export function worstFailures(rs: CaseResult[], n = 10): Failure[] {
  const F: Failure[] = [];
  for (const r of rs) {
    for (const s of r.strums) {
      if (!s.scored) continue;
      if (s.cls === 'wrong' && s.outcome === 'accept') F.push({ severity: 3 + (s.conf ?? 0), kind: 'false-accept', family: r.family, case: r.id, seed: r.seed, t: s.t, conf: s.conf, what: `played ${s.label}${s.note ? ` (${s.note})` : ''} vs target ${s.target}${s.capo ? ` capo${s.capo}` : ''}: accepted` });
      else if (s.cls === 'ok' && s.outcome === 'reject') F.push({ severity: 2 + (s.conf ?? 0), kind: 'false-reject', family: r.family, case: r.id, seed: r.seed, t: s.t, conf: s.conf, what: `correct ${s.label}${s.note && s.note !== 'clean' ? ` (${s.note})` : ''} rejected (${s.reason})` });
      else if (s.cls === 'ok' && s.outcome === 'partial') F.push({ severity: 1.5 + (s.conf ?? 0), kind: 'false-partial', family: r.family, case: r.id, seed: r.seed, t: s.t, conf: s.conf, what: `correct ${s.label} judged partial` });
    }
    for (const t of r.phantomTimes) F.push({ severity: 2.5, kind: 'phantom-accept', family: r.family, case: r.id, seed: r.seed, t, conf: null, what: 'accept with no matching correct strum (ringing/lift/ghost)' });
    // a correct strum with no verdict at all counts as a miss, ranked just below a false reject
    for (const s of r.strums) if (s.scored && s.cls === 'ok' && s.outcome === 'none' && r.family !== 'drill-of') F.push({ severity: 1.2, kind: 'missed', family: r.family, case: r.id, seed: r.seed, t: s.t, conf: null, what: `correct ${s.label} never judged` });
  }
  F.sort((a, b) => b.severity - a.severity);
  // one entry per case so the list shows ten different seeds
  const seen = new Set<string>(), out: Failure[] = [];
  for (const f of F) { if (seen.has(f.case)) continue; seen.add(f.case); out.push(f); if (out.length >= n) break; }
  return out;
}

export interface PairStat { pair: string; n: number; accepted: number }
export function confusableStats(rs: CaseResult[]): { fa: PairStat[]; okPerChord: PairStat[] } {
  const fa = new Map<string, PairStat>(), okc = new Map<string, PairStat>();
  for (const r of rs.filter((x) => x.family === 'confusable')) for (const s of r.strums) {
    if (s.cls === 'wrong') { const k = `${s.label}->${s.target}`; const p = fa.get(k) ?? { pair: k, n: 0, accepted: 0 }; p.n++; if (s.outcome === 'accept') p.accepted++; fa.set(k, p); }
    if (s.cls === 'ok') { const p = okc.get(s.target) ?? { pair: s.target, n: 0, accepted: 0 }; p.n++; if (s.outcome === 'accept') p.accepted++; okc.set(s.target, p); }
  }
  return { fa: [...fa.values()], okPerChord: [...okc.values()] };
}

export function groupRows(rs: CaseResult[]): { fam: Agg[]; subs: Agg[] } {
  const fams = [...new Set(rs.map((r) => r.family))];
  const fam = fams.map((f) => aggregate(f, rs.filter((r) => r.family === f)));
  const subs: Agg[] = [];
  for (const f of fams) {
    const subNames = [...new Set(rs.filter((r) => r.family === f).flatMap((r) => r.strums.map((s) => s.sub)))].sort();
    for (const sn of subNames) subs.push(aggregate(`${f}: ${sn}`, rs.filter((r) => r.family === f && r.strums.some((s) => s.sub === sn)), (s) => s.sub === sn));
  }
  return { fam, subs };
}
