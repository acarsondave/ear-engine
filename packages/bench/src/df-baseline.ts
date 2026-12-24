/**
 * Runs Daily Fret's CURRENT chord detector (bundled from its TS, see scripts/bundle-df.sh) over the same strums the
 * verifier is scored on, as a closed-set check over Daily Fret's 9 chords, and prints both side by side.
 *   DF_BUNDLE=/path/df.mjs node dist/src/df-baseline.js [--heldout]
 */
import { VERIFY_MODELS, spellChord, type VerifyOptions } from 'ear-engine';
import { loadGuitarSet } from './data.js';
import { loadAudioNative } from './verify-data.js';
import { SPECS, cachedItems, gsItems, synthItems, type Item } from './verify-corpus.js';
import { makeSeq } from './verify-synth.js';
import { relation, scoreEngine } from './verify-eval.js';

const DF9 = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
const split = process.argv.includes('--heldout') ? 'heldout' : 'dev';
const bundle = process.env.DF_BUNDLE;
if (!bundle) throw new Error('set DF_BUNDLE to the bundled Daily Fret detector (scripts/bundle-df.sh)');
(globalThis as any).localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const DF: any = await import(bundle);

interface Ev { t: number; chord: string }
interface Lv { t: number; chroma: Float32Array }
function runDetector(x: Float32Array, sr: number, templates?: unknown, levels?: Lv[]): Ev[] {
  const evs: Ev[] = [];
  let now = 0;
  const realNow = Date.now;
  Date.now = () => now;
  const det = new DF.ChordDetector({ sampleRate: sr, restrictTo: DF9, templates, onChord: (e: { chord: string }) => evs.push({ t: now / 1000, chord: e.chord }), onLevel: (l: { chroma: Float32Array | null }) => { if (levels && l.chroma) levels.push({ t: now / 1000, chroma: Float32Array.from(l.chroma) }); } });
  for (let i = 0; i + 1024 <= x.length; i += 1024) { now = ((i + 1024) / sr) * 1000; det.processFrame(x.subarray(i, i + 1024)); }
  Date.now = realNow;
  return evs;
}

function chromaFrames(x: Float32Array, sr: number, t0: number, t1: number): Float32Array[] {
  const cg = new DF.Chromagram({ frameSize: 1024, samplingRate: sr, downsampleFactor: 4, hopSize: 1024, referenceFrequency: 130.8127, numOctaves: 2, numHarmonics: 2 });
  void cg; void x; void t0; void t1;
  return [];
}
void chromaFrames;

function audioFor(it: Item): { x: Float32Array; sr: number } {
  if (it.src === 'gs') {
    const e = loadGuitarSet()!.excerpts.find((q: { id: string }) => q.id === it.seq)!;
    return loadAudioNative(e);
  }
  const m = /g(\d+)-s(\d+)/.exec(it.seq)!;
  return { x: makeSeq(Number(m[1]), Number(m[2]), SPECS[split]).audio, sr: 44100 };
}

interface Tot { n: number; acc: number; fa: number; nfa: number; faFar: number; nFar: number; lat: number[] }
/** Calibration set up like a user would: per guitar, from recordings that are NOT scored (synthetic: sequences 0-3; GuitarSet: even-numbered excerpts of the same player). */
const seqNo = (it: Item): number => Number(/s(\d+)$/.exec(it.seq)?.[1] ?? 0);
const isCalib = (it: Item, order: string[]): boolean => (it.src === 'synth' ? seqNo(it) < 4 : order.indexOf(it.seq) % 2 === 0);
function learnTemplates(all: Item[]): Map<number, unknown> {
  const order = [...new Set(all.map((i) => i.seq))].sort();
  const out = new Map<number, unknown>();
  for (const g of new Set(all.map((i) => i.guitar))) {
    const col = new DF.CalibrationCollector();
    const mine = all.filter((i) => i.guitar === g && i.dfName && isCalib(i, order));
    for (const seq of new Set(mine.map((i) => i.seq))) {
      const list = all.filter((i) => i.seq === seq).sort((a, b) => a.t - b.t);
      const { x, sr } = audioFor(list[0]!);
      const lv: Lv[] = [];
      runDetector(x, sr, undefined, lv);
      list.forEach((it, i) => {
        if (!it.dfName) return;
        const end = Math.min(it.t + 1.5, list[i + 1] ? list[i + 1]!.t - 0.02 : 99);
        for (const l of lv) if (l.t >= it.t + 0.1 && l.t <= end) col.add(it.dfName, l.chroma);
      });
    }
    const data = col.toData(); out.set(g, DF.fitTemplates(data)); if (process.env.DBG) console.error('calib', g, Object.entries(data).map(([k, v]: any) => k + ':' + v.samples).join(' '));
  }
  return out;
}
function baseline(items: Item[], templatesFor?: (it: Item) => unknown): Tot {
  const tot: Tot = { n: 0, acc: 0, fa: 0, nfa: 0, faFar: 0, nFar: 0, lat: [] };
  const bySeq = new Map<string, Item[]>();
  for (const it of items) (bySeq.get(it.seq) ?? bySeq.set(it.seq, []).get(it.seq)!).push(it);
  for (const [, list] of bySeq) {
    const { x, sr } = audioFor(list[0]!);
    const evs = runDetector(x, sr, templatesFor?.(list[0]!));
    list.sort((a, b) => a.t - b.t);
    list.forEach((it, i) => {
      if (!it.dfName) return;
      const end = Math.min(it.t + 1.0, list[i + 1] ? list[i + 1]!.t - 0.02 : 99);
      const upto = evs.filter((e) => e.t <= end);
      const detected = upto.length ? upto[upto.length - 1]!.chord : null;
      tot.n++;
      if (detected === it.dfName) { tot.acc++; const f = evs.find((e) => e.t >= it.t && e.t <= end && e.chord === detected); if (f) tot.lat.push((f.t - it.t) * 1000); }
      for (const tgt of DF9) {
        if (tgt === it.dfName) continue;
        const rel = relation(it.truth.pcs, spellChord(tgt).pcs);
        tot.nfa++; if (rel === 'far') tot.nFar++;
        if (detected === tgt) { tot.fa++; if (rel === 'far') tot.faFar++; }
      }
    });
  }
  return tot;
}

const synthAll = cachedItems('synth', split, {}, '', () => synthItems(SPECS[split]));
const gsAll = cachedItems('gs', split, {}, '', () => gsItems(split));
const sets: Array<[string, Item[], Item[]]> = [
  ['synth (complete shapes, DF-9 chords)', synthAll, synthAll.filter((i) => i.dfName && !i.dropped.length)],
  ['guitarset (pure strums, DF-9 chords)', gsAll, gsAll.filter((i) => i.dfName && i.pure)],
  ['guitarset (pure strums with an audible onset)', gsAll, gsAll.filter((i) => i.dfName && i.pure && i.ev.length)],
];
import { PC_VOCAB } from './verify-eval.js';
const POOL = PC_VOCAB.filter((t) => DF9.includes(t.name));
const vo: VerifyOptions = { ...(process.env.ACCEPT_AT ? { acceptAt: JSON.parse(process.env.ACCEPT_AT) } : {}), ...(process.env.NOPOOL ? {} : { pool: POOL }), ...(process.env.POOL_AT ? { poolAcceptAt: JSON.parse(process.env.POOL_AT) } : {}), ...(process.env.POOL_RATIO ? { poolRatio: Number(process.env.POOL_RATIO) } : {}) };
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const med = (a: number[]): number | null => (a.length ? Math.round([...a].sort((x, y) => x - y)[a.length >> 1]!) : null);
const rows: Array<Record<string, unknown>> = [];
for (const [name, all, scored] of sets) {
  const order = [...new Set(all.map((i) => i.seq))].sort();
  const tpl = learnTemplates(all);
  const items = scored.filter((i) => !isCalib(i, order));
  const b0 = baseline(items);
  rows.push({ set: name + ' [eval half]', system: 'DF detector (uncalibrated)', n: b0.n, accept: r3(b0.acc / b0.n), faAll: r3(b0.fa / b0.nfa), faFar: r3(b0.faFar / Math.max(1, b0.nFar)), latMs: med(b0.lat) });
  const bc = baseline(items, (it) => tpl.get(it.guitar));
  rows.push({ set: name + ' [eval half]', system: 'DF detector (per-guitar calibrated)', n: bc.n, accept: r3(bc.acc / bc.n), faAll: r3(bc.fa / bc.nfa), faFar: r3(bc.faFar / Math.max(1, bc.nFar)), latMs: med(bc.lat) });
  const s0 = scoreEngine(items, 'pc', VERIFY_MODELS, vo, DF9);
  rows.push({ set: name + ' [eval half]', system: 'ear-engine verifier', n: s0.nPos, accept: s0.accept, faAll: r3((s0.faFar * s0.nFar + s0.faSup * s0.nSup + s0.faSub * s0.nSub) / Math.max(1, s0.nFar + s0.nSup + s0.nSub)), faFar: s0.faFar, latMs: s0.latMedMs, unclear: s0.unclear });
  const b = baseline(scored);
  rows.push({ set: name + ' [all]', system: 'DF detector (uncalibrated)', n: b.n, accept: r3(b.acc / b.n), faAll: r3(b.fa / b.nfa), faFar: r3(b.faFar / Math.max(1, b.nFar)), latMs: med(b.lat) });
  const s = scoreEngine(scored, 'pc', VERIFY_MODELS, vo, DF9);
  rows.push({ set: name + ' [all]', system: 'ear-engine verifier', n: s.nPos, accept: s.accept, faAll: r3((s.faFar * s.nFar + s.faSup * s.nSup + s.faSub * s.nSub) / Math.max(1, s.nFar + s.nSup + s.nSub)), faFar: s.faFar, latMs: s.latMedMs, unclear: s.unclear });
}
console.log(`split=${split}`);
console.table(rows);
