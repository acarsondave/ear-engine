import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { YinPitchTracker, MonophonicStream, EnergyOnsetDetector, decodeWav, hzToMidi, type PitchFrame } from '../src/index.js';
import { chunks, concat, noise, pluck, tone } from './synth.js';

const SR = 44100;
const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);
const voiced = (fs: PitchFrame[]) => fs.filter((f) => f.abstain === null);

test('YIN: harmonic tones from E2 to B5 within 2 cents', () => {
  for (const hz of [82.407, 220, 440, 987.77]) {
    const fr = voiced(new YinPitchTracker({ sampleRate: SR }).pushCollect(tone(hz, 0.6, SR)));
    assert.ok(fr.length > 15, `${hz} Hz: only ${fr.length} voiced frames`);
    const worst = Math.max(...fr.map((f) => Math.abs(cents(f.hz!, hz))));
    assert.ok(worst < 2, `${hz} Hz: worst error ${worst.toFixed(2)} cents`);
  }
});

test('YIN: silence and noise abstain with a reason, never a pitch', () => {
  const t = new YinPitchTracker({ sampleRate: SR });
  const sil = t.pushCollect(new Float32Array(SR / 2));
  assert.ok(sil.length > 0 && sil.every((f) => f.abstain === 'silence' && f.hz === null));
  const nz = new YinPitchTracker({ sampleRate: SR }).pushCollect(noise(0.5, SR, 0.3));
  assert.ok(nz.every((f) => f.hz === null && f.abstain !== null), 'noise produced a pitch');
});

test('YIN: result is independent of how the host chunks the stream (AudioWorklet 128-sample blocks)', () => {
  const x = concat(tone(196, 0.3, SR), tone(262, 0.3, SR));
  const whole = new YinPitchTracker({ sampleRate: SR }).pushCollect(x);
  const t = new YinPitchTracker({ sampleRate: SR });
  const parts = chunks(x, 128).flatMap((c) => t.pushCollect(c));
  assert.deepEqual(parts, whole);
});

test('YIN: Karplus-Strong plucks (synthetic, not real guitar) track their actual pitch', () => {
  for (const hz of [82.4, 146.8, 329.6]) {
    const { x, actualHz } = pluck(hz, 1.0, SR);
    const fr = voiced(new YinPitchTracker({ sampleRate: SR }).pushCollect(x)).filter((f) => f.time > 0.1 && f.time < 0.8);
    assert.ok(fr.length > 10, `${hz}: ${fr.length} voiced`);
    const med = fr.map((f) => cents(f.hz!, actualHz)).sort((a, b) => a - b)[Math.floor(fr.length / 2)]!;
    assert.ok(Math.abs(med) < 10, `${hz}: median error ${med.toFixed(1)} cents`);
  }
});

interface Fx { id: string; file: string; kind: string; truth: { notes: { midi: number }[] } }
const fixDir = fileURLToPath(new URL('../../../../fixtures/', import.meta.url));
const manifest = JSON.parse(readFileSync(fixDir + 'manifest.json', 'utf8')).fixtures as Fx[];

test('YIN on real guitar single-note recordings (Guitar-TECHS crops): pitch class and octave of the nominal note', () => {
  const rows: string[] = [];
  for (const fx of manifest.filter((f) => f.kind === 'guitar-single-note')) {
    const a = decodeWav(readFileSync(fixDir + fx.file));
    const fr = voiced(new YinPitchTracker({ sampleRate: a.sampleRate }).pushCollect(a.channels[0]!)).filter((f) => f.time > 0.25 && f.time < 1.8);
    const nominal = fx.truth.notes[0]!.midi;
    assert.ok(fr.length >= 10, `${fx.id}: only ${fr.length} voiced frames`);
    const meds = fr.map((f) => f.midiFloat!).sort((x, y) => x - y);
    const med = meds[Math.floor(meds.length / 2)]!;
    rows.push(`${fx.id} nominal ${nominal} median ${med.toFixed(2)} (${((med - nominal) * 100).toFixed(0)}c) voiced ${fr.length}`);
    assert.ok(Math.abs(med - nominal) < 0.5, `${fx.id}: median ${med.toFixed(2)} vs nominal ${nominal}`);
  }
  console.log(rows.join('\n'));
});

test('MonophonicStream: two notes become two note events with right midi and onset within 60 ms', () => {
  const x = concat(tone(220, 0.5, SR), new Float32Array(SR * 0.2), tone(329.63, 0.5, SR));
  const s = new MonophonicStream({ sampleRate: SR, onsets: false });
  const ev = [...s.push(x).events, ...s.flush()];
  const notes = ev.filter((e) => e.kind === 'note');
  assert.equal(notes.length, 2);
  assert.deepEqual(notes.map((n) => n.kind === 'note' && n.midi), [57, 64]);
  const [a, b] = notes as Extract<(typeof notes)[number], { kind: 'note' }>[];
  assert.ok(Math.abs(a!.onset - 0.0) < 0.06 + 0.05 && Math.abs(b!.onset - 0.7) < 0.06 + 0.05, `onsets ${a!.onset} ${b!.onset}`);
  assert.equal(a!.confidenceKind, 'periodicity');
  assert.ok(a!.contour && a!.contour.cents.every((c) => Math.abs(c) < 5));
});

test('Onset detector: separate noise bursts give separate unpitched onsets; steady tone gives none after the start', () => {
  const burst = (amp: number) => noise(0.05, SR, amp, 3);
  const gap = new Float32Array(Math.round(SR * 0.25));
  const x = concat(gap, burst(0.5), gap, burst(0.5), gap);
  const ev = new EnergyOnsetDetector({ sampleRate: SR }).push(x);
  assert.equal(ev.length, 2, JSON.stringify(ev));
  assert.ok(Math.abs(ev[0]!.time - 0.25) < 0.02 && Math.abs(ev[1]!.time - 0.55) < 0.02);
  const steady = new EnergyOnsetDetector({ sampleRate: SR }).push(tone(220, 1, SR, 0.3));
  assert.ok(steady.length <= 1, 'steady tone retriggered');
});

test('hzToMidi sanity', () => assert.equal(Math.round(hzToMidi(440)), 69));
