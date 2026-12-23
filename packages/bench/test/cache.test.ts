import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

// Set before the imports below: the bench reads it once, on load.
const dir = (process.env.EAR_ENGINE_DATA = mkdtempSync(join(tmpdir(), 'ear-cache-')));
const { cachedItems, synthItems } = await import('../src/verify-corpus.js');
after(() => rmSync(dir, { recursive: true }));

test('evidence comes back from the cache as it went in, on the first run and on later ones', () => {
  const made = synthItems({ split: 'dev', guitars: 1, seqsPerGuitar: 1, nStrums: 4 });
  assert.ok(made.some((i) => i.ev.some((e) => e.seg && e.spec)), 'evidence with its audio and its spectrum');
  // Not deepEqual: when arrays this long differ, writing its report takes gigabytes.
  assert.ok(isDeepStrictEqual(cachedItems('synth', 'dev', {}, 'test', () => made), made), 'first run');
  assert.ok(isDeepStrictEqual(cachedItems('synth', 'dev', {}, 'test', () => assert.fail('built again')), made), 'later run');
});
