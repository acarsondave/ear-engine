/**
 * HEADLINE chord-verification evaluation: leave-one-player-out over all 6 GuitarSet players.
 * For each player P: fit the decision models on synthetic dev guitars + the other 5 players' pure strums, score P's strums.
 * Reports mean and min over players, for the engine (closed-set pool = DF's 9 chords) and Daily Fret's current detector
 * under the identical strum set. Sets: 'pure' (label fully describes the strum) and 'all' (every comping strum with a DF-9 label).
 *   node dist/src/lopo.js [--json out.json]
 * Secondary (kept for comparison only): the old fixed split, `verify-bench.js eval --heldout`.
 */
import { writeFileSync } from 'node:fs';
import { type StrumListenerOptions, type VerifyModels, type VerifyOptions } from 'ear-engine';
import { SPECS, cachedItems, gsItems, synthItems, type Item } from './verify-corpus.js';
import { fitLogistic, PC_VOCAB, rowsFor, scoreEngine, relation, type Score } from './verify-eval.js';
import { dfDecisions, DF9, itemKey, type DfResult } from './df-run.js';
import { spellChord } from 'ear-engine';

export const PLAYERS = [0, 1, 2, 3, 4, 5];
export const POOL = PC_VOCAB.filter((t) => DF9.includes(t.name));

export function loadAll(listener: Partial<StrumListenerOptions> = {}, tag = ''): { synth: Item[]; gs: Item[] } {
  const synth = cachedItems('synth', 'dev', listener, tag, () => synthItems(SPECS.dev, listener));
  const gs = [...cachedItems('gs', 'dev', listener, tag, () => gsItems('dev', listener, tag)), ...cachedItems('gs', 'heldout', listener, tag, () => gsItems('heldout', listener, tag))];
  return { synth, gs };
}

export interface FitConfig { pos: number; near: number; l2: number; trainOn: 'pure' | 'ext' | 'all' }
export const FIT: FitConfig = { pos: 6, near: 6, l2: 1, trainOn: 'pure' };

/** Fit the pc-mode model pair on the given items (hook for rowsFor variants lives in verify-eval). */
export function fitPc(train: Item[], cfg: FitConfig = FIT, rowFn: typeof rowsFor = rowsFor): VerifyModels {
  const rows = rowFn(train, 'pc', cfg.pos, cfg.near);
  const mk = (k: 'yAccept' | 'yIdentity'): number[] => fitLogistic(rows.map((r) => ({ x: r.x, y: r[k], w: r.w })), cfg.l2);
  const a = mk('yAccept'), id = mk('yIdentity');
  return { pc: { accept: a, identity: id }, voicing: { accept: a, identity: id } };
}

export interface Cell { n: number; accept: number; faAll: number; faFar: number; unclear: number; latMs: number | null; missRate: number }
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
export const faAllOf = (s: Score): number => r3((s.faFar * s.nFar + s.faSup * s.nSup + s.faSub * s.nSub) / Math.max(1, s.nFar + s.nSup + s.nSub));
/** The strum has no detected strike of its own (nothing detected, or only an earlier strike's evidence carried over). */
export const noOwnOnset = (i: Item): boolean => i.via !== 'own';
const cellOf = (s: Score, items: Item[]): Cell => ({ n: s.nPos, accept: s.accept, faAll: faAllOf(s), faFar: s.faFar, unclear: s.unclear, latMs: s.latMedMs, missRate: r3(items.filter(noOwnOnset).length / Math.max(1, items.length)) });

export function dfCell(items: Item[], dec: Map<string, DfResult>): Cell {
  let acc = 0, fa = 0, nfa = 0, faFar = 0, nFar = 0, miss = 0;
  const lat: number[] = [];
  for (const it of items) {
    const d = dec.get(itemKey(it));
    if (!d) throw new Error('no DF decision for ' + itemKey(it));
    if (d.detected === it.dfName) { acc++; if (d.latMs !== null) lat.push(d.latMs); }
    if (d.detected === null) miss++;
    for (const t of DF9) {
      if (t === it.dfName) continue;
      const far = relation(it.truth.pcs, spellChord(t).pcs) === 'far';
      nfa++; if (far) nFar++;
      if (d.detected === t) { fa++; if (far) faFar++; }
    }
  }
  lat.sort((a, b) => a - b);
  return { n: items.length, accept: r3(acc / items.length), faAll: r3(fa / Math.max(1, nfa)), faFar: r3(faFar / Math.max(1, nFar)), unclear: 0, latMs: lat.length ? Math.round(lat[lat.length >> 1]!) : null, missRate: r3(miss / items.length) };
}

export interface LopoOut {
  engine: Record<'pure' | 'all', Cell[]>; df: Record<'pure' | 'all', Cell[]>;
  openVocab: Cell[];
}
export interface LopoOpts { vo?: VerifyOptions; fit?: FitConfig; rowFn?: typeof rowsFor; items?: { synth: Item[]; gs: Item[] }; withDf?: boolean; open?: boolean }

export async function lopo(o: LopoOpts = {}): Promise<LopoOut> {
  const { synth, gs } = o.items ?? loadAll();
  const cfg = o.fit ?? FIT;
  const vo: VerifyOptions = { pool: POOL, ...o.vo };
  const out: LopoOut = { engine: { pure: [], all: [] }, df: { pure: [], all: [] }, openVocab: [] };
  const dec = o.withDf === false ? null : await dfDecisions(gs);
  for (const p of PLAYERS) {
    const trainGs = gs.filter((i) => i.guitar !== p && (cfg.trainOn === 'all' || i.pure || (cfg.trainOn === 'ext' && i.ext)));
    const models = fitPc([...synth, ...trainGs], cfg, o.rowFn);
    const mine = gs.filter((i) => i.guitar === p && i.dfName);
    for (const [name, set] of [['pure', mine.filter((i) => i.pure)], ['all', mine]] as const) {
      out.engine[name].push(cellOf(scoreEngine(set, 'pc', models, vo, DF9), set));
      if (dec) out.df[name].push(dfCell(set, dec));
    }
    if (o.open) {
      const set = gs.filter((i) => i.guitar === p && i.pure && /:(maj|min|7)$/.test(i.truth.name));
      out.openVocab.push(cellOf(scoreEngine(set, 'pc', models, {}), set));
    }
  }
  return out;
}

const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
export function summarize(cells: Cell[]): Record<string, number | string> {
  const w = (k: 'accept' | 'faAll' | 'faFar' | 'unclear' | 'missRate'): number => cells.reduce((a, c) => a + c[k] * c.n, 0) / Math.max(1, cells.reduce((a, c) => a + c.n, 0));
  const lats = cells.map((c) => c.latMs).filter((v): v is number => v !== null);
  return {
    n: cells.reduce((a, c) => a + c.n, 0),
    acceptMean: r3(mean(cells.map((c) => c.accept))), acceptMin: Math.min(...cells.map((c) => c.accept)),
    faAllMean: r3(mean(cells.map((c) => c.faAll))), faAllMax: Math.max(...cells.map((c) => c.faAll)),
    faFarMean: r3(mean(cells.map((c) => c.faFar))),
    pooledAccept: r3(w('accept')), pooledFaAll: r3(w('faAll')), unclear: r3(w('unclear')), missRate: r3(w('missRate')),
    latMedMs: lats.length ? Math.round(lats.sort((a, b) => a - b)[lats.length >> 1]!) : '-',
  };
}

export function printLopo(res: LopoOut): void {
  const rows: Array<Record<string, unknown>> = [];
  for (const set of ['pure', 'all'] as const) {
    if (res.df[set].length) rows.push({ set, system: 'DF detector (uncalibrated)', ...summarize(res.df[set]) });
    rows.push({ set, system: 'ear-engine verifier', ...summarize(res.engine[set]) });
  }
  if (res.openVocab.length) rows.push({ set: 'pure, open vocab (36 chords, no pool)', system: 'ear-engine verifier', ...summarize(res.openVocab) });
  console.table(rows);
  console.log('per player (accept / faAll):');
  console.table(PLAYERS.map((p, i) => ({ player: `0${p}`, nPure: res.engine.pure[i]!.n, enginePure: `${res.engine.pure[i]!.accept} / ${res.engine.pure[i]!.faAll}`, dfPure: res.df.pure[i] ? `${res.df.pure[i]!.accept} / ${res.df.pure[i]!.faAll}` : '-', nAll: res.engine.all[i]!.n, engineAll: `${res.engine.all[i]!.accept} / ${res.engine.all[i]!.faAll}`, dfAll: res.df.all[i] ? `${res.df.all[i]!.accept} / ${res.df.all[i]!.faAll}` : '-', miss: res.engine.pure[i]!.missRate })));
}

if (process.argv[1]?.endsWith('lopo.js')) {
  const res = await lopo({ open: true });
  printLopo(res);
  const j = process.argv.indexOf('--json');
  if (j > 0) writeFileSync(process.argv[j + 1]!, JSON.stringify({ summary: { enginePure: summarize(res.engine.pure), dfPure: summarize(res.df.pure), engineAll: summarize(res.engine.all), dfAll: summarize(res.df.all), openVocab: summarize(res.openVocab) }, ...res }, null, 1));
}
