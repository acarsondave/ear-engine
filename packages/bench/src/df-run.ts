/**
 * Daily Fret's CURRENT chord detector (bundled by scripts/bundle-df.sh) run over the bench strums, cached on disk so the
 * LOPO report needs the bundle only once. Protocol: detector restricted to Daily Fret's 9 chords, uncalibrated, fed 1024-sample
 * frames with a fake clock; a strum's answer = the last chord event up to 1.0 s after the strike or just before the next one.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, loadGuitarSet } from './data.js';
import { loadAudioNative } from './verify-data.js';
import type { Item } from './verify-corpus.js';
import { makeSeq, SYNTH_SR } from './verify-synth.js';
import { SPECS } from './verify-corpus.js';

export const DF9 = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'];
export interface DfResult { detected: string | null; latMs: number | null }
export const itemKey = (it: Pick<Item, 'seq' | 't'>): string => `${it.seq}@${it.t.toFixed(3)}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadDF(): Promise<any> {
  const bundle = process.env.DF_BUNDLE ?? join(DATA_DIR, 'df-bundle.mjs');
  if (!existsSync(bundle)) throw new Error('DF bundle missing: run scripts/bundle-df.sh or set DF_BUNDLE');
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  return import(bundle);
}

interface Ev { t: number; chord: string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function runDetector(DF: any, x: Float32Array, sr: number, templates?: unknown, levels?: Array<{ t: number; chroma: Float32Array }>): Ev[] {
  const evs: Ev[] = [];
  let now = 0;
  const realNow = Date.now;
  Date.now = () => now;
  const det = new DF.ChordDetector({ sampleRate: sr, restrictTo: DF9, templates, onChord: (e: { chord: string }) => evs.push({ t: now / 1000, chord: e.chord }), onLevel: (l: { chroma: Float32Array | null }) => { if (levels && l.chroma) levels.push({ t: now / 1000, chroma: Float32Array.from(l.chroma) }); } });
  for (let i = 0; i + 1024 <= x.length; i += 1024) { now = ((i + 1024) / sr) * 1000; det.processFrame(x.subarray(i, i + 1024)); }
  Date.now = realNow;
  return evs;
}

export function audioFor(it: Item, synthSplit: 'dev' | 'heldout' = it.split): { x: Float32Array; sr: number } {
  if (it.src === 'gs') return loadAudioNative(loadGuitarSet()!.excerpts.find((q) => q.id === it.seq)!);
  const m = /g(\d+)-s(\d+)/.exec(it.seq)!;
  return { x: makeSeq(Number(m[1]), Number(m[2]), SPECS[synthSplit]).audio, sr: SYNTH_SR };
}

/** Daily Fret's answer for every item that has a DF-9 label (uncalibrated). */
export async function dfDecisions(items: Item[]): Promise<Map<string, DfResult>> {
  const todo = items.filter((i) => i.dfName);
  const dir = join(DATA_DIR, 'verify-cache'); mkdirSync(dir, { recursive: true });
  const bundlePath = process.env.DF_BUNDLE ?? join(DATA_DIR, 'df-bundle.mjs');
  const bundleHash = existsSync(bundlePath) ? createHash('sha1').update(readFileSync(bundlePath)).digest('hex').slice(0, 8) : 'nobundle';
  const key = createHash('sha1').update(JSON.stringify([bundleHash, todo.map(itemKey)])).digest('hex').slice(0, 14);
  const path = join(dir, `df-${key}.json`);
  if (existsSync(path)) return new Map(Object.entries(JSON.parse(readFileSync(path, 'utf8')) as Record<string, DfResult>));
  const DF = await loadDF();
  const out = new Map<string, DfResult>();
  const bySeq = new Map<string, Item[]>();
  for (const it of todo) (bySeq.get(it.seq) ?? bySeq.set(it.seq, []).get(it.seq)!).push(it);
  for (const [, list] of bySeq) {
    const { x, sr } = audioFor(list[0]!);
    const evs = runDetector(DF, x, sr);
    list.sort((a, b) => a.t - b.t);
    list.forEach((it, i) => {
      const end = Math.min(it.t + 1.0, list[i + 1] ? list[i + 1]!.t - 0.02 : 99);
      const upto = evs.filter((e) => e.t <= end);
      const detected = upto.length ? upto[upto.length - 1]!.chord : null;
      const f = detected ? evs.find((e) => e.t >= it.t && e.t <= end && e.chord === detected) : undefined;
      out.set(itemKey(it), { detected, latMs: f ? (f.t - it.t) * 1000 : null });
    });
  }
  writeFileSync(path, JSON.stringify(Object.fromEntries(out)));
  return out;
}
