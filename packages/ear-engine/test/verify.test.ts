import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChordVerifier, DEFAULT_VERIFY, GUITAR_SHAPES, targetFromName, voicingFromFrets, type VerifyEvent } from '../src/index.js';
import { chunks, concat, lcg, mix, noise, pluck } from './synth.js';

const SR = 44100;
const hz = (m: number): number => 440 * 2 ** ((m - 69) / 12);

/** One-pole lowpass + 3 ms attack: a plucked string's noise burst is far duller than raw Karplus-Strong's. */
function soften(x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) { s += 0.35 * (x[i]! - s); y[i] = s * Math.min(1, i / (0.003 * SR)); }
  return y;
}

/** A down-strum of the named open shape; `drop` removes strings by MIDI pitch. */
function strum(name: string, sec: number, drop: number[] = [], gap = 0.012): Float32Array {
  const notes = voicingFromFrets(GUITAR_SHAPES[name]!).filter((m) => !drop.includes(m));
  const parts = notes.map((m, i) => concat(new Float32Array(Math.round(i * gap * SR)), soften(pluck(hz(m), sec, SR, 11 + m, 0.9985).x)));
  const len = Math.max(...parts.map((p) => p.length));
  return mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * 0.5);
}
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);

function run(x: Float32Array, target: string, opts: { anyVoicing?: boolean } = {}): VerifyEvent[] {
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target, opts) });
  const out: VerifyEvent[] = [];
  for (const c of chunks(x, 1024)) out.push(...v.push(c));
  out.push(...v.flush());
  return out;
}
const verdicts = (ev: VerifyEvent[]) => ev.filter((e): e is Extract<VerifyEvent, { type: 'verdict' }> => e.type === 'verdict');

test('verify: a clean G strum is accepted quickly, at the right time', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  const v = verdicts(run(x, 'G'));
  // the synthetic strum's own decay can fire a second onset ~150 ms later; the drill cares that the chord is accepted promptly
  const a = v.find((e) => e.verdict === 'accept');
  assert.ok(a, `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(a.onsetTime >= 0.35 && a.onsetTime < 0.7, `onset ${a.onsetTime}`);
  assert.ok(a.latencySec <= 0.3, `latency ${a.latencySec}`);
});

test('verify: other open chords are never accepted for a G strum', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  for (const t of ['C', 'D', 'Em', 'Am', 'E', 'A', 'F', 'Dm']) {
    const v = verdicts(run(x, t));
    assert.ok(v.every((e) => e.verdict !== 'accept'), `${t} accepted a G strum`);
  }
});

test('verify: a dropped string is reported as missing on the right chord', () => {
  const x = concat(lead(0.4), strum('G', 1.2, [43]), lead(0.2)); // low G string not played
  const v = verdicts(run(x, 'G'));
  assert.ok(v.length >= 1 && v.every((e) => e.verdict !== 'accept'), `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(v.some((e) => e.missing.includes(43)), `missing ${v.map((e) => e.missing)}`);
});

test('verify: silence and room noise abstain or produce nothing, never accept', () => {
  const v = verdicts(run(noise(2, SR, 0.003, 3), 'G'));
  assert.ok(v.every((e) => e.verdict !== 'accept'));
  assert.equal(verdicts(run(new Float32Array(SR), 'G')).length, 0);
});

test('verify: a chord change is reported as a new strum with its own verdict', () => {
  const x = concat(lead(0.3), strum('G', 1.0), strum('C', 1.0), lead(0.1));
  const v = verdicts(run(x, 'C', { anyVoicing: true }));
  assert.ok(v.filter((e) => e.onsetTime < 1.2).every((e) => e.verdict !== 'accept'), 'G strum accepted as C');
  const a = v.find((e) => e.verdict === 'accept');
  assert.ok(a, `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(Math.abs(a.onsetTime - 1.3) < 0.2, `change at ${a.onsetTime}`);
  assert.equal(a.source, 'strike');
  assert.ok(a.changeAt !== null && Math.abs(a.changeAt - 1.3) < 0.06, `changeAt ${a.changeAt}`);
});

test('verify: a pool lets a drill accept on weaker evidence without accepting a rival', () => {
  const x = concat(lead(0.4), strum('Em', 1.2), lead(0.2));
  const pool = ['Em', 'G', 'C'].map((n) => targetFromName(n, { anyVoicing: true }));
  const run2 = (t: string) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(t, { anyVoicing: true }), pool });
    const out: VerifyEvent[] = [];
    for (const c of chunks(x, 1024)) out.push(...v.push(c));
    out.push(...v.flush());
    return verdicts(out);
  };
  assert.ok(run2('Em').some((e) => e.verdict === 'accept'));
  assert.ok(run2('G').every((e) => e.verdict !== 'accept'));
});
void lcg;

test('verify: a chord already ringing when listening starts (no onset) still gets a verdict from the sustain fallback', () => {
  const x = concat(strum('G', 1.4), lead(0.2));
  const v = verdicts(run(x, 'G', { anyVoicing: true }));
  assert.ok(v.some((e) => e.verdict === 'accept'), `verdicts ${v.map((e) => e.verdict)}`);
  assert.ok(v[0]!.onsetTime < 0.1 && v[0]!.latencySec <= 0.35, `first verdict at ${v[0]!.onsetTime}+${v[0]!.latencySec}`);
  const wrong = verdicts(run(x, 'Am', { anyVoicing: true }));
  assert.ok(wrong.every((e) => e.verdict !== 'accept'), 'Am accepted a ringing G');
});

function feed(v: ChordVerifier, x: Float32Array, from: number, to: number): VerifyEvent[] {
  const out: VerifyEvent[] = [];
  for (let i = Math.round(from * SR); i < Math.min(x.length, Math.round(to * SR)); i += 1024) out.push(...v.push(x.subarray(i, Math.min(x.length, i + 1024))));
  return out;
}
const tgt = (n: string) => targetFromName(n, { anyVoicing: true });

test('verify: setTarget cancels checks in flight; no verdict for the old target arrives after the switch', () => {
  // Sweep the switch time across the life of the G strum (began 0.4 s). Without cancellation a decider created for G keeps
  // emitting verdicts under G after the switch.
  const x = concat(lead(0.4), strum('G', 1.0), lead(0.2));
  // Target Em against a G strum is rejected at checkpoint 1+, so a decider for Em is still open when the switch happens.
  const pool = ['G', 'C', 'Em'].map(tgt);
  let n = 0;
  for (let sw = 0.56; sw <= 0.9; sw += 0.02) {
    const v = new ChordVerifier({ sampleRate: SR, target: tgt('Em'), pool });
    feed(v, x, 0, sw);
    v.setTarget(tgt('C'));
    const after = verdicts([...feed(v, x, sw, 2), ...v.flush()]);
    assert.ok(after.every((e) => e.target === 'C'), `switch ${sw.toFixed(2)}: verdicts for ${after.map((e) => e.target)}`);
    assert.ok(after.every((e) => e.verdict !== 'accept'), `switch ${sw.toFixed(2)}: G strum accepted as C`);
    n++;
  }
  assert.ok(n > 15);
  // switching to the target already in force changes nothing
  const v = new ChordVerifier({ sampleRate: SR, target: tgt('G'), pool });
  const ev = [...feed(v, x, 0, 0.55), ...(v.setTarget(tgt('G')), feed(v, x, 0.55, 2)), ...v.flush()];
  assert.ok(verdicts(ev).some((e) => e.verdict === 'accept' && e.target === 'G'));
});

test('verify: a strike inside the retarget grace belongs to the new target', () => {
  const x = concat(lead(0.4), strum('C', 1.0), lead(0.2));
  const pool = ['G', 'C'].map(tgt);
  const v = new ChordVerifier({ sampleRate: SR, target: tgt('G'), pool });
  feed(v, x, 0, 0.5); // C strike began at 0.4, not yet reported
  v.setTarget(tgt('C'));
  const ev = [...feed(v, x, 0.5, 2), ...v.flush()];
  assert.ok(verdicts(ev).some((e) => e.verdict === 'accept' && e.target === 'C'), `verdicts ${verdicts(ev).map((e) => e.target + e.verdict)}`);
});

test('verify: a sustain accept just before an undetected strike is not emitted (hold + cancel)', () => {
  // G rings from 0.3 s; the sustain check fires ~0.5 s after the strike. A C strike lands around then (swept).
  let stale0 = 0, staleHold = 0, tried = 0;
  for (let c = 0.6; c <= 1.05; c += 0.025) {
    const x = concat(lead(0.3), strum('G', c - 0.3, [], 0.012), strum('C', 1.2), lead(0.2));
    for (const hold of [0, 0.2]) {
      const v = new ChordVerifier({ sampleRate: SR, target: tgt('G'), pool: ['G', 'C'].map(tgt), sustainHoldSec: hold });
      const ev = [...feed(v, x, 0, 3), ...v.flush()];
      // a G accept from a sustain window ending just around the C strike is the stale one
      const late = verdicts(ev).filter((e) => e.verdict === 'accept' && e.source === 'sustain' && e.time > c - 0.02 && e.time < c + 0.25).length;
      if (hold === 0) stale0 += late; else staleHold += late;
    }
    tried++;
  }
  assert.ok(tried > 10);
  assert.ok(stale0 > 0, 'scenario no longer produces the stale sustain accept it guards against');
  assert.equal(staleHold, 0, `stale sustain accepts with hold: ${staleHold} (without: ${stale0})`);
});

test('verify: ODF history is bounded (10 minutes of stream) and strikes are still found at the end', () => {
  const v = new ChordVerifier({ sampleRate: SR, target: tgt('G') });
  const block = concat(lead(5), strum('G', 1.2), lead(3.8)); // 10 s
  for (let k = 0; k < 60; k++) for (const c of chunks(block, 4096)) v.push(c);
  const h = v.listener.odfHistory;
  assert.ok(h.seen > 60 * 10 * 40, `seen ${h.seen}`);
  assert.ok(h.retained <= 512, `retained ${h.retained}`);
  const t0 = v.listener.now;
  const tail = concat(strum('G', 1.0), lead(0.3));
  const ev: VerifyEvent[] = [];
  for (const c of chunks(tail, 1024)) ev.push(...v.push(c));
  ev.push(...v.flush());
  const s = ev.find((e) => e.type === 'strum');
  assert.ok(s && Math.abs(s.time - t0) < 0.1, `strum at ${s?.time} expected ${t0}`);
  assert.ok(verdicts(ev).some((e) => e.verdict === 'accept'));
});

test('verify: the verifier passes every decision option on, not only some', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  const pool = ['C', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const first = (rejectFromCheckpoint?: number) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('C'), pool, rejectFromCheckpoint });
    return verdicts([...chunks(x, 1024)].flatMap((c) => v.push(c))).find((e) => e.verdict === 'reject' && e.source === 'strike')!;
  };
  assert.equal(first().checkpoint, 1);
  assert.equal(first(0).checkpoint, 0);
});

test('verify: a target with the same name and another capo is a new target', () => {
  const capo3 = targetFromName('G', { capo: 3 });
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('G') });
  for (const c of chunks(lead(0.6), 1024)) v.push(c);
  v.setTarget(capo3);
  const parts = capo3.voicing!.map((m, i) => concat(new Float32Array(Math.round(i * 0.012 * SR)), soften(pluck(hz(m), 1.2, SR, 11 + m, 0.9985).x)));
  const len = Math.max(...parts.map((p) => p.length));
  const x = mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((s) => s * 0.5);
  const got = verdicts([...chunks(x, 1024)].flatMap((c) => v.push(c)));
  assert.ok(got.some((e) => e.verdict === 'accept'), `verdicts ${got.map((e) => `${e.verdict}/${e.reason}`)}`);
});

test('verify: setting the target already in force again, before every block, changes nothing', () => {
  const x = concat(lead(0.4), strum('G', 1.2), lead(0.2));
  const go = (again: boolean) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('G') });
    return verdicts([...chunks(x, 1024)].flatMap((c) => { if (again) v.setTarget(targetFromName('G')); return v.push(c); }));
  };
  assert.ok(go(true).some((e) => e.verdict === 'accept'));
  assert.deepEqual(go(true), go(false));
});

test('verify: a strum cut short is judged by how much of it was heard, not by which checkpoint it reached', () => {
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('D'), checkpoints: [0.28] });
  const x = concat(lead(0.4), ...Array.from({ length: 6 }, () => strum('D', 0.2).subarray(0, 0.2 * SR)), lead(0.4));
  const cut = verdicts([...chunks(x, 1024)].flatMap((c) => v.push(c))).filter((e) => e.latencySec < 0.25);
  assert.equal(cut.length, 5);
  assert.ok(cut.every((e) => e.verdict === 'accept'), `verdicts ${cut.map((e) => `${e.verdict}/${e.reason}`)}`);

  // with the default checkpoints, a stream that stops 0.11 s into the strum: neither credited nor blamed for a string not heard yet
  const stopped = (name: string, drop: number[] = []) => {
    const early = new ChordVerifier({ sampleRate: SR, target: targetFromName(name) });
    return verdicts([...[...chunks(concat(lead(0.4), strum(name, 1.2, drop)).subarray(0, 0.51 * SR), 1024)].flatMap((c) => early.push(c)), ...early.flush()]).at(-1)?.verdict;
  };
  assert.equal(stopped('D'), 'unclear');
  assert.equal(stopped('Dm', [50]), 'unclear');
});

test('verify: with other checkpoints, how much of the strum was heard decides what a doubted string does', () => {
  const last = (checkpoints: number[], kind: 'soft' | 'hard', cutAt = 1.2) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('D'), checkpoints, sustainSec: 0 });
    // A string veto that always doubts one string: a little (wait for a longer window) or enough to object.
    const suspects = [{ string: 0, midi: 50, kind: 'wrong-note', confidence: kind === 'hard' ? 1 : DEFAULT_VERIFY.vetoWrongAt * DEFAULT_VERIFY.deferFrac }];
    (v as unknown as { veto: unknown }).veto = { analyze: () => ({ strings: [], suspects }), moved: () => [] };
    const x = concat(lead(0.4), strum('D', cutAt).subarray(0, cutAt * SR), strum('D', 1.2));
    const e = verdicts([...[...chunks(x, 1024)].flatMap((c) => v.push(c)), ...v.flush()])[0];
    return `${e?.verdict} at ${e?.checkpoint}`;
  };
  // A little doubt passes once 0.28 s was heard. A list that ends sooner never hears enough.
  assert.equal(last([0.12, 0.19, 0.28], 'soft'), 'accept at 2');
  assert.equal(last([0.12, 0.28], 'soft'), 'accept at 1');
  assert.equal(last([0.12, 0.19], 'soft'), 'unclear at 1');
  // A string known to be wrong is never credited: not at a first look that is also the last, nor when the next strum cuts this one short.
  assert.equal(last([0.12, 0.19, 0.28], 'hard'), 'partial at 1');
  assert.equal(last([0.28], 'hard'), 'partial at 0');
  assert.equal(last([0.25, 0.4], 'hard', 0.2), 'partial at 0');
});

test('verify: one look at the full strum is enough to reject another chord', () => {
  const pool = ['D', 'Dm', 'A', 'C', 'Am'].map((n) => targetFromName(n));
  const heard = (name: string, checkpoints: number[]) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName('D'), pool, checkpoints, sustainSec: 0 });
    return verdicts([...[...chunks(concat(lead(0.4), strum(name, 1.2)), 1024)].flatMap((c) => v.push(c)), ...v.flush()]).at(-1)?.verdict;
  };
  for (const name of ['Dm', 'A', 'C', 'Am']) assert.equal(heard(name, [0.28]), 'reject', name);
  assert.equal(heard('D', [0.28]), 'accept');
});
