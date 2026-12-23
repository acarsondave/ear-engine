/**
 * StrumDetector on the GuitarSet comping: how many of the strums it times, how closely, and how much it reports that nobody strummed.
 * Players 00-02 were used to choose its settings; 03-05 are scored only. The playing is real; the quiet microphone, the noises and the
 * metronome are simulated on top of it. `energy` is what an app would write with EnergyOnsetDetector: a rise in level under 800 Hz.
 */
import { EnergyOnsetDetector, StrumDetector, StrumListener } from 'ear-engine';
import { applyBiquad, biquadLP, rng } from './corpus/dsp.js';
import { CLEAN_PHONE, capture } from './corpus/phone.js';
import { DATA_DIR, loadGuitarSet } from './data.js';
import { loadAudioNative, refStrums } from './verify-data.js';

type Hear = (x: Float32Array, sampleRate: number) => number[];
const BLOCK = 512, CLICK_HZ = [2600, 3900];
/** Strums are looked for within this of their first string, seconds; the same for a report with no string near it. */
const NEAR = 0.07;

const each = (x: Float32Array, push: (block: Float32Array) => void): void => { for (let i = 0; i < x.length; i += BLOCK) push(x.subarray(i, i + BLOCK)); };
const DETECTORS: Record<string, Hear> = {
  energy: (x, sampleRate) => {
    const low = x.slice(), d = new EnergyOnsetDetector({ sampleRate, block: 128, ratio: 2, refractorySec: 0.08 }), out: number[] = [];
    applyBiquad(low, biquadLP(800, Math.SQRT1_2, sampleRate));
    each(low, (b) => out.push(...d.push(b).map((e) => e.time)));
    return out;
  },
  StrumListener: (x, sampleRate) => {
    const l = new StrumListener({ sampleRate, sustainSec: 0 }), at = new Set<number>();
    each(x, (b) => { for (const e of l.push(b)) at.add(e.onsetTime); });
    return [...at].sort((a, b) => a - b);
  },
  StrumDetector: (x, sampleRate) => {
    const d = new StrumDetector({ sampleRate, clickHz: CLICK_HZ }), out: number[] = [];
    each(x, (b) => d.push(b, (t) => out.push(t)));
    return out;
  },
};

/** A click 20 dB over the guitar's peak at each time: two high tones, 1 ms in and 6 ms out. */
function withClicks(x: Float32Array, sampleRate: number, times: number[]): Float32Array {
  const out = x.slice(), gain = (10 * x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)) / CLICK_HZ.length;
  for (const at of times) for (let i = 0, from = Math.round(at * sampleRate); i < 0.03 * sampleRate && from + i < x.length; i++) {
    const t = i / sampleRate;
    for (const hz of CLICK_HZ) out[from + i]! += gain * Math.min(1, t / 0.001) * Math.exp(-t / 0.006) * Math.sin(2 * Math.PI * hz * t);
  }
  return out;
}
const CONDITIONS: Record<string, (x: Float32Array, sampleRate: number, seed: number, strums: number[]) => Float32Array> = {
  'as recorded': (x) => x,
  // A mic a metre or two away with no gain of its own: 26 dB down, over a hiss at -72 dBFS.
  quiet: (x, _, seed) => { const r = rng(seed); return x.map((v) => v * 0.05 + (r() * 2 - 1) * 0.0004); },
  'fan, 10 dB under': (x, sr, seed) => capture(x, sr, { ...CLEAN_PHONE, noise: 'fan', snrDb: 10 }, seed),
  'tv, 10 dB under': (x, sr, seed) => capture(x, sr, { ...CLEAN_PHONE, noise: 'tv', snrDb: 10 }, seed),
  // The first shows clicks taken for strums, the second strums hidden by the click they are played on. `energy` hears the click itself in both.
  'loud click every 0.55 s': (x, sr) => withClicks(x, sr, Array.from({ length: Math.ceil(x.length / sr / 0.55) }, (_, k) => 0.31 + 0.55 * k)),
  'loud click on each strum': (x, sr, _, strums) => withClicks(x, sr, strums),
};

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1] ?? NaN;
const ds = loadGuitarSet();
if (!ds) console.log(`GuitarSet subset not found under ${DATA_DIR}. Run: python3 scripts/fetch-guitarset.py   (skipping; not an error)`);
else {
  const rows: Record<string, { strums: number; up: number; upHeard: number; false: number; minutes: number; off: number[] }> = {};
  ds.excerpts.filter((e) => e.kind === 'comp').forEach((e, i) => {
    const { x: audio, sr } = loadAudioNative(e), strums = refStrums(e, 3), sounded = e.notes.map((n) => n.onset);
    for (const [condition, apply] of Object.entries(CONDITIONS)) {
      const x = apply(audio, sr, i + 1, strums.map((s) => s.t));
      for (const [name, hear] of Object.entries(DETECTORS)) {
        const heard = hear(x, sr), used = new Set<number>(), row = (rows[`${e.split}|${condition}|${name}`] ??= { strums: 0, up: 0, upHeard: 0, false: 0, minutes: 0, off: [] });
        for (const s of strums) {
          const near = heard.map((t, k) => [Math.abs(t - s.t), k] as const).filter(([d, k]) => d < NEAR && !used.has(k)).sort((a, b) => a[0] - b[0])[0];
          // high strings first is an up-strum
          const up = s.notes[0]! > s.notes.at(-1)!;
          row.strums++;
          row.up += +up;
          if (!near) continue;
          used.add(near[1]);
          row.upHeard += +up;
          row.off.push(1000 * (heard[near[1]]! - s.t));
        }
        row.false += heard.filter((t, k) => !used.has(k) && !sounded.some((n) => Math.abs(n - t) < NEAR)).length;
        row.minutes += x.length / sr / 60;
      }
    }
  });
  const percent = (n: number, of: number): number => Math.round((1000 * n) / of) / 10;
  console.log('\nSTRUMS, GuitarSet comping (split|condition|detector): % of strums of 3 or more strings heard, of the up-strums alone, and within 30 ms of the usual offset; that offset from the first string, ms; reports a minute with no string near (some are muted strokes, which the labels leave out)');
  console.table(Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.split('|')[0]!.localeCompare(b.split('|')[0]!)).map(([k, r]) => {
    const usual = median(r.off);
    return [k, { strums: r.strums, heard: percent(r.off.length, r.strums), up: percent(r.upHeard, r.up), within30: percent(r.off.filter((o) => Math.abs(o - usual) <= 30).length, r.strums), offsetMs: Math.round(usual), falsePerMinute: Math.round((10 * r.false) / r.minutes) / 10 }];
  })));
}
