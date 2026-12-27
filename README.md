# ear-engine

Listens to a guitar and tells your app what was played: single notes, strums, and whether a chord was the one you asked for. It is written in TypeScript with no runtime dependencies, and the live detectors run in the browser on plain blocks of microphone samples.

It was built for guitar practice apps, where the question is usually "did they play the D I asked for?" and a wrong yes is worse than "I'm not sure".

## Try it

You need Node 20 or newer.

```sh
git clone https://github.com/acarsondave/ear-engine.git
cd ear-engine
npm install
npm run build
node packages/ear-engine/dist/cli.js transcribe fixtures/guitar-p1-d-f14-directinput.wav
```

That file is the D string of an electric guitar, picked at the 14th fret. The answer is E4:

```
note   0.012-1.637  E4   (midi 64)  conf 0.85  meanDev 33c
note   1.649-2.184  E4   (midi 64)  conf 0.75  meanDev 33c
```

It heard one ringing note as two, a typical mistake for the transcription part. Run `node packages/ear-engine/dist/cli.js --help` for the other commands: `pitch`, `chords` and `verify`.

## Use it in an app

The package is not on npm yet. Build it as above, then install it from the folder with `npm install ../ear-engine/packages/ear-engine`.

Feed it mono samples in order, in blocks of any size, from an AudioWorklet or any other source.

```ts
import { NoteListener, midiToName } from 'ear-engine';

const listener = new NoteListener({ sampleRate });
listener.push(block, (note) => console.log(note.at.toFixed(2), midiToName(note.midi)));
// 0.21 B4
// 0.69 B4   the same note, picked again
// 1.19 A4
```

To check a chord, name the one you expect and the ones it could be confused with:

```ts
import { ChordVerifier, targetFromName } from 'ear-engine';

const pool = ['D', 'Dm', 'A', 'G'].map((name) => targetFromName(name));
const chords = new ChordVerifier({ sampleRate, target: pool[0], pool });

for (const e of chords.push(block)) {
  // accept, partial, reject or unclear
  if (e.type === 'verdict' && e.source === 'strike') console.log(e.verdict);
}
```

| You want to know | Use | Runs in |
|---|---|---|
| Which single notes were played, and when | `NoteListener` | browser, Node |
| When a chord was strummed | `StrumDetector` | browser, Node |
| Whether a strum was the chord you asked for | `ChordVerifier` | browser, Node |
| Which note is being held, and whether it is sung or played | `HeldNotes` | browser, Node |
| Which pitch is sounding now | `PitchTracker` | browser, Node |
| How far a plucked string is out of tune, for as long as it can be heard | `StringTracker` | browser, Node |
| Every note in a recording | `transcribe` | Node, with `onnxruntime-node` |

The [package README](packages/ear-engine/README.md) shows the live detectors in more detail.

## How well it works

Measured on [GuitarSet](https://zenodo.org/records/3371780), which is real acoustic guitar recorded with a microphone.

| | Result |
|---|---|
| Single notes heard in solos | 82.4%, with 4.4 wrong per 100 |
| Strums heard | 89%, and 85% within 30 ms |
| Right chord accepted, clean strums | 95.1% |
| Wrong chord accepted, clean strums | 0.8% |
| Right chord accepted, all strums in running playing | 67.2% |
| Notes found by `transcribe` | F1 0.755 |

The note, strum and `transcribe` rows are scored on players the settings were not chosen on. The chord rows leave out one player at a time. The full tables, the failures and the commands are in [NOTE-LISTENER.md](docs/NOTE-LISTENER.md) for notes, [STRUM-DETECTOR.md](docs/STRUM-DETECTOR.md) for strums and [BENCHMARKS.md](docs/BENCHMARKS.md) for the rest. A few figures on the first two pages come from scripts that are not in the repo, and are marked there.

## What it can't do yet

- Nearly all the evidence is six people playing acoustic guitar. The note listener was also checked on one electric guitarist. Bass and other instruments have not been measured properly. Singing has only been measured for [HeldNotes](docs/HELD-NOTES.md).
- Naming a chord with no hint is weak: right in 54% of frames on players it had not heard. Checking a chord you already know works far better.
- A string that is silent or slightly wrong is often missed. Treat the per-string report as a hint.
- `NoteListener`, `HeldNotes`, `PitchTracker` and `StringTracker` follow one note at a time.
- `StringTracker` can take music in the room for a string, above all once the real one has nearly died away.
- `transcribe` reads WAV files and runs only in Node.
- Confidence values are not probabilities. `confidenceKind` on each event says what its number means.

The API is at version 0 and will change.

## Contributing

Recordings it gets wrong are as useful as code. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, measure a change and add a recording. Some open problems:

- run the transcription model in the browser with onnxruntime-web
- name chords better on players the engine has not heard
- measure it on another instrument

[docs/DECISIONS.md](docs/DECISIONS.md) records what was tried and dropped, so you don't have to try it twice.

## Who uses it

[Daily Fret](https://github.com/acarsondave/daily-fret) and Arpely, two guitar practice apps by the same author.

## Licence

[Apache-2.0](LICENSE). The repository includes Spotify's [Basic Pitch](https://github.com/spotify/basic-pitch) model, unmodified and also under Apache-2.0. The test recordings are short CC BY 4.0 excerpts, credited in [fixtures/PROVENANCE.md](fixtures/PROVENANCE.md). See [NOTICE](NOTICE).
