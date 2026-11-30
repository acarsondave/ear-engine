import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterTimes, matchNotes, matchTimes, prf } from '../src/metrics.js';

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
