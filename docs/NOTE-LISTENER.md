# NoteListener: each single note once, when it is played

For riffs, scales and single-note songs: anything where one note is played at a time. `PitchTracker` says which pitch is sounding. `NoteListener` says which notes were played: the same note picked again is a new note, a note still ringing is not.

```ts
import { NoteListener } from 'ear-engine';
const listener = new NoteListener({ sampleRate });
listener.push(block, (note) => { /* note.midi, note.cents, note.at: seconds from the first sample fed */ });
```

Feed every sample, in order, in blocks of any size. Call `reset()` if the microphone was off in between.

## How it decides
1. **A plucked note.** `AttackDetector` finds the moment the sound jumps in some part of the spectrum, even under strings that still ring. The note is named when 6 pitch frames in a row (about 70 ms) agree, and only if its own partials did not shrink at that moment. The same note again must have grown by 3 dB, or it is the old one ringing on.
2. **A note without a pluck** (hammer-on, pull-off, slide, bend). The pitch must hold for 0.15 s and must have grown by 3 dB. A bend does not grow, so it is known by a pitch that glided there from the last note.
3. **How loud is loud enough** follows the room. A fixed level throws away quiet playing.
4. **Two strings ringing together** can look like one low note nobody played. Such a note has no partials of its own, which is how it is caught. Not every time: see Limits.

Why it is built this way, and what was tried and dropped, is in [DECISIONS.md](DECISIONS.md).

## Results
"Steady pitch" is what an app would otherwise write with `PitchTracker` and `StableNoteDetector`: a held pitch that is not the last one. *Heard* is the share of played notes that were reported. *Wrong* is reports of a note nobody played, and *again* is second reports of one already reported, both per 100 played notes. *Delay* is from the pluck to the report.

### Acoustic guitar solos
GuitarSet, players 03 to 05, 18 solos, 1369 notes. Players 00 to 02 were used to choose the settings. The playing is real; the quiet microphone, the fan and the TV are simulated on top of it. `npm run bench:notes -w ear-engine-bench` prints this table and the one for players 00 to 02.

| | steady pitch: heard | wrong | NoteListener: heard | wrong |
|---|---|---|---|---|
| as recorded | 72.5% | 3.3 | **82.1%** | 4.5 |
| quiet microphone | 21.3% | 0.8 | **81.0%** | 3.4 |
| fan, 10 dB under the guitar | 61.8% | 1.1 | **67.5%** | 1.5 |
| TV, 10 dB under the guitar | 55.7% | 4.5 | **59.8%** | 2.1 |

A note that repeats the one before it: 61.4% heard with steady pitch, 81.0% with `NoteListener`. Delay, as recorded: median 154 ms and 108 ms; one in ten takes longer than 202 ms and 154 ms.

### Electric guitar
Guitar-TECHS, player P2. Close is the amplifier's microphone or the direct signal; room is a microphone on the player's head or one 1.5 m in front. No setting was chosen on these recordings, but some were chosen on scales by the same player, so another guitar may do a little worse. Scored with a script that is not in this repo.

| | notes | steady pitch: heard | wrong | again | NoteListener: heard | wrong | again |
|---|---|---|---|---|---|---|---|
| single notes, close | 274 | 99.3% | 0.7 | 0.0 | 99.3% | 2.2 | 1.1 |
| single notes, room | 274 | 98.9% | 9.5 | 6.6 | 98.5% | 8.0 | 3.3 |
| single notes, room, quiet microphone | 137 | 71.5% | 1.5 | 0.0 | **98.5%** | 5.1 | 2.2 |
| single notes, room, fan 10 dB under | 137 | 89.8% | 2.9 | 11.7 | 88.3% | 0.7 | 0.0 |
| single notes, room, TV 10 dB under | 137 | 96.4% | 49.6 | 71.5 | 89.1% | **16.1** | **7.3** |
| palm mute, close | 186 | 94.1% | 0.0 | 0.0 | **100%** | 1.6 | 0.0 |
| palm mute, room | 186 | 95.7% | 10.2 | 0.0 | 95.2% | 4.8 | 0.0 |
| vibrato, close | 232 | 94.8% | 0.9 | 0.9 | 97.4% | 3.9 | 0.0 |
| vibrato, room | 232 | 94.0% | 11.2 | 22.0 | 97.4% | 8.6 | **3.0** |
| bends, close | 198 | 78.3% | 20.7 | 2.5 | 74.7% | 30.8 | 2.0 |
| bends, room | 198 | 69.7% | 21.2 | 6.6 | 68.7% | 24.2 | 0.5 |
| harmonics, close | 50 | 90.0% | 2.0 | 0.0 | 96.0% | 12.0 | 0.0 |
| harmonics, room | 50 | 82.0% | 14.0 | 6.0 | 86.0% | 22.0 | 0.0 |
| pinch harmonics, close | 220 | 77.7% | 31.8 | 0.5 | 72.3% | 39.1 | 0.0 |
| pinch harmonics, room | 220 | 75.9% | 36.4 | 1.8 | 65.9% | 25.9 | 0.5 |

Neither table is a blind test. The solos were scored at four versions of the listener and these recordings at three, and what they showed decided what to work on next. They showed that bends were being lost, for one; the rule for bends was then written and tuned on player P1.

### Nobody playing
13 people reading aloud, no guitar (Mini LibriSpeech, not used to choose any setting): 9.0 notes reported a minute, against 14.6 for steady pitch. With a fan behind the voice: 7.7 against 9.8. Same script, not in this repo.

## What got worse
- **More wrong notes in clean recordings**: 3.3 to 4.5 per 100 on the solos, 0.7 to 2.2 on close single notes.
- **Bends**: fewer heard (78.3 to 74.7% close) and more wrong. Many of the wrong ones are missing labels: of 49 bent notes reported for player P1 (direct signal) that no label backs, 45 were in the sound, louder than either neighbouring semitone.
- **Pinch harmonics**: 5 to 10 points fewer heard. **Harmonics**: more heard, and more wrong.
- **A loud fan or TV next to an electric guitar**: 1.5 and 7 points fewer heard, for a third of the wrong notes or less.
- **Work**: 21 ms of processor time per second of sound, about 2% of one core, against 11 ms for steady pitch (Node, on a busy server; no phone was measured).

## Limits
- **One note at a time.** A note plucked under a louder string that keeps ringing is not heard.
- **Strings an octave, a twelfth or two octaves apart** that ring together can still be reported as one low note nobody played.
- **Strummed chords** are reported as single notes, 58 a minute on GuitarSet's strummed takes, and in 35% of those no string was sounding that note (steady pitch: 76 and 43%). Use `ChordVerifier` for chords, and don't read `NoteListener` while a chord is due.
- **Speech** is reported as notes, 9 a minute. Don't count notes while the player is talking or a voice is playing from the speaker.
- **Starting while a string rings.** In a quiet room the old note is reported in 1 to 2% of starts (steady pitch: 50 to 89%). The price is that the next note can be missed if it comes too soon. Heard, steady pitch in brackets:

  | next note comes after | 0.25 s | 1 s | 3 s |
  |---|---|---|---|
  | quiet room | 91% (100%) | 98% (100%) | 100% (100%) |
  | steady noise 15 dB under the guitar | 63% (97%) | 75% (97%) | 94% (97%) |
  | someone talking 15 dB under the guitar | 80% (90%) | 86% (90%) | 84% (90%) |

  So start listening well before the first note is due, three seconds if you can. (265 starts in scale recordings that were used to choose the settings; noise and talk are mixed in.)
- **Hammer-ons, pull-offs and slides** were not measured on their own: the recordings do not label them.
- **Phones** have not been tested with a real player in a real room.
