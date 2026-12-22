import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterTimes, matchNotes, matchTimes, prf, scoreReports } from '../src/metrics.js';

test('matchNotes: maximum matching beats greedy order; offset tolerance is max(50 ms, 20% of ref)', () => {
  const ref = [{ onset: 0, offset: 1, midi: 60 }, { onset: 0.04, offset: 1, midi: 60 }];
  const est = [{ onset: 0.03, offset: 1, midi: 60 }, { onset: 0.08, offset: 1, midi: 60 }];
  // greedy-nearest would pair ref0<->est0 then fail ref1<->est1? ref1 vs est1 is 40 ms: fine. Both must match.
  assert.equal(matchNotes(ref, est).counts.tp, 2);
  const r = [{ onset: 0, offset: 2, midi: 60 }];
  assert.equal(matchNotes(r, [{ onset: 0, offset: 2.35, midi: 60 }], { useOffset: true }).counts.tp, 1); // 0.35 < 0.4
  assert.equal(matchNotes(r, [{ onset: 0, offset: 2.45, midi: 60 }], { useOffset: true }).counts.tp, 0);
  assert.equal(matchNotes(r, [{ onset: 0, offset: 2, midi: 61 }]).counts.tp, 0); // 100 c off
  assert.equal(matchNotes([{ onset: 0, offset: 1, midi: 60.4 }], [{ onset: 0, offset: 1, midi: 60 }]).counts.tp, 1); // 40 c
});

test('onset matching, clustering and prf', () => {
  assert.deepEqual(matchTimes([1, 2], [1.04, 2.2, 3]), { tp: 1, fp: 2, fn: 1 });
  assert.deepEqual(clusterTimes([0, 0.02, 0.5, 0.52, 0.9], 0.03), [0, 0.5, 0.9]);
  assert.equal(prf({ tp: 1, fp: 1, fn: 0 }).f1, 2 / 3);
});

test('scoreReports: a repeated note needs its own report, a ghost label costs nothing, a note nobody played is wrong', () => {
  const ref = [{ onset: 1, offset: 1.5, midi: 60.2 }, { onset: 1.5, offset: 2, midi: 60 }, { onset: 2, offset: 2.05, midi: 64 }, { onset: 3, offset: 4, midi: 62 }];
  const score = (...reports: [at: number, midi: number][]) => { const { pairs, ...s } = scoreReports(ref, reports.map(([at, midi]) => ({ at, midi }))); return { ...s, pairs: pairs.length }; };
  assert.deepEqual(score([1.01, 60], [1.52, 60], [3, 62]), { played: 3, heard: 3, repeats: 1, repeatsHeard: 1, again: 0, wrong: 0, pairs: 3 });
  // Stamped when it was sure, 0.15 s late: still the first note, then the second.
  assert.deepEqual(score([1.15, 60], [1.65, 60]), { played: 3, heard: 2, repeats: 1, repeatsHeard: 1, again: 0, wrong: 0, pairs: 2 });
  assert.deepEqual(score([1.01, 60], [1.52, 60], [1.8, 60]), { played: 3, heard: 2, repeats: 1, repeatsHeard: 1, again: 1, wrong: 0, pairs: 2 });
  assert.deepEqual(score([2.01, 64], [2.02, 64], [2.5, 64], [3.2, 74]), { played: 3, heard: 0, repeats: 1, repeatsHeard: 0, again: 0, wrong: 2, pairs: 0 });
});
