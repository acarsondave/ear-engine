/** Scenario catalogue: lists reproducible cases (family/sub/key + seed) and builds each one's audio with ground truth. */
import { GUITAR_SHAPES, spellChord } from 'ear-engine';
import { rng, type Rand } from './dsp.js';
import { applyScene, capture, CLEAN_PHONE, randomPhone, type PhoneParams } from './phone.js';
import { CONFUSABLE, DF9, makeStrum, randomStyle, release, shapeOf, shapeStrings, type Mods, type PlayerStyle } from './players.js';
import { makeInstrument, renderStrumsDry, type Instrument, type StrumSpec } from './synth.js';
import type { Built, CaseSpec, TargetEvent, TruthStrum } from './types.js';
import { buildReal, listRealCases } from './real.js';
import { makeSeq, SYNTH_SR } from '../verify-synth.js';
import { shapeNotes } from '../synth-guitar.js';

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const mk = (base: number, family: string, sub: string, key: string, quick: boolean, params: Record<string, unknown> = {}): CaseSpec => {
  const id = `${family}/${sub}/${key}`;
  return { id, family, sub, seed: (hash(id) ^ Math.imul(base, 0x9e3779b1)) >>> 0, quick, params };
};

// ------------------------------------------------------------------ catalogue
const LEARNER_CHORDS_BY_STRING: string[][] = [['E', 'Em', 'G', 'F'], ['A', 'Am', 'C', 'E', 'Em', 'G', 'F'], ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'], ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'], ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'], ['A', 'Am', 'D', 'Dm', 'E', 'Em', 'G', 'F', 'C']];
export const OMC_PAIRS: Array<[string, string]> = [['C', 'Em'], ['Am', 'C'], ['G', 'Em'], ['D', 'A'], ['Dm', 'F']];
export const OF_SONGS: Record<string, string[]> = { 'G-D-Em-C': ['G', 'D', 'Em', 'C'], 'C-G-Am-F': ['C', 'G', 'Am', 'F'], 'A-D-E-A': ['A', 'D', 'E', 'A'], 'Am-F-C-G': ['Am', 'F', 'C', 'G'] };
export const HIGHLIGHT_PAIRS: Array<[string, string]> = [['Em', 'C'], ['G', 'Em'], ['C', 'Am'], ['D', 'Dsus2'], ['D', 'Dsus4'], ['E', 'Em'], ['A', 'A7'], ['A', 'Asus2'], ['E', 'E7'], ['C', 'Cadd9'], ['G', 'G7'], ['D', 'D7'], ['E', 'Esus4'], ['F', 'Fmaj7'], ['Am', 'A'], ['Dm', 'D'], ['E', 'E5'], ['A', 'A5'], ['D', 'D5'], ['G', 'G5'], ['C', 'C5'], ['C', 'C7'], ['B7', 'E7']];

export interface Plan { quick: boolean; base: number }
const pick = <T,>(r: Rand, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;

export function listCases(base: number, reps = 1): CaseSpec[] {
  const L: CaseSpec[] = [];
  // 1/2: lab synth + phone chain. Same musical content, increasing capture damage.
  for (const [phone, nQuick, nFull] of [['clean', 3, 6], ['room', 2, 5], ['snr30', 3, 6], ['snr20', 3, 6], ['snr10', 3, 6]] as const)
    for (let k = 0; k < nFull; k++) L.push(mk(base, 'synth', phone, `k${k}`, k < nQuick, { phone }));
  // 0: anchor. The repository's earlier synthetic guitar (what the shipped verifier weights were fitted on, so in-distribution, optimistic).
  for (let g = 0; g < 6; g++) L.push(mk(base, 'anchor', 'legacy-synth', `g${g}`, g < 3, { guitar: g }));
  // 3: learner errors
  for (let s = 0; s < 6; s++) {
    for (let k = 0; k < 3; k++) L.push(mk(base, 'learner', `mute-s${s}`, `k${k}`, k === 0 && s % 2 === 0 || (k === 0 && s === 5), { kind: 'mute', s, chord: pick(rng(hash(`m${s}${k}`)), LEARNER_CHORDS_BY_STRING[s]!) }));
    for (let k = 0; k < 2; k++) L.push(mk(base, 'learner', `buzz-s${s}`, `k${k}`, k === 0 && s % 2 === 1, { kind: 'buzz', s, chord: pick(rng(hash(`b${s}${k}`)), LEARNER_CHORDS_BY_STRING[s]!) }));
    L.push(mk(base, 'learner', `dead-s${s}`, 'k0', s === 3, { kind: 'dead', s, chord: pick(rng(hash(`d${s}`)), LEARNER_CHORDS_BY_STRING[s]!) }));
  }
  DF9.forEach((c, i) => L.push(mk(base, 'learner', 'wrong-finger', c, i % 3 === 0, { kind: 'wrongfinger', chord: c })));
  for (const [c, v] of [['F', 'open'], ['F', 'mute'], ['F', 'buzz'], ['Bm', 'open']] as const) L.push(mk(base, 'learner', `no-barre-${v}`, c, c === 'F' && v !== 'buzz', { kind: 'barre', chord: c, variant: v }));
  for (const [c, n] of [['D', 1], ['D', 2], ['C', 1], ['Dm', 1], ['A', 1], ['Am', 1], ['Dm', 2]] as const) L.push(mk(base, 'learner', `extra-low-${n}`, c, c === 'D' && n === 1 || c === 'C', { kind: 'extra', chord: c, n }));
  for (const [cents, ch] of [[-20, 'G'], [-10, 'D'], [10, 'Em'], [20, 'C'], [-20, 'A'], [20, 'Am']] as const) L.push(mk(base, 'learner', `tune-all${cents > 0 ? '+' : ''}${cents}`, ch, ch === 'G' || ch === 'C', { kind: 'tuneAll', chord: ch, cents }));
  for (const [ch, cents] of [['G', 35], ['C', -35]] as const) L.push(mk(base, 'learner', `tune-all${cents > 0 ? '+' : ''}${cents}`, ch, false, { kind: 'tuneAll', chord: ch, cents }));
  for (const [ch, idx] of [['G', 2], ['Em', 4], ['C', 5], ['A', 1], ['D', 3], ['Am', 2]] as const) L.push(mk(base, 'learner', 'tune-one-30', `${ch}-s${idx}`, ch === 'G' || ch === 'D', { kind: 'tuneOne', chord: ch, idx, cents: idx % 2 ? 30 : -30 }));
  for (const capo of [0, 1, 2, 3, 4, 5, 6, 7]) for (const ch of ['G', 'Am', 'C', 'D', 'Em', 'E', 'A']) L.push(mk(base, 'learner', `capo-${capo}`, ch, (ch === 'G' || ch === 'Am') && (capo === 3 || (capo === 1 && ch === 'Am') || capo === 0), { kind: 'capo', chord: ch, capo }));
  for (const [capo, ch] of [[2, 'D'], [4, 'C']] as const) L.push(mk(base, 'learner', 'capo-forgotten', `${ch}-${capo}`, capo === 2, { kind: 'capoForgot', chord: ch, capo }));
  // 4: drill timing
  for (const ch of ['C', 'G', 'Em', 'Am', 'D', 'F']) for (const lift of ['ring', 'silent'] as const) L.push(mk(base, 'drill-cp', `placements-${lift}`, ch, (ch === 'C' || ch === 'Em') && lift === 'ring' || (ch === 'G' && lift === 'silent'), { target: ch, lift, reps: 12, repSec: ch === 'G' ? 1.0 : 1.5 }));
  for (const [t, w] of [['C', 'Em'], ['Em', 'C'], ['G', 'Em'], ['Am', 'C'], ['D', 'Dsus2'], ['E', 'Em'], ['A', 'A7']] as const) L.push(mk(base, 'drill-cp', 'wrong-chord', `${t}-vs-${w}`, (t === 'C' && w === 'Em') || (t === 'Am'), { target: t, wrong: w, lift: 'ring', reps: 8, repSec: 1.4 }));
  OMC_PAIRS.forEach(([a, b], pi) => [20, 40, 60, 80, 100].forEach((rate) => L.push(mk(base, 'drill-omc', `rate-${rate}`, `${a}-${b}`, pi < 2 && (rate === 40 || rate === 80 || rate === 100 && pi === 0), { a, b, rate, changes: rate >= 80 ? 20 : 12 }))));
  for (const [a, b] of [['C', 'Em'], ['Am', 'C']] as const) L.push(mk(base, 'drill-omc', 'restrum-no-change', `${a}-${b}`, a === 'C', { a, b, rate: 60, changes: 12, noChange: true }));
  Object.keys(OF_SONGS).forEach((song, si) => {
    for (const variant of ['cont', 'palm', 'single', 'late'] as const) L.push(mk(base, 'drill-of', variant, song, si < 2 && (variant === 'cont' || variant === 'single' && si === 0), { song, variant, bpm: variant === 'single' ? 56 : 72 + si * 8, bars: 6 }));
  });
  // 5: confusables. Highlighted pairs always run; the full run adds every unordered pair of the 26 chords with distinct pitch-class sets.
  const hl = new Set(HIGHLIGHT_PAIRS.map(([a, b]) => [a, b].sort().join('|')));
  const done = new Set<string>();
  const addPair = (a: string, b: string, quick: boolean): void => {
    const key = [a, b].sort().join('|');
    if (done.has(key)) return;
    if (spellChord(a).pcs.slice().sort().join() === spellChord(b).pcs.slice().sort().join()) return;
    done.add(key);
    L.push(mk(base, 'confusable', hl.has(key) ? 'highlight' : 'other', key.replace('|', '-'), quick, { a, b }));
  };
  HIGHLIGHT_PAIRS.forEach(([a, b], i) => addPair(a, b, i < 12));
  for (let i = 0; i < CONFUSABLE.length; i++) for (let j = i + 1; j < CONFUSABLE.length; j++) addPair(CONFUSABLE[i]!, CONFUSABLE[j]!, hash(`q${CONFUSABLE[i]}${CONFUSABLE[j]}`) % 40 === 0);
  // 6: real audio
  L.push(...listRealCases(base, mk));
  if (reps <= 1) return L;
  // replicates: same scenario, fresh random draw (instrument, phone, player), only for synthetic families
  const out = [...L];
  for (const c of L) {
    if (c.quick === undefined || c.family.startsWith('real') || c.family === 'anchor' || c.sub === 'other') continue;
    for (let k = 1; k < reps; k++) { const id = `${c.id}#r${k}`; out.push({ ...c, id, seed: (hash(id) ^ Math.imul(base, 0x9e3779b1)) >>> 0, quick: false }); }
  }
  return out;
}

// ------------------------------------------------------------------ building
function phoneFor(kind: string, r: Rand): { phone: PhoneParams; room: boolean } {
  if (kind === 'clean') return { phone: CLEAN_PHONE, room: false };
  if (kind === 'room') return { phone: { ...CLEAN_PHONE, room: { rt60: 0.2 + r() * 0.6, drrDb: 0 + r() * 12 } }, room: true };
  if (kind === 'typical') return { phone: randomPhone(r, { snrDb: r() < 0.6 ? 30 : 20 }), room: true };
  if (kind.startsWith('snr')) return { phone: randomPhone(r, { snrDb: +kind.slice(3) }), room: true };
  throw new Error(`phone kind ${kind}`);
}

class Timeline {
  strums: StrumSpec[] = []; truth: TruthStrum[] = []; targets: TargetEvent[] = [];
  add(sp: StrumSpec, tr: { label: string; capo: number; tag: string; sub: string; scored?: boolean; note?: string }): void {
    this.strums.push(sp);
    this.truth.push({ t: sp.t, label: tr.label, capo: tr.capo, strings: sp.strings, tag: tr.tag, sub: tr.sub, scored: tr.scored ?? true, gap: 2, note: tr.note });
  }
  target(t: number, name: string, capo = 0): void { this.targets.push({ t: Math.max(0, t), name, capo }); }
  finish(tail: number): number {
    const order = this.strums.map((_, i) => i).sort((a, b) => this.strums[a]!.t - this.strums[b]!.t);
    this.strums = order.map((i) => this.strums[i]!); this.truth = order.map((i) => this.truth[i]!);
    const end = (this.strums.at(-1)?.t ?? 0) + tail;
    this.truth.forEach((s, i) => { s.gap = (this.truth[i + 1]?.t ?? end) - s.t; });
    this.targets.sort((a, b) => a.t - b.t);
    return end;
  }
}

function renderBuilt(spec: CaseSpec, tl: Timeline, durSec: number, fs: number, inst: Instrument, pk: { phone: PhoneParams; room: boolean }, pool: string[], counts: boolean, meta: Record<string, unknown>): Built {
  const dry = renderStrumsDry(tl.strums, durSec, fs, inst, spec.seed ^ 0x1234);
  const scene = applyScene(dry, inst.bodyIR, pk.room ? pk.phone.room : null, fs, rng(spec.seed ^ 0x77));
  const audio = capture(scene, fs, pk.phone, spec.seed ^ 0x99);
  return { spec, fs, audio, durSec, truth: tl.truth, targets: tl.targets, pool, counts, meta: { instrument: `${inst.kind}/${inst.bodyName}`, phone: pk.phone, ...meta } };
}

function common(spec: CaseSpec): { r: Rand; fs: number; inst: Instrument; style: PlayerStyle } {
  const r = rng(spec.seed);
  const fs = r() < 0.5 ? 44100 : 48000;
  return { r, fs, inst: makeInstrument(r, fs), style: randomStyle(r) };
}
const bigPool = (extra: string[]): string[] => [...new Set([...DF9, ...extra])];

function buildSynth(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor(String(spec.params.phone), r);
  const tl = new Timeline();
  let t = 1.0, prev = '';
  for (let i = 0; i < 6; i++) {
    let c = pick(r, DF9); if (c === prev) c = DF9[(DF9.indexOf(c) + 1) % 9]!; prev = c;
    const sp = makeStrum(t, shapeStrings(shapeOf(c), {}, style, r), style, r, { label: c, amp: i % 4 === 3 ? 0.5 : 1 });
    tl.target(i === 0 ? 0 : t - 0.45, c);
    tl.add(sp, { label: c, capo: 0, tag: i % 4 === 3 ? 'soft' : 'normal', sub: spec.sub });
    const gap = 1.5 + r() * 0.7;
    const mode = pick(r, ['ring', 'fretted', 'all'] as const);
    release(sp, t + gap - 0.2, mode);
    t += gap;
  }
  const dur = tl.finish(1.6);
  return renderBuilt(spec, tl, dur, fs, inst, pk, DF9, false, {});
}

function faultMods(p: Record<string, unknown>, sh: ReturnType<typeof shapeOf>, r: Rand): { mods: Mods; note: string } {
  const frets = sh.frets, snd = frets.map((f, i) => [f, i] as const).filter(([f]) => f >= 0).map(([, i]) => i);
  switch (p.kind) {
    case 'mute': return { mods: { mute: [p.s as number] }, note: `string ${(p.s as number) + 1} muted (thud)` };
    case 'buzz': return { mods: { buzz: [p.s as number] }, note: `string ${(p.s as number) + 1} buzzes` };
    case 'dead': return { mods: { dead: [p.s as number] }, note: `string ${(p.s as number) + 1} dead (tick)` };
    case 'wrongfinger': {
      const cand = snd.filter((i) => frets[i]! > 0 || true);
      const i = pick(r, cand); const d = frets[i]! === 0 ? 1 : r() < 0.5 ? -1 : 1;
      return { mods: { shift: { [i]: d } }, note: `string ${i + 1} fretted ${d > 0 ? '+1' : '-1'} semitone` };
    }
    case 'barre': return { mods: { barreOff: p.variant as 'open' | 'mute' | 'buzz' }, note: `barre missing (${p.variant})` };
    case 'extra': {
      const first = snd[0]!, below = Array.from({ length: first }, (_, k) => first - 1 - k);
      return { mods: { extra: below.slice(0, p.n as number) }, note: `open string(s) ${below.slice(0, p.n as number).map((x) => x + 1).join(',')} strummed too` };
    }
    case 'tuneAll': return { mods: { tuneAll: p.cents as number }, note: `whole guitar ${p.cents} cents` };
    case 'tuneOne': return { mods: { tuneOne: { idx: p.idx as number, cents: p.cents as number } }, note: `string ${(p.idx as number) + 1} ${p.cents} cents` };
    case 'capo': return { mods: {}, note: `capo ${p.capo}` };
    case 'capoForgot': return { mods: {}, note: `capo ${p.capo} on, target without capo` };
    default: throw new Error('fault kind');
  }
}

function buildLearner(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor('typical', r);
  const p = spec.params, chord = String(p.chord);
  const capo = p.kind === 'capo' || p.kind === 'capoForgot' ? Number(p.capo) : Number(p.faultCapo ?? 0); // faultCapo: training augmentation only (string-lab.ts)
  const sh = shapeOf(chord, capo);
  const tl = new Timeline();
  const targetCapo = p.kind === 'capoForgot' ? 0 : capo;
  tl.target(0, chord, targetCapo);
  let t = 1.0;
  for (let i = 0; i < 6; i++) {
    const fault = i % 2 === 1 && p.kind !== 'capo';
    const f = fault ? faultMods(p, sh, r) : { mods: {} as Mods, note: p.kind === 'capo' ? `capo ${capo}` : 'clean' };
    const sp = makeStrum(t, shapeStrings(sh, f.mods, style, r), style, r, { label: chord });
    tl.add(sp, { label: chord, capo, tag: fault ? 'fault' : 'control', sub: fault || p.kind === 'capo' ? spec.sub : `${spec.sub}/ctl`, note: f.note });
    const gap = 1.6 + r() * 0.5;
    release(sp, t + gap - 0.2, pick(r, ['ring', 'fretted', 'all'] as const));
    t += gap;
  }
  const dur = tl.finish(1.6);
  return renderBuilt(spec, tl, dur, fs, inst, pk, bigPool([chord]), false, { chord });
}

function buildCp(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor('typical', r);
  const p = spec.params, T = String(p.target), W = String(p.wrong ?? p.target);
  const reps = Number(p.reps), repSec = Number(p.repSec);
  const tl = new Timeline();
  tl.target(0, T);
  const sh = shapeOf(W);
  for (let j = 0; j < reps; j++) {
    const t = 1.0 + j * repSec + (r() - 0.5) * 0.08;
    const sp = makeStrum(t, shapeStrings(sh, {}, style, r), style, r, { label: W, down: true });
    // the player lifts the fingers `ringSec` after the strum: fretted strings stop, open strings keep ringing ('ring') or the hand mutes everything ('silent')
    release(sp, t + Math.max(0.35, repSec - 0.65), p.lift === 'ring' ? 'fretted' : 'all');
    tl.add(sp, { label: W, capo: 0, tag: 'placement', sub: spec.sub });
  }
  const dur = tl.finish(1.6);
  return renderBuilt(spec, tl, dur, fs, inst, pk, DF9, true, { liftMode: p.lift });
}

function buildOmc(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor('typical', r);
  const p = spec.params, a = String(p.a), b = String(p.b), rate = Number(p.rate), n = Number(p.changes) + 1;
  const iv = 60 / rate;
  const tl = new Timeline();
  tl.target(0, a);
  const jitter = Math.min(0.04, 0.012 + 0.0004 * rate);
  const times: number[] = [];
  for (let j = 0; j < n; j++) times.push(1.0 + j * iv + (r() - 0.5) * 2 * jitter);
  for (let j = 0; j < n; j++) {
    const c = p.noChange ? a : j % 2 ? b : a;
    const t = times[j]!;
    const sp = makeStrum(t, shapeStrings(shapeOf(c), {}, style, r), style, r, { label: c, down: true });
    release(sp, (times[j + 1] ?? t + 1) - 0.12, r() < 0.5 ? 'ring' : 'fretted');
    tl.add(sp, { label: c, capo: 0, tag: 'change', sub: spec.sub });
    // the app advances the target shortly after the strum (open-loop schedule: strike + 55% of the interval, within [0.25 s, next strum - 0.08 s])
    if (j + 1 < n && !p.noChange) tl.target(Math.min(Math.max(t + 0.55 * iv, t + 0.25), times[j + 1]! - 0.08), j % 2 ? a : b);
  }
  const dur = tl.finish(1.6);
  return renderBuilt(spec, tl, dur, fs, inst, pk, bigPool([a, b]), true, { rate });
}

function buildOf(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor('typical', r);
  const p = spec.params, prog = OF_SONGS[String(p.song)]!, bpm = Number(p.bpm), bars = Number(p.bars), variant = String(p.variant);
  const eighth = 30 / bpm, barSec = eighth * 8;
  const tl = new Timeline();
  const slots: Array<[number, boolean]> = [[0, true], [2, true], [3, false], [5, false], [6, true], [7, false]];
  let prevChord = prog[prog.length - 1]!;
  for (let bar = 0; bar < bars; bar++) {
    const c = prog[bar % prog.length]!;
    const t0 = 1.0 + bar * barSec;
    tl.target(bar === 0 ? 0 : t0 - 0.25, c);
    if (variant === 'single') {
      const sp = makeStrum(t0 + (r() - 0.5) * 0.04, shapeStrings(shapeOf(c), {}, style, r), style, r, { label: c, down: true });
      release(sp, t0 + barSec - 0.15, 'fretted');
      tl.add(sp, { label: c, capo: 0, tag: 'beat1', sub: spec.sub });
      continue;
    }
    for (const [slot, down] of slots) {
      const t = t0 + slot * eighth + gaussJ(r) * 0.012;
      const late = variant === 'late' && slot === 0 && bar > 0 && r() < 0.5;
      const chordPlayed = late ? prevChord : c;
      const sh = shapeOf(chordPlayed);
      const sp = makeStrum(t, shapeStrings(sh, down ? {} : { topK: 3 + (r() < 0.5 ? 1 : 0) }, style, r), style, r, { label: chordPlayed, down, amp: slot === 0 ? 1 : down ? 0.8 : 0.55, palm: variant === 'palm' });
      tl.add(sp, { label: chordPlayed, capo: 0, tag: slot === 0 ? (late ? 'late' : 'beat1') : down ? 'down' : 'up', sub: spec.sub, scored: slot === 0, note: late ? `late change: still on ${prevChord}` : undefined });
    }
    prevChord = c;
  }
  const dur = tl.finish(1.8);
  return renderBuilt(spec, tl, dur, fs, inst, pk, bigPool(prog), false, { bpm, song: p.song });
}
const gaussJ = (r: Rand): number => (r() + r() + r() - 1.5) / 0.5;

function buildConfusable(spec: CaseSpec): Built {
  const { r, fs, inst, style } = common(spec);
  const pk = phoneFor('typical', r);
  const a = String(spec.params.a), b = String(spec.params.b);
  const seq = [a, b, b, a]; // target a for strums 1-2, then b for 3-4
  const tl = new Timeline();
  let t = 0.9;
  tl.target(0, a);
  seq.forEach((c, i) => {
    if (i === 2) tl.target(t - 0.5, b);
    const sp = makeStrum(t, shapeStrings(shapeOf(c), {}, style, r), style, r, { label: c, down: true });
    const target = i < 2 ? a : b;
    tl.add(sp, { label: c, capo: 0, tag: c === target ? 'target' : 'rival', sub: spec.sub, note: `${c} played, target ${target}` });
    const gap = 1.35 + r() * 0.3;
    release(sp, t + gap - 0.2, pick(r, ['ring', 'fretted', 'all'] as const));
    t += gap;
  });
  const dur = tl.finish(1.6);
  return renderBuilt(spec, tl, dur, fs, inst, pk, bigPool([a, b]), false, { a, b });
}

function buildAnchor(spec: CaseSpec): Built {
  const g = Number(spec.params.guitar);
  const { seq, audio } = makeSeq(g + 20, 0, { split: 'test', nStrums: 10, chords: DF9, missingRate: 0 });
  const tl = new Timeline();
  seq.strums.forEach((s, i) => {
    const frets = GUITAR_SHAPES[s.chord]!;
    const notes = shapeNotes(frets);
    const strings = notes.map((m, k) => ({ midi: m ?? 40 + k * 5, cents: 0, state: m === null ? ('skipped' as const) : ('ring' as const), vel: 1, fret: frets[k]! }));
    tl.target(i === 0 ? 0 : s.t - 0.3, s.chord);
    tl.add({ t: s.t, down: true, spreadSec: 0, amp: s.amp, strings, label: s.chord }, { label: s.chord, capo: 0, tag: 'legacy', sub: spec.sub });
  });
  tl.finish(0.6);
  return { spec, fs: SYNTH_SR, audio, durSec: audio.length / SYNTH_SR, truth: tl.truth, targets: tl.targets, pool: DF9, counts: false, meta: { guitar: g, level: seq.level } };
}

export async function buildCase(spec: CaseSpec): Promise<Built> {
  switch (spec.family) {
    case 'synth': return buildSynth(spec);
    case 'anchor': return buildAnchor(spec);
    case 'learner': return buildLearner(spec);
    case 'drill-cp': return buildCp(spec);
    case 'drill-omc': return buildOmc(spec);
    case 'drill-of': return buildOf(spec);
    case 'confusable': return buildConfusable(spec);
    case 'real-comp': case 'real-solo': return buildReal(spec);
    default: throw new Error(`unknown family ${spec.family}`);
  }
}
void GUITAR_SHAPES;
