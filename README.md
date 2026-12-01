# ear-engine

An open music-detection engine, built one measured step at a time. Goal: a reusable backbone for apps that need to hear
what a person sings or plays — starting from [Spotify's Basic Pitch](https://github.com/spotify/basic-pitch) (Apache-2.0) and
adding what real-instrument research shows is missing.

**Status: M1 accuracy track (branch `m1-accuracy`, on top of M0 + the realtime track).** A foundation with a real held-out guitar measurement, not a finished recogniser. It does not recognise "any instrument"; every number below is GuitarSet (acoustic guitar, 6 players, mic recordings) and says nothing about other instruments or voices.

## Principles
- **Uncertainty is data.** Every event has `confidence` and `confidenceKind` (what that number actually is — none is a calibrated probability yet). The engine can **abstain** ("silence", "aperiodic", "too-short"…) which is different from "nothing there".
- **Continuous information is kept.** Notes carry a cents contour, not just a MIDI integer; `quantisationCents` says how coarse the source is.
- **Evidence ≠ interpretation.** Raw detection events are separate from checks ("is this the target?") built on top.
- **Measured, version-pinned.** The model is SHA256-pinned; `npm run bench` records versions, fixture hashes and parameters.

## What works (M0)
| Module | What | Status |
|---|---|---|
| Events (`events.ts`) | `PitchedNoteEvent`, `UnpitchedOnsetEvent`, `PitchClassFrame`, `AbstainEvent`, `TranscriptionResult` (`ear-engine/events@0`) | schema is v0, may change |
| 1 Monophonic pitch | Streaming YIN (`YinPitchTracker`), note segmenter, energy onset detector, `MonophonicStream`. Pure TS, allocation-free per frame, chunk-size independent (AudioWorklet-friendly). | tested on synthetic tones, Karplus-Strong plucks and 8 real guitar notes |
| 2 Polyphonic | Basic Pitch ONNX via `onnxruntime-node` + TS port of the decoder; matches the pinned Python decoder on all fixtures (notes, times, amplitudes, bends). `ear-engine transcribe file.wav --json` | offline / by-chunks; Node only in M0 (no browser runtime yet) |
| 3 Pitch checks | `checkPitch`, `checkInterval`, `stableNoteStatus`/`StableNoteDetector`, `TargetHoldTracker` | unit-tested on synthetic frame sequences |
| Bench | `npm run bench` → note F1, onset error, real-time factor, versions → `packages/bench/results/latest.json` | 9 fixtures; regression tripwire only |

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

## Chord verification for drills (chords-1)
Closed-set: the target chord is known, the verifier says accept / partial / reject / unclear for each strum, with per-string status. Leave-one-player-out over the 6 GuitarSet players (fit on 5, score the 6th, `node packages/bench/dist/src/lopo.js`). Pool = Daily Fret's 9 chords; DF = its current detector (uncalibrated) on the identical strums. Cells: mean over players (min); false accept = wrong chords accepted / wrong chords offered.

| strums | system | accept | false accept | median latency |
|---|---|---|---|---|
| pure (n=244) | **ear-engine** | **0.962** (min 0.882) | **0.009** (max 0.021) | **120 ms** |
| pure | DF detector | 0.860 (min 0.707) | 0.012 (max 0.029) | 205 ms |
| all comping (n=505) | ear-engine | 0.684 (min 0.423) | 0.017 | 159 ms |
| all comping | DF detector | 0.696 (min 0.554) | 0.030 | 215 ms |
| pure, open vocab (36 chords, no pool) | ear-engine | 0.713 (min 0.58) | 0.001 | 190 ms |

'Pure' = strums whose sounded notes are all in the labelled chord. On 'all' the engine does **not** beat DF on accept (worse on players 03 and 05). Strike-time error (shipped weights; strike detection does not use them): synthetic median 7 ms, p90 12 ms; GuitarSet players 03-05 median 17 ms, p90 145 ms. Per-string missing-note P/R on synthetic dropped strings is weak: 0.42 / 0.65. See `docs/DECISIONS.md`.

## Quick start
```
npm install && npm test
node packages/ear-engine/dist/cli.js transcribe fixtures/guitar-p1-d-f14-directinput.wav
node packages/ear-engine/dist/cli.js transcribe song.wav --json > events.json
node packages/ear-engine/dist/cli.js pitch voice.wav          # single melody line, YIN
```
```ts
import { YinPitchTracker, TargetHoldTracker, nameToMidi } from 'ear-engine';
const yin = new YinPitchTracker({ sampleRate });          // inside an AudioWorklet: yin.push(block, frame => ...)
const hold = new TargetHoldTracker({ midi: nameToMidi('A3') }, { toleranceCents: 30, holdSec: 0.5 });
yin.push(block, (f) => { const s = hold.push(f); if (s.state === 'achieved') /* success */ ; });
```
```ts
import { transcribe } from 'ear-engine';
import { createNodeRuntime, readWavFile } from 'ear-engine/node';   // needs onnxruntime-node 1.20.1
const { mono, sampleRate } = await readWavFile('take.wav');
const result = await transcribe(mono, sampleRate, await createNodeRuntime());
```

## Known limits (honest list)
- Evidence is one dataset: GuitarSet acoustic guitar, 6 players, 36 held-out excerpts. No electric/distorted, bass, voice or other instruments. Excerpt-level, not song-level, split by player (players do share the dataset's progressions).
- Chord recognition is the weakest piece: held-out frame accuracy 0.54 (0.59 on answered frames at 77% coverage). Frame-level only (no beat alignment), vocabulary maj/min/7 evaluated; hdim7/dim/aug/extensions are not recognised. Voicing-dependent confidences are not calibrated.
- Basic Pitch still misses about 30% of notes on held-out guitar (recall 0.69) and note-offsets are weak (F1 0.55): decays/ringing notes end too early or late.
- Quiet same-pitch re-attacks are not fixed: the flux detector finds them in a synthetic test but they are not wired into note creation (no real-data evidence either way).
- Contour: bias removed on average (median error ~-1 c), but the fitted constant comes from GuitarSet nominal pitches; individual notes still have ~3-4 c median absolute error (p90 ~9-11 c).
- YIN tracks **one** pitch; with chords it abstains or locks onto one partial. Resampling to 22.05 kHz is our own windowed-sinc, not librosa/soxr.
- WAV input only for the polyphonic module (no onnxruntime-web yet). GuitarSet labels are strongly aligned but are still human/hexaphonic derived: scores near ceiling are not meaningful.
- Subset audio/annotations are not in git (download with the fetch script). CI runs locally (`npm run ci`); GitHub Actions is intentionally not used.

## Roadmap
- **M1** (done here: held-out split, guitar profile, flux onsets, chords+abstain; still open: onnxruntime-web browser runtime, chord quality on held-out, reattack wiring; Daily Fret adopts Module 3 and then YIN).
- **M2** Strum direction/timing from onset/note spread; latency measurements on real devices.
- **M3** Technique/expressive layer (bends, slides, vibrato) on the cents contour; reattack handling.
- **M4** More instruments (voice, bass, keys, drums), with per-instrument evidence — never one pooled claim.
Each step ships with a bench row and a documented failure list before it is called done.

## Licence
Apache-2.0 (see LICENSE, NOTICE). Includes the unmodified Basic Pitch ONNX model (Apache-2.0, Spotify AB). Fixtures are CC BY 4.0 excerpts — see `fixtures/PROVENANCE.md`.
