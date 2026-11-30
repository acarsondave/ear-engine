import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  DEFAULT_DECODE_PARAMS, decodeNotes, decodeWav, transcribe, EVENT_SCHEMA, type ModelOutput, type PitchedNoteEvent,
} from '../src/index.js';
import { createNodeRuntime } from '../src/node.js';
import { mix, noise, pluck } from './synth.js';

const fixDir = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const manifest = JSON.parse(readFileSync(fixDir + 'manifest.json', 'utf8')).fixtures as { id: string; file: string }[];
const golden = JSON.parse(readFileSync(fixDir + 'golden-basic-pitch.json', 'utf8'));
let ortMissing = false;
if (process.env.CI) process.env.EAR_REQUIRE_ORT = '1';
const runtime = await createNodeRuntime().catch((e: Error) => { if (process.env.EAR_REQUIRE_ORT) throw e; ortMissing = true; console.log('SKIP ORT tests:', e.message); return null; });
const needOrt = { skip: ortMissing ? 'onnxruntime-node not installed' : false };

test('decode: a clear note is found; a note shorter than min length is dropped (E1 finding: short articulations are lost)', () => {
  const mk = (len: number): ModelOutput => {
    const T = 60, F = 88;
    const o = { nFrames: T, note: new Float32Array(T * F), onset: new Float32Array(T * F), contour: new Float32Array(T * 264) };
    const f = 40 - 21; // E4
    o.onset[10 * F + f] = 0.9; o.onset[9 * F + f] = 0.2; o.onset[11 * F + f] = 0.2;
    for (let t = 10; t < 10 + len; t++) o.note[t * F + f] = 0.8;
    for (let t = 0; t < T; t++) o.contour[t * 264 + f * 3] = 1;
    return o;
  };
  const ok = decodeNotes(mk(30), DEFAULT_DECODE_PARAMS);
  assert.equal(ok.length, 1);
  assert.equal(ok[0]!.midi, 40);
  assert.ok(ok[0]!.endFrame - ok[0]!.startFrame >= 29);
  assert.ok([...ok[0]!.bends].every((b) => b === 0));
  assert.equal(decodeNotes(mk(10), DEFAULT_DECODE_PARAMS).length, 0);
  const silent = decodeNotes({ nFrames: 60, note: new Float32Array(60 * 88), onset: new Float32Array(60 * 88), contour: new Float32Array(60 * 264) });
  assert.equal(silent.length, 0);
});

test('PARITY: TS transcription equals the pinned Python Basic Pitch on all fixtures (notes, times, amplitude, bends)', needOrt, async () => {
  for (const fx of manifest) {
    const a = decodeWav(readFileSync(fixDir + fx.file));
    const res = await transcribe(a.channels[0]!, a.sampleRate, runtime!, { silenceMinSec: 0 });
    const got = res.events.filter((e): e is PitchedNoteEvent => e.kind === 'note').sort((x, y) => x.onset - y.onset || x.midi - y.midi);
    const want = golden.fixtures[fx.id].notes as { onset: number; offset: number; midi: number; amplitude: number; bends: number[] }[];
    assert.equal(got.length, want.length, `${fx.id}: note count`);
    got.forEach((n, i) => {
      const w = want[i]!;
      assert.equal(n.midi, w.midi, `${fx.id}#${i} midi`);
      assert.ok(Math.abs(n.onset - w.onset) < 1e-6 && Math.abs(n.offset! - w.offset) < 1e-6, `${fx.id}#${i} times`);
      assert.ok(Math.abs(n.confidence - w.amplitude) < 1e-4, `${fx.id}#${i} amplitude ${n.confidence} vs ${w.amplitude}`);
      assert.deepEqual(n.contour!.cents.map((c) => Math.round((c * 3) / 100)), w.bends, `${fx.id}#${i} bends`);
    });
  }
});

test('transcribe: synthetic Karplus-Strong C-major triad (synthetic!) yields C3 E3 G3', needOrt, async () => {
  const sr = 22050;
  const x = mix(pluck(130.81, 2.5, sr, 1).x, pluck(164.81, 2.5, sr, 2).x, pluck(196.0, 2.5, sr, 3).x);
  for (let i = 0; i < x.length; i++) x[i]! *= 0.4;
  const res = await transcribe(x, sr, runtime!);
  const midis = new Set(res.events.filter((e) => e.kind === 'note').map((e) => (e as PitchedNoteEvent).midi));
  console.log('triad notes:', [...midis].sort().join(','));
  for (const m of [48, 52, 55]) assert.ok(midis.has(m), `missing ${m}; got ${[...midis]}`);
});

test('transcribe: silence -> no notes + explicit abstain; noise-free short input -> too-short abstain', needOrt, async () => {
  const res = await transcribe(new Float32Array(22050 * 3), 22050, runtime!);
  assert.equal(res.events.filter((e) => e.kind === 'note').length, 0);
  const ab = res.events.find((e) => e.kind === 'abstain');
  assert.ok(ab && ab.kind === 'abstain' && ab.reason === 'silence' && ab.end - ab.start > 2.9);
  const short = await transcribe(new Float32Array(1000), 22050, runtime!);
  assert.deepEqual(short.events.map((e) => e.kind === 'abstain' && e.reason), ['too-short']);
  assert.equal(short.schema, EVENT_SCHEMA);
});

test('transcribe: non-22.05k input is resampled and recorded in provenance', needOrt, async () => {
  const a = decodeWav(readFileSync(fixDir + 'guitar-p1-d-f14-directinput.wav'));
  // upsample by naive hold (3x) just to exercise the resampling path
  const up = new Float32Array(a.channels[0]!.length * 2);
  for (let i = 0; i < up.length; i++) up[i] = a.channels[0]![i >> 1]!;
  const res = await transcribe(up, 44100, runtime!);
  assert.ok(res.provenance.notes.some((n) => n.includes('resampled')));
  assert.ok(res.events.some((e) => e.kind === 'note' && e.midi === 64), 'expected E4 (midi 64) in P1-D-f14');
});

test('CLI: transcribe --json prints schema-valid events with provenance; bad input exits non-zero', needOrt, () => {
  const out = execFileSync('node', [cli, 'transcribe', fixDir + 'guitar-p1-d-f14-directinput.wav', '--json'], { encoding: 'utf8' });
  const j = JSON.parse(out);
  assert.equal(j.schema, EVENT_SCHEMA);
  assert.equal(j.provenance.model.sha256, '2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec');
  assert.ok(j.events.some((e: { kind: string }) => e.kind === 'note'));
  const bad = spawnSync('node', [cli, 'transcribe', fixDir + 'manifest.json'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /RIFF/);
  assert.equal(spawnSync('node', [cli], { encoding: 'utf8' }).status, 2);
});

test('runtime refuses a model file that is not the pinned one', needOrt, async () => {
  await assert.rejects(createNodeRuntime({ modelPath: fixDir + 'manifest.json' }), /SHA256/);
});
void noise;
