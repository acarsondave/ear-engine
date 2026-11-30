# ear-engine (package)
See the repository README at the project root. Entry points: `ear-engine` (pure TS core), `ear-engine/node` (file IO + onnxruntime-node adapter), CLI `ear-engine`.

## Real-time / browser (m1-realtime)

The core entry (`ear-engine`) has no Node dependencies (a test walks its import graph); decoders that
need Node live in `ear-engine/node`.

```ts
import { PitchTracker, TRACKER_PRESETS, TargetHoldTracker, CHECK_PROFILES, checkSungInterval } from 'ear-engine';

// inside an AudioWorkletProcessor (128-sample blocks) or an AnalyserNode loop:
const tracker = new PitchTracker({ sampleRate, ...TRACKER_PRESETS.voice }); // or .guitar
tracker.push(block /* Float32Array, any length */, (f) => {
  // f is REUSED: copy fields you keep. f.hz / f.midiFloat are null when f.abstain is set.
});
const hold = new TargetHoldTracker({ midi: 62 }, CHECK_PROFILES.voice);   // hold.push(frame) per frame
checkSungInterval({ rootMidi: 60, semitones: 7, sungMidiFloat }, { toleranceCents: 60 }); // octave + direction
```

`PitchTracker` is FFT-based (YIN or MPM, default MPM), allocation-free per frame, independent of chunk size.
Measurements (synthetic + the few real recordings we have, with their limits) are in
`packages/realtime-bench/results/realtime.json`; reproduce with `npm run measure -w ear-engine-realtime-bench`.
It tracks one pitch: two strings ringing together or a chord is not detected as such.
