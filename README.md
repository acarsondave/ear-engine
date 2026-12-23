# ear-engine

An open music-detection engine, built one measured step at a time. Goal: a reusable backbone for apps that need to hear
what a person sings or plays, starting from [Spotify's Basic Pitch](https://github.com/spotify/basic-pitch) (Apache-2.0) and
adding what real-instrument research shows is missing.

**Status: everything described here is on `main`: M0 foundation, the realtime pitch track, the M1 accuracy work, and closed-set chord verification for drills, with string-level faults and alternative grips (chords-1 to chords-6), then grades and a check for a string two or three semitones off.** Arpely ships a vendored build of it. A foundation with real held-out guitar measurements, not a finished recogniser. It does not recognise "any instrument" yet; every number below is GuitarSet (acoustic guitar, 6 players, mic recordings) and says nothing about other instruments or voices.

## Principles
- **Uncertainty is data.** Every event has `confidence` and `confidenceKind` (what that number actually is; none is a calibrated probability yet). The engine can **abstain** ("silence", "aperiodic", "too-short"…) which is different from "nothing there".
- **Continuous information is kept.** Notes carry a cents contour, not just a MIDI integer; `quantisationCents` says how coarse the source is.
- **Evidence ≠ interpretation.** Raw detection events are separate from checks ("is this the target?") built on top.
- **Measured, version-pinned.** The model is SHA256-pinned; `npm run bench` records versions, fixture hashes and parameters.

## What works
| Module | What | Status |
|---|---|---|
| Events (`events.ts`) | `PitchedNoteEvent`, `UnpitchedOnsetEvent`, `PitchClassFrame`, `AbstainEvent`, `TranscriptionResult` (`ear-engine/events@0`) | schema is v0, may change |
| 1 Monophonic pitch | `PitchTracker` (FFT-based, MPM default or YIN, abstain, octave guard, presets `TRACKER_PRESETS.guitar` / `.voice`), plus the earlier `YinPitchTracker`, note segmenter, energy onset detector, `MonophonicStream`. Allocation-free per frame, independent of chunk size (AudioWorklet-friendly). | tested on synthetic tones, plucks and a few real recordings |
| 1 Single notes | `NoteListener`: each note once, when it is played: the same note again too, and notes reached without a pluck (hammer-on, slide, bend). | held-out acoustic solos: 82.5% of notes heard, 4.7 wrong per 100; more in [docs/NOTE-LISTENER.md](docs/NOTE-LISTENER.md) |
| 1 Strum timing | `StrumDetector`: when a chord is strummed, for playing with a metronome. Follows the level of the microphone and leaves out the app's own click. | held-out acoustic strumming: 88% of strums heard, 84% within 30 ms; more in [docs/STRUM-DETECTOR.md](docs/STRUM-DETECTOR.md) |
| 2 Polyphonic | Basic Pitch ONNX via `onnxruntime-node` + TS port of the decoder; matches the pinned Python decoder on the fixtures. `ear-engine transcribe file.wav --json`. Optional `profile: 'guitar'`. | offline / by-chunks, Node only |
| 3 Pitch checks | `checkPitch`, `checkInterval`, `checkSungInterval` (octave `exact` / `direction` / `register-free`), `CHECK_PROFILES`, `stableNoteStatus` / `StableNoteDetector`, `TargetHoldTracker` | unit-tested on synthetic frame sequences |
| 4 Chords | Note-derived chord labels with abstain (`ear-engine chords`), and `ChordVerifier`: closed-set accept / partial / reject / unclear per strum with per-string status (`ear-engine verify`), graded clean / partial / close by `gradeStrum` | see the two chord sections below |
| Bench | `npm run bench` (GuitarSet + fixtures); `node packages/bench/dist/src/lopo.js` (chord verification); `npm run measure -w ear-engine-realtime-bench` | see below; the fixtures are a regression tripwire only |

The core entry (`ear-engine`) imports nothing from `node:` (a test walks its import graph), so the pitch tracker, checks and chord verifier run in the browser. File IO and the onnxruntime-node adapter live in `ear-engine/node`. There is no browser ONNX runtime yet, so the polyphonic model does not run in the browser. The source is erasable-syntax-only TypeScript so consumers can vendor it.

## Real-time pitch (realtime track)
Measured in `packages/realtime-bench/results/realtime.json` (synthetic signals plus a few real recordings; node v26.12.1): window 46.4 ms, hop 11.6 ms, first correct frame median 29.6 ms (max 41.2, n=11), CPU 0.062 ms per frame. On one real guitar recording the voiced-and-correct share is 79.8%. Details, the Daily Fret detector comparison and the limits are in that file. It tracks one pitch at a time; the voice preset is untuned.

## Measured on GuitarSet (M1)
Data: GuitarSet (CC BY 4.0, Zenodo 3371780), 72 mic excerpts, 12 per player. **Dev = players 00-02 (parameters were chosen here); held-out = players 03-05 (scored only).** Fetch + checksums: `python3 scripts/fetch-guitarset.py`, then `npm run bench` (prints both splits; writes `packages/bench/results/guitarset.json`). Scoring: onset ±50 ms and pitch ±50 cents, one-to-one matching, all strings merged.

| | dev upstream | dev guitar | **held-out upstream** | **held-out guitar** |
|---|---|---|---|---|
| note F1 (onset) | 0.726 | 0.784 | **0.730** | **0.755** |
| note F1 (onset+offset) | 0.469 | 0.570 | 0.475 | 0.548 |
| note precision / recall | 0.708 / 0.746 | 0.833 / 0.741 | 0.748 / 0.712 | 0.834 / 0.690 |
| onset F1 (strums merged) | 0.832 | 0.882 | 0.839 | 0.872 |
| median pitch-contour error | +25.1 c | -0.6 c | +25.3 c | -0.9 c |

`upstream` = Basic Pitch decoder defaults; `guitar` = `transcribe(..., { profile: 'guitar' })`: no melodia trick, onset threshold 0.6, min note 7 frames, end tolerance 3, octave-partial suppression, sub-bin contour with a fitted -27.4 c correction. Gains are real but modest on held-out (+0.025 note F1); precision gains come with a recall loss.

Chords (`ear-engine chords`, maj/min/7 x 12 roots + N.C., abstain): frame accuracy vs instructed chords on comping excerpts. **Dev 0.751 -> held-out 0.538 without abstaining**: the dev number is optimistic; trust the held-out one. With the default abstain threshold (0.4) held-out answers 77% of frames at 59% accuracy (root-only accuracy 0.81 of answered). Confidence is not calibrated across players (dev ECE 0.19, held-out 0.05). Works best for open major/minor/dominant-7 voicings; sus/power templates exist but have no real-data evidence.

Spectral-flux onsets (`detectOnsetsFlux`) are standalone-usable but did **not beat** Basic Pitch's own onsets: F1 0.830 dev / 0.784 held-out vs 0.832 / 0.839. Latency-free of the model, so useful where the model is absent.

## Chord verification for drills
Closed-set: the target chord is known, the verifier says accept / partial / reject / unclear for each strum, with per-string status. Leave-one-player-out over the 6 GuitarSet players (fit on 5, score the 6th, `node packages/bench/dist/src/lopo.js`; needs the GuitarSet download and the DF bundle from `scripts/bundle-df.sh`). Pool = Daily Fret's 9 chords; DF = its current detector (uncalibrated) on the identical strums. Cells: mean over players (min); false accept = wrong chords accepted / wrong chords offered.

| strums | system | accept | false accept | median latency |
|---|---|---|---|---|
| pure (n=244) | **ear-engine** | **0.951** (min 0.882) | **0.008** (max 0.021) | **120 ms** |
| pure | DF detector | 0.860 (min 0.707) | 0.012 (max 0.029) | 205 ms |
| all comping (n=505) | ear-engine | 0.680 (min 0.408) | 0.016 | 120 ms |
| all comping | DF detector | 0.696 (min 0.554) | 0.030 | 215 ms |
| pure, open vocab (36 chords, no pool) | ear-engine | 0.689 (min 0.540) | 0.001 | 190 ms |

'Pure' = strums whose sounded notes are all in the labelled chord. On 'all' the engine does **not** beat DF on accept (worse on players 03 and 05). The verifier is stateful: `setTarget(t)` cancels checks in flight (a verdict from the previous target is not emitted after the drill moves on; strikes within a 0.15 s grace belong to the new target), sustain accepts are held 0.2 s and cancelled by a late-reported strike, and the strum listener keeps a bounded 512-frame ODF history so it can run for hours (`docs/DECISIONS.md`, chords-2). LOPO does not exercise `ChordVerifier`, so those changes are covered by unit tests, not by the table above.

Strike-time error (shipped weights; strike detection does not use them): synthetic median 7 ms, p90 12 ms; GuitarSet players 03-05 median 17 ms, p90 145 ms. Per-string missing-note P/R on synthetic dropped strings was 0.42 / 0.65 at chords-1. On the simulated corpus (seed 1), where few strings are missing, this code gets 0.04 / 0.55: treat `missing` as a hint, never as fact. See `docs/DECISIONS.md`.

## Quick start
```
npm install && npm test              # build + unit tests
npm run ci                           # build, typecheck, tests, bench (local CI)
node packages/ear-engine/dist/cli.js transcribe fixtures/guitar-p1-d-f14-directinput.wav
node packages/ear-engine/dist/cli.js transcribe song.wav --json > events.json
node packages/ear-engine/dist/cli.js pitch voice.wav          # single melody line
node packages/ear-engine/dist/cli.js chords take.wav          # chord labels with abstain
```
```ts
import { PitchTracker, TRACKER_PRESETS, TargetHoldTracker, CHECK_PROFILES, nameToMidi } from 'ear-engine';
const tracker = new PitchTracker({ sampleRate, ...TRACKER_PRESETS.guitar });   // inside an AudioWorklet or AnalyserNode loop
const hold = new TargetHoldTracker({ midi: nameToMidi('A3') }, CHECK_PROFILES.guitar);
tracker.push(block, (f) => { const s = hold.push(f); if (s.state === 'achieved') /* success */ ; });  // f is reused: copy what you keep
```
```ts
import { NoteListener } from 'ear-engine';
const listener = new NoteListener({ sampleRate });
listener.push(block, (note) => { /* note.midi, note.cents, note.at (seconds) */ });
```
```ts
import { ChordVerifier, targetFromName } from 'ear-engine';
const pool = ['A', 'Am', 'C', 'D', 'Dm', 'E', 'Em', 'G', 'F'].map((n) => targetFromName(n, { anyVoicing: true }));
const v = new ChordVerifier({ sampleRate, target: pool[7], pool });
for (const e of v.push(chunk)) if (e.type === 'verdict') /* e.verdict: accept | partial | reject | unclear */ ;
v.setTarget(pool[0]);   // drill moved on
```
```ts
import { transcribe } from 'ear-engine';
import { createNodeRuntime, readWavFile } from 'ear-engine/node';   // needs onnxruntime-node 1.20.1
const { mono, sampleRate } = await readWavFile('take.wav');
const result = await transcribe(mono, sampleRate, await createNodeRuntime());
```

## Known limits (honest list)
- Evidence for the polyphonic and chord modules is one dataset: GuitarSet acoustic guitar, 6 players, 36 held-out excerpts. `NoteListener` was also checked on electric guitar (Guitar-TECHS, one player). No bass, voice or other instruments. Excerpt-level, not song-level, split by player (players do share the dataset's progressions).
- Chord recognition is the weakest piece: held-out frame accuracy 0.54 (0.59 on answered frames at 77% coverage). Frame-level only (no beat alignment), vocabulary maj/min/7 evaluated; hdim7/dim/aug/extensions are not recognised. Voicing-dependent confidences are not calibrated.
- Basic Pitch still misses about 30% of notes on held-out guitar (recall 0.69) and note-offsets are weak (F1 0.55): decays/ringing notes end too early or late.
- Quiet same-pitch re-attacks are not fixed in `transcribe`: the flux detector finds them in a synthetic test but they are not wired into note creation (no real-data evidence either way). For live single notes `NoteListener` does hear them.
- Contour: bias removed on average (median error ~-1 c), but the fitted constant comes from GuitarSet nominal pitches; individual notes still have ~3-4 c median absolute error (p90 ~9-11 c).
- YIN tracks **one** pitch; with chords it abstains or locks onto one partial. Resampling to 22.05 kHz is our own windowed-sinc, not librosa/soxr.
- WAV input only for the polyphonic module, and Node only (no onnxruntime-web yet); the pitch tracker, checks and chord verifier are browser-safe. GuitarSet labels are strongly aligned but are still human/hexaphonic derived: scores near ceiling are not meaningful.
- Subset audio/annotations are not in git (download with the fetch script). CI runs locally (`npm run ci`: typecheck, tests and the bench); GitHub Actions is intentionally not used.

## Used by
- Daily Fret (guitar practice app) runs its live chord drills on `ChordVerifier` from this repo.
- Arpely, a guitar practice app by the same author, ships a vendored build.

## Roadmap
- **Open from M1:** onnxruntime-web browser runtime, chord quality on held-out, quiet same-pitch re-attack wiring, hdim7/dim/aug chords.
- **M2** Strum direction/timing from onset/note spread; latency measurements on real devices.
- **M3** Technique/expressive layer (bends, slides, vibrato) on the cents contour.
- **M4** More instruments (voice, bass, keys, drums), with per-instrument evidence, never one pooled claim.
Each step ships with a bench row and a documented failure list before it is called done.

## Licence
Apache-2.0 (see LICENSE, NOTICE). Includes the unmodified Basic Pitch ONNX model (Apache-2.0, Spotify AB). Fixtures are CC BY 4.0 excerpts; see `fixtures/PROVENANCE.md`.
