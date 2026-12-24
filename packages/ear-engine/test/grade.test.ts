import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeStrum, type StringReport, type StrumVerdict } from '../src/index.js';

// Am, x02210: A E A C E.
const AM = [45, 52, 57, 60, 64];
const strings = (presence: number[]) => AM.map((midi, i) => ({ string: i + 1, midi, presence: presence[i]!, status: presence[i]! < 0.1 ? 'missing' : 'ok' }) as unknown as StringReport);
const v = (verdict: StrumVerdict['verdict'], reason: StrumVerdict['reason'], confidence: number, presence: number[]) => ({ verdict, reason, confidence, strings: strings(presence) });

test('a sure accept is clean, with at most one string the model lost', () => {
  assert.equal(gradeStrum(v('accept', 'ok', 0.9, [1, 1, 1, 1, 1])), 'clean');
  assert.equal(gradeStrum(v('accept', 'ok', 0.9, [1, 0, 1, 1, 1])), 'clean');
});

test('an unsure accept, or two silent strings, is partial', () => {
  assert.equal(gradeStrum(v('accept', 'ok', 0.49, [1, 1, 1, 1, 1])), 'partial');
  assert.equal(gradeStrum(v('accept', 'ok', 0.9, [1, 0, 0, 1, 1])), 'partial');
});

test('a string that should be silent but rang makes a sure accept partial', () => {
  const ringing = [{ string: 0, midi: 40, kind: 'extra' as const, confidence: 0.9 }];
  assert.equal(gradeStrum({ ...v('accept', 'ok', 0.9, [1, 1, 1, 1, 1]), ringing }), 'partial');
});

test('a silent string is close while every note still sounds', () => {
  assert.equal(gradeStrum(v('partial', 'strings-missing', 0.8, [1, 1, 0, 1, 0])), 'close');
  assert.equal(gradeStrum({ ...v('partial', 'strings-missing', 0.8, [1, 1, 0, 1, 0]), contested: true }), null);
});

test('no third, a wrong string or a wrong chord has no grade', () => {
  assert.equal(gradeStrum(v('partial', 'strings-missing', 0.8, [1, 1, 1, 0, 1])), null);
  assert.equal(gradeStrum(v('partial', 'wrong-string', 0.9, [1, 1, 1, 1, 1])), null);
  assert.equal(gradeStrum(v('reject', 'wrong-chord', 0.9, [1, 1, 1, 1, 1])), null);
  assert.equal(gradeStrum(v('unclear', 'ambiguous', 0, [])), null);
});
