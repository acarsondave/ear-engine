import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyTwoStrings, type StringReport, type SuspectString } from '../src/index.js';

const two = (strings: Record<number, 'ok' | 'weak' | 'missing'>, open: number[] = []) =>
  onlyTwoStrings({
    strings: Object.entries(strings).map(([midi, status]) => ({ midi: +midi, status, presence: 1 }) as StringReport),
    ringing: open.map((midi) => ({ string: 0, midi, kind: 'extra', confidence: 1 }) as SuspectString),
  });

test('two strings are found out, whatever their overtones pass for', () => {
  assert.equal(two({ 40: 'ok', 47: 'missing', 52: 'ok', 55: 'ok', 59: 'ok', 64: 'weak' }), true); // low E and G, read as Em
  assert.equal(two({ 40: 'ok', 47: 'missing', 52: 'weak', 55: 'ok', 59: 'weak', 64: 'weak' }), true); // the same, overtones fainter
  assert.equal(two({ 40: 'ok', 47: 'missing', 50: 'ok', 56: 'missing', 59: 'ok', 64: 'ok' }), true); // low E and D, read as E7
  assert.equal(two({ 45: 'ok', 52: 'missing', 55: 'ok', 61: 'missing', 64: 'ok' }), true); // A and G, read as A7
  assert.equal(two({ 43: 'missing', 47: 'weak', 50: 'missing', 55: 'ok', 59: 'ok', 67: 'ok' }), true); // G and B, read as G, with an echo under the B
});

test('a whole chord, or three strings of one, is not two strings', () => {
  assert.equal(two({ 40: 'ok', 47: 'ok', 52: 'ok', 55: 'ok', 59: 'ok', 64: 'ok' }), false); // Em
  assert.equal(two({ 40: 'ok', 47: 'weak', 52: 'ok', 56: 'ok', 59: 'ok', 64: 'ok' }), false); // E, its B string faint
  assert.equal(two({ 40: 'missing', 47: 'weak', 52: 'ok', 56: 'ok', 59: 'ok' }), false); // the middle of E, with an echo under the B
  assert.equal(two({ 57: 'ok', 62: 'ok', 66: 'ok' }), false); // the top of D
});

// Seen in real strums of D and G that were right.
test('a strum with only one or two strings clear is left alone', () => {
  assert.equal(two({ 50: 'ok', 57: 'missing', 62: 'weak', 66: 'weak' }), false);
  assert.equal(two({ 43: 'ok', 47: 'ok', 50: 'missing', 55: 'missing', 59: 'missing', 67: 'missing' }), false);
  assert.equal(two({}), false);
});

test('an open string outside the shape is one of the strings', () => {
  assert.equal(two({ 50: 'ok', 57: 'missing', 62: 'ok', 66: 'ok' }), true);
  assert.equal(two({ 50: 'ok', 57: 'missing', 62: 'ok', 66: 'ok' }, [45]), false);
  assert.equal(two({ 50: 'ok', 57: 'missing', 62: 'ok', 66: 'missing' }, [40]), true);
});
