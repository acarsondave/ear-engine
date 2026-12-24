// Real-time pitch tracker measurements. Run: node measure.mjs   (writes results/realtime.json)
// Optional env: DF_DIR (Daily Fret checkout, adds its older PitchDetector as a baseline; run node with that repo's tests/_resolve.mjs hook),
//               VOCADITO_DIR (dir with Audio/vocadito_*.wav and Annotations/F0/*_f0.csv).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { PitchTracker, TRACKER_PRESETS, TargetHoldTracker, CHECK_PROFILES, decodeWav, toMono } from '../ear-engine/dist/index.js';
import { dfPluck, voiceNote, concat } from './synth.mjs';

const FIX = new URL('../../fixtures/', import.meta.url).pathname;
const cents = (hz, ref) => 1200 * Math.log2(hz / ref);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const octaveOf = (e) => { const k = Math.round(e / 1200); return k !== 0 && Math.abs(e - 1200 * k) < 100 ? k : 0; };

// ---- backends: (sr) => { run(x) -> [{center, emit, hz|null, conf}] }
function engine(name, o) {
  return { name, make: (sr) => ({
    run(x) {
      const t = new PitchTracker({ sampleRate: sr, ...o });
      const half = t.frameSize / 2 / sr;
      const out = [];
      for (let i = 0; i < x.length; i += 128) t.push(x.subarray(i, Math.min(x.length, i + 128)), (f) => out.push({ center: f.time, emit: f.time + half, hz: f.hz, conf: f.confidence }));
      return out;
    },
    msPerFrame(x) {
      const t = new PitchTracker({ sampleRate: sr, ...o });
      let n = 0; const t0 = process.hrtime.bigint();
      for (let i = 0; i < x.length; i += 128) t.push(x.subarray(i, Math.min(x.length, i + 128)), () => { n++; });
      return Number(process.hrtime.bigint() - t0) / 1e6 / n;
    },
    windowMs: t0win(sr, o), hopMs: ((o.hop ?? 512) / sr) * 1000,
  }) };
}
const t0win = (sr, o) => ((o.frameSize ?? 2048) / sr) * 1000;

async function dfBackend() {
  if (!process.env.DF_DIR) return null;
  const { PitchDetector } = await import(process.env.DF_DIR + '/src/audio/pitch.ts');
  const CLARITY_MIN = 0.75; // usePitchDetector.ts
  return { name: 'daily-fret-current', make: (sr) => {
    const block = (() => { let p = 1; while (p < 4 * Math.ceil(sr / 55)) p <<= 1; return p; })();
    return {
      run(x) {
        const d = new PitchDetector(sr); const out = [];
        for (let i = 0; i + 1024 <= x.length; i += 1024) {
          const r = d.push(x.subarray(i, i + 1024));
          if (r) { const emit = (i + 1024) / sr; out.push({ center: emit - block / 2 / sr, emit, hz: r.hz !== null && r.clarity >= CLARITY_MIN ? r.hz : null, conf: r.clarity }); }
        }
        return out;
      },
      msPerFrame(x) {
        const d = new PitchDetector(sr); let n = 0; const t0 = process.hrtime.bigint();
        for (let i = 0; i + 1024 <= x.length; i += 1024) if (d.push(x.subarray(i, i + 1024))) n++;
        return Number(process.hrtime.bigint() - t0) / 1e6 / n;
      },
      windowMs: (block / sr) * 1000, hopMs: (block / 2 / sr) * 1000,
    };
  } };
}

const backends = [
  engine('yin-2048/512', { algorithm: 'yin', frameSize: 2048, hop: 512 }),
  engine('mpm-2048/512', { algorithm: 'mpm', frameSize: 2048, hop: 512 }),
  engine('mpm-2048/512 no-guard', { algorithm: 'mpm', frameSize: 2048, hop: 512, octaveGuard: false }),
  engine('yin-2048/512 no-guard', { algorithm: 'yin', frameSize: 2048, hop: 512, octaveGuard: false }),
  engine('yin-1024/256 voice(min90)', { algorithm: 'yin', frameSize: 1024, hop: 256, minHz: 90 }),
  engine('mpm-1024/256 voice(min90)', { algorithm: 'mpm', frameSize: 1024, hop: 256, minHz: 90 }),
];
const df = await dfBackend(); if (df) backends.push(df);

// ---- accuracy over a sustain window against a per-frame truth (cents error function)
function score(frames, truthHz, t0, t1) {
  const sel = frames.filter((f) => f.center >= t0 && f.center <= t1);
  const voiced = sel.filter((f) => f.hz !== null);
  const errs = voiced.map((f) => cents(f.hz, truthHz(f.center)));
  const ok = errs.filter((e) => Math.abs(e) <= 50).length;
  return {
    n: sel.length, voiced: voiced.length, ok,
    octave: errs.filter((e) => octaveOf(e) !== 0).length,
    gross: errs.filter((e) => Math.abs(e) > 50 && octaveOf(e) === 0).length,
    absErr: errs.filter((e) => Math.abs(e) <= 50).map(Math.abs),
  };
}
const add = (a, b) => ({ n: a.n + b.n, voiced: a.voiced + b.voiced, ok: a.ok + b.ok, octave: a.octave + b.octave, gross: a.gross + b.gross, absErr: a.absErr.concat(b.absErr) });
const zero = () => ({ n: 0, voiced: 0, ok: 0, octave: 0, gross: 0, absErr: [] });
const fmt = (s) => ({
  frames: s.n, voicedPct: +(100 * s.voiced / s.n).toFixed(1), correctWithin50cPct: +(100 * s.ok / s.n).toFixed(1),
  octaveErrPctOfVoiced: +(100 * s.octave / Math.max(1, s.voiced)).toFixed(2), grossErrPctOfVoiced: +(100 * s.gross / Math.max(1, s.voiced)).toFixed(2),
  medianAbsCents: +med(s.absErr).toFixed(2), p95AbsCents: +pct(s.absErr, 0.95).toFixed(2),
});

const results = { generated: new Date().toISOString(), node: process.version, note: 'synthetic signals are generated in synth.mjs; real-recording sets are labelled', backends: backends.map((b) => b.name) };
const SR = 44100;

// 1. Synthetic plucks: DF's own model. 6 strings + octave-up notes, clean / weak fundamental / inharmonic / noisy
{
  const notes = [82.407, 110, 146.83, 196, 246.94, 329.63, 440, 659.26];
  const variants = { clean: {}, weakFundamental: { weakFundamental: true }, inharmonic: { inharmonicity: 0.0004 }, noisy: { noise: 0.02 } };
  results.synthPluck = {};
  for (const [vn, vo] of Object.entries(variants)) {
    results.synthPluck[vn] = {};
    for (const b of backends) {
      let tot = zero();
      for (const hz of notes) {
        const x = dfPluck(hz, SR, 1.4, { ...vo, seed: Math.round(hz) });
        tot = add(tot, score(b.make(SR).run(x), () => hz, 0.15, 1.2));
      }
      results.synthPluck[vn][b.name] = fmt(tot);
    }
  }
}

// 2. Synthetic voice-like: steady / vibrato +-50c / +-100c vibrato; 100..523 Hz
{
  const notes = [98, 131, 175, 220, 294, 392, 523];
  const variants = { steady: { vibCents: 0 }, vibrato50: { vibCents: 50 }, vibrato100: { vibCents: 100 } };
  results.synthVoice = {};
  for (const [vn, vo] of Object.entries(variants)) {
    results.synthVoice[vn] = {};
    for (const b of backends) {
      let tot = zero();
      for (const hz of notes) {
        const { x, cents: c } = voiceNote(hz, SR, 1.2, { ...vo, seed: Math.round(hz) });
        // truth: mean of the true pitch over the analysis window
        const win = Math.round((b.make(SR).windowMs / 1000) * SR);
        const cum = new Float64Array(c.length + 1); for (let i = 0; i < c.length; i++) cum[i + 1] = cum[i] + c[i];
        const truth = (t) => { const mid = Math.round(t * SR); const a = Math.max(0, mid - win / 2), z = Math.min(c.length, mid + win / 2); return hz * 2 ** (((cum[z] - cum[a]) / Math.max(1, z - a)) / 1200); };
        tot = add(tot, score(b.make(SR).run(x), truth, 0.2, 1.1));
      }
      results.synthVoice[vn][b.name] = fmt(tot);
    }
  }
}

// 3. Latency: silence then a note with a 3 ms attack. emit time of first frame within 50 c (and of the first of 3 consecutive).
{
  const t0 = 0.4;
  const cases = [];
  for (const hz of [82.407, 110, 146.83, 196, 329.63, 440, 659.26]) cases.push({ kind: 'pluck', hz, x: concat(new Float32Array(Math.round(t0 * SR)), dfPluck(hz, SR, 1.0, { seed: 5 })) });
  for (const hz of [131, 196, 294, 392]) cases.push({ kind: 'voice', hz, x: concat(new Float32Array(Math.round(t0 * SR)), voiceNote(hz, SR, 1.0, { attack: 0.03, seed: 9 }).x) });
  results.latencyMs = {};
  for (const b of backends) {
    const first = [], stable = [];
    const per = { pluck: { first: [], stable: [] }, voice: { first: [], stable: [] } };
    for (const c of cases) {
      const fr = b.make(SR).run(c.x).filter((f) => f.emit > t0);
      const good = fr.map((f) => f.hz !== null && Math.abs(cents(f.hz, c.hz)) <= 50);
      const i1 = good.indexOf(true);
      let i3 = -1; for (let i = 0; i + 2 < good.length; i++) if (good[i] && good[i + 1] && good[i + 2]) { i3 = i; break; }
      const l1 = i1 >= 0 ? (fr[i1].emit - t0) * 1000 : null, l3 = i3 >= 0 ? (fr[i3 + 2].emit - t0) * 1000 : null;
      per[c.kind].first.push(l1); per[c.kind].stable.push(l3);
      first.push(l1); stable.push(l3);
    }
    const st = (a) => { const v = a.filter((x) => x !== null); return { median: +med(v).toFixed(1), max: +Math.max(...v).toFixed(1), failed: a.length - v.length, n: a.length }; };
    const w = b.make(SR);
    results.latencyMs[b.name] = { windowMs: +w.windowMs.toFixed(1), hopMs: +w.hopMs.toFixed(1), firstCorrectFrame: st(first), threeConsecutiveCorrect: st(stable), pluck: { first: st(per.pluck.first), three: st(per.pluck.stable) }, voice: { first: st(per.voice.first), three: st(per.voice.stable) } };
  }
}

// 4. CPU cost on this host (ms of CPU per analysis frame, 1 s of a 196 Hz pluck, 128-sample blocks)
{
  results.cpuMsPerFrame = {};
  const x = dfPluck(196, SR, 4, { seed: 2 });
  for (const b of backends) { const m = b.make(SR); m.msPerFrame(x); results.cpuMsPerFrame[b.name] = +m.msPerFrame(x).toFixed(3); }
}

// 5. Real guitar single notes (Guitar-TECHS crops, 22.05 kHz, nominal MIDI label; player tuning unknown)
{
  const manifest = JSON.parse(readFileSync(FIX + 'manifest.json', 'utf8')).fixtures.filter((f) => f.kind === 'guitar-single-note');
  results.realGuitar = {};
  for (const b of backends) {
    const rows = []; let tot = zero();
    for (const fx of manifest) {
      const a = decodeWav(readFileSync(FIX + fx.file)); const sr = a.sampleRate; const x = toMono(a.channels);
      const nominal = 440 * 2 ** ((fx.truth.notes[0].midi - 69) / 12);
      const s = score(b.make(sr).run(x), () => nominal, 0.3, 1.8);
      const meds = []; for (const f of b.make(sr).run(x)) if (f.hz && f.center > 0.3 && f.center < 1.8) meds.push(cents(f.hz, nominal));
      rows.push({ id: fx.id, nominalMidi: fx.truth.notes[0].midi, sustainFrames: s.n, voiced: s.voiced, octaveErr: s.octave, grossErr: s.gross, medianCentsVsNominal: +med(meds).toFixed(1) });
      tot = add(tot, s);
    }
    results.realGuitar[b.name] = { total: fmt(tot), files: rows };
  }
}

// 6. Real singing (Vocadito 10 and 14, 44.1 kHz; f0 reference = human-corrected pYIN/Tony, so it shares pYIN's biases)
const VOC = process.env.VOCADITO_DIR;
if (VOC && existsSync(VOC + '/Audio/vocadito_10.wav')) {
  results.realVoice = {};
  const sets = [10, 14].map((id) => {
    const a = decodeWav(readFileSync(`${VOC}/Audio/vocadito_${id}.wav`));
    const f0 = readFileSync(`${VOC}/Annotations/F0/vocadito_${id}_f0.csv`, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map(Number));
    return { id, x: toMono(a.channels), sr: a.sampleRate, f0 };
  });
  for (const b of backends) {
    let tot = zero(); let unv = 0, unvVoiced = 0;
    for (const s of sets) {
      const dt = s.f0[1][0] - s.f0[0][0];
      const fr = b.make(s.sr).run(s.x);
      for (const f of fr) {
        const k = Math.min(s.f0.length - 1, Math.round(f.center / dt));
        const ref = s.f0[k][1];
        if (ref > 0) {
          const one = score([f], () => ref, -1, 1e9);
          tot = add(tot, one);
        } else { unv++; if (f.hz !== null) unvVoiced++; }
      }
    }
    results.realVoice[b.name] = { ...fmt(tot), note: 'frames = reference-voiced frames only', falseVoicedPctOfRefUnvoiced: +(100 * unvVoiced / unv).toFixed(1) };
  }
} else results.realVoice = 'skipped (set VOCADITO_DIR)';

// 7. Hold check on real singing: for each annotated note >= 0.5 s (Vocadito 10 + 14, annotator A1), run the voice preset +
// TargetHoldTracker(voice profile) over just that note. Target = nearest MIDI to the annotation.
// Reports: achieved on the right target (recall), achieved on +-1 semitone / +-1 octave wrong targets (false accepts).
if (VOC && existsSync(VOC + '/Audio/vocadito_10.wav')) {
  const out = { notes: 0, correctAchieved: 0, falseAccept: { 'm+1': 0, 'm-1': 0, 'm+12': 0, 'm-12': 0 }, achieveLatencySec: [] };
  const hz2m = (h) => 69 + 12 * Math.log2(h / 440);
  for (const id of [10, 14]) {
    const a = decodeWav(readFileSync(`${VOC}/Audio/vocadito_${id}.wav`)); const x = toMono(a.channels); const sr = a.sampleRate;
    const notes = readFileSync(`${VOC}/Annotations/Notes/vocadito_${id}_notesA1.csv`, 'utf8').trim().split(/\r?\n/).map((l) => l.split(',').map(Number)).filter((n) => n[2] >= 0.5);
    const all = (() => { const t = new PitchTracker({ sampleRate: sr, ...TRACKER_PRESETS.voice }); return t.pushCollect(x); })();
    for (const [on, hz, dur] of notes) {
      const fr = all.filter((f) => f.time >= on && f.time <= on + dur);
      const target = Math.round(hz2m(hz)); out.notes++;
      const run = (m) => { const t = new TargetHoldTracker({ midi: m }, { ...CHECK_PROFILES.voice, holdSec: 0.3 }); let ach = null; for (const f of fr) { const s = t.push(f); if (s.state === 'achieved' && ach === null) ach = f.time - on; } return ach; };
      const r = run(target); if (r !== null) { out.correctAchieved++; out.achieveLatencySec.push(r); }
      for (const d of [1, -1, 12, -12]) if (run(target + d) !== null) out.falseAccept['m' + (d > 0 ? '+' : '') + d]++;
    }
  }
  out.recallPct = +(100 * out.correctAchieved / out.notes).toFixed(1);
  out.medianAchieveSec = +med(out.achieveLatencySec).toFixed(3); delete out.achieveLatencySec;
  results.realVoiceHold = out;
}

mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL('./results/realtime.json', import.meta.url), JSON.stringify(results, null, 1));
console.log(JSON.stringify(results, null, 1));
