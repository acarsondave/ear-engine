/**
 * NoteListener on the GuitarSet solos: how many of the played notes it reports, how many it reports that nobody played, and how soon.
 * Players 00-02 were used to choose its settings; 03-05 are scored only. The audio is real playing; `quiet`, `fan` and `tv` are simulated
 * on top of it. `steady pitch` is what an app would write with PitchTracker and StableNoteDetector: a held pitch that is not the last one.
 */
import { CHECK_PROFILES, NoteListener, PitchTracker, StableNoteDetector, TRACKER_PRESETS } from 'ear-engine';
import { rng } from './corpus/dsp.js';
import { CLEAN_PHONE, capture } from './corpus/phone.js';
import { DATA_DIR, loadAudio, loadGuitarSet } from './data.js';
import { scoreReports } from './metrics.js';

interface Report { midi: number; at: number; heardAt: number }
type Listen = (x: Float32Array, sampleRate: number) => Report[];
const BLOCK = 512;

const listener: Listen = (x, sampleRate) => {
  const l = new NoteListener({ sampleRate }), out: Report[] = [];
  for (let i = 0; i < x.length; i += BLOCK) l.push(x.subarray(i, i + BLOCK), (n) => out.push({ midi: n.midi, at: n.at, heardAt: (i + BLOCK) / sampleRate }));
  return out;
};
const steadyPitch: Listen = (x, sampleRate) => {
  const tracker = new PitchTracker({ ...TRACKER_PRESETS.guitar, sampleRate }), steady = new StableNoteDetector(CHECK_PROFILES.guitar), out: Report[] = [];
  let ringing: number | null = null;
  for (let i = 0; i < x.length; i += BLOCK) tracker.push(x.subarray(i, i + BLOCK), (frame) => {
    const s = steady.push(frame);
    if (!s.stable || s.medianMidiFloat === null) { if (s.reason !== 'unsteady') ringing = null; return; }
    const midi = Math.round(s.medianMidiFloat);
    if (midi === ringing || Math.abs(s.medianMidiFloat - midi) * 100 > CHECK_PROFILES.guitar.toleranceCents) return;
    ringing = midi;
    out.push({ midi, at: frame.time, heardAt: (i + BLOCK) / sampleRate });
  });
  return out;
};

const LISTENERS: Record<string, Listen> = { 'steady pitch': steadyPitch, NoteListener: listener };

const CONDITIONS: Record<string, (x: Float32Array, sampleRate: number, seed: number) => Float32Array> = {
  'as recorded': (x) => x,
  // A mic a metre or two away with no gain of its own: 26 dB down, over a hiss at -72 dBFS.
  quiet: (x, _, seed) => { const r = rng(seed); return x.map((v) => v * 0.05 + (r() * 2 - 1) * 0.0004); },
  'fan, 10 dB under': (x, sr, seed) => capture(x, sr, { ...CLEAN_PHONE, noise: 'fan', snrDb: 10 }, seed),
  'tv, 10 dB under': (x, sr, seed) => capture(x, sr, { ...CLEAN_PHONE, noise: 'tv', snrDb: 10 }, seed),
};

const quantile = (v: number[], p: number): number => Math.round(1000 * ([...v].sort((a, b) => a - b)[Math.floor(p * (v.length - 1))] ?? NaN));
const ds = loadGuitarSet();
if (!ds) console.log(`GuitarSet subset not found under ${DATA_DIR}. Run: python3 scripts/fetch-guitarset.py   (skipping; not an error)`);
else {
  const rows: Record<string, { played: number; heard: number; repeats: number; repeatsHeard: number; again: number; wrong: number; delays: number[] }> = {};
  ds.excerpts.filter((e) => e.kind === 'solo').forEach((e, i) => {
    const { audio, sampleRate } = loadAudio(e);
    for (const [condition, apply] of Object.entries(CONDITIONS)) {
      const x = apply(audio, sampleRate, i + 1);
      for (const [name, hear] of Object.entries(LISTENERS)) {
        const reports = hear(x, sampleRate), s = scoreReports(e.notes, reports), t = (rows[`${e.split}|${condition}|${name}`] ??= { played: 0, heard: 0, repeats: 0, repeatsHeard: 0, again: 0, wrong: 0, delays: [] });
        for (const k of ['played', 'heard', 'repeats', 'repeatsHeard', 'again', 'wrong'] as const) t[k] += s[k];
        t.delays.push(...s.pairs.map(([n, r]) => reports[r]!.heardAt - e.notes[n]!.onset));
      }
    }
  });
  const percent = (n: number, of: number): number => Math.round((1000 * n) / of) / 10;
  console.log('\nSINGLE NOTES, GuitarSet solos (split|condition|listener): % of played notes heard, and of those that repeat the note before; per 100 played notes, reports of one already reported and of one nobody played; ms from pluck to report');
  console.table(Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.split('|')[0]!.localeCompare(b.split('|')[0]!)).map(([k, t]) => [k, {
    played: t.played, heard: percent(t.heard, t.played), repeats: t.repeats, repeatsHeard: percent(t.repeatsHeard, t.repeats), again: percent(t.again, t.played), wrong: percent(t.wrong, t.played), msMedian: quantile(t.delays, 0.5), msP90: quantile(t.delays, 0.9),
  }])));

  const strummed: Record<string, { minutes: number; reports: number; wrong: number }> = {};
  for (const e of ds.excerpts.filter((x) => x.kind === 'comp')) {
    const { audio, sampleRate } = loadAudio(e);
    for (const [name, hear] of Object.entries(LISTENERS)) {
      const reports = hear(audio, sampleRate), t = (strummed[`${e.split}|${name}`] ??= { minutes: 0, reports: 0, wrong: 0 });
      t.minutes += audio.length / sampleRate / 60;
      t.reports += reports.length;
      t.wrong += scoreReports(e.notes, reports).wrong;
    }
  }
  console.log('\nSTRUMMED CHORDS, GuitarSet comping, as recorded (neither listener is meant for them): single notes reported a minute, and % of those that no string was sounding');
  console.table(Object.fromEntries(Object.entries(strummed).sort(([a], [b]) => a.split('|')[0]!.localeCompare(b.split('|')[0]!)).map(([k, t]) => [k, { perMinute: Math.round(t.reports / t.minutes), wrong: percent(t.wrong, t.reports) }])));
}
