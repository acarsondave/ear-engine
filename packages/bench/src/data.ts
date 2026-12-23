/** GuitarSet subset loader (data lives outside git; see scripts/fetch-guitarset.py) + posteriorgram cache. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  BASIC_PITCH_MODEL, decodeWav, resample, runBasicPitch, toMono, type BasicPitchRuntime, type ModelOutput,
} from 'ear-engine';
import type { Note } from './metrics.js';

export const DATA_DIR = process.env.EAR_ENGINE_DATA ?? join(homedir(), '.cache', 'ear-engine-data');
export type Split = 'dev' | 'heldout';
export interface ChordSeg { start: number; end: number; label: string }
export interface Excerpt {
  id: string; player: string; split: Split; file: string; sha256: string; kind: 'comp' | 'solo';
  durationSec: number; notes: Note[]; chords: { instructed: ChordSeg[]; performed: ChordSeg[] };
}
export interface Subset { source: string; annotationZipMd5: string; excerpts: Excerpt[] }

export function loadGuitarSet(): Subset | null {
  const meta = join(DATA_DIR, 'guitarset', 'subset.json');
  if (!existsSync(meta)) return null;
  const j = JSON.parse(readFileSync(meta, 'utf8'));
  return {
    source: j.source, annotationZipMd5: j.annotationZipMd5,
    excerpts: j.excerpts.map((e: { id: string; player: string; split: Split; file: string; sha256: string; ref: { durationSec: number; notes: Note[]; chords: Record<string, ChordSeg[]> } }) => ({
      id: e.id, player: e.player, split: e.split, file: e.file, sha256: e.sha256,
      kind: e.id.includes('_comp') ? 'comp' : 'solo', durationSec: e.ref.durationSec, notes: e.ref.notes,
      chords: { instructed: e.ref.chords.instructed ?? [], performed: e.ref.chords.performed ?? [] },
    })),
  };
}

export function loadAudio(e: Excerpt): { audio: Float32Array; sampleRate: number; sha256: string } {
  const bytes = readFileSync(join(DATA_DIR, 'guitarset', 'audio', e.file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== e.sha256) throw new Error(`${e.file}: sha256 ${sha256} != manifest ${e.sha256}; re-run scripts/fetch-guitarset.py`);
  const a = decodeWav(bytes);
  return { audio: toMono(a.channels), sampleRate: a.sampleRate, sha256 };
}
export function loadAudio22k(e: Excerpt): { audio: Float32Array; sha256: string } {
  const { audio, sampleRate, sha256 } = loadAudio(e);
  return { audio: resample(audio, sampleRate, 22050), sha256 };
}

/** Run the network once per (file, model) and cache the posteriorgrams so post-processing sweeps are cheap. */
export async function cachedModelOutput(e: Excerpt, audio22k: Float32Array, runtime: BasicPitchRuntime): Promise<ModelOutput> {
  const dir = join(DATA_DIR, 'bp-cache'); mkdirSync(dir, { recursive: true });
  const path = join(dir, `${e.sha256.slice(0, 16)}-${BASIC_PITCH_MODEL.sha256.slice(0, 8)}.bin`);
  const N = 88, C = 264;
  if (existsSync(path)) {
    const b = readFileSync(path);
    const f = new Float32Array(b.buffer, b.byteOffset + 4, (b.length - 4) / 4);
    const nFrames = b.readUInt32LE(0);
    return { nFrames, note: f.subarray(0, nFrames * N), onset: f.subarray(nFrames * N, 2 * nFrames * N), contour: f.subarray(2 * nFrames * N, 2 * nFrames * N + nFrames * C) };
  }
  const out = await runBasicPitch(audio22k, runtime);
  const hdr = Buffer.alloc(4); hdr.writeUInt32LE(out.nFrames);
  writeFileSync(path, Buffer.concat([hdr, Buffer.from(out.note.buffer, out.note.byteOffset, out.note.byteLength), Buffer.from(out.onset.buffer, out.onset.byteOffset, out.onset.byteLength), Buffer.from(out.contour.buffer, out.contour.byteOffset, out.contour.byteLength)]));
  return out;
}
