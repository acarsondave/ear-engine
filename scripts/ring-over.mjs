// Chord changes with the last chord still sounding: how often the right chord counts, and a wrong one.
//   node scripts/ring-over.mjs OUT.jsonl      (build both packages first; SHARD=0/8 runs one eighth)
// real: GuitarSet strums whose new notes spell a drill chord while a foreign note from before is annotated as still sounding.
// syn:  plucked strings. 'damped' stops the old chord before the strum, 'ring' stops each old string only when it is plucked
//       again, 'full' never stops it (harsher than any hand).
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as E from '../packages/ear-engine/dist/index.js';
import * as S from '../packages/bench/dist/src/synth-guitar.js';
const { StrumListener, StringVeto, STRING_MODEL, StrumDecider, targetFromName, GUITAR_SHAPES, decodeWav, toMono } = E;
const DATA = process.env.EAR_ENGINE_DATA ?? homedir() + '/.cache/ear-engine-data';
/** ringLookAt values to compare; 2 = off. */
const LOOKS = (process.env.LOOKS ?? '2,0.5').split(',').map(Number);
const DRILL = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'];
const [SH, OF] = (process.env.SHARD ?? '0/1').split('/').map(Number);
const out = [];
const vetos = new Map();
const veto = (fs) => { if (!vetos.has(fs)) vetos.set(fs, new StringVeto(fs, STRING_MODEL)); return vetos.get(fs); };
function listen(x, sr) {
  const l = new StrumListener({ sampleRate: sr }), ev = [];
  for (let i = 0; i < x.length; i += 1024) ev.push(...l.push(x.subarray(i, i + 1024)));
  ev.push(...l.flush());
  return { ev: ev.filter((e) => !e.sustain), fs: l.fsInt };
}
function run({ ev, fs }, near, target, pool, meta) {
  const v = LOOKS.map((ringLookAt) => {
    const mine = ev.filter(near); if (!mine.length) return null;
    const on = mine[0].onsetTime, d = new StrumDecider(target, { pool, ringLookAt }, veto(fs));
    let r = null; for (const e of mine) if (e.onsetTime === on && (r = d.add(e))) break;
    r ??= d.finish();
    return [r.verdict, +r.confidence.toFixed(3), r.reason, r.checkpoint, (r.suspectStrings ?? []).map((s) => `${s.kind[0]}${s.midi}>${s.altMidi ?? ''}`).join(' ')];
  });
  if (v[0]) out.push(JSON.stringify({ ...meta, v }));
}
const EXTRA = { Cadd9: [-1, 3, 2, 0, 3, 0], Am7: [-1, 0, 2, 0, 1, 0], Em7: [0, 2, 0, 0, 0, 0], G6: [3, 2, 0, 0, 0, 0], Dm7: [-1, -1, 0, 2, 1, 1], Cmaj7: [-1, 3, 2, 0, 0, 0], Fmaj7: [-1, -1, 3, 2, 1, 0], C5: [-1, 3, 5, 5, -1, -1], C5b: [-1, 3, 5, 5, 8, -1], D5: [-1, -1, 0, 2, 3, -1], Dsus2: [-1, -1, 0, 2, 3, 0], Asus2: [-1, 0, 2, 2, 0, 0], Asus4: [-1, 0, 2, 2, 3, 0], Dsus4: [-1, -1, 0, 2, 3, 3], Csharp: [-1, 4, 3, 1, 2, 1] };
const ALL = { ...Object.fromEntries(DRILL.map((n) => [n, GUITAR_SHAPES[n]])), ...EXTRA };
const POOL = DRILL.map((n) => targetFromName(n, { anyVoicing: true })), TG = Object.fromEntries(DRILL.map((n) => [n, targetFromName(n)]));
let seed = +(process.env.BASE ?? 9000000);
// The last chord is a drill chord, or the same wrong chord again: its wrong note is then in the old sound too.
for (const [name, fr] of Object.entries(ALL)) for (const prev of name in EXTRA ? [...DRILL, name] : DRILL) for (let i = 0; i < +(process.env.N ?? 2); i++) {
  seed++;
  if (seed % OF !== SH) continue;
  for (const mode of ['damped', 'ring', 'full']) {
    const r = S.rng(seed * 7919), col = S.randomColour(r, 'typical'), notes = S.shapeNotes(fr), t = 1.4 + r() * 0.4;
    const old = S.shapeNotes(ALL[prev]).map((m, k) => ({ t0: 0.4 + k * 0.01, notes: [m], stopAt: mode === 'damped' ? t - 0.1 : mode === 'ring' && notes[k] !== null ? t + k * 0.01 : undefined }));
    const x = S.renderStrums([...old, { t0: t, notes, down: true, spread: 0.01, gain: fr.map(() => 0.6 + 0.8 * r()) }], t + 1.2, 44100, seed, col);
    const ls = listen(x, 44100), near = (e) => Math.abs(e.onsetTime - t) < 0.12;
    for (const T of DRILL) run(ls, near, TG[T], POOL, { set: mode, prev, name, T, seed, right: name === T });
  }
}
const subset = JSON.parse(readFileSync(DATA + '/guitarset/subset.json')).excerpts, strs = JSON.parse(readFileSync(DATA + '/guitarset/strings.json'));
for (const [k, e] of subset.entries()) {
  if (k % OF !== SH || !e.id.includes('_comp') || !strs[e.id]) continue;
  const a = decodeWav(readFileSync(DATA + '/guitarset/audio/' + e.file)), ls = listen(toMono(a.channels), a.sampleRate);
  for (const t0 of new Set(ls.ev.map((z) => z.onsetTime))) {
    const pcOf = (n) => Math.round(n.midi) % 12;
    const snd = strs[e.id].filter((n) => n.onset < t0 + 0.3 && n.offset > t0 + 0.03), fresh = snd.filter((n) => Math.abs(n.onset - t0) < 0.08);
    const late = snd.filter((n) => n.onset >= t0 + 0.08), held = snd.filter((n) => n.onset <= t0 - 0.08);
    const pcs = new Set(fresh.map(pcOf)); if (pcs.size !== 3 || late.some((n) => !pcs.has(pcOf(n)))) continue;
    const foreign = held.filter((n) => !pcs.has(pcOf(n)));
    let hit = null;
    for (let capo = 0; capo < 8 && !hit; capo++) for (const n of DRILL) { const t = targetFromName(n, { capo }); if (t.pcs.length === 3 && t.pcs.every((p) => pcs.has(p))) { hit = [n, capo]; break; } }
    if (!hit) continue;
    const pool = DRILL.map((n) => targetFromName(n, { capo: hit[1], anyVoicing: true }));
    for (const T of DRILL) run(ls, (z) => z.onsetTime === t0, targetFromName(T, { capo: hit[1] }), pool, { set: foreign.length ? 'realring' : 'realclean', id: e.id, t: t0, name: hit[0], T, right: T === hit[0], foreign: foreign.length });
  }
}
writeFileSync(process.argv[2], out.join('\n') + '\n'); console.log(out.length);
