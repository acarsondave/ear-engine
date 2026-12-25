import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SALIENCE, noteAtom, ChordVerifier, GUITAR_SHAPES, StrumDecider, StrumListener, StringVeto, STRING_MODEL, targetFromName, voicingFromFrets, extraCandidates, gradeStrum, type SuspectString, type VerifyEvent } from '../src/index.js';
import { lowNote, ringsOpen } from '../src/chords/open-string.js';
import { SAL_MIDI_MIN } from '../src/chords/salience.js';
import { chunks, concat, mix, noise, pluck } from './synth.js';

const SR = 44100;
const hz = (m: number, tune = 0): number => 440 * 2 ** ((m - 69 + tune / 100) / 12);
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

/** The verdict on a strum of these frets once it has rung long enough to measure a low E, with its noise share changed if given. */
function judgeSettled(target: string, frets: number[], noiseShare?: number) {
  const l = new StrumListener({ sampleRate: SR });
  const evs = chunks(concat(lead(0.4), strumNotes(voicingFromFrets(frets))), 1024).flatMap((c) => l.push(c)).filter((ev) => !ev.sustain && ev.windowSec > 0.25);
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const d = new StrumDecider(targetFromName(target), { pool }, new StringVeto(l.fsInt, STRING_MODEL));
  return d.add(noiseShare === undefined ? evs.at(-1)! : { ...evs.at(-1)!, noiseShare }) ?? d.finish();
}

test('the open low E strummed under D and Dm is let ring too, alone or with the A, and named', () => {
  for (const [target, frets, open] of [['D', [0, 0, 0, 2, 3, 2], [40, 45]], ['Dm', [0, -1, 0, 2, 3, 1], [40]]] as const) {
    const v = judgeSettled(target, [...frets]);
    assert.equal(v.verdict, 'accept', `${target}: ${v.reason}`);
    assert.deepEqual(v.ringing?.map((s) => s.midi).sort(), open, target);
    assert.equal(gradeStrum(v), 'partial', target);
  }
});

test('the first look at a strum\'s own ring lets the open low E ring too, a later look does not', () => {
  const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const ring = (target: string, frets: number[]) => {
    const l = new StrumListener({ sampleRate: SR });
    const evs = chunks(concat(lead(0.4), strumNotes(voicingFromFrets(frets))), 1024).flatMap((c) => l.push(c));
    const first = evs.find((e) => e.sustain && e.onsetTime > 0.45)!, judge = (ev: typeof first) => { const d = new StrumDecider(targetFromName(target), { pool }, new StringVeto(l.fsInt, STRING_MODEL)); return d.add(ev) ?? d.finish(); };
    return [judge(first), judge({ ...first, afterStrike: false })] as const;
  };
  const [own, later] = ring('Am', [0, 0, 2, 2, 1, 0]);
  assert.equal(own.verdict, 'accept', own.reason);
  assert.deepEqual(own.ringing?.map((s) => s.midi), [40]);
  assert.notEqual(later.verdict, 'accept');
  for (const [target, frets] of [['Dm', [0, 1, 0, 2, 3, 1]], ['Dm', [-1, 0, 0, 2, 3, 2]], ['Dm', [0, 0, 0, 2, 3, 2]], ['D', [0, 0, 0, 2, 3, 0]], ['A', [0, 0, 2, 2, 1, 0]], ['Am', [1, 0, 2, 2, 1, 0]]] as const) {
    assert.notEqual(ring(target, [...frets])[0].verdict, 'accept', `${frets.join(' ')} asked as ${target}`);
  }
});

test('a wrong finger above them, or a fretted low E string, still refuses the strum', () => {
  for (const [target, frets] of [['D', [0, 0, 0, 2, 3, 0]], ['Dm', [0, 0, 0, 2, 3, 2]], ['Dm', [0, 0, 0, 2, 3, 3]], ['D', [1, 0, 0, 2, 3, 2]], ['Dm', [2, 0, 0, 2, 3, 1]]] as const) {
    assert.notEqual(judgeSettled(target, [...frets]).verdict, 'accept', `${frets.join(' ')} asked as ${target}`);
  }
});

test('an open low E does not hide a wrong finger on the A string above it', () => {
  const [d, dm] = [targetFromName('D'), targetFromName('Dm')], openE = [{ string: 0, midi: 40, kind: 'extra' as const, confidence: 1 }];
  for (const [t, midi] of [[dm, 46], [d, 47], [dm, 48]] as const) {
    const both = lowEvidence([40, ...t.voicing!], { midi }), ev = { ...both, act: both.act.map((v, i) => (i === 40 - SAL_MIDI_MIN ? 0.5 : v)) };
    assert.equal(lowNote(ev, t, true)?.midi, 40, 'the lowest one is found first');
    assert.deepEqual(lowNote(ev, t, true, openE), { string: 1, open: 45, midi }, `midi ${midi} under ${t.name}`);
  }
});

test('a low E under D is not let ring in a strike that is mostly noise, such as a chord cut off dead', () => {
  assert.notEqual(judgeSettled('D', [0, 0, 0, 2, 3, 2], 0.86).verdict, 'accept');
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

/** Dm strummed over the open A, its high e `cents` off, judged by a string model that hears what `says` returns: for the shape alone, or with the ringing A counted in. A wrong high e is a fret up, or `sideE` frets. */
function judgeOverOpenA(says: (withA: boolean) => { extra: boolean; wrongG?: number; wrongE?: number; sideE?: number }, cents = 0) {
  class Says extends StringVeto {
    override analyze(...a: Parameters<StringVeto['analyze']>) {
      const r = super.analyze(...a), { extra, wrongG = 0, wrongE = 0, sideE = 1 } = says(a[2].voicing!.includes(45));
      return r && {
        ...r, score: extra ? 0.95 : 0, strings: r.strings.map((s) => (s.midi === 57 ? { ...s, wrong: wrongG, side: -1 } : s.midi === 65 ? { ...s, wrong: wrongE, side: sideE } : { ...s, wrong: 0 })),
        suspects: extra ? [{ string: 1, midi: 45, kind: 'extra' as const, confidence: 0.95 }] : [],
      };
    }
    override moved() { return []; }
  }
  const l = new StrumListener({ sampleRate: SR }), pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'F', 'G'].map((n) => targetFromName(n, { anyVoicing: true }));
  const d = new StrumDecider(targetFromName('Dm'), { pool }, new Says(l.fsInt, STRING_MODEL));
  for (const ev of chunks(concat(lead(0.4), strumNotes(voicingFromFrets([-1, 0, 0, 2, 3, 1]).map((m) => (m === 65 ? m + cents / 100 : m)))), 1024).flatMap((c) => l.push(c))) if (!ev.sustain) { const v = d.add(ev); if (v) return v; }
  return d.finish();
}

test('a wrong note that shows only once the ringing string is counted in still refuses the strum', () => {
  assert.equal(judgeOverOpenA((withA) => ({ extra: !withA, wrongG: withA ? 0.75 : 0 })).verdict, 'accept');
  const v = judgeOverOpenA((withA) => ({ extra: !withA, wrongG: withA ? 0.85 : 0 }));
  assert.deepEqual([v.verdict, v.reason, v.ringing], ['partial', 'wrong-string', undefined]);
  assert.deepEqual(v.suspectStrings?.map((s) => [s.string, s.kind, s.midi, s.altMidi]), [[3, 'wrong-note', 57, 56]]);
});

test("a ringing string's own overtone is not a wrong note: the open A sounds the E a fret under Dm's high F", () => {
  const over = (sideE: number) => judgeOverOpenA((withA) => ({ extra: !withA, wrongE: withA ? 0.85 : 0, sideE }));
  const v = over(-1);
  assert.deepEqual([v.verdict, v.ringing?.map((s) => s.string)], ['accept', [1]]);
  assert.equal(over(1).verdict, 'partial', 'an F# there is a wrong finger');
  assert.equal(over(4).verdict, 'partial', 'the high A is an overtone too, but too far from the F to be mistaken for it');
});

test('a string measured out of tune is not a wrong note over a ringing string either', () => {
  const says = (withA: boolean) => ({ extra: !withA, wrongE: withA ? 0.95 : 0 });
  assert.equal(judgeOverOpenA(says).verdict, 'partial');
  const v = judgeOverOpenA(says, 15);
  assert.deepEqual([v.verdict, v.ringing?.map((s) => s.string), v.detuned?.map((d) => d.midi)], ['accept', [1], [65]]);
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

/** Evidence with these notes in it, each with its own overtones unless it is only a hum. */
function lowEvidence(shape: number[], extra: { midi: number; hum?: boolean; act?: number } | null) {
  const fs = 11025, tone = (m: number, i: number, partials: number) => Array.from({ length: partials }, (_, k) => Math.sin((2 * Math.PI * hz(m) * (k + 1) * i) / fs) / (k + 1)).reduce((a, b) => a + b, 0);
  const seg = Float32Array.from({ length: 4096 }, (_, i) => shape.reduce((y, m) => y + tone(m, i, 6), 0) + (extra ? tone(extra.midi, i, extra.hum ? 1 : 6) : 0));
  const act = new Float64Array(60);
  for (const m of shape) act[m - SAL_MIDI_MIN] = 1;
  if (extra) act[extra.midi - SAL_MIDI_MIN] = extra.act ?? 0.5;
  return { seg, fs, tuneCents: 0, act };
}

test('lowNote measures a wrong note below the shape, on the string it is fretted on', () => {
  const dm = targetFromName('Dm'), shape = dm.voicing!;
  assert.deepEqual(lowNote(lowEvidence(shape, { midi: 46 }), dm, true), { string: 1, open: 45, midi: 46 });
  assert.deepEqual(lowNote(lowEvidence(shape, { midi: 40 }), dm, true), { string: 0, open: 40, midi: 40 });
  assert.equal(lowNote(lowEvidence(shape, null), dm, false), null, 'nothing under the shape');
  assert.equal(lowNote(lowEvidence(shape, { midi: 45 }), dm, false), null, 'the open A belongs to Dm');
  assert.equal(lowNote(lowEvidence(shape, { midi: 46, act: 0.01 }), dm, false), null, 'the fit does not hear it');
  const g = targetFromName('G');
  assert.equal(lowNote(lowEvidence(g.voicing!, { midi: 40 }), g, true), null, 'G frets the low E, so its own check names it');
  const capo = targetFromName('Dm', { capo: 3 });
  assert.deepEqual(lowNote(lowEvidence(capo.voicing!, { midi: 49 }), capo, true), { string: 1, open: 48, midi: 49 });
});

/** A low note heard only through these partials ([number, level]), each `cents` off pitch, as a low E string with a weak fundamental sounds. */
function weakLow(shape: number[], midi: number, partials: [number, number][], cents: (k: number) => number = () => 0) {
  const ev = lowEvidence(shape, null), seg = ev.seg.map((y, i) => partials.reduce((a, [k, level]) => a + level * Math.sin((2 * Math.PI * hz(midi) * k * 2 ** (cents(k) / 1200) * i) / ev.fs), y));
  ev.act[midi - SAL_MIDI_MIN] = 0.5;
  return { ...ev, seg };
}

test('lowNote names a low note with no fundamental when its partials agree on one pitch', () => {
  const am = targetFromName('Am'), shape = am.voicing!, partials: [number, number][] = [[2, 0.5], [3, 0.4], [4, 0.3], [5, 0.3], [6, 0.2], [7, 0.2]];
  assert.deepEqual(lowNote(weakLow(shape, 41, partials), am, true), { string: 0, open: 40, midi: 41 });
  assert.deepEqual(lowNote(weakLow(shape, 41, partials, () => 20), am, true), { string: 0, open: 40, midi: 41 }, 'fretted 20 cents sharp');
  assert.equal(lowNote(weakLow(shape, 41, partials, (k) => [0, 0, -36, 0, 36, -18, 18, 38][k]!), am, true), null, 'peaks that disagree are not one string');
  assert.equal(lowNote(weakLow(shape, 41, [[2, 0.5], [4, 0.4], [7, 0.4]], (k) => (k === 2 ? -20 : k === 4 ? 0 : 20)), am, true), null, 'nor are peaks 20 cents apart');
});

test('lowNote does not name a note whose partials all belong to a chord note', () => {
  const dm = targetFromName('Dm'), ev = weakLow(dm.voicing!, 41, [[3, 0.5], [6, 0.4], [9, 0.3]]);
  ev.act[48 - SAL_MIDI_MIN] = 0.5;
  assert.equal(lowNote(ev, dm, true), null, 'the 3rd, 6th and 9th of a low F are the 2nd, 4th and 6th of a C');
});

test('lowNote does not name a note from high partials alone', () => {
  const am = targetFromName('Am');
  assert.equal(lowNote(weakLow(am.voicing!, 41, [[4, 0.4], [7, 0.4], [8, 0.4]]), am, true), null);
  assert.equal(lowNote(weakLow(am.voicing!, 41, [[2, 0.4], [4, 0.4], [7, 0.4]]), am, true)?.midi, 41, 'the same with its 2nd');
});

test('a faint open low E is a reason to wait, not to refuse', () => {
  const dm = targetFromName('Dm'), ev = weakLow(dm.voicing!, 40, [[2, 0.5], [3, 0.4], [4, 0.3], [5, 0.3], [6, 0.2]]);
  assert.equal(lowNote(ev, dm, true), null);
  assert.equal(lowNote(ev, dm, false)?.midi, 40);
});

test('a low note left ringing by the last chord is not refused, one played again is', () => {
  const d = targetFromName('D'), ev = lowEvidence(d.voicing!, { midi: 43 }), after = (level: number) => ({ ...ev, before: ev.seg.map((y) => y * level) });
  assert.equal(lowNote(ev, d, true)?.midi, 43, 'nothing known about before');
  assert.equal(lowNote(after(4), d, true), null, 'fell to a quarter: ringing on');
  assert.equal(lowNote(after(1), d, true)?.midi, 43, 'as loud as before: played again');
  assert.equal(lowNote(after(4), d, false)?.midi, 43, 'still a reason to wait');
});

test('a wrong low note played again under a new chord is refused, though the last chord shared its overtones', () => {
  const d = targetFromName('D'), again = weakLow(d.voicing!, 43, [[1, 0.15], [2, 0.5], [4, 0.25], [5, 0.2], [7, 0.14], [8, 0.12]]);
  const g = lowEvidence(voicingFromFrets(GUITAR_SHAPES.G!), null);
  assert.equal(lowNote({ ...again, before: g.seg.map((y) => y * 0.8) }, d, true)?.midi, 43);
});

test('steady mains buzz is not a wrong low G', () => {
  const d = targetFromName('D'), ev = lowEvidence(d.voicing!, null), n = ev.seg.length;
  const tone = (f0: number, i: number) => [2, 3, 4, 5, 6, 8].reduce((a, k) => a + 0.4 * Math.sin((2 * Math.PI * f0 * k * i) / ev.fs), 0);
  const add = (f0: number) => { ev.act[43 - SAL_MIDI_MIN] = 0.5; return { ...ev, seg: ev.seg.map((y, i) => y + tone(f0, i)), before: Float32Array.from({ length: n }, (_, i) => tone(f0, i)) }; };
  const buzz = add(50);
  assert.equal(lowNote({ ...buzz, before: undefined }, d, true)?.midi, 43, 'it reads as a low G');
  assert.equal(lowNote(buzz, d, true), null, 'the same before the strike, on multiples of 50 Hz');
  assert.equal(lowNote({ ...buzz, before: new Float32Array(n) }, d, true)?.midi, 43, 'it started with the strike');
  assert.equal(lowNote({ ...buzz, before: buzz.before.map((y) => y / 4) }, d, true)?.midi, 43, 'it grew with the strike');
  assert.equal(lowNote(add(hz(43) / 2), d, true)?.midi, 43, 'a real low G, played twice');
  assert.equal(lowNote(add(hz(43, 25) / 2), d, true)?.midi, 43, 'and one fretted sharp, off the multiples');
});

test('a wrong note on a sharp guitar is not taken for buzz when it lands on the mains multiples', () => {
  const d = targetFromName('D'), tune = 35, ev = lowEvidence(d.voicing!, null);
  const seg = ev.seg.map((_, i) => [...d.voicing!, 43].reduce((y, m) => y + [1, 2, 3, 4, 5, 6, 7, 8].reduce((a, k) => a + Math.sin((2 * Math.PI * hz(m, tune) * k * i) / ev.fs) / k, 0), 0));
  ev.act[43 - SAL_MIDI_MIN] = 0.5;
  assert.equal(lowNote({ ...ev, seg, tuneCents: tune, before: seg.map((y) => y * 0.9) }, d, true)?.midi, 43);
});

test('60 Hz buzz is not a wrong B on a flat guitar', () => {
  const d = targetFromName('D'), ev = { ...lowEvidence(d.voicing!, null), tuneCents: -15 }, n = ev.seg.length;
  const tone = (i: number) => [2, 4, 8].reduce((a, k) => a + 0.4 * Math.sin((2 * Math.PI * 60 * k * i) / ev.fs), 0);
  ev.act[47 - SAL_MIDI_MIN] = 0.5;
  const buzz = { ...ev, seg: ev.seg.map((y, i) => y + tone(i)) };
  assert.equal(lowNote(buzz, d, true)?.midi, 47, 'it reads as a B');
  assert.equal(lowNote({ ...buzz, before: Float32Array.from({ length: n }, (_, i) => tone(i)) }, d, true), null);
});

test('lowNote follows a guitar that is tuned off', () => {
  const am = targetFromName('Am'), tune = -45, ev = lowEvidence(am.voicing!, null);
  const seg = ev.seg.map((_, i) => [...am.voicing!, 41].reduce((y, m) => y + [1, 2, 3, 4, 5, 6].reduce((a, k) => a + Math.sin((2 * Math.PI * hz(m, tune) * k * i) / ev.fs) / k, 0), 0));
  ev.act[41 - SAL_MIDI_MIN] = 0.5;
  assert.equal(lowNote({ ...ev, seg, tuneCents: tune }, am, true)?.midi, 41);
  assert.equal(lowNote({ ...ev, seg, tuneCents: 0 }, am, true), null, 'the same sound against standard pitch is no F');
});

test('a hum under the chord is a reason to wait, never to refuse', () => {
  const dm = targetFromName('Dm'), hum = lowEvidence(dm.voicing!, { midi: 46, hum: true });
  assert.equal(lowNote(hum, dm, false)?.midi, 46);
  assert.equal(lowNote(hum, dm, true), null);
});

/** The windows of one clean strum, and a copy of any of them with a low note mixed into its evidence. */
function strumWindows(target: ReturnType<typeof targetFromName>) {
  const l = new StrumListener({ sampleRate: SR });
  const evs = chunks(concat(lead(0.4), strumNotes(target.voicing!)), 1024).flatMap((c) => l.push(c)).filter((e) => !e.sustain);
  const withLow = (ev: (typeof evs)[number], midi: number, hum = false) => {
    const { seg, fs, tuneCents } = lowEvidence(target.voicing!, { midi, hum }), act = ev.act.slice();
    act[midi - SAL_MIDI_MIN] = Math.max(...act);
    return { ...ev, seg, fs, tuneCents, act };
  };
  const first = evs.findIndex((e) => new StrumDecider(target, {}, new StringVeto(l.fsInt, STRING_MODEL)).add(e)?.verdict === 'accept');
  assert.ok(first >= 0 && first < evs.length - 1, 'the plain strum counts before its last window');
  return { evs, first, withLow, fsInt: l.fsInt };
}

test('a right strum held back by a hum still counts, whether or not a longer window comes', () => {
  const dm = targetFromName('Dm'), { evs, first, withLow, fsInt } = strumWindows(dm), hum = withLow(evs[first]!, 46, true);
  const start = () => { const d = new StrumDecider(dm, {}, new StringVeto(fsInt, STRING_MODEL)); assert.equal(d.add(hum), null, 'it waits'); return d; };
  assert.equal(start().finish().verdict, 'accept');
  const goesOn = start();
  assert.equal(evs.slice(first + 1).map((e) => goesOn.add(e)).find(Boolean)?.verdict, 'accept');
  const measured = start();
  assert.equal(measured.add({ ...withLow(evs[first]!, 46), weak: true }), null, 'a window too weak to judge');
  const v = measured.finish();
  assert.deepEqual([v.verdict, v.suspectStrings?.map((x) => x.altMidi)], ['partial', [46]], 'the note was measured in it');
});

test('a low note is measured in a longer window when the next strum cuts the last one short', () => {
  const dm = targetFromName('Dm'), { evs, first, withLow, fsInt } = strumWindows(dm), plain = evs[first]!;
  const longer = (midi: number) => ({ ...withLow(plain, midi), windowSec: 0.19, checkpoint: 1, cut: false });
  const short = (ev: typeof plain) => ({ ...ev, seg: ev.seg!.subarray(0, Math.round(0.13 * ev.fs!)), windowSec: 0.13, checkpoint: 2, cut: true });
  const judge = (one: typeof plain, last: typeof plain, ...before: (typeof plain)[]) => {
    const d = new StrumDecider(dm, {}, new StringVeto(fsInt, STRING_MODEL));
    for (const w of [...before, one]) assert.equal(d.add(w), null, 'it waits');
    const v = d.add(last) ?? d.finish();
    return [v.verdict, ...(v.suspectStrings ?? []).map((x) => x.altMidi)];
  };
  const wrong = longer(42);
  assert.equal(lowNote(short(wrong), dm, true), null, 'too short to be sure');
  assert.deepEqual(judge(wrong, short(wrong)), ['partial', 42]);
  assert.deepEqual(judge(wrong, short(wrong), { ...short(wrong), checkpoint: 0, cut: false }), ['partial', 42], 'the longest window, not the first');
  assert.deepEqual(judge(wrong, { ...short(wrong), weak: true }), ['partial', 42], 'and when the last window is too weak to judge');
  assert.deepEqual(judge(wrong, short(plain)), ['accept'], 'no hint of it before the cut: it is the next strum');
  const act = Float64Array.from(wrong.act), thump = { ...wrong, act, seg: wrong.seg.map((y, i) => y + 0.3 * Math.sin((2 * Math.PI * 82.4 * i) / wrong.fs)) };
  act[40 - SAL_MIDI_MIN] = act[42 - SAL_MIDI_MIN]! / 4;
  assert.deepEqual([true, false].map((sure) => lowNote(thump, dm, sure)?.midi), [42, 40]);
  assert.deepEqual(judge(thump, short(wrong)), ['accept'], 'the two rules read different notes');
  const openE = longer(40);
  assert.equal(lowNote(openE, dm, true)?.midi, 40);
  assert.deepEqual(judge(openE, short(openE)), ['accept'], 'an open string may ring');
});

test('a wrong low note keeps a strum with a silent string from grading close', () => {
  // The high e (66) is silent, but its note still sounds on the D string. 43 is the low E string a fret above the capo.
  const am = targetFromName('Am', { capo: 2 }), played = am.voicing!.filter((m) => m !== 66);
  const judge = (notes: number[]) => {
    const l = new StrumListener({ sampleRate: SR }), d = new StrumDecider(am, {}, new StringVeto(l.fsInt, STRING_MODEL));
    const evs = chunks(concat(lead(0.4), strumNotes(notes)), 1024).flatMap((c) => l.push(c)).filter((e) => !e.sustain);
    const v = evs.map((e) => d.add(e)).find(Boolean) ?? d.finish();
    return [v.reason, v.contested, gradeStrum(v)];
  };
  assert.deepEqual(judge(played), ['strings-missing', undefined, 'close']);
  assert.deepEqual(judge([43, ...played]), ['strings-missing', true, null]);
});

test('partials strong enough to refuse a strum also make it wait', () => {
  const am = targetFromName('Am'), ev = weakLow(am.voicing!, 41, [[2, 0.12], [4, 0.4], [7, 0.4]]);
  assert.equal(lowNote(ev, am, true)?.midi, 41);
  assert.equal(lowNote(ev, am, false)?.midi, 41);
});

test('a low note found at the end is added to the ringing string already found', () => {
  class SaysOpenA extends StringVeto {
    override analyze(...a: Parameters<StringVeto['analyze']>) {
      const r = super.analyze(...a);
      return r && { ...r, score: 0.9, suspects: [{ string: 1, midi: 45, kind: 'extra' as const, confidence: 0.9 }] };
    }
    override moved() { return []; }
  }
  const dm = targetFromName('Dm'), { evs, first, withLow, fsInt } = strumWindows(dm), d = new StrumDecider(dm, {}, new SaysOpenA(fsInt, STRING_MODEL));
  assert.equal(d.add({ ...evs[first]!, checkpoint: 1 }), null, 'it waits for a longer window');
  assert.equal(d.add({ ...withLow(evs[first]!, 42), weak: true }), null);
  const v = d.finish();
  assert.deepEqual([v.verdict, v.suspectStrings?.map((x) => [x.string, x.altMidi])], ['partial', [[0, 42], [1, undefined]]]);
});

test('a hum never hides a wrong string', () => {
  class SaysWrong extends StringVeto {
    override analyze(...a: Parameters<StringVeto['analyze']>) {
      const r = super.analyze(...a);
      return r && { ...r, score: 0.95, suspects: [{ string: 4, midi: 62, kind: 'wrong-note' as const, altMidi: 63, confidence: 0.95 }] };
    }
    override moved() { return []; }
  }
  const dm = targetFromName('Dm'), { evs, first, withLow, fsInt } = strumWindows(dm);
  const v = new StrumDecider(dm, {}, new SaysWrong(fsInt, STRING_MODEL)).add({ ...withLow(evs[first]!, 46, true), checkpoint: 1 });
  assert.deepEqual([v?.verdict, v?.reason], ['partial', 'wrong-string']);
});

test('with alternates on, a grip that was only waiting still counts when another grip is unclear', () => {
  const d = targetFromName('Dm'), { evs, first, withLow, fsInt } = strumWindows(d);
  const two = { ...d, alternatives: [{ voicing: targetFromName('G').voicing!, strings: targetFromName('G').strings! }] };
  const decider = new StrumDecider(two, {}, new StringVeto(fsInt, STRING_MODEL));
  assert.equal(decider.add(withLow(evs[first]!, 46, true)), null);
  assert.equal(decider.finish().verdict, 'accept');
});

test('a strum whose every chord note checks out is refused for a wrong note below the shape, named with its fret', () => {
  for (const [target, note, string, open] of [['Dm', 46, 1, 45], ['Am', 41, 0, 40]] as const) {
    const t = targetFromName(target), l = new StrumListener({ sampleRate: SR });
    const evs = chunks(concat(lead(0.4), strumNotes(t.voicing!)), 1024).flatMap((c) => l.push(c)).filter((e) => !e.sustain);
    const judge = (low: boolean) => {
      const d = new StrumDecider(t, {}, new StringVeto(l.fsInt, STRING_MODEL)), { seg, fs, tuneCents } = lowEvidence(t.voicing!, { midi: note });
      for (const ev of evs) {
        const act = ev.act.slice();
        act[note - SAL_MIDI_MIN] = Math.max(...act);
        const v = d.add(low ? { ...ev, seg, fs, tuneCents, act } : ev);
        if (v) return v;
      }
      return d.finish();
    };
    assert.equal(judge(false).verdict, 'accept', target);
    const v = judge(true);
    assert.deepEqual([v.verdict, v.reason], ['partial', 'wrong-string'], target);
    assert.deepEqual(v.suspectStrings!.map((x) => [x.string, x.kind, x.midi, x.altMidi]), [[string, 'extra', open, note]], target);
  }
});
