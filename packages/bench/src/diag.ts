/** Diagnose where LOPO 'all' comping fails: joins verdicts with GuitarSet hexaphonic per-string truth. node dist/src/diag.js */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './data.js';
import { loadAll, fitPc, FIT, POOL, PLAYERS } from './lopo.js';
import { decide, PC_VOCAB } from './verify-eval.js';
import { judge } from 'ear-engine';
import { DF9 } from './df-run.js';

export interface HexNote { s: number; onset: number; offset: number; midi: number }
export const hexNotes = (): Record<string, HexNote[]> => JSON.parse(readFileSync(join(DATA_DIR, 'guitarset', 'strings.json'), 'utf8'));

export function strumHex(notes: HexNote[], t: number): { plucked: HexNote[]; ringing: HexNote[] } {
  const plucked = notes.filter((n) => n.onset >= t - 0.04 && n.onset <= t + 0.12);
  const ringing = notes.filter((n) => n.onset < t - 0.04 && n.offset > t + 0.05);
  return { plucked, ringing };
}

if (process.argv[1]?.endsWith('diag.js')) {
  const hex = hexNotes();
  const { synth, gs } = loadAll();
  const rows: Array<Record<string, unknown>> = [];
  const pool = POOL.filter((t) => DF9.includes(t.name));
  for (const p of PLAYERS) {
    const models = fitPc([...synth, ...gs.filter((i) => i.guitar !== p && i.pure)], FIT);
    for (const it of gs.filter((i) => i.guitar === p && i.dfName)) {
      const tgt = pool.find((t) => t.name === it.dfName)!;
      const v = decide(it, tgt, models, { pool });
      const { plucked, ringing } = strumHex(hex[it.seq]!, it.t);
      const ppc = new Set(plucked.map((n) => Math.round(n.midi) % 12));
      const contra = [...ppc].filter((pc) => !it.truth.pcs.includes(pc));
      const miss = it.truth.pcs.filter((pc, i) => i !== 2 && !ppc.has(pc));
      const strs = plucked.map((n) => n.s).sort();
      const ev = it.ev[it.ev.length - 1];
      const sc = ev && !ev.weak ? pool.map((t) => [t.name, judge(ev, t, models).pIdentity] as const).sort((a, b) => b[1] - a[1]) : [];
      const cint = [...ppc].filter((pc) => !it.truth.pcs.includes(pc)).map((pc) => (pc - it.truth.root + 12) % 12);
      rows.push({ best: sc[0]?.[0], bestP: sc[0]?.[1], truthP: sc.find((q) => q[0] === it.dfName)?.[1], cint, p, seq: it.seq, t: it.t, truth: it.truth.name, pure: it.pure, via: it.via, verdict: v?.verdict ?? 'none', reason: v?.reason, nPl: plucked.length, low: strs[0] ?? -1, high: strs[strs.length - 1] ?? -1, nRing: ringing.length, contra: contra.length, miss: miss.length });
    }
  }
  writeFileSync(join(DATA_DIR, 'diag-rows.json'), JSON.stringify(rows));
  void PC_VOCAB;
}
