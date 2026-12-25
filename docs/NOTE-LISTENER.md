# NoteListener: each single note once, when it is played

For riffs, scales and single-note songs: anything where one note is played at a time. `PitchTracker` says which pitch is sounding. `NoteListener` says which notes were played: the same note picked again is a new note, a note still ringing is not.

```ts
import { NoteListener } from 'ear-engine';
const listener = new NoteListener({ sampleRate, clickHz: [2600, 3900] });
listener.push(block, (note) => { /* note.midi, note.cents, note.at: seconds from the first sample fed */ });
```

Feed every sample, in order, in blocks of any size. Call `reset()` if the microphone was off in between: it forgets what was ringing, and `note.at` counts from 0 again. `a4Hz` sets another tuning reference. `clickHz` names the tones of a click the app plays itself, its metronome's for instance, so that it is not reported as a note and does not make a ringing string count again. They must be over 1400 Hz, or the constructor throws. Leave it out if the app plays no click.

`note.at` is when the note was played, not when it is reported. On the solos below the report comes 0.11 s after the pluck, and 97 in 100 within 0.2 s. There, eight in ten `at` are between 27 ms before and 7 ms after the labelled start.† Now and then two reports come in the wrong order (1 of 1,215†), so sort by `at` if order matters.

## How it decides
1. **A plucked note.** `AttackDetector` finds the moment the sound jumps in some part of the spectrum, even under strings that still ring. The note is named when 6 pitch frames in a row (about 70 ms) agree, and only if its own partials did not shrink at that moment. The same note again must have grown by 3 dB, or it is the old one ringing on. It may also wobble more, 20 cents instead of 12, because the new pluck starts on a string that is still moving. A metronome's click or a knock close to the pluck is a second jump; the note started at the one where it grew most. A click named in `clickHz` spills into the strings' range. If it already sounds at the jump, the spill is measured just above its tones, where a guitar has next to nothing, and does not count as growth. A pitch made of nothing but those tones is not a note, and neither is one above the guitar's range (1400 Hz).
2. **A note without a pluck** (hammer-on, pull-off, slide, bend). The pitch must hold for 0.15 s and must have grown by 3 dB. A bend does not grow, so it is known by a pitch that glided there from the last note.
3. **How loud is loud enough** follows the room. A fixed level throws away quiet playing. This is `followRoom`, an option of `PitchTracker` that is off there by default.
4. **Two strings ringing together** can look like one low note nobody played. Such a note has no partials of its own, which is how it is caught. Not every time: see Limits. One string can have weak partials there too, but they came with its pluck: if they grew by 15 dB, it is one string.
5. **The thump of a pluck.** The pick and the body of an acoustic make a low sound. With a room's echo it can pass for a note an octave or more under the string for the first 0.1 s. So a pitch up to 200 Hz has to wait while its partials from the third up are all 30 dB under those of a higher note. It is named once they stand out, or once it has held like a note without a pluck. Such a note has to differ from the last one, so a repeat that stays in doubt is not named at all: see Limits.

6. **A guitar out of tune as a whole.** A pitch more than 40 cents from a note is not named. Real guitars are often a third of a semitone sharp, with one string further off still, and that string would never be heard. So the listener reads the guitar's own tuning from the last 8 struck pitches, from the third on, and names a string by that when the plain reading fails. Pitches between two notes are read too, because they say the most. When they disagree, or the guitar is over 40 cents off, nothing is learned: it can't be told whether it is that sharp or nearly as flat. `note.cents` still counts from the nearest semitone of `a4Hz`, so it can now be over 40. Only struck notes are named this way: a held one that is bent or shaken would swing between two names. Call `reset()` when the guitar may have been retuned.

Why it is built this way, and what was tried and dropped, is in [DECISIONS.md](DECISIONS.md).

## Results
Figures marked † come from earlier versions of the listener, without rule 5 and the last sentence of rule 4, and were not measured again. On the real recordings that were measured before and after, those two change about 1 note in 100 at most.

"Steady pitch" is what an app would otherwise write with `PitchTracker` and `StableNoteDetector`: a held pitch that is not the last one. *Heard* is the share of played notes that were reported. *Wrong* is reports of a note nobody played, and *again* is second reports of one already reported, both per 100 played notes. *Delay* is from the pluck to the report. A report counts for a note if it is stamped between 0.1 s before the note's start and 0.15 s after its end.

### Acoustic guitar solos
GuitarSet, players 03 to 05, 18 solos, 1369 notes. Players 00 to 02 were used to choose the settings. The playing is real; the quiet microphone, the fan and the TV are simulated on top of it. `npm run bench:notes -w ear-engine-bench` prints this table and the one for players 00 to 02.

| | steady pitch: heard | wrong | NoteListener: heard | wrong |
|---|---|---|---|---|
| as recorded | 72.5% | 3.3 | **82.5%** | 4.4 |
| quiet microphone | 21.3% | 0.8 | **81.2%** | 3.2 |
| fan, 10 dB under the guitar | 61.8% | 1.1 | **67.7%** | 1.5 |
| TV, 10 dB under the guitar | 55.7% | 4.5 | **60.2%** | 2.3 |

A note that repeats the one before it: 61.4% heard with steady pitch, 85.4% with `NoteListener`. Delay, as recorded: median 154 ms and 108 ms; one in ten takes longer than 202 ms and 152 ms. Counting only reports that arrive within 0.25 s of the pluck: 70.6% and 82.9% heard.†

**Most of the gain on a quiet microphone comes from `followRoom`**, which steady pitch can use too. On players 00 to 02 it hears 4.0% of the notes, 45.3% with `followRoom: true`, and `NoteListener` 55.4% (wrong per 100: 0.2, 2.9 and 2.3).

**As a drill would use it.**† The solos replayed as riffs: each step waits for its note, is marked wrong if another note comes first, and is given up on 0.1 s after the next note starts. Right steps go from 964 to 1,088 of 1,369, marked wrong from 52 to 84, missed from 353 to 197. Don't wait longer than that: at 0.2 s the next note is taken for a wrong answer to the last step, and only 28% and 26% of the steps come out right.

**With a metronome**† in the microphone, its click 6 dB under the guitar's peaks: 82.0% heard with a click on every beat, 77.5% with one 10 to 60 ms after every note.

The drill, metronome and 0.25 s figures come from scripts that are not in this repo.

### Acoustic guitar in a room
Every note of these solos that nothing else starts near, 328 of them, cut out and played in two simulated rooms. Right means that the first report is the note that was played. Same script as the next table, not in this repo.

| echo | steady pitch: right | wrong | NoteListener: right | wrong |
|---|---|---|---|---|
| 0.25 s, 10 dB under the guitar | 246 | 58 | **297** | 9 |
| 0.5 s, 6 dB under the guitar | 242 | 65 | **293** | 13 |

A single pluck with nothing ringing before it is harder for `NoteListener`. With one app's samples of an acoustic guitar, 84 plucks in each of three simulated rooms, it is right 73, 72 and 79 times and steady pitch 75, 74 and 81 times. Without rule 5 and the end of rule 4 it was right 53, 55 and 72 times. (These plucks were used to choose the two rules.)

### Electric guitar
Guitar-TECHS, player P2. Close is the amplifier's microphone or the direct signal; room is a microphone on the player's head or one 1.5 m in front. No setting was chosen on these recordings as they are, but some were chosen on scales by the same player, and one, for a click that comes after the pluck, on the single notes with a click added. So another guitar may do a little worse. Scored with a script that is not in this repo.

| | notes | steady pitch: heard | wrong | again | NoteListener: heard | wrong | again |
|---|---|---|---|---|---|---|---|
| single notes, close | 274 | 99.3% | 0.7 | 0.0 | 98.9% | 2.6 | 1.1 |
| single notes, room | 274 | 98.9% | 9.5 | 6.6 | 98.5% | 7.7 | 2.9 |
| single notes, room, quiet microphone† | 137 | 71.5% | 1.5 | 0.0 | **98.5%** | 5.1 | 2.2 |
| single notes, room, fan 10 dB under† | 137 | 89.8% | 2.9 | 11.7 | 88.3% | 0.7 | 0.0 |
| single notes, room, TV 10 dB under† | 137 | 96.4% | 49.6 | 71.5 | 89.1% | **16.1** | **7.3** |
| palm mute, close | 186 | 94.1% | 0.0 | 0.0 | **100%** | 1.6 | 0.0 |
| palm mute, room | 186 | 95.7% | 10.2 | 0.0 | 95.2% | 4.3 | 0.0 |
| vibrato, close | 232 | 94.8% | 0.9 | 0.9 | 97.4% | 3.9 | 0.0 |
| vibrato, room | 232 | 94.0% | 11.2 | 22.0 | 97.4% | 8.2 | **3.0** |
| bends, close | 198 | 78.3% | 20.7 | 2.5 | 73.7% | 29.8 | 2.0 |
| bends, room | 198 | 69.7% | 21.2 | 6.6 | 68.7% | 24.2 | 0.5 |
| harmonics, close | 50 | 90.0% | 2.0 | 0.0 | 96.0% | 6.0 | 0.0 |
| harmonics, room | 50 | 82.0% | 14.0 | 6.0 | 86.0% | 22.0 | 0.0 |
| pinch harmonics, close | 220 | 77.7% | 31.8 | 0.5 | 74.1% | 33.6 | 0.0 |
| pinch harmonics, room | 220 | 75.9% | 36.4 | 1.8 | 68.2% | 28.6 | 0.5 |

Neither table is a blind test. The solos were scored at nine versions of the listener and these recordings at seven, the single notes at more, and what they showed decided what to work on next. They showed that bends were being lost, for one; the rule for bends was then written and tuned on player P1. The last time they showed that rule 5 made the electric guitar's notes come later, which is why it stops at 200 Hz.

### Nobody playing
13 people reading aloud, no guitar (Mini LibriSpeech, not used to choose any setting): 9.0 notes reported a minute, against 14.6 for steady pitch. With a fan behind the voice: 7.7 against 9.8.† Same script, not in this repo.

## What got worse
- **More wrong notes in clean recordings**: 3.3 to 4.4 per 100 on the solos, 0.7 to 2.6 on close single notes. It is not the same for everyone: player 04 went from 5 to 16 in 468 notes. Of the 18 solos† 12 have more wrong notes, 3 fewer and 3 as many, and one of them (`03_Rock3`, 15 down to 9) hides part of the rise: without it, 2.3 to 4.5. All 18 have more notes heard.
- **Bends**: fewer heard (78.3 to 73.7% close) and more wrong. Many of the wrong ones are in the sound but not in the labels: of the 72 notes reported in player P1's bends (direct signal) that no label backs, 64 were louder than either neighbouring semitone.†
- **Low notes damped and played again**: 269 of 308 heard, 291 with steady pitch (see Limits).
- **Pinch harmonics**: 4 to 8 points fewer heard. **Harmonics**: more heard, and more wrong.
- **A loud fan or TV next to an electric guitar**: 1.5 and 7 points fewer heard, for a third of the wrong notes or less.†
- **Work**: 17 to 18 ms of processor time per second of sound, about 2% of one core, against 6 to 10 ms for steady pitch (Node, on a busy server; no phone was measured).

## Limits
The figures here are † too, except for the click on every note, the palm mutes, the low repeats and the nylon and acoustic runs.

- **One note at a time.** A note plucked under a louder string that keeps ringing is not heard.
- **Strings an octave, a twelfth or two octaves apart** that ring together can still be reported as one low note nobody played.
- **Strummed chords** are reported as single notes, 61 to 65 a minute on GuitarSet's strummed takes, and in 32 to 37% of those no string was sounding that note (steady pitch: 76 and 43%). Use `ChordVerifier` for chords, and don't read `NoteListener` while a chord is due.
- **Speech** is reported as notes, 9 a minute. Don't count notes while the player is talking or a voice is playing from the speaker.
- **Beeps and knocks.** A beep of 0.1 s or more can be a note: all of 48 at 880 Hz for 0.1 s (steady pitch: none), all of 48 at 440 Hz for 0.2 s (steady pitch: all). Ticks of 30 to 50 ms at 1000 and 1500 Hz were not. Of 36 knocks on the guitar's body 26 were (steady pitch: 24). All synthetic.
- **A click close to a note.** 15 to 40 ms before the pluck, the note can be stamped at the click, up to 45 ms early (synthetic). The same note played again is the one that gets lost. With a loud click on every note of the solos of players 00 to 02, 214 of 317 such repeats are heard when it falls on the pluck and 169 when it comes 40 ms after, against 233 without a click. In a room that echoes for 0.4 s it is 154 and 120. Naming the click hardly changes this.
- **A click that a small speaker distorts**, while a high string rings (G#4 to D#5), is now and then reported as E6. That is the difference of its two tones, 1300 Hz (synthetic).
- **The second note of a fast run** can be missed on the low strings, when it is higher than the first and the first is damped as it is plucked: too little of the sound jumps (synthetic, 0.12 to 0.14 s apart). Of eight notes a second on the low strings of a nylon guitar 19 of 32 are heard, and 21 were before rule 5 (samples; on an acoustic 12, and 10 before).
- **Dark low notes come later** because of rule 5. One in ten palm mutes at the amplifier is reported after 138 ms, not 113.
- **A dark low note that is damped and played again can be missed**, also because of rule 5. Real takes of the same low note (up to G3; single notes, vibrato and palm mutes of Guitar-TECHS player P1) were put one after another with 0.3 s of rest: 77 repeats, each through four microphones. Of those 308, 269 are heard, 283 without rule 5 and the end of rule 4, and 291 with steady pitch. Repeats in the solos, where the string mostly rings on, go the other way (see Results).
- **A microphone that changes its own level.** When the level jumped 2 to 8 times while a note rang, a third of the notes were reported again (synthetic). Turn automatic gain control off.
- **The first 20 ms.** Of 36 notes plucked 10 ms after the first sample 3 were heard, from 20 ms on all of them (synthetic; steady pitch: all).
- **Starting while a string rings.** In a quiet room the old note is reported in 1 to 2% of starts (steady pitch: 50 to 89%), with someone talking in 5 to 15% (44 to 58%). The price is that the next note can be missed if it comes too soon. Heard, steady pitch in brackets:

  | next note comes after | 0.25 s | 1 s | 3 s |
  |---|---|---|---|
  | quiet room | 91% (100%) | 98% (100%) | 100% (100%) |
  | steady noise 15 dB under the guitar | 63% (97%) | 75% (97%) | 94% (97%) |
  | someone talking 15 dB under the guitar | 80% (90%) | 87% (90%) | 85% (90%) |

  So start listening well before the first note is due, three seconds if you can. (265 starts in scale recordings that were used to choose the settings; noise and talk are mixed in.)
- **Hammer-ons, pull-offs and slides** were not measured on their own: the recordings do not label them.
- **Phones** have not been tested with a real player in a real room.
