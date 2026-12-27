# HeldNotes: the note being held, and whether a voice or a string made it

For exercises that ask for both, such as singing a note and then finding it on the guitar. `NoteListener` says which notes were picked and is deaf to singing on purpose. `HeldNotes` follows one held note at a time, sung, hummed or played.

```ts
import { HeldNotes } from 'ear-engine';

const held = new HeldNotes({ sampleRate });
held.push(block, ({ note }) => {
  if (note && note.sec > 0.5) console.log(note.midi.toFixed(1), note.by); // 50.1 voice
});
```

`by` is `voice`, `string` or `unsure`. Treat `unsure` as "could be either": accept the note if the pitch is right, and never tell the player they did the wrong thing.

## How it tells them apart

The pitch of a string is smooth from one frame to the next. The pitch of a voice trembles by several cents. Three numbers are read from up to 0.35 s of the note: the median pitch step between frames, the median change of that step, and the slope of the level. A logistic rule turns them into odds, and the odds are averaged while the note lasts.

## How often it is right

Measured on real recordings. Singing: [VocalSet](https://zenodo.org/records/1193957) (50 files), [Vocadito](https://zenodo.org/records/5578807) (40) and [MTG-QBH](https://zenodo.org/records/1290712) (untrained people humming and singing tunes). Guitar: Guitar-TECHS, two electric guitarists.

Each row was left out of the fit it is scored with:

| Left out | Notes | Voice | Unsure | String |
|---|---|---|---|---|
| VocalSet | 226 | 97.3% | 2.2% | 0.4% |
| Vocadito | 565 | 83.0% | 15.4% | 1.6% |
| MTG-QBH | 1,215 | 78.2% | 20.9% | 0.9% |
| Guitarist 1 | 2,096 | 1.4% | 19.5% | 79.1% |
| Guitarist 2 | 1,850 | 5.0% | 21.7% | 73.2% |

The shipped numbers are fitted on all of them. Run as a stream, half a second into a note, by microphone:

| Guitar recorded with | Notes | Voice | Unsure | String |
|---|---|---|---|---|
| Direct input | 378 | 0.0% | 15.1% | 84.9% |
| Microphone at the amplifier | 377 | 0.8% | 12.2% | 87.0% |
| Camera across the room | 765 | 0.4% | 22.4% | 77.3% |
| Camera on the player's head | 637 | 2.0% | 44.6% | 53.4% |

These recordings were part of the fit, so read the second table as a comparison of microphones, not as a score on new players.

## A string on the note being sung

Somebody who hums a note while reaching for it plays the same pitch again with no gap, and the two run together as one voice. Set `expectString` while a string is what is waited for: a rise of 7 dB then starts a new note. On synthetic pairs with less than 0.05 s between them, the string was heard in all 60 tries, against 19 to 27 without it. It needs a rise: with the string struck 0.1 s before the voice ends it was heard in 24 of 60, and a voice cut off by a string no louder than itself still reads as one note.

Leave it off while listening for singing. There it would cut sung notes at their accents.

## What it can't do

- One note at a time. A voice over a ringing string reads as the louder of the two, or as nothing.
- The guitar recordings are electric. Acoustic guitar has not been measured.
- A hard bend or a wide vibrato on a string can read as a voice.
