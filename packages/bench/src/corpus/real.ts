/**
 * Real audio: GuitarSet (CC BY 4.0, https://zenodo.org/records/3371780 ; fetched by scripts/fetch-guitarset.py into the data dir, never committed)
 * re-captured through the phone chain. Comping excerpts are scored against instructed chord labels; solo excerpts have no chords, so
 * every accept against a random chord target is a phantom (false accept per minute).
 */
import { spellChord } from 'ear-engine';
import { loadGuitarSet, type Excerpt } from '../data.js';
import { loadAudioNative, refStrums, chordAt } from '../verify-data.js';
import { rng } from './dsp.js';
import { capture, CLEAN_PHONE, randomPhone, type PhoneParams } from './phone.js';
import { DF9 } from './players.js';
import type { Built, CaseSpec, TargetEvent, TruthStrum } from './types.js';

const QUAL: Record<string, string> = { maj: '', min: 'm', '7': '7' };
const QPCS: Record<string, number[]> = { '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10] };
export function nameOfLabel(label: string): string | null {
  const m = /^([A-G]#?):(\w+)$/.exec(label);
  return m && QUAL[m[2]!] !== undefined ? m[1] + QUAL[m[2]!] : null;
}
function pureOf(notes: number[], name: string): boolean {
  const sp = spellChord(name), pcs = new Set(notes.map((m) => ((Math.round(m) % 12) + 12) % 12));
  const fifth = (sp.root + 7) % 12;
  return [...pcs].every((p) => sp.pcs.includes(p)) && sp.pcs.filter((p) => p !== fifth).every((p) => pcs.has(p));
}
void QPCS;

export function listRealCases(base: number, mk: (base: number, family: string, sub: string, key: string, quick: boolean, params?: Record<string, unknown>) => CaseSpec): CaseSpec[] {
  const ds = loadGuitarSet();
  if (!ds) return [];
  const L: CaseSpec[] = [];
  const comps = ds.excerpts.filter((e) => e.kind === 'comp'), solos = ds.excerpts.filter((e) => e.kind === 'solo');
  const players = [...new Set(ds.excerpts.map((e) => e.player))].sort();
  players.forEach((pl, pi) => {
    const mine = comps.filter((e) => e.player === pl);
    mine.forEach((e, k) => {
      const q = k === 0;
      if (k < 2) L.push(mk(base, 'real-comp', k === 0 ? 'phone-typical' : 'phone-snr10', e.id, q, { ex: e.id, phone: k === 0 ? 'typical' : 'snr10' }));
      if (k === 2) L.push(mk(base, 'real-comp', 'unprocessed', e.id, false, { ex: e.id, phone: 'clean' }));
    });
    const s = solos.find((e) => e.player === pl);
    if (s) L.push(mk(base, 'real-solo', 'phone-typical', s.id, pi === 1 || pi === 4, { ex: s.id, phone: 'typical' }));
  });
  return L;
}

export function buildReal(spec: CaseSpec): Built {
  const ds = loadGuitarSet()!;
  const e = ds.excerpts.find((x: Excerpt) => x.id === spec.params.ex)!;
  const r = rng(spec.seed);
  const { x, sr } = loadAudioNative(e);
  const maxSec = 20;
  const n = Math.min(x.length, Math.round(maxSec * sr)), durSec = n / sr;
  const scene = x.slice(0, n);
  let phone: PhoneParams = CLEAN_PHONE;
  if (spec.params.phone === 'typical') phone = { ...randomPhone(r, { snrDb: r() < 0.5 ? 30 : 20 }), room: null };
  else if (spec.params.phone === 'snr10') phone = { ...randomPhone(r, { snrDb: 10 }), room: null };
  const audio = capture(scene, sr, phone, spec.seed ^ 0x99);
  const truth: TruthStrum[] = [], targets: TargetEvent[] = [];
  const pool = new Set(DF9);
  if (e.kind === 'comp') {
    for (const seg of e.chords.instructed) {
      if (seg.start > durSec) break;
      const nm = nameOfLabel(seg.label);
      if (nm) pool.add(nm);
      targets.push({ t: Math.max(0, seg.start - 0.1), name: nm ?? '', capo: 0 });
    }
    if (!targets.length || targets[0]!.t > 0) targets.unshift({ t: 0, name: targets[0]?.name ?? 'C', capo: 0 });
    for (const s of refStrums(e, 3)) {
      if (s.t > durSec - 0.5) break;
      const c = chordAt(e, s.t + 0.01);
      const nm = c ? nameOfLabel(c.label) : null;
      if (!c || !nm || s.t > c.end - 0.15) continue;
      truth.push({ t: s.t, label: nm, capo: 0, notes: s.notes, pure: pureOf(s.notes, nm), tag: 'real', sub: spec.sub, scored: true, gap: 1 });
    }
    truth.forEach((s, i) => { s.gap = (truth[i + 1]?.t ?? durSec) - s.t; });
  } else {
    // solo: no chord ground truth; a random chord drill target changes every ~4 s and nothing should be accepted
    let t = 0;
    while (t < durSec) { targets.push({ t, name: DF9[Math.floor(r() * DF9.length)]!, capo: 0 }); t += 3 + r() * 2; }
  }
  return { spec, fs: sr, audio, durSec, truth, targets, pool: [...pool], counts: false, meta: { excerpt: e.id, phone: spec.params.phone, note: 'GuitarSet, phone chain without room IR' } };
}
