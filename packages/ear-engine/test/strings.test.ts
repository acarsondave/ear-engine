import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SALIENCE, noteAtom, ChordVerifier, GUITAR_SHAPES, StrumDecider, StrumListener, StringVeto, STRING_MODEL, targetFromName, voicingFromFrets, extraCandidates, gradeStrum, type SuspectString, type VerifyEvent } from '../src/index.js';
import { ringsOpen } from '../src/chords/open-string.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

const SR = 44100;
const hz = (m: number): number => 440 * 2 ** ((m - 69) / 12);
function soften(x: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) { s += 0.35 * (x[i]! - s); y[i] = s * Math.min(1, i / (0.003 * SR)); }
  return y;
}
/** A strum of explicit MIDI notes (low to high, 12 ms apart). */
function strumNotes(notes: number[], sec = 1.2): Float32Array {
  const parts = notes.map((m, i) => concat(new Float32Array(Math.round(i * 0.012 * SR)), soften(pluck(hz(m), sec, SR, 11 + m, 0.9985).x)));
  const len = Math.max(...parts.map((p) => p.length));
  return mix(...parts.map((p) => concat(p, new Float32Array(len - p.length)))).map((v) => v * 0.5);
}
function run(x: Float32Array, target: string, stringVeto: false | Record<string, never> = {}): Array<Extract<VerifyEvent, { type: 'verdict' }>> {
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target), stringVeto });
  const out: VerifyEvent[] = [];
  for (const c of chunks(x, 1024)) out.push(...v.push(c));
  out.push(...v.flush());
  return out.filter((e): e is Extract<VerifyEvent, { type: 'verdict' }> => e.type === 'verdict');
}
const lead = (sec: number): Float32Array => noise(sec, SR, 0.002, 5);
const G = voicingFromFrets(GUITAR_SHAPES.G!);

test('targetFromName records the string map and capo', () => {
  const t = targetFromName('G', { capo: 2 });
  assert.equal(t.capo, 2);
  assert.equal(t.strings!.length, t.voicing!.length);
  assert.ok(t.strings!.every((s) => s >= 0 && s <= 5));
});

test('targetFromName: a guitar tuned down is a capo below zero', () => {
  const c = targetFromName('C', { capo: -1 });
  assert.deepEqual([c.root, c.pcs, c.voicing], [11, [11, 3, 6], [47, 51, 54, 59, 63]]);
});

test('extraCandidates: strings the shape leaves silent, capo-aware', () => {
  const c = extraCandidates(targetFromName('C', { capo: 0 }));
  assert.deepEqual(c.map((e) => e.string), [0]); // C shape skips the low E; A string is voiced
  const d = extraCandidates(targetFromName('D', { capo: 2 }));
  assert.deepEqual(d.map((e) => e.midi), [40 + 2, 45 + 2]);
});

test('analyze returns null without a voicing or spectrum', () => {
  const v = new StringVeto(11025, STRING_MODEL);
  assert.equal(v.analyze(new Float32Array(10), 1000, targetFromName('G', { anyVoicing: true })), null);
  assert.equal(v.analyze(new Float32Array(0), 1000, targetFromName('G')), null);
});

/** Exact model spectrum of a set of notes (the same comb atoms the analysis uses) plus a flat floor: isolates the logic from the front end. */
function modelSpec(notes: number[], fs = 11025, L = 1300, extraNoise = 0.02): Float32Array {
  const p = { ...DEFAULT_SALIENCE };
  const kLo = Math.max(1, Math.floor((p.bandLoHz * p.nfft) / fs)), kHi = Math.min(p.nfft / 2 - 1, Math.ceil((p.bandHiHz * p.nfft) / fs));
  const spec = new Float32Array(kHi - kLo + 1).fill(extraNoise);
  for (const m of notes) {
    const a = noteAtom(p, fs, L, kLo, kHi, hz(m));
    for (let j = 0; j < a.bins.length; j++) spec[a.bins[j]!]! += a.vals[j]!;
  }
  return spec;
}

test('analyze: a spectrum with the B string a semitone off flags that string; the correct one flags nothing', () => {
  const v = new StringVeto(11025, STRING_MODEL), t = targetFromName('G');
  const good = v.analyze(modelSpec(G), 1300, t)!;
  assert.ok(good.score < 0.5, `clean score ${good.score}: ${JSON.stringify(good.suspects.slice(0, 2))}`);
  const bad = G.slice(); bad[4] = bad[4]! + 1;
  const a = v.analyze(modelSpec(bad), 1300, t)!;
  assert.equal(a.suspects[0]!.kind, 'wrong-note');
  assert.equal(a.suspects[0]!.string, t.strings![4]);
  assert.ok(a.suspects[0]!.confidence > 0.7, JSON.stringify(a.suspects.slice(0, 2)));
});

test('analyze: an extra open low string is flagged as extra, a treble-only subset is not flagged', () => {
  const v = new StringVeto(11025, STRING_MODEL), t = targetFromName('C');
  const C = voicingFromFrets(GUITAR_SHAPES.C!);
  const a = v.analyze(modelSpec([40, ...C]), 1300, t)!;
  assert.ok(a.suspects.some((s) => s.kind === 'extra' && s.string === 0 && s.confidence > 0.6), JSON.stringify(a.suspects.slice(0, 3)));
  const sub = v.analyze(modelSpec(C.slice(2)), 1300, t)!;
  assert.ok(sub.suspects.every((s) => s.confidence < 0.6), JSON.stringify(sub.suspects.slice(0, 3)));
});

test('verifier: clean G is accepted with the veto on and off', () => {
  for (const sv of [false, {}] as const) {
    const v = run(concat(lead(0.4), strumNotes(G), lead(0.2)), 'G', sv as false);
    assert.ok(v.some((e) => e.verdict === 'accept'), `veto ${JSON.stringify(sv)}: ${v.map((e) => e.verdict + '/' + e.reason)}`);
  }
});

test('verifier: G with the B string a semitone off is never accepted; a wrong-string partial names that string', () => {
  const bad = G.slice(); bad[4] = bad[4]! + 1;
  const v = run(concat(lead(0.4), strumNotes(bad), lead(0.2)), 'G');
  assert.ok(v.every((e) => e.verdict !== 'accept'), `verdicts ${v.map((e) => e.verdict + '/' + e.reason)}`);
  for (const p of v.filter((e) => e.reason === 'wrong-string')) {
    assert.equal(p.verdict, 'partial');
    assert.ok(p.suspectStrings!.length > 0);
  }
});

test('veto on: C with the open low E also strummed is not accepted ("extra")', () => {
  const C = voicingFromFrets(GUITAR_SHAPES.C!);
  const v = run(concat(lead(0.4), strumNotes([40, ...C]), lead(0.2)), 'C');
  assert.ok(v.every((e) => e.verdict !== 'accept'), `verdicts ${v.map((e) => e.verdict + '/' + e.reason)}`);
});

test('a treble-only strum of the right chord is never flagged as a wrong note', () => {
  const v = run(concat(lead(0.4), strumNotes(G.slice(3)), lead(0.2)), 'G');
  assert.ok(v.every((e) => e.reason !== 'wrong-string'), `verdicts ${v.map((e) => e.verdict + '/' + e.reason)}`);
});

const NEAR: ReadonlyArray<readonly [string, string, number, number, number]> = [['Cadd9', 'C', 4, 60, 62], ['Am7', 'Am', 3, 57, 55], ['Em7', 'Em', 2, 52, 50]];

test('moved: one string two semitones off is named with the note it holds; the chord itself flags nothing', () => {
  const v = new StringVeto(11025, STRING_MODEL);
  for (const [played, asked, string, midi, alt] of NEAR) {
    const t = targetFromName(asked);
    const clean = v.moved(modelSpec(voicingFromFrets(GUITAR_SHAPES[asked]!)), 1300, t);
    assert.ok(clean.length > 0 && clean.every((m) => m.moved < 0.5), `${asked} flagged on a clean ${asked}`);
    const top = v.moved(modelSpec(voicingFromFrets(GUITAR_SHAPES[played]!)), 1300, t).sort((a, b) => b.moved - a.moved)[0]!;
    assert.deepEqual([top.string, top.midi, top.alt], [string, midi, alt], `${played} for ${asked}`);
    assert.ok(top.moved > 0.9, `${played} for ${asked}: ${top.moved}`);
  }
});

test('moved: a string three semitones off is named too (C with the A string left open)', () => {
  const v = new StringVeto(11025, STRING_MODEL), t = targetFromName('C');
  const c = voicingFromFrets(GUITAR_SHAPES.C!);
  const top = v.moved(modelSpec([45, ...c.slice(1)]), 1300, t).sort((a, b) => b.moved - a.moved)[0]!;
  assert.deepEqual([top.string, top.midi, top.alt], [1, 48, 45]);
  assert.ok(top.moved > 0.9, `${top.moved}`);
});

test('moved: the high e on a note above the top of the chord is named (Am with its third fret is Am7)', () => {
  const v = new StringVeto(11025, STRING_MODEL), without = new StringVeto(11025, { ...STRING_MODEL, movedUp: undefined });
  for (const [asked, fret] of [['Am', 3], ['Em', 2], ['A', 3]] as const) {
    const t = targetFromName(asked), spec = modelSpec(voicingFromFrets([...GUITAR_SHAPES[asked]!.slice(0, 5), fret]));
    const top = v.moved(spec, 1300, t).sort((a, b) => b.moved - a.moved)[0]!;
    assert.deepEqual([top.string, top.midi, top.alt], [5, 64, 64 + fret], asked);
    assert.ok(top.moved > 0.9, `${asked}: ${top.moved}`);
    assert.ok(without.moved(spec, 1300, t).every((m) => m.alt <= 64), 'a model without movedUp tries nothing above the top note');
  }
});

test('next to a ringing open A, a real wrong high e under D stays named and a right one is cleared', () => {
  type Recheck = { withoutOvertones(ev: { spec: Float32Array; specL: number }, hard: SuspectString[]): SuspectString[] };
  const { variants: [d] } = new StrumDecider(targetFromName('D'), {}, new StringVeto(11025, STRING_MODEL)) as unknown as { variants: [Recheck] };
  const flagged: SuspectString[] = [{ string: 1, midi: 45, kind: 'extra', confidence: 0.9 }, { string: 5, midi: 66, kind: 'wrong-note', altMidi: 64, confidence: 0.95 }];
  const named = (frets: number[]) => d.withoutOvertones({ spec: modelSpec(voicingFromFrets(frets)), specL: 1300 }, flagged).map((q) => q.string);
  assert.deepEqual(named([-1, 0, 0, 2, 3, 2]), [1], 'right D over the open A');
  for (const fret of [0, 1, 3]) assert.deepEqual(named([-1, 0, 0, 2, 3, fret]), [1, 5], `high e at fret ${fret}`);
});

test('one veto kept across strums and chords answers as a fresh one does', () => {
  const kept = new StringVeto(11025, STRING_MODEL);
  const sharp = (notes: number[], cents: number): Float32Array => modelSpec(notes.map((m) => m + cents / 100));
  const specs = [modelSpec(G), sharp(G, 30), sharp(voicingFromFrets(GUITAR_SHAPES.C!), -20), modelSpec(voicingFromFrets(GUITAR_SHAPES.Cadd9!))];
  // Each target object is held across windows, as a decider holds it across checkpoints.
  for (const t of ['G', 'C'].map((n) => targetFromName(n))) for (const L of [1300, 2048]) for (const spec of [...specs, ...specs]) {
    assert.deepEqual(kept.analyze(spec, L, t), new StringVeto(11025, STRING_MODEL).analyze(spec, L, t));
    assert.deepEqual(kept.moved(spec, L, t), new StringVeto(11025, STRING_MODEL).moved(spec, L, t));
  }
});

test('a chord with one string two semitones off is not credited; turning the check off credits it again', () => {
  const go = (notes: number[], target: string, movedAt?: number) => {
    const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target), pool: ['C', 'Am', 'G', 'Em', 'F', 'D', 'Dm', 'E', 'A'].map((n) => targetFromName(n, { anyVoicing: true })), stringVeto: movedAt === undefined ? {} : { movedAt } });
    const evs = [...chunks(concat(lead(0.4), strumNotes(notes)), 1024)].flatMap((c) => v.push(c)).concat(v.flush());
    return evs.some((e) => e.type === 'verdict' && e.verdict === 'accept');
  };
  const cadd9 = voicingFromFrets(GUITAR_SHAPES.Cadd9!), c = voicingFromFrets(GUITAR_SHAPES.C!);
  assert.equal(go(cadd9, 'C', 2), true);
  assert.equal(go(cadd9, 'C'), false);
  assert.equal(go(c, 'C'), true);
});

test('a wrong note is not credited because the stream stopped right after the strum', () => {
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  for (const [name, frets] of [['C', [-1, 3, 2, 0, 2, 0]], ['C', [-1, 3, 2, 0, 1, 1]], ['A', [-1, 1, 2, 2, 2, 0]], ['Dm', [-1, -1, 0, 2, 2, 1]]] as const) {
    const x = concat(lead(0.4), strumNotes(voicingFromFrets(frets)));
    for (const stop of [0.49, 0.5, 0.51]) {
      const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(name), pool });
      const got = [...[...chunks(x.subarray(0, Math.round(stop * SR)), 1024)].flatMap((c) => v.push(c)), ...v.flush()];
      assert.ok(!got.some((e) => e.type === 'verdict' && e.verdict === 'accept'), `${frets.join(',')} counted as ${name} when the stream stops at ${stop} s`);
    }
  }
});

/** The first strike's verdict for `target`, asked against the nine drill chords, on a strum of these frets. */
function firstStrike(target: string, frets: number[]) {
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const v = new ChordVerifier({ sampleRate: SR, target: targetFromName(target), pool });
  const evs = [...chunks(concat(lead(0.4), strumNotes(voicingFromFrets(frets))), 1024)].flatMap((c) => v.push(c)).concat(v.flush());
  return evs.find((e): e is Extract<VerifyEvent, { type: 'verdict' }> => e.type === 'verdict' && e.source === 'strike');
}

test('D and Dm over the ringing open A count on the first strum, graded partial, with the string named', () => {
  for (const [target, frets] of [['D', [-1, 0, 0, 2, 3, 2]], ['Dm', [-1, 0, 0, 2, 3, 1]]] as const) {
    const v = firstStrike(target, [...frets])!;
    assert.equal(v.verdict, 'accept', `${target}: ${v.reason}`);
    assert.deepEqual(v.ringing?.map((s) => [s.string, s.midi]), [[1, 45]], target);
    assert.equal(gradeStrum(v), 'partial', target);
  }
});

test('when the string model takes a fretted A string for the open one, the measured pitch refuses the strum', () => {
  /** The string model at its worst: every strum has the open A ringing and nothing else wrong. */
  class SaysOpenA extends StringVeto {
    override analyze(...a: Parameters<StringVeto['analyze']>) {
      const r = super.analyze(...a);
      return r && { ...r, score: 0.9, suspects: [{ string: 1, midi: 45, kind: 'extra' as const, confidence: 0.9 }] };
    }
    override moved() { return []; }
  }
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const judge = (target: string, frets: number[]) => {
    const l = new StrumListener({ sampleRate: SR }), d = new StrumDecider(targetFromName(target), { pool }, new SaysOpenA(l.fsInt, STRING_MODEL));
    for (const ev of chunks(concat(lead(0.4), strumNotes(voicingFromFrets(frets))), 1024).flatMap((c) => l.push(c))) if (!ev.sustain) { const v = d.add(ev); if (v) return v; }
    return d.finish();
  };
  assert.equal(judge('Dm', [-1, 0, 0, 2, 3, 1]).verdict, 'accept');
  for (const [target, top] of [['Dm', 1], ['D', 2]] as const) {
    const v = judge(target, [-1, 1, 0, 2, 3, top]);
    assert.deepEqual([v.verdict, v.reason, v.ringing], ['partial', 'wrong-string', undefined], `A# under ${target}`);
  }
});

test('ringsOpen measures the string: the open pitch passes, a fret up or silence does not', () => {
  const fs = 11025, d = targetFromName('D'), shape = voicingFromFrets(GUITAR_SHAPES.D!);
  const seg = (notes: number[]) => Float32Array.from({ length: 4096 }, (_, i) => notes.reduce((y, m) => y + Math.sin((2 * Math.PI * hz(m) * i) / fs), 0));
  const opens = (notes: number[], tuneCents = 0) => ringsOpen({ seg: seg(notes), fs, tuneCents }, d, 45);
  assert.equal(opens([45, ...shape]), true);
  for (const m of [46, 47, 48]) assert.equal(opens([m, ...shape]), false, `midi ${m}`);
  assert.equal(opens(shape), false);
  const am = targetFromName('Am');
  for (const [m, open] of [[40, true], [41, false]] as const) assert.equal(ringsOpen({ seg: seg([m, ...am.voicing!]), fs, tuneCents: 0 }, am, 40), open, `midi ${m} under Am`);
  assert.equal(opens([45, ...shape].map((m) => m + 0.45), 45), true, 'a guitar 45 cents sharp');
  assert.equal(ringsOpen({ seg: seg([45, ...shape]).subarray(0, 900), fs, tuneCents: 0 }, d, 45), false, 'too short to place the pitch');
});
