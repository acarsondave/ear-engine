import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyTwoStrings, type StringReport, type SuspectString } from '../src/index.js';

/** Presence by pitch; the status follows from it as in verify.ts. */
const two = (strings: Record<number, number>, open: number[] = []) =>
  onlyTwoStrings({
    strings: Object.entries(strings).map(([midi, presence]) => ({ midi: +midi, presence, status: presence < 0.1 ? 'missing' : presence < 0.45 ? 'weak' : 'ok' }) as StringReport),
    ringing: open.map((midi) => ({ string: 0, midi, kind: 'extra', confidence: 1 }) as SuspectString),
  });

// Presences as measured on synthetic plucks.
test('two strings are found out when faint overtones pass for the rest', () => {
  assert.equal(two({ 40: 1.15, 47: 0, 52: 0.61, 55: 1.24, 59: 0.55, 64: 0.35 }), true); // low E and G, read as Em
  assert.equal(two({ 40: 1.14, 47: 0, 50: 1.43, 56: 0, 59: 0.33, 64: 0.43 }), true); // low E and D, read as E7
  assert.equal(two({ 45: 1.44, 52: 0, 55: 1.11, 61: 0, 64: 0.45 }), true); // A and G, read as A7
});

test('a chord with an inner string muted is kept, though two notes would explain its pitches', () => {
  assert.equal(two({ 40: 1.24, 47: 0, 52: 0.63, 55: 0.79, 59: 0.56, 64: 0.97 }), false); // Em without its A string
  assert.equal(two({ 45: 1.29, 52: 0, 57: 0.79, 60: 0.9, 64: 0.82 }), false); // Am without its D string
  assert.equal(two({ 50: 0.82, 57: 0, 62: 0.78, 65: 1.18 }), false); // Dm without its G string
});

test('three plucked strings are a chord, however faint the others are', () => {
  assert.equal(two({ 40: 1, 47: 1, 52: 0.5, 55: 1, 59: 0.5, 64: 0.3 }), false); // Em
  assert.equal(two({ 57: 0.5, 62: 0.5, 66: 0.5 }), false); // the top of D
  assert.equal(two({ 40: 0.2, 47: 0, 52: 0.5, 55: 1, 59: 0.5, 64: 0.5 }), false); // the low E may be an echo: without it, E, G and B
});

// Seen in real strums of D and G that were right.
test('a strum with only one or two strings clear is left alone', () => {
  assert.equal(two({ 50: 1, 57: 0, 62: 0.3, 66: 0.3 }), false);
  assert.equal(two({ 43: 1, 47: 1, 50: 0, 55: 0, 59: 0, 67: 0 }), false);
  assert.equal(two({}), false);
});

test('an open string outside the shape is one of the strings', () => {
  assert.equal(two({ 50: 1, 57: 0, 62: 0.5, 66: 1 }), true);
  assert.equal(two({ 50: 1, 57: 0, 62: 0.5, 66: 1 }, [45]), false);
});
