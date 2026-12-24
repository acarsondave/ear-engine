# Benchmarks

What ear-engine gets right and wrong, on which recordings, and how to run the numbers again. Two detectors have their own pages: [NOTE-LISTENER.md](NOTE-LISTENER.md) for single notes and [STRUM-DETECTOR.md](STRUM-DETECTOR.md) for strums.

The recordings are [GuitarSet](https://zenodo.org/records/3371780) (CC BY 4.0): acoustic guitar, six players, recorded with a microphone. We use 72 excerpts, 12 per player. They say nothing about other instruments or voices.

Settings were chosen on players 00 to 02, called *dev* below. Players 03 to 05 are *held out*: they are only scored. The players share the same chord progressions, so the split is by player, not by song.

```sh
python3 scripts/fetch-guitarset.py   # once, about 180 MB, checksummed
npm run bench                        # prints both splits
```

## Transcription

`upstream` is Basic Pitch with its own decoder settings. `guitar` is `transcribe(..., { profile: 'guitar' })`. A note counts as found when its start is within 50 ms and its pitch within 50 cents. All strings are scored together.

| | dev upstream | dev guitar | held-out upstream | held-out guitar |
|---|---|---|---|---|
| note F1 (start) | 0.726 | 0.784 | 0.730 | **0.755** |
| note F1 (start and end) | 0.469 | 0.570 | 0.475 | 0.548 |
| note precision / recall | 0.708 / 0.746 | 0.833 / 0.741 | 0.748 / 0.712 | 0.834 / 0.690 |
| onset F1 (strums merged) | 0.832 | 0.882 | 0.839 | 0.872 |
| median pitch error | +25.1 c | -0.6 c | +25.3 c | -0.9 c |

- The gain on held-out players is small (+0.025 note F1). The guitar profile reports fewer wrong notes and also misses a few more.
- About 30% of notes are missed, and note ends are weak because ringing notes stop too early or too late.
- The pitch correction is a constant fitted on GuitarSet. Single notes are still 3 to 4 cents off at the median.
- A note picked again quietly while it rings is often reported once. `NoteListener` does hear those.
- `detectOnsetsFlux` finds onsets without the model, but no better than the model does: F1 0.784 held out, against 0.839.

## Naming a chord

`ear-engine chords` names major, minor and dominant 7 chords, or says it can't tell. The score is the share of frames that match the chord the player was asked for.

| | dev | held out |
|---|---|---|
| always answers | 0.751 | **0.538** |
| may abstain (the default) | | 0.59 of the 77% of frames it answers |

This is the weakest part of the engine. When it answers on held-out players, the root is right 81% of the time. Diminished, augmented and extended chords are not recognised, and confidence is not calibrated across players.

## Checking a known chord

Here the app names the chord it expects and the engine accepts or rejects each strum. The model is fitted on five players and scored on the sixth, once for each player. The chords are the nine that Daily Fret teaches. "Daily Fret" in the table is that app's older detector on the same strums.

| strums | system | right chord accepted | wrong chord accepted | median delay |
|---|---|---|---|---|
| clean (244) | **ear-engine** | **0.951** (worst player 0.882) | **0.008** (worst 0.021) | 120 ms |
| clean | Daily Fret | 0.860 (0.707) | 0.012 (0.029) | 205 ms |
| all (505) | ear-engine | 0.672 (0.394) | 0.016 | 120 ms |
| all | Daily Fret | 0.696 (0.554) | 0.030 | 215 ms |
| clean, 36 chords to choose from | ear-engine | 0.684 (0.540) | 0.001 | 190 ms |

*Clean* strums contain only notes of the labelled chord. On all strums the engine accepts slightly fewer right chords than the older detector, and it is clearly worse on players 03 and 05. Many of those strums contain a seventh or ninth that the label leaves out ([DECISIONS.md](DECISIONS.md)).

The table scores the chord model on its own. The parts of `ChordVerifier` that follow a live drill, such as changing the target or judging a chord that rings on, are covered by unit tests.

- **When a strum started:** 17 ms off at the median on players 03 to 05, and 145 ms at the 90th percentile.
- **Which string was silent:** on simulated guitars where few strings are missing, 4% of the reports are right and 55% of the silent strings are found. Treat `missing` as a hint.

To run it, bundle Daily Fret's detector first:

```sh
scripts/bundle-df.sh /path/to/daily-fret
node packages/bench/dist/src/lopo.js
```

## Live pitch

`PitchTracker` on synthetic signals and a few real recordings, from `npm run measure -w ear-engine-realtime-bench`:

| | |
|---|---|
| window / step | 46.4 ms / 11.6 ms |
| first correct pitch after a note starts | 29.6 ms median, 41.2 ms at worst (11 notes) |
| processor time per step | 0.062 ms |
| right pitch on one real guitar recording | 79.8% of frames |

The voice preset has not been tuned. [realtime.json](../packages/realtime-bench/results/realtime.json) has every row.
