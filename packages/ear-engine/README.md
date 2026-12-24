# ear-engine

Hears guitar notes, strums and chords in live audio. The [project README](https://github.com/acarsondave/ear-engine#readme) says what it does well and where it fails.

- `ear-engine` is the core. It has no Node dependencies, so it runs in the browser.
- `ear-engine/node` reads WAV files and runs the transcription model through onnxruntime-node.
- The `ear-engine` command does both from a terminal.

## Pitch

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

### A tuner

```ts
import { StringTracker } from 'ear-engine';

const string = new StringTracker({ sampleRate });
string.push(block, (f) => { /* the same frames as PitchTracker, reused too */ });
```

`PitchTracker` asks every window afresh what repeats in it. As a string dies away its partials go one by one and that answer moves
with them, by a few cents or by a twelfth. `StringTracker` names the string at the pluck and then follows its partials, so the
reading stays with the string for as long as it can be heard. Use it for one plucked string at a time, not for voice or running notes.
How it was measured: `docs/DECISIONS.md`, "Following one string".

## Notes, strums and chords

All three take blocks of mono samples of any size, and run in the browser.

```ts
import { NoteListener, StrumDetector, ChordVerifier, targetFromName } from 'ear-engine';

// Each single note once, when it is played. `clickHz` leaves the app's own metronome out (its tones, 2.5 kHz or more).
const notes = new NoteListener({ sampleRate, clickHz: [7200] });
notes.push(block, (n) => { /* n.midi, n.cents, n.at: stream seconds of the pluck */ });

// When a chord is strummed, for timing. It says when, not which chord.
const strums = new StrumDetector({ sampleRate, clickHz: [7200] });
strums.push(block, (at) => { /* stream seconds of the strum */ });

// Whether each strum is the chord asked for. `pool` holds the chords it could be confused with.
const target = targetFromName('D'), pool = ['D', 'Dm', 'A', 'G'].map((name) => targetFromName(name));
const chords = new ChordVerifier({ sampleRate, target, pool });
for (const e of chords.push(block)) if (e.type === 'verdict' && e.source === 'strike') { /* e.verdict: accept, partial, reject or unclear; e.reason */ }
```

`ChordVerifier` also judges a chord that rings on, about every 0.5 s, with `source: 'sustain'`. Counting those as strums counts one
strum many times: filter as above, or turn them off with `sustainSec: 0`. One strum can still give more than one `strike` verdict.

It has no `clickHz`: a metronome it can hear is judged as strums. In silence they nearly always come out as `reject`, but while the
right chord still rings often as `accept`. Keep the click out of the microphone. Ignoring verdicts at the times of your own clicks
also loses the strums played on the beat.

How they were measured and where they fail: `docs/NOTE-LISTENER.md`, `docs/STRUM-DETECTOR.md`, and `docs/STRICTNESS-POLICY.md` for chords.
