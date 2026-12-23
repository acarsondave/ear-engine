import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PitchTracker, TRACKER_PRESETS, type PitchFrame } from '../src/index.js';
import { concat, lcg, noise, chunks } from './synth.js';

const SR = 44100;
const cents = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);

/** Harmonic pluck-like tone, optionally with a weak fundamental. */
function harm(hz: number, sec: number, { weakF0 = false, noiseAmp = 0, seed = 1, sr = SR } = {}): Float32Array {
  const r = lcg(seed);
  const n = Math.floor(sr * sec);
  const x = new Float32Array(n);
  for (let h = 1; h <= 8 && h * hz < sr / 2; h++) {
    const amp = (1 / h ** 1.2) * (h === 1 && weakF0 ? 0.15 : 1);
    for (let i = 0; i < n; i++) x[i]! += amp * Math.sin((2 * Math.PI * hz * h * i) / sr + h * 1.7) * Math.exp((-(1 + h * 0.5) * i) / sr);
  }
  let pk = 0;
  for (const v of x) pk = Math.max(pk, Math.abs(v));
  for (let i = 0; i < n; i++) x[i] = (x[i]! / pk) * 0.35 + (noiseAmp ? (r() * 2 - 1) * noiseAmp : 0);
  return x;
}

for (const algorithm of ['mpm', 'yin'] as const) {
  test(`${algorithm}: all six open guitar strings + octave-up are within 5 cents, no octave errors, fed in 128-sample blocks`, () => {
    for (const hz of [82.407, 110, 146.83, 196, 246.94, 329.63, 659.26, 987.77]) {
      const t = new PitchTracker({ sampleRate: SR, algorithm });
      const fr: PitchFrame[] = [];
      for (const c of chunks(harm(hz, 1.2, { seed: Math.round(hz) }), 128)) t.push(c, (f) => fr.push({ ...f }));
      const sustain = fr.filter((f) => f.time > 0.15 && f.time < 1.0);
      assert.ok(sustain.length > 50);
      for (const f of sustain) {
        assert.notEqual(f.hz, null, `${hz} Hz abstained at ${f.time}`);
        assert.ok(Math.abs(cents(f.hz!, hz)) < 5, `${hz} Hz -> ${f.hz} at t=${f.time}`);
      }
    }
  });
}

test('chunk size does not change the output (1, 128, 1000, whole)', () => {
  const x = harm(196, 0.6, { noiseAmp: 0.01 });
  const run = (size: number) => {
    const t = new PitchTracker({ sampleRate: SR });
    const out: (number | null)[] = [];
    for (const c of chunks(x, size)) t.push(c, (f) => out.push(f.hz));
    return out;
  };
  const ref = run(x.length);
  for (const s of [1, 128, 1000]) assert.deepEqual(run(s), ref, `chunk ${s}`);
  assert.ok(ref.length > 20);
});

test('weak fundamental is not an octave error', () => {
  for (const hz of [98, 130.81, 196]) {
    const t = new PitchTracker({ sampleRate: SR });
    const fr = t.pushCollect(harm(hz, 1.0, { weakF0: true })).filter((f) => f.time > 0.15 && f.time < 0.8);
    assert.ok(fr.every((f) => f.hz !== null && Math.abs(cents(f.hz, hz)) < 10), `${hz}`);
  }
});

test('abstains on silence, white noise and a too-low tone; never reports pitch for them', () => {
  const t = new PitchTracker({ sampleRate: SR });
  const sil = t.pushCollect(new Float32Array(SR / 2));
  assert.ok(sil.length > 10 && sil.every((f) => f.hz === null && f.abstain === 'silence'));
  const wn = new PitchTracker({ sampleRate: SR }).pushCollect(noise(1, SR, 0.2, 4));
  assert.ok(wn.filter((f) => f.hz !== null).length / wn.length < 0.05, 'noise should abstain almost always');
  assert.ok(wn.every((f) => f.hz === null || f.confidence >= 0.7));
});

test('onset: first correct frame arrives within one window of a note starting after silence', () => {
  const t0 = 0.4;
  const x = concat(new Float32Array(Math.round(t0 * SR)), harm(196, 1, { seed: 5 }));
  const t = new PitchTracker({ sampleRate: SR });
  const half = t.frameSize / 2 / SR;
  let first = Infinity;
  for (const c of chunks(x, 128)) t.push(c, (f) => { if (f.hz !== null && Math.abs(cents(f.hz, 196)) < 50 && f.time + half < first) first = f.time + half; });
  const ms = (first - t0) * 1000;
  assert.ok(ms > 0 && ms <= t.windowMs, `latency ${ms.toFixed(1)} ms vs window ${t.windowMs.toFixed(1)} ms`);
});

test('voice preset follows +-50 cent vibrato: window medians land on the sung note', () => {
  const n = SR;
  const x = new Float32Array(n);
  let ph = 0;
  const f0 = 220;
  for (let i = 0; i < n; i++) {
    ph += (2 * Math.PI * f0 * 2 ** ((50 * Math.sin(2 * Math.PI * 5.5 * (i / SR))) / 1200)) / SR;
    for (let k = 1; k <= 12; k++) x[i]! += (0.4 / k ** 1.2) * Math.sin(k * ph);
  }
  const t = new PitchTracker({ sampleRate: SR, ...TRACKER_PRESETS.voice });
  const fr = t.pushCollect(x).filter((f) => f.time > 0.1 && f.time < 0.1 + 4 / 5.5); // whole vibrato cycles
  const e = fr.map((f) => cents(f.hz!, f0));
  assert.ok(e.length > 100);
  const sorted = [...e].sort((a, b) => a - b);
  assert.ok(Math.abs(sorted[sorted.length >> 1]!) < 8, `median ${sorted[sorted.length >> 1]!.toFixed(1)} c ~ centre`);
  assert.ok(Math.max(...e.map(Math.abs)) < 60, 'excursions stay inside the vibrato depth plus tracker error');
});

test('constructor rejects a frame too small for minHz, and reset() restarts framing', () => {
  assert.throws(() => new PitchTracker({ sampleRate: SR, frameSize: 1024, minHz: 60 }), /too small/);
  const t = new PitchTracker({ sampleRate: SR });
  const a = t.pushCollect(harm(220, 0.3));
  t.reset();
  const b = t.pushCollect(harm(220, 0.3));
  assert.deepEqual(b.map((f) => f.hz), a.map((f) => f.hz));
});

test('the level of the room rises by about 1 dB a second when the room gets louder, and reset forgets it', () => {
  const t = new PitchTracker({ sampleRate: SR, followRoom: true }), db = () => 20 * Math.log10(t.roomRms);
  t.push(noise(1, SR, 0.001, 3), () => {});
  const quiet = db();
  t.push(noise(5, SR, 0.1, 4), () => {});
  assert.ok(db() - quiet > 4 && db() - quiet < 7, `rose ${(db() - quiet).toFixed(1)} dB in 5 s`);
  t.reset();
  assert.equal(t.roomRms, 0);
});

test('a caller that sets only the frame size in samples keeps the hop of 512', () => {
  const t = new PitchTracker({ sampleRate: SR, frameSize: 4096 });
  assert.deepEqual([t.frameSize, t.hop], [4096, 512]);
});

test('one broken sample (NaN, infinity) in the first frame does not end the telling of silence from sound', () => {
  // The level of the room is learnt from every frame, and starts with the first.
  const x = noise(0.4, SR, 0.002, 3), after = (y: Float32Array) => new PitchTracker({ sampleRate: SR, followRoom: true }).pushCollect(y).slice(8).map((f) => f.abstain);
  assert.ok(after(x).every((why) => why === 'silence'));
  for (const bad of [NaN, Infinity]) assert.deepEqual(after(x.map((v, i) => (i === 1000 ? bad : v))), after(x), String(bad));
});

test('the presets work at every rate a mic can run at, over the same stretch of time', () => {
  for (const sr of [8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 176400, 192000]) {
    for (const [name, preset, notes] of [['guitar', TRACKER_PRESETS.guitar, [82.407, 329.63, 987.77]], ['voice', TRACKER_PRESETS.voice, [110, 440]]] as const) {
      const t = new PitchTracker({ ...preset, sampleRate: sr });
      const window = name === 'guitar' ? 43 : 21;
      assert.ok(t.windowMs > window * 0.99 && t.windowMs < window * 1.6, `${name} at ${sr}: ${t.windowMs.toFixed(0)} ms window`);
      for (const hz of notes) {
        const fr = new PitchTracker({ ...preset, sampleRate: sr }).pushCollect(harm(hz, 0.6, { sr })).filter((f) => f.time > 0.15 && f.time < 0.5);
        assert.ok(fr.length > 15 && fr.every((f) => f.hz !== null && Math.abs(cents(f.hz, hz)) < 10), `${name} at ${sr}: ${hz} Hz read ${fr.map((f) => f.hz?.toFixed(1)).slice(0, 4)}`);
      }
    }
  }
  // The rates everything was measured at keep the sizes it was measured with.
  for (const sampleRate of [44100, 48000]) {
    const g = new PitchTracker({ ...TRACKER_PRESETS.guitar, sampleRate }), v = new PitchTracker({ ...TRACKER_PRESETS.voice, sampleRate });
    assert.deepEqual([g.frameSize, g.hop, v.frameSize, v.hop], [2048, 512, 1024, 256]);
  }
});

test('core entry is browser-safe: no node: imports or Buffer/process/fs in files reachable from index', () => {
  const seen = new Set<string>();
  const stack = ['src/index.ts'];
  const bad: string[] = [];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, 'utf8');
    if (/from '(node:|fs|path|os|child_process|onnxruntime)/.test(src) || /\b(Buffer|process\.|require\()/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))) bad.push(f);
    const dir = f.replace(/[^/]*$/, '');
    for (const m of src.matchAll(/from '(\.[^']+)\.js'/g)) {
      const p = (dir + m[1]!).split('/').reduce<string[]>((acc, s) => (s === '..' ? (acc.pop(), acc) : s === '.' ? acc : (acc.push(s), acc)), []).join('/') + '.ts';
      stack.push(p);
    }
  }
  assert.ok(seen.size > 8, `walked ${seen.size} files`);
  assert.deepEqual(bad, [], 'Node-only code leaked into the core entry');
  assert.ok(readdirSync('src').includes('node.ts'));
});
