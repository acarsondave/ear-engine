/**
 * Training rows from the corpus builders, for refitting the voicing-mode decision models on phone-chain / realistic-synth audio.
 * NEVER uses the eval seed range: the corpus report is seed 1; training uses `--base` >= 100 (default 101,102).
 *   node packages/bench/dist/src/corpus/train.js collect [--bases 101,102] [--reps 2]   cache evidence
 *   node packages/bench/dist/src/corpus/train.js fit [--bases ..] [--write]             fit voicing models (old synth items + corpus rows)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { GUITAR_SHAPES, featuresFor, targetFromName, type ChordTarget, type StrumEvidence, type VerifyModels } from 'ear-engine';
import { VERIFY_MODELS } from 'ear-engine';
import { DATA_DIR } from '../data.js';
import { engineHash, runListener } from '../verify-data.js';
import { groupByOnset, matchEvidence } from '../verify-corpus.js';
import { buildCase, listCases } from './scenarios.js';
import { classify, targetAt } from './score.js';
import type { TruthStrum } from './types.js';

export interface TrainStrum { id: string; fam: string; sub: string; strum: TruthStrum; target: { name: string; capo: number }; ev: StrumEvidence[] }
const FAMILIES = ['synth', 'learner', 'confusable', 'drill-cp', 'drill-of', 'drill-omc', 'anchor'];

export async function collect(base: number, reps: number, families = FAMILIES): Promise<TrainStrum[]> {
  const dir = join(DATA_DIR, 'corpus-train'); mkdirSync(dir, { recursive: true });
  const key = createHash('sha1').update(JSON.stringify([base, reps, families, engineHash(), 'v1'])).digest('hex').slice(0, 12);
  const path = join(dir, `train-${base}-${key}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'), (k, v) => (k === 'act' || k === 'chroma' ? Float64Array.from(v) : v));
  const out: TrainStrum[] = [];
  const specs = listCases(base, reps).filter((s) => families.includes(s.family));
  let n = 0;
  for (const spec of specs) {
    const b = await buildCase(spec);
    const groups = groupByOnset(runListener(b.audio, b.fs, {}));
    const used = new Set<number>();
    for (const s of b.truth) {
      if (!s.strings || !s.scored) continue;
      const m = matchEvidence(groups, s.t, used, Math.min(0.25, 0.5 * s.gap));
      if (!m || !m.ev.length) continue;
      const tg = targetAt(b.targets, s.t);
      out.push({ id: spec.id, fam: spec.family, sub: s.sub, strum: s, target: { name: tg.name, capo: tg.capo }, ev: m.ev });
    }
    if (++n % 50 === 0) process.stderr.write(`\r${base}: ${n}/${specs.length} cases, ${out.length} strums `);
  }
  writeFileSync(path, JSON.stringify(out, (k, v) => (v instanceof Float64Array ? Array.from(v, (x) => Math.round(x * 1e5) / 1e5) : v)));
  return out;
}

const VOCAB = Object.keys(GUITAR_SHAPES);
const subset = (a: number[], b: number[]): boolean => a.every((x) => b.includes(x));
export interface Row { x: number[]; yIdentity: number; yAccept: number; w: number; tag: string }
export function rowsOf(items: TrainStrum[], pos = 6, near = 6): Row[] {
  const rows: Row[] = [];
  const cache = new Map<string, ChordTarget>();
  const tgt = (name: string, capo: number): ChordTarget => { const k = `${name}@${capo}`; let t = cache.get(k); if (!t) { t = targetFromName(name, { capo }); cache.set(k, t); } return t; };
  for (const it of items) {
    const capo = it.target.capo;
    const names = new Set<string>([it.target.name, ...VOCAB]);
    for (const nm of names) {
      let tg: ChordTarget; try { tg = tgt(nm, capo); } catch { continue; }
      if (!tg.voicing) continue;
      const isT = nm === it.target.name && it.strum.label === nm;
      const cls = classify(it.strum, tg);
      const sounded = new Set((it.strum.strings ?? []).filter((x) => x.state === 'ring' || x.state === 'buzz').map((x) => ((x.midi % 12) + 12) % 12));
      const rel = cls === 'wrong' ? (subset([...sounded], tg.pcs) ? 'far' : subset(tg.pcs, [...sounded]) ? 'sup' : 'far') : 'same';
      const w = cls !== 'wrong' ? pos : (nm === it.target.name || rel === 'sup') ? near : 1;
      void isT;
      for (const ev of it.ev) {
        if (ev.weak) continue;
        const { f } = featuresFor(ev.act, ev.residual, ev.noiseShare, tg, ev.chroma);
        rows.push({ x: f, yIdentity: cls === 'wrong' ? 0 : 1, yAccept: cls === 'ok' ? 1 : 0, w, tag: `${it.fam}/${it.sub}` });
      }
    }
  }
  return rows;
}

const arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1]! : d; };
if (process.argv[1]?.endsWith('train.js')) {
  const bases = arg('bases', '101,102').split(',').map(Number), reps = Number(arg('reps', '2'));
  const all: TrainStrum[] = [];
  for (const b of bases) all.push(...await collect(b, reps));
  console.log('\ntrain strums', all.length);
  void VERIFY_MODELS; void ({} as VerifyModels); void writeFileSync;
  if (process.argv[2] === 'fit') {
    const { fitVoicing } = await import('./train-fit.js');
    await fitVoicing(all);
  }
}
