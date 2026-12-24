/**
 * ear-engine benchmark harness (M0 skeleton).
 *
 * Scores engine modules against the fixtures in /fixtures and writes results/latest.json with
 * everything needed to compare runs: git commit, Node/ORT versions, model SHA256, fixture SHA256s,
 * parameters. It prints exactly what it measured; nothing is hard-coded.
 *
 * Read the caveats before quoting numbers:
 *  - 8 single-note guitar clips + 1 vocal clip: this is a regression tripwire, NOT a benchmark of
 *    general accuracy. These clips have no held-out split; the GuitarSet one is in data.ts.
 *  - Guitar onset labels come from the dataset's MIDI, which its authors warn can be off by up to
 *    ~100 ms; offsets there are crop ends, so only onset+pitch F1 is scored for guitar.
 *  - Vocal truth is the human-corrected annotation of one annotator.
 *  - Latency = wall-clock on this host's CPU for the whole file (real-time factor), plus the YIN
 *    algorithmic delay. It is not end-to-end device latency.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { decodeWav, transcribe, MonophonicStream, BASIC_PITCH_MODEL, type PitchedNoteEvent } from 'ear-engine';
import { createNodeRuntime } from 'ear-engine/node';

interface TruthNote { onset: number; offset: number; midi: number }
interface Fx {
  id: string; file: string; kind: string; sha256: string;
  truth: { notes: TruthNote[]; offsetReliable: boolean };
}
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const fixtures = JSON.parse(readFileSync(root + 'fixtures/manifest.json', 'utf8')).fixtures as Fx[];

export interface Counts { tp: number; fp: number; fn: number; onsetErrMs: number[] }

/** Greedy one-to-one matching (nearest onset first). pitchTolSemitones is applied to the nominal MIDI number. */
export function matchNotes(ref: TruthNote[], est: { onset: number; offset: number; midi: number }[], o: { onsetTolSec: number; pitchTol: number; useOffset: boolean }): Counts {
  const cand: { r: number; e: number; d: number }[] = [];
  ref.forEach((r, i) => est.forEach((e, j) => {
    // reference pitches may be fractional (vocal annotations): compare against the nearest nominal MIDI note
    if (Math.abs(Math.round(r.midi) - e.midi) > o.pitchTol) return;
    const d = Math.abs(r.onset - e.onset);
    if (d > o.onsetTolSec) return;
    if (o.useOffset) {
      const tol = Math.max(0.05, 0.2 * (r.offset - r.onset));
      if (Math.abs(r.offset - e.offset) > tol) return;
    }
    cand.push({ r: i, e: j, d });
  }));
  cand.sort((a, b) => a.d - b.d);
  const ur = new Set<number>(), ue = new Set<number>();
  const errs: number[] = [];
  for (const c of cand) {
    if (ur.has(c.r) || ue.has(c.e)) continue;
    ur.add(c.r); ue.add(c.e);
    errs.push((est[c.e]!.onset - ref[c.r]!.onset) * 1000);
  }
  return { tp: ur.size, fp: est.length - ue.size, fn: ref.length - ur.size, onsetErrMs: errs };
}

const prf = (c: Counts) => {
  const p = c.tp + c.fp ? c.tp / (c.tp + c.fp) : 0;
  const r = c.tp + c.fn ? c.tp / (c.tp + c.fn) : 0;
  return { precision: p, recall: r, f1: p + r ? (2 * p * r) / (p + r) : 0 };
};
const add = (a: Counts, b: Counts): Counts => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn, onsetErrMs: [...a.onsetErrMs, ...b.onsetErrMs] });
const zero = (): Counts => ({ tp: 0, fp: 0, fn: 0, onsetErrMs: [] });
const median = (x: number[]) => (x.length ? [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)]! : null);
const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);

function git(cmd: string): string {
  try { return execSync(cmd, { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
}

async function main() {
  const runtime = await createNodeRuntime();
  const ortVersion = JSON.parse(readFileSync(root + 'node_modules/onnxruntime-node/package.json', 'utf8')).version;
  const systems: Record<string, Record<string, { counts: Counts; audioSec: number; wallMs: number }>> = {};
  const get = (sys: string, group: string) => ((systems[sys] ??= {})[group] ??= { counts: zero(), audioSec: 0, wallMs: 0 });

  // warm-up so the first-run JIT/session cost is not billed to a fixture
  await transcribe(new Float32Array(22050), 22050, runtime);

  for (const fx of fixtures) {
    const a = decodeWav(readFileSync(root + 'fixtures/' + fx.file));
    const x = a.channels[0]!;
    const dur = x.length / a.sampleRate;
    const group = fx.kind;
    const truth = fx.truth.notes;

    // 1. Basic Pitch via ear-engine
    let t0 = performance.now();
    const res = await transcribe(x, a.sampleRate, runtime);
    const wallBp = performance.now() - t0;
    const bp = res.events.filter((e): e is PitchedNoteEvent => e.kind === 'note').map((n) => ({ onset: n.onset, offset: n.offset!, midi: n.midi }));
    const g1 = get('basic-pitch-onnx', group);
    g1.counts = add(g1.counts, matchNotes(truth, bp, { onsetTolSec: 0.05, pitchTol: 0, useOffset: false }));
    g1.audioSec += dur; g1.wallMs += wallBp;
    if (fx.truth.offsetReliable) {
      const g = get('basic-pitch-onnx+offset', group);
      g.counts = add(g.counts, matchNotes(truth, bp, { onsetTolSec: 0.05, pitchTol: 0, useOffset: true }));
      g.audioSec += dur; g.wallMs += wallBp;
    }

    // 2. YIN stream (monophonic) -- only meaningful for single-line material
    t0 = performance.now();
    const s = new MonophonicStream({ sampleRate: a.sampleRate, onsets: false });
    const ev = [...s.push(x).events, ...s.flush()];
    const wallYin = performance.now() - t0;
    const yn = ev.filter((e): e is PitchedNoteEvent => e.kind === 'note').map((n) => ({ onset: n.onset, offset: n.offset!, midi: n.midi }));
    const g2 = get('yin-stream', group);
    g2.counts = add(g2.counts, matchNotes(truth, yn, { onsetTolSec: 0.05, pitchTol: 0, useOffset: false }));
    g2.audioSec += dur; g2.wallMs += wallYin;
  }

  const rows: unknown[] = [];
  for (const [sys, groups] of Object.entries(systems))
    for (const [group, g] of Object.entries(groups)) {
      const m = prf(g.counts);
      rows.push({
        system: sys, group, ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r3(v)])),
        tp: g.counts.tp, fp: g.counts.fp, fn: g.counts.fn,
        medianOnsetErrMs: r3(median(g.counts.onsetErrMs)),
        medianAbsOnsetErrMs: r3(median(g.counts.onsetErrMs.map(Math.abs))),
        audioSec: r3(g.audioSec), wallMs: Math.round(g.wallMs), realTimeFactor: r3(g.wallMs / 1000 / g.audioSec),
      });
    }

  const yinProbe = new MonophonicStream({ sampleRate: 44100 }).tracker;
  const out = {
    schema: 'ear-engine/bench@0',
    when: new Date().toISOString(),
    git: { commit: git('git rev-parse HEAD'), dirty: git('git status --porcelain') !== '' },
    env: { node: process.version, platform: `${process.platform}-${process.arch}`, cpu: os.cpus()[0]?.model, onnxruntimeNode: ortVersion, runtime: runtime.description },
    model: { ...BASIC_PITCH_MODEL, sha256Verified: runtime.modelSha256 },
    scoring: 'note onset within 50 ms AND exact nominal MIDI (reference rounded to nearest semitone; no cents tolerance); +offset variant: offset within max(50 ms, 20% of ref length)',
    yinAlgorithmicLatencyMsAt44k1: Math.round(yinProbe.algorithmicLatencyMs * 10) / 10,
    fixtures: fixtures.map((f) => ({ id: f.id, kind: f.kind, sha256: f.sha256, refNotes: f.truth.notes.length })),
    results: rows,
    caveats: ['9 fixtures; regression tripwire only', 'guitar onset labels may be off by up to ~100 ms', 'no held-out split in these clips'],
  };
  mkdirSync(root + 'packages/bench/results', { recursive: true });
  writeFileSync(root + 'packages/bench/results/latest.json', JSON.stringify(out, null, 1));
  console.log(`ear-engine bench  commit ${out.git.commit.slice(0, 10)}${out.git.dirty ? '+dirty' : ''}  node ${process.version}  ort ${ortVersion}  ${out.env.cpu}`);
  console.log(`model sha256 ${runtime.modelSha256}`);
  console.log(`scoring: ${out.scoring}\n`);
  console.table(rows);
  console.log('Caveats:', out.caveats.join('; '));
  console.log('YIN algorithmic latency @44.1k:', out.yinAlgorithmicLatencyMsAt44k1, 'ms (window + hop)');
  console.log('written packages/bench/results/latest.json');
}
main().catch((e) => { console.error(e); process.exit(1); });
