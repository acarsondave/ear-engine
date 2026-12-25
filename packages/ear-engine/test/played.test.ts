import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stringsPlayed, type StringReport, type SuspectString } from '../src/index.js';

const heard = (strings: Record<number, 'ok' | 'weak' | 'missing'>, open: number[] = []) =>
  stringsPlayed({
    strings: Object.entries(strings).map(([midi, status]) => ({ midi: +midi, status, presence: 1 }) as StringReport),
    ringing: open.map((midi) => ({ string: 0, midi, kind: 'extra', confidence: 1 }) as SuspectString),
  });

test('two strings stay two, whatever their overtones pass for', () => {
  assert.equal(heard({ 40: 'ok', 47: 'missing', 52: 'ok', 55: 'ok', 59: 'ok', 64: 'weak' }), 2); // low E and G, read as Em
  assert.equal(heard({ 40: 'ok', 47: 'missing', 50: 'ok', 56: 'missing', 59: 'ok', 64: 'ok' }), 2); // low E and D, read as E7
  assert.equal(heard({ 45: 'ok', 52: 'missing', 55: 'ok', 61: 'missing', 64: 'ok' }), 2); // A and G, read as A7
  assert.equal(heard({ 43: 'missing', 47: 'weak', 50: 'missing', 55: 'ok', 59: 'ok', 67: 'ok' }), 2); // G and B, read as G, with an echo under the B
});

test('a whole chord, or part of one, needs at least three', () => {
  assert.equal(heard({ 40: 'ok', 47: 'ok', 52: 'ok', 55: 'ok', 59: 'ok', 64: 'ok' }), 3); // Em
  assert.equal(heard({ 40: 'ok', 47: 'weak', 52: 'ok', 56: 'ok', 59: 'ok', 64: 'ok' }), 3); // E, its B string faint
  assert.equal(heard({ 40: 'missing', 47: 'weak', 52: 'ok', 56: 'ok', 59: 'ok' }), 3); // the middle of E, with an echo under the B
  assert.equal(heard({ 57: 'ok', 62: 'ok', 66: 'ok' }), 3); // the top of D
});

test('an open string outside the shape is a string, and so are its overtones', () => {
  assert.equal(heard({ 50: 'ok', 57: 'missing', 62: 'ok', 66: 'ok' }), 2);
  assert.equal(heard({ 50: 'ok', 57: 'missing', 62: 'ok', 66: 'ok' }, [45]), 3);
  assert.equal(heard({ 45: 'ok', 52: 'ok', 60: 'ok', 64: 'ok' }, [40]), 3);
  assert.equal(heard({}), 0);
});
