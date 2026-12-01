import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCase, listCases } from '../src/corpus/scenarios.js';
import { defaultFactory, runVerifier, scoreCase } from '../src/corpus/score.js';

test('corpus list is deterministic and ids are unique', () => {
  const a = listCases(1), b = listCases(1);
  assert.deepEqual(a.map((c) => [c.id, c.seed]), b.map((c) => [c.id, c.seed]));
  assert.equal(new Set(a.map((c) => c.id)).size, a.length);
  assert.ok(a.filter((c) => c.quick).length > 20);
});

test('a case renders byte-identically from its seed and has ground truth', async () => {
  const spec = listCases(1).find((c) => c.id === 'learner/mute-s2/k0')!;
  const x = await buildCase(spec), y = await buildCase(spec);
  assert.equal(x.audio.length, y.audio.length);
  assert.ok(x.audio.every((v, i) => v === y.audio[i]));
  assert.ok(x.truth.length === 6 && x.truth.some((t) => t.strings?.some((s) => s.state === 'muted')));
  let pk = 0; for (const v of x.audio) pk = Math.max(pk, Math.abs(v));
  assert.ok(pk > 0.05 && pk <= 1);
});

test('scorer runs the checked-out verifier end to end', async () => {
  const b = await buildCase(listCases(1).find((c) => c.id === 'synth/clean/k0')!);
  const { events, cpuMs } = runVerifier(b, defaultFactory);
  const r = scoreCase(b, events, cpuMs);
  assert.equal(r.strums.length, b.truth.length);
  assert.ok(r.strums.some((s) => s.outcome !== 'none'));
});
