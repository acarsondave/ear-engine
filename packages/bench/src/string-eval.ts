/**
 * Per-string (muted/missing string) evaluation. Truth: synthetic `dropped` strings; GuitarSet hexaphonic per-string note
 * annotations (scripts/hex-strings.py). Compares the shipped rule (presence < STRING_MISSING_BELOW) with a per-string logistic
 * fitted on the other source / other players (leave-one-player-out on GuitarSet).   node dist/src/string-eval.js
 */
import { GUITAR_SHAPES, voicingFromFrets, SAL_MIDI_MIN, SAL_NOTES, STRING_MISSING_BELOW } from 'ear-engine';
import { fitLogistic } from './verify-eval.js';
import { loadAll, PLAYERS } from './lopo.js';
import { hexNotes, strumHex } from './diag.js';
import type { Item } from './verify-corpus.js';

export interface SRow { x: number[]; y: number; w: number; p: number; src: string; guitar: number }

/** Per-string feature vector from a note-activation vector, for the logistic tried here only: the verifier ships the plain rule (see DECISIONS, "Per-string detection"). */
export function stringFeatures(act: ArrayLike<number>, voicing: number[], k: number): number[] {
  const m = voicing[k]!;
  const at = (n: number): number => (n >= SAL_MIDI_MIN && n < SAL_MIDI_MIN + SAL_NOTES ? act[n - SAL_MIDI_MIN]! : 0);
  const ae = voicing.map(at);
  const sorted = ae.slice().sort((a, b) => b - a);
  const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)));
  const ref = Math.max(top.reduce((a, b) => a + b, 0) / top.length, 1e-12);
  let A = 0;
  for (let i = 0; i < SAL_NOTES; i++) A += act[i]!;
  A = Math.max(A, 1e-12);
  const a = at(m), p = Math.min(a / ref, 2);
  const nb = Math.max(at(m - 1), at(m + 1)) / ref;
  const shared = voicing.some((o, j) => j !== k && (o - m) % 12 === 0) ? 1 : 0;
  const share = (a * voicing.length) / A;
  return [1, p, Math.log(p + 0.03), Math.min(nb, 2), a / (a + Math.max(at(m - 1), at(m + 1)) + 1e-12), shared, shared * p, Math.min(share, 3), (m - 52) / 12, Math.min(1, ref * voicing.length / A)];
}

function lastEv(it: Item) { return [...it.ev].reverse().find((e) => !e.weak); }

export function buildRows(): SRow[] {
  const { synth, gs } = loadAll();
  const hex = hexNotes();
  const rows: SRow[] = [];
  const push = (ev: NonNullable<ReturnType<typeof lastEv>>, voicing: number[], missing: Set<number>, src: string, guitar: number): void => {
    voicing.forEach((m, k) => {
      const x = stringFeatures(ev.act, voicing, k);
      rows.push({ x, y: missing.has(m) ? 1 : 0, w: 1, p: x[1]!, src, guitar });
    });
  };
  for (const it of synth) { const ev = lastEv(it); if (ev && it.truth.voicing) push(ev, [...new Set(it.truth.voicing)].sort((a, b) => a - b), new Set(it.dropped), 'synth', it.guitar); }
  for (const it of gs) {
    if (!it.dfName || it.via !== 'own') continue;
    const ev = lastEv(it); if (!ev) continue;
    const shape = GUITAR_SHAPES[it.dfName]; if (!shape) continue;
    const v = voicingFromFrets(shape);
    const { plucked } = strumHex(hex[it.seq]!, it.t);
    const pm = new Set(plucked.map((n) => Math.round(n.midi)));
    if (plucked.length < 3 || plucked.filter((n) => v.includes(Math.round(n.midi))).length < Math.ceil(plucked.length * 0.7)) continue; // played shape must resemble the template
    push(ev, v, new Set(v.filter((m) => !pm.has(m))), 'gs', it.guitar);
  }
  return rows;
}

const sig = (z: number): number => 1 / (1 + Math.exp(-z));
function pr(rows: SRow[], pred: (r: SRow) => boolean): string {
  let tp = 0, fp = 0, fn = 0;
  for (const r of rows) { const q = pred(r); if (q && r.y) tp++; else if (q) fp++; else if (r.y) fn++; }
  const n = rows.filter((r) => r.y).length;
  return `P ${(tp / Math.max(1, tp + fp)).toFixed(2)} R ${(tp / Math.max(1, tp + fn)).toFixed(2)} (missing ${n}/${rows.length})`;
}

if (process.argv[1]?.endsWith('string-eval.js')) {
  const rows = buildRows();
  const S = rows.filter((r) => r.src === 'synth'), G = rows.filter((r) => r.src === 'gs');
  console.log('rule  synth', pr(S, (r) => r.p < STRING_MISSING_BELOW), '| gs', pr(G, (r) => r.p < STRING_MISSING_BELOW));
  for (const thr of [0.2, 0.3, 0.45]) console.log(`rule<${thr} synth`, pr(S, (r) => r.p < thr), '| gs', pr(G, (r) => r.p < thr));
  const l2 = Number(process.env.L2 ?? 3), cut = Number(process.env.CUT ?? 0.5);
  // synthetic held out by guitar parity; gs LOPO (trained on synth + other players' gs)
  const out: string[] = [];
  const gsPred: SRow[] = [], gsHit: boolean[] = [];
  for (const p of PLAYERS) {
    const w = fitLogistic([...S, ...G.filter((r) => r.guitar !== p)].map((r) => ({ x: r.x, y: r.y, w: r.w })), l2);
    for (const r of G.filter((q) => q.guitar === p)) { gsPred.push(r); gsHit.push(sig(r.x.reduce((s, v, i) => s + v * w[i]!, 0)) > cut); }
  }
  const idx = new Map(gsPred.map((r, i) => [r, i]));
  out.push('model gs LOPO ' + pr(G, (r) => gsHit[idx.get(r)!]!));
  const gsAll = G.map((r) => ({ x: r.x, y: r.y, w: r.w }));
  const wS = fitLogistic([...G.map((r) => ({ x: r.x, y: r.y, w: r.w }))], l2);
  void gsAll;
  const half = (r: SRow): boolean => r.guitar % 2 === 0;
  const wH = fitLogistic([...S.filter((r) => !half(r)), ...G].map((r) => ({ x: r.x, y: r.y, w: r.w })), l2);
  out.push('model synth (held-out guitars; trained on odd synth + all gs) ' + pr(S.filter(half), (r) => sig(r.x.reduce((s, v, i) => s + v * wH[i]!, 0)) > cut));
  console.log(out.join('\n'));
  void wS;
}
