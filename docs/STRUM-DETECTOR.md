# StrumDetector: when a chord is strummed

For practising in time: strumming with a metronome, strum patterns. It says when a strum was played, not what. For the chord itself use `ChordVerifier`.

```ts
import { StrumDetector } from 'ear-engine';
const detector = new StrumDetector({ sampleRate, clickHz: [2600, 3900] });
detector.push(block, (at) => { /* seconds from the first sample fed */ });
```

Feed every sample, in order, in blocks of any size. Call `reset()` if the microphone was off in between; `at` then counts from 0 again. `clickHz` names the tones of a metronome the app plays itself, so that its click is not heard as a strum. Pick tones above 2.2 kHz.

`at` is when the strum started, not when it is reported. The report comes 31 to 75 ms after `at`, half of them within 37 ms (blocks of 512 samples). On synthetic strums at 44.1 and 48 kHz, strings 4 to 14 ms apart, `at` is 1 to 3 ms after the first string at the median. A single strum can be off by 5 ms either way, because spectra are 11 ms apart.

## How it decides
1. Every 11 ms it takes a spectrum from 70 Hz to 2 kHz and adds up how much each frequency grew since the last one. A chord struck again over its own ring grows in many places at once, though its total level hardly changes.
2. Growth is measured against the loudest sound lately. A quiet microphone and a loud one give the same answer.
3. A strum is a peak of that growth that stands out from the second before it, and from what is left of the last strum.
4. Up to the level a click spills into the strings' range, nothing counts as growth.

What was tried and dropped is in [DECISIONS.md](DECISIONS.md).

## Results
GuitarSet comping, players 03 to 05: 18 takes of real strumming, 876 strums of three or more strings. Players 00 to 02 were used to choose the settings. The quiet microphone, the noises and the click are simulated on top. `npm run bench:strums -w ear-engine-bench` prints this table, and the one for players 00 to 02.

"Level" is what an app would write with `EnergyOnsetDetector`: a jump in the level under 800 Hz. *In 30* is the share of all strums timed within 30 ms of the detector's usual offset. *False* is reports a minute with no string near them. About seven in ten of those have pick noise: many are muted strokes, which the labels leave out.

| | level: heard | in 30 | false | StrumDetector: heard | in 30 | false |
|---|---|---|---|---|---|---|
| as recorded | 41.3% | 40.1% | 7.1 | **88.2%** | **84.5%** | 20.8 |
| quiet microphone | 0.9% | 0.8% | 0.0 | **88.2%** | **85.6%** | 19.2 |
| fan, 10 dB under the guitar | 28.7% | 26.0% | 13.6 | **82.5%** | **81.6%** | 8.9 |
| TV, 10 dB under the guitar | 32.1% | 30.3% | 5.6 | **84.8%** | **83.6%** | 15.4 |
| metronome click, 20 dB over the guitar | 47.0% | 40.8% | 36.6 | **87.7%** | **83.2%** | 20.3 |

Up-strums alone, as recorded: 88.8% (level 36.0%).

**Does a click pass for a strum?** A click 20 dB over the guitar, put 60 to 250 ms before each of 178 strums that stand alone: with `clickHz` set, 0 to 3% of those clicks have a strum reported within 30 ms of them, no more than without the click. With the level detector it is 53 to 95%.

The click, single-chord and noise figures here and below come from scripts that are not in this repo.

## Limits
- **Any pluck counts.** It does not count strings, so a single note is reported like a strum.
- **Talking near the microphone reads as strums**: 192 a minute from people reading aloud (level: 126). When the guitar stops, the scale comes up within seconds, and then quiet talk or a TV counts too: 43 to 67 a minute (level: 0 to 26). Steady noise does not: a fan 1, traffic 9 (level: 90 and 113).
- **Single chords out of silence** are now and then reported twice: 16 extra reports in the second after 72 slow ones on electric guitar (level: 9). The rule against it was chosen on these same chords, so expect a little worse. A chord rolled over more than 0.1 s can count as two.
- **Fast patterns** lose soft up-strums right after loud down-strums: 81% heard at 110 bpm eighths (synthetic).
- **A phone that insists on strong automatic gain, with a click 20 dB over the guitar**: 64 of 211 clicks are taken for strums. With mild gain, 2. Ask the browser to turn it off.
- **The first 0.12 s** after the start or a `reset()` is not judged.
- Checked on one set of acoustic guitar recordings; the electric one was used for tuning. Not on nylon strings, and not on a phone with a real player.
