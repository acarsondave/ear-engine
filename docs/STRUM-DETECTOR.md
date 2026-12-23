# StrumDetector: when a chord is strummed

For practising in time: strumming with a metronome, strum patterns. It says when a strum was played, not what. For the chord itself use `ChordVerifier`.

```ts
import { StrumDetector } from 'ear-engine';
const detector = new StrumDetector({ sampleRate, clickHz: [2600, 3900] });
detector.push(block, (at) => { /* seconds from the first sample fed */ });
```

Feed every sample, in order, in blocks of any size. Call `reset()` if the microphone was off in between; `at` then counts from 0 again. `clickHz` names the tones of a metronome the app plays itself, so that its click is not heard as a strum. Keep them above 2.5 kHz and the click short.

`at` is when the strum started, not when it is reported. The report comes 31 to 66 ms after `at`, half of them within 36 ms (blocks of 512 samples). On synthetic strums at 44.1 and 48 kHz, strings 4 to 14 ms apart, `at` is 1 to 3 ms after the first string at the median. A single strum can be off by 5 ms either way, because spectra are 11 ms apart.

## How it decides
1. Every 11 ms it takes a spectrum from 70 Hz to 1.7 kHz and adds up how much each frequency grew since the last one. A chord struck again over its own ring grows in many places at once, though its total level hardly changes.
2. Growth is measured against the loudest sound lately. A quiet microphone and a loud one give the same answer.
3. A strum is a peak of that growth that stands out from the second before it, and from what is left of the last strum.
4. Growth up to what a click spills into the strings' range is not counted. The spill depends on the speaker and the microphone, so it is measured, not assumed: a click spills as much above its tones as below them, and above them a guitar has next to nothing.

What was tried and dropped is in [DECISIONS.md](DECISIONS.md).

## Results
GuitarSet comping, players 03 to 05: 18 takes of real strumming, 876 strums of three or more strings. Players 00 to 02 were used to choose the settings. The quiet microphone, the noises and the clicks are simulated on top. `npm run bench:strums -w ear-engine-bench` prints this table, and the one for players 00 to 02.

"Level" is what an app would write with `EnergyOnsetDetector`: a jump in the level under 800 Hz. *In 30* is the share of all strums timed within 30 ms of the detector's usual offset. *False* is reports a minute with no string near them. About two in three of those have pick noise: many are muted strokes, which the labels leave out.

| | level: heard | in 30 | false | StrumDetector: heard | in 30 | false |
|---|---|---|---|---|---|---|
| as recorded | 41.3% | 40.1% | 7.1 | **89.0%** | **85.5%** | 18.9 |
| quiet microphone | 0.9% | 0.8% | 0.0 | **88.7%** | **86.2%** | 18.0 |
| fan, 10 dB under the guitar | 28.7% | 26.0% | 13.6 | **81.7%** | **80.9%** | 8.2 |
| TV, 10 dB under the guitar | 32.1% | 30.3% | 5.6 | **84.8%** | **83.3%** | 14.9 |
| loud click every 0.55 s | 47.0% | 40.8% | 36.6 | **88.8%** | **85.3%** | 18.4 |
| loud click on every strum | 70.2% | 69.1% | 7.1 | **84.8%** | **80.0%** | 21.6 |

Up-strums alone, as recorded: 90.5% (level 36.0%). In steady hiss with nobody playing there is less than one report a minute.

Players 03 to 05 were scored twice. After the first time, a check that had been missing (a loud click played exactly on the strum) showed that the click hid strums. The fix was chosen on players 00 to 02 again, and the numbers here are from the second time.

**A click 20 dB louder than the guitar**, put on or around 188 strums of the same players that stand alone. The share that scores as in time, within 30 ms of the click, of the strums each hears without one (144 and 178):

| the strum is | level | StrumDetector | StrumDetector, no click |
|---|---|---|---|
| on the click | 100% | 94% | 96% |
| 10 ms late | 99% | 91% | 94% |
| 25 ms late | 99% | 62% | 77% |
| 60 to 250 ms late | 53 to 95% | 0 to 4% | 1 to 7% |
| 60 to 250 ms early | 3 to 55% | 0 to 9% | 0 to 11% |

With nobody playing, none of 60 such clicks is reported. The level detector reports all of them, which is why it looks good in the first rows: it hears the click.

These, and the single-chord, noise and processing figures below, come from scripts that are not in this repo.

## Limits
- **Any pluck counts.** It does not count strings, so a single note is reported like a strum.
- **Talking near the microphone reads as strums**: 189 a minute from people reading aloud (level: 126). When the guitar stops, the scale comes up within seconds, and then quiet talk or a TV counts too: 56 to 75 a minute (level: 0 to 26).
- **Single chords out of silence** are now and then reported twice: 17 extra reports in the second after 72 slow ones on electric guitar (level: 9). The rule against it was chosen on these same chords, so expect a little worse. A chord rolled over more than 0.1 s can count as two.
- **Fast patterns** lose soft up-strums right after loud down-strums: about 3 in 4 are heard in steady eighths at 80 bpm (synthetic).
- **A click 30 dB louder than the guitar** delays the strums that come just after it: of those 25 ms late, 40% still score as in time, 77% without the click. On the click it is 93%.
- **A speaker that distorts its click by 10%**: the click is reported as a strum when nobody plays. At 7% it is not (synthetic). A phone that insists on automatic gain and noise suppression is no problem: 1 to 8 of 211 loud clicks taken for strums, no more than by chance.
- **The first 0.12 s** after the start or a `reset()` is not judged.
- Checked on one set of acoustic guitar recordings; the electric one was used for tuning. Not on nylon strings, and not on a phone with a real player.
