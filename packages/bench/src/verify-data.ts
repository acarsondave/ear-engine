/** Shared data helpers for the chord-verification bench (GuitarSet at native rate, reference strums, evidence cache). */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeWav, toMono, StrumListener, type StrumEvidence, type StrumListenerOptions } from 'ear-engine';
import { DATA_DIR, type Excerpt } from './data.js';

export function loadAudioNative(e: Excerpt): { x: Float32Array; sr: number } {
  const bytes = readFileSync(join(DATA_DIR, 'guitarset', 'audio', e.file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== e.sha256) throw new Error(`${e.file}: sha256 mismatch; re-run scripts/fetch-guitarset.py`);
  const a = decodeWav(bytes);
  return { x: toMono(a.channels), sr: a.sampleRate };
}

export interface RefStrum { t: number; notes: number[] }
/** Strum = notes whose onsets fall within 40 ms of the cluster's first; need >= 3 notes. */
export function refStrums(e: Excerpt, minNotes = 3): RefStrum[] {
  const ns = [...e.notes].sort((a, b) => a.onset - b.onset);
  const out: RefStrum[] = [];
  let cur: typeof ns = [];
  const flush = () => { if (cur.length >= minNotes) out.push({ t: cur[0]!.onset, notes: cur.map((n) => n.midi) }); cur = []; };
  for (const n of ns) { if (cur.length && n.onset - cur[0]!.onset > 0.04) flush(); cur.push(n); }
  flush();
  return out;
}

export function chordAt(e: Excerpt, t: number): { label: string; start: number; end: number } | null {
  for (const s of e.chords.instructed) if (t >= s.start && t < s.end) return s;
  return null;
}

export function runListener(x: Float32Array, sr: number, opts: Partial<StrumListenerOptions> = {}, chunk = 1024): StrumEvidence[] {
  const l = new StrumListener({ sampleRate: sr, ...opts });
  const out: StrumEvidence[] = [];
  for (let i = 0; i < x.length; i += chunk) out.push(...l.push(x.subarray(i, Math.min(x.length, i + chunk))));
  out.push(...l.flush());
  return out;
}

// Typed arrays are stored as their bytes. As plain JSON a Float32Array becomes an object without a length: the judge then saw an empty sound, and took
// right major chords for minor ones whenever the evidence came from disk.
const bytes = (base64: string): ArrayBuffer => Uint8Array.from(Buffer.from(base64, 'base64')).buffer;
const pack = (_: string, v: unknown): unknown => (v instanceof Float32Array || v instanceof Float64Array ? { [v instanceof Float32Array ? 'f32' : 'f64']: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') } : v);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const unpack = (_: string, v: any): unknown => (v?.f32 !== undefined ? new Float32Array(bytes(v.f32)) : v?.f64 !== undefined ? new Float64Array(bytes(v.f64)) : v);
export const readEvidence = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'), unpack) as T;
/** Stores `value`, and returns it as every later run will read it: a first run must not score differently. */
export function storeEvidence<T>(path: string, value: T): T { writeFileSync(path, JSON.stringify(value, pack)); return readEvidence(path); }

/** Evidence for an excerpt, cached on disk by (file sha, listener options, engine salience params). */
export function cachedEvidence(e: Excerpt, opts: Partial<StrumListenerOptions> = {}, tag = ''): StrumEvidence[] {
  const dir = join(DATA_DIR, 'verify-cache'); mkdirSync(dir, { recursive: true });
  const key = createHash('sha1').update(JSON.stringify([e.sha256, opts, tag, engineHash()])).digest('hex').slice(0, 16);
  const path = join(dir, `${e.id}-${key}.json`);
  if (existsSync(path)) return readEvidence(path);
  const { x, sr } = loadAudioNative(e);
  return storeEvidence(path, runListener(x, sr, opts));
}

/** Fingerprint of the engine code that produces evidence and of the way it is stored, so cached evidence never outlives a change. */
export function engineHash(): string {
  const h = createHash('sha1').update('typed arrays as bytes');
  for (const f of ['salience.js', 'chroma.js', 'low-cut.js', 'rise.js', 'listener.js']) h.update(readFileSync(new URL(`../../../ear-engine/dist/chords/${f}`, import.meta.url)));
  return h.digest('hex').slice(0, 8);
}
