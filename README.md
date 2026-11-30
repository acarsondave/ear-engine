# ear-engine

An open music-detection engine, built one measured step at a time. Goal: a reusable backbone for apps that need to hear
what a person sings or plays — starting from [Spotify's Basic Pitch](https://github.com/spotify/basic-pitch) (Apache-2.0) and
adding what real-instrument research shows is missing.

**Status: M0 (v0.0.1). It is a foundation, not a finished recogniser.** It does not recognise "any instrument", and nothing
here has been validated beyond the small fixture set in `fixtures/`.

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
- Basic Pitch on single guitar notes emits extra octave/harmonic notes (see bench: guitar precision is low, recall high; a synthetic triad test also yields upper-octave notes). No fix yet.
- Basic Pitch contour is quantised to 33.3-cent bins and reads **one bin (~33 c) high** in earlier research measurements (known upstream behaviour, issue 87). `contourOffsetBins: -1` applies a correction, but it is **experimental** and not validated as a general fix; default is upstream behaviour.
- Basic Pitch drops notes shorter than ~128 ms; quiet re-attacks and tremolo are unreliable (earlier research).
- YIN tracks **one** pitch; with chords it abstains or locks onto one partial. It cannot split same-pitch re-attacks. The onset detector is a crude energy-rise placeholder.
- Resampling to 22.05 kHz is our own windowed-sinc, not librosa/soxr: non-22.05 kHz input may differ slightly from the Python reference.
- WAV input only. No browser/mobile runtime for Basic Pitch yet. No chord recognition (pitch-class frames only; `label` is null).
- Guitar fixture labels may be up to ~100 ms off; all fixtures together are 9 clips from 2 recordings sets. Numbers from the bench are a tripwire, not accuracy claims.

## Roadmap
- **M1** Chord recognition on pitch-class frames (with abstain + confidence); proper spectral-flux onsets; held-out fixture split; browser runtime (onnxruntime-web) for the polyphonic module; Daily Fret adopts Module 3 and then YIN.
- **M2** Strum direction/timing from onset/note spread; latency measurements on real devices.
- **M3** Technique/expressive layer (bends, slides, vibrato) on the cents contour; reattack handling.
- **M4** More instruments (voice, bass, keys, drums), with per-instrument evidence — never one pooled claim.
Each step ships with a bench row and a documented failure list before it is called done.

## Licence
Apache-2.0 (see LICENSE, NOTICE). Includes the unmodified Basic Pitch ONNX model (Apache-2.0, Spotify AB). Fixtures are CC BY 4.0 excerpts — see `fixtures/PROVENANCE.md`.
