/** Builds scored items (a strum, its truth, its engine evidence) for the verification bench: synthetic + GuitarSet comping. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { spellChord, type StrumEvidence, type StrumListenerOptions } from 'ear-engine';
import { DATA_DIR, loadGuitarSet, type Excerpt } from './data.js';
import { cachedEvidence, chordAt, engineHash, refStrums, runListener } from './verify-data.js';
import { makeSeq, SYNTH_SR } from './verify-synth.js';

export interface Truth { name: string; root: number; pcs: number[]; voicing?: number[] }
export interface Item {
  src: 'synth' | 'gs';
  split: 'dev' | 'heldout';
  seq: string;
  guitar: number;
  t: number;
  truth: Truth;
  dropped: number[];
  overlap: boolean;
  /** evidence for this strum (one per checkpoint), empty = strum never detected */
  ev: StrumEvidence[];
  /** detected onset minus true onset, seconds (null = missed) */
  onsetErr: number | null;
  /** chord name as the Daily Fret detector would know it ('A','Am',...) or null when outside its 9 */
  dfName: string | null;
  /** GuitarSet: every played note is a tone of the labelled chord and every tone but the perfect fifth is played (labels of jazz voicings are otherwise not a fair description); synthetic: always true */
  pure: boolean;
}

const GS_QUAL: Record<string, number[]> = { maj: [0, 4, 7], min: [0, 3, 7], '7': [0, 4, 7, 10], hdim7: [0, 3, 6, 10] };
const PCS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function gsTruth(label: string): Truth | null {
  const m = /^([A-G]#?):(\w+)$/.exec(label);
  if (!m || !GS_QUAL[m[2]!]) return null;
  const root = PCS.indexOf(m[1]!);
  return { name: label, root, pcs: GS_QUAL[m[2]!]!.map((i) => (root + i) % 12) };
}
const DF_NAMES: Record<string, string> = { 'A:maj': 'A', 'A:min': 'Am', 'C:maj': 'C', 'D:maj': 'D', 'D:min': 'Dm', 'E:maj': 'E', 'E:min': 'Em', 'G:maj': 'G', 'F:maj': 'F' };

/** Every played note is a chord tone and every required tone (all but a perfect fifth) is played: the label is a fair description of the strum. */
function isPure(notes: number[], truth: Truth): boolean {
  const played = new Set(notes.map((m) => Math.round(m) % 12));
  const required = truth.pcs.filter((p, i) => !(i === 2 && truth.name.endsWith(':maj')) && !(i === 2 && (truth.name.endsWith(':min') || truth.name.endsWith(':7'))));
  return [...played].every((p) => truth.pcs.includes(p)) && required.every((p) => played.has(p));
}

function groupByOnset(evs: StrumEvidence[]): Map<number, StrumEvidence[]> {
  const g = new Map<number, StrumEvidence[]>();
  for (const e of evs) { const k = Math.round(e.onsetTime * 1e4); (g.get(k) ?? g.set(k, []).get(k)!).push(e); }
  return g;
}
function matchEvidence(groups: Map<number, StrumEvidence[]>, t: number, used: Set<number>, tol = 0.2, carry = false): { ev: StrumEvidence[]; err: number } | null {
  let best: number | null = null, bd = tol;
  for (const k of groups.keys()) { if (used.has(k)) continue; const d = Math.abs(k / 1e4 - t); if (d <= bd) { bd = d; best = k; } }
  if (best === null) {
    // Fast strumming (< refractory apart): the last strike's evidence stands for a strum the detector merged into it.
    if (!carry) return null;
    for (const k of groups.keys()) { const o = k / 1e4; if (o <= t + 0.02 && o >= t - 0.7 && (best === null || o > best / 1e4)) best = k; }
    if (best === null) return null;
    return { ev: groups.get(best)!.sort((a, b) => a.checkpoint - b.checkpoint), err: best / 1e4 - t };
  }
  used.add(best);
  return { ev: groups.get(best)!.sort((a, b) => a.checkpoint - b.checkpoint), err: best / 1e4 - t };
}

export interface SynthSpec { split: 'dev' | 'heldout'; guitars: number; seqsPerGuitar: number; nStrums?: number; chords?: string[]; missingRate?: number }
export const SPECS: Record<'dev' | 'heldout', SynthSpec> = {
  dev: { split: 'dev', guitars: 12, seqsPerGuitar: 8 },
  heldout: { split: 'heldout', guitars: 8, seqsPerGuitar: 8 },
};

export function synthItems(spec: SynthSpec, listener: Partial<StrumListenerOptions> = {}, keepAudio?: (id: string, audio: Float32Array) => void): Item[] {
  const items: Item[] = [];
  for (let g = 0; g < spec.guitars; g++) for (let i = 0; i < spec.seqsPerGuitar; i++) {
    const { seq, audio } = makeSeq(g, i, spec);
    keepAudio?.(seq.id, audio);
    const groups = groupByOnset(runListener(audio, SYNTH_SR, listener));
    const used = new Set<number>();
    for (const s of seq.strums) {
      const sp = spellChord(s.chord);
      const m = matchEvidence(groups, s.t, used);
      items.push({ src: 'synth', split: spec.split, seq: seq.id, guitar: g, t: s.t, truth: { name: s.chord, root: sp.root, pcs: sp.pcs, voicing: s.expected }, dropped: s.dropped, overlap: s.overlap, ev: m?.ev ?? [], onsetErr: m?.err ?? null, pure: true, dfName: s.chord.length <= 2 && ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'].includes(s.chord) ? s.chord : null });
    }
  }
  return items;
}

export function gsItems(split: 'dev' | 'heldout', listener: Partial<StrumListenerOptions> = {}, tag = ''): Item[] {
  const ds = loadGuitarSet();
  if (!ds) throw new Error('GuitarSet missing: python3 scripts/fetch-guitarset.py');
  const items: Item[] = [];
  for (const e of ds.excerpts.filter((x: Excerpt) => x.kind === 'comp' && x.split === split)) {
    const groups = groupByOnset(cachedEvidence(e, listener, tag));
    const used = new Set<number>();
    for (const s of refStrums(e, 3)) {
      const c = chordAt(e, s.t + 0.01);
      const truth = c ? gsTruth(c.label) : null;
      if (!truth || s.t > c!.end - 0.15) continue; // truth must cover the strum's analysis window
      const m = matchEvidence(groups, s.t, used, 0.2, true);
      items.push({ src: 'gs', split, seq: e.id, guitar: Number(e.id.slice(0, 2)), t: s.t, truth, dropped: [], overlap: false, ev: m?.ev ?? [], onsetErr: m?.err ?? null, dfName: DF_NAMES[truth.name] ?? null, pure: isPure(s.notes, truth) });
    }
  }
  return items;
}

export function cachedItems(kind: 'synth' | 'gs', split: 'dev' | 'heldout', listener: Partial<StrumListenerOptions>, tag: string, build: () => Item[]): Item[] {
  const dir = join(DATA_DIR, 'verify-cache'); mkdirSync(dir, { recursive: true });
  const key = createHash('sha1').update(JSON.stringify([kindKey(kind, split), listener, tag, engineHash()])).digest('hex').slice(0, 12);
  const path = join(dir, `items-${kind}-${split}-${key}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'), (k, v) => (k === 'act' ? Float64Array.from(v) : v));
  const items = build();
  writeFileSync(path, JSON.stringify(items, (k, v) => (v instanceof Float64Array ? Array.from(v, (n) => Math.round(n * 1e5) / 1e5) : v)));
  return items;
}
const kindKey = (kind: string, split: string): string => JSON.stringify([kind, split, SPECS, 'v8']);
