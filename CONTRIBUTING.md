# Contributing to ear-engine

Bug reports, recordings, measurements and code are all welcome.

## Report something it heard wrong

Open an issue with what you played, what the engine reported, the instrument, and how it was recorded. A short WAV helps most. Issues are public, so only attach audio you made yourself or have the right to share.

## Set up

You need Node 20 or newer.

```sh
npm install
npm test
```

`npm test` builds the package and runs its unit tests. Before you open a pull request, run everything:

```sh
npm run ci
```

That is the build, type check, tests and benchmark. There is no hosted CI, so say in the pull request that it passed.

## Measure a change

If detection changes, show the numbers before and after, including the ones that got worse.

The recordings in `fixtures/` only catch breakage. For real numbers, download the GuitarSet excerpts once (about 180 MB, kept in `~/.cache/ear-engine-data`):

```sh
python3 scripts/fetch-guitarset.py
npm run bench
```

`npm run bench:notes -w ear-engine-bench` and `npm run bench:strums -w ear-engine-bench` run only the note or strum part.

Choose settings on players 00 to 02. Score players 03 to 05 once, when you are done, and report that result even if it is worse. Say which results are synthetic.

## Where things are

| Folder | What is in it |
|---|---|
| `packages/ear-engine/src` | the engine; `index.ts` is what apps import |
| `packages/ear-engine/test` | its unit tests |
| `packages/bench` | accuracy benchmarks and the scripts that chose the settings |
| `packages/realtime-bench` | speed and delay of the pitch tracker |
| `fixtures` | short test recordings and where they came from |
| `docs` | results, the rules for judging a chord, and past decisions |

## Code

- The core has no runtime dependencies and uses no Node or DOM API. Only `src/node.ts` and `src/cli.ts` may import from Node.
- TypeScript is strict. Explain any `any` in a comment.
- Comments say why, not what.
- When the engine can't tell, it says so instead of guessing.

## Add a recording

Keep it under 10 seconds, mono, and under a licence that lets us share it. Put it in `fixtures/` with an entry in `fixtures/manifest.json`:

```json
{
  "id": "my-recording",
  "file": "my-recording.wav",
  "kind": "guitar-single-note",
  "instrument": "acoustic guitar",
  "source": "Where it comes from, and its licence",
  "truth": { "type": "notes", "notes": [{ "onset": 0.026, "offset": 2.2, "midi": 42 }] },
  "sha256": "output of sha256sum",
  "bytes": 97064
}
```

Times are in seconds from the start of the file. Add its source, its licence and any change you made to `fixtures/PROVENANCE.md`. Say in the pull request who labelled the notes.

## Pull requests

Keep each one to a single change. Say what changed, which numbers moved and what still fails. Contributions are released under the project's Apache-2.0 licence.
