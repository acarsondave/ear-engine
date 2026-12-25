# Decisions

What was tried, what stayed and what was dropped, so nobody has to try it twice. Results as they stand today are in [BENCHMARKS.md](BENCHMARKS.md), [NOTE-LISTENER.md](NOTE-LISTENER.md) and [STRUM-DETECTOR.md](STRUM-DETECTOR.md).

Read the numbers here as before and after. Most come from recordings the settings were chosen on, so they flatter the engine. "Synthetic" means a simulated guitar.

## Transcription

- **Kept: stricter decoding for guitar** (`profile: 'guitar'`). Onset threshold 0.6, minimum length 7 frames, and no "melodia trick". Together with the next item, note F1 on held-out players goes from 0.730 to 0.755.
- **Kept: dropping false octaves.** A note 12 or 24 semitones above a louder one that sounds at the same time is removed.
- **Kept: a constant pitch correction** of -27.4 cents, fitted on GuitarSet. The median error goes from +25 cents to about -1.
- **Rejected: finding note starts by spectral flux instead of the model.** F1 0.784 against 0.839. It stays as a separate detector, `detectOnsetsFlux`.
- **Not done:** onnxruntime-web, and finding quiet repeats of a ringing note.

## Naming a chord

- **Kept: major, minor and dominant 7 only.** Adding sus2, sus4 and power chords dropped accuracy from 0.728 to 0.444, because their notes overlap with major and minor. They are opt-in.
- **Kept: the right to abstain.** Below 0.4 the engine says it can't tell. It then answers 77% of frames on held-out players and is right in 59% of those.

## Checking a known chord

GuitarSet scores are for one player at a time, with the model fitted on the other five.

- **Kept: two views of the same strum.** Adding template matching on the chroma to the fitted note strengths took right chords accepted from 0.865 to about 0.96 on clean strums.
- **Kept: a ringing chord counts.** If no strike is heard for 0.5 s, the last window is judged. That accept waits 0.2 s, in case a new strike is just arriving.
- **Kept: `setTarget` cancels checks in flight.** Without that, a late verdict could name the previous chord. The same name with another capo or grip is a new target.
- **Rejected: training on every strum.** Many strums in running playing contain notes the label leaves out, such as a seventh over a plain triad. Training on them gave 0.869.
- **Rejected: subtracting the chord that was ringing before.** Fewer right chords and more wrong ones.
- **Rejected: forgiving notes left over from the chord before** (branch `ring-over`). On a beginner's real chord changes, recorded on a laptop and a phone at once, it changed none of 160 checks. With each strum laid over his own previous chord still ringing, it credited 11 more right chords in 1,280 checks. In running playing it credited 1 more in 695. In simulated drills it had credited as many extra wrong chords as right ones.
- **Rejected: features that tolerate added notes.** Running playing rose from 0.684 to 0.715, but clean strums got worse.
- **Limit: running playing.** For the two weakest players, strums with only chord notes were accepted 94% and 100% of the time. Strums with other notes in them were accepted 50% and 7%. Much of the gap is the label, not the detector.

### Capo and tuning

- **Kept: folding the octave below into the bass note.** With a capo at the third fret or higher, part of the bass note was read as a foreign low note. Open shapes with a capo at 0 to 7 are now accepted 92 to 98% of the time (synthetic).
- **Kept: estimating how far the whole guitar is out of tune** and following it. Open chords pass at 30 cents sharp or flat (synthetic).
- **Kept: a guitar tuned down is a negative capo.** `targetFromName(name, { capo: -1 })` used to refuse most chords. Right chords accepted a half step down: 27 of 96 before, 95 after (synthetic). A capo moves all six strings, so drop D and open tunings are not covered.
- **Rejected: a note fit that starts at the low E.** It stops an Em from passing for a C when any voicing counts, but right Cs fall from 111 to 93 of 154.

### One wrong string

A chord with one finger a fret off still contains nearly every right note.

- **Kept: a check per string** (`StringVeto`). It asks whether the note next door explains the sound better. On synthetic strums, wrong chords accepted because of an extra low string went from 87.5% to 0%, and because of one wrong finger from 54% to 35%. It costs about 2 points of right chords.
- **Limit: the two lowest strings.** A phone microphone removes most of what would show the fault. Stricter thresholds got one wrong finger down to 23%, for about 4 more points of right chords. A bigger classifier on the same sound is unlikely to fix it.
- **Kept: crediting a chord over a ringing open string that belongs to it** (`ringsOpen`), such as D or Dm over the open A. The string's own pitch is measured first, because the check per string calls a fretted A# an open A too. On a beginner's 80 real strums, right chords go from 69 to 77 on the laptop and from 61 to 64 on the phone, with wrong credits unchanged (16 and 5 of 1,280, counted as Arpely counts them, with its own short wait on a ringing chord, so lower than the `LowCut` figures below). In running playing, right chords go from 474 to 500 of 695 and wrong ones stay at 3 of 5,560. The price: chords with one note moved are credited 34 times instead of 33 in 3,560, and on synthetic strums, chords one note away over the same open string (D7, D6, Dm7, A7, Daug, Cadd9 and the like) are credited 11 more times in 1,224. These strums grade partial, so a strict app is unchanged. One player and one guitar recorded the 80, and the rule was worked out on those same strums, so expect a smaller gain elsewhere.
- **Kept: letting an open string outside the chord ring too**, such as the low E under D (`onlyRinging`). It used to be a wrong note, and that was the largest single cause of right chords refused on a phone: a beginner strums D and Dm from the low E, and the phone hears that string louder than the laptop does. Its pitch is measured first, as above. On his 80 strums, right chords go from 64 to 76 on the phone (D and Dm from 5 to 17 of 18) and stay at 77 on the laptop. Wrong credits do not change (5 and 14 of 1,280). In others' real playing, right chords go from 70 to 74 of 355 on isolated strums and stay at 496 of 695 in running playing, and nothing wrong is added: 3 of 5,560, and 33 of 3,560 with one note moved. On synthetic strums, right D and Dm over the open low E, with or without the A, go from 0 to 48 of 96, and B7 from 1 to 21 of 24. The price: chords one note away over the same strings go from 2 to 17 of 1,536, and those strums grade partial.
- **Kept: only when the strum is mostly notes** (`RINGING_NOISE`). A D cut off dead is heard as a new attack, and without this its thud passed for Dm over a low E. The noise share was 0.86 there and 0.21 to 0.32 on the beginner's strums. The limit is 0.5, and rests on that one case.
- **Kept: looking past an open low E for a wrong finger above it.** `lowNote` reports the lowest foreign note, so an open low E would end its search and hide a wrong finger on the A string, such as Bbmaj7 (`010231`) asked as Dm. It skips the strings just measured to be open. With that, none of 144 synthetic strums with a wrong finger there count.
- **Rejected: not asking the high e about a note a fret above the B string's.** After an Am, its open A rings on under the C, and an overtone of it is a C#. That can read as the open high e three semitones flat, and refuses a right C. Skipping that question, or only waiting longer because of it, brought one more right C of the beginner's 80 strums. But a C with its B string a fret too high (`x32020`) was then credited 63 times in 180 with a capo (synthetic) instead of 31.
- **Kept: other common grips** (`alternates: true`), such as G as `320033`. Two G grips with a silent A string are left out, because any fret on that string would have passed.
- **Kept: measuring a wrong note below the shape** (`lowNote`), such as the A# that makes Dm a Bbmaj7. The check per string only asks about the open pitch of a string the shape leaves out. This one looks for any other note there, and refuses only when the note's pitch and two of its own overtones are measured. A weaker sign makes the strum wait for a longer window. On fresh synthetic strums, wrong low notes are credited 204 times instead of 320 in 648, and right chords 603 instead of 604 of 647. On the beginner's 80 strums the counts stay the same, on either device. Chords with one note moved go from 34 to 33 of 3,560.
- **The price of `lowNote`:** in running playing, right chords go from 500 to 498 of 695, and wrong ones stay at 3 of 5,560. Both lost chords were played right and are now refused as `wrong-string`. Of the 498, 52 are credited at least one window later than before. In the isolated GuitarSet strums, right chords go from 72 to 71 of 355, and 13 of the 71 are credited later.
- **Limit: many of those notes still passed** (204 of 648 above; the next entry catches more). On the synthetic grips the rule was tuned on, the worst are a G# under Am and an F# under A (13 of 24 each) and Fmaj7 for Am (11 of 24). No real recording of these grips has been checked.
- **Kept: reading a weak low string by its overtones** (`bySeries`). The low E string's own pitch is often too faint to measure. So a wrong note on a string below the shape also counts as measured when three of its partials, clear of the shape's, are off pitch by the same amount, two of them are strong, and one is among its first three (the fundamental is the first). Partials that one chord note could explain don't count: the 3rd, 6th and 9th of a low F are also a C's. On synthetic strums with new seeds, wrong low notes are credited 160 times instead of 207 in 600, and right chords 501 instead of 502 of 540. In running playing, right chords go from 498 to 497 of 695 and wrong ones stay at 3 of 5,560.
- **Kept: a faint open low E only makes the strum wait.** Refusing on it cost right chords on the beginner's 80 real strums. With this rule the laptop stays at 77 right and the phone at 64, and wrong credits go from 16 to 14 on the laptop and stay at 5 on the phone. This rule and the first-three rule were both added after looking at those strums, so they are no longer an independent check.
- **Kept: a low note that was already ringing is not a wrong note** (`notPlayed`, `RANG_ON`). The listener now hands over the sound just before the strike (`before`). A low note that fell below half its level there, with no partial that grew, was left by the last chord, so it can make the strum wait but not refuse it. The growth check is there because the last chord's other strings share some of those partials: without it, a low G played again from G to D could be excused. One played again much more softly still can be. A string that is still above half its level is treated as played. On synthetic changes with a low string left ringing, right chords go from 296 to 305 of 320 on new seeds (13 gained, 4 lost). Wrong shapes played after another chord, or twice in a row, go down from 265 to 199 of 864, and 1 that was refused now counts.
- **Kept: steady mains buzz is not a wrong note** (`MAINS`). 50 Hz buzz with strong overtones reads as a sharp low G. At 12 dB under the chord, main credits 30 of 40 right synthetic chords, against 38 before `lowNote` existed. A low note now can't refuse when most of its measured sound sits within 1 Hz of a multiple of 50 or 60 Hz, was at least 0.7 times as loud before the strike, and is more than 15 cents from the note's own pitch. That brings it back to 38 of 40. 60 Hz buzz at the same level gives 37 of 40 on main and here. The buzz can still make a strum wait, and on a guitar tuned about 20 to 50 cents sharp it sits too close to the real low G to be excused.
- **Kept: a low note may be measured in an earlier, longer window** (`lowAtEnd`). The next strum cuts the last window short, sometimes shorter than the one before it, and then a low string can't be measured. The strum's longest window may now refuse it, never credit it. That window has run into the next strum, so the last one must at least hint at the same note, and a string the longer window measures as open can't refuse. Partials strong enough to refuse now also make a strum wait. On synthetic changes 0.15 to 0.26 s apart, wrong low notes that count go from 791 to 641 of 2,000, nearly all of it under 0.19 s, and right chords stay at 1,578 of 1,600. On slower changes they go from 224 to 190 of 864, and one right chord in 640 is lost. The beginner's 80 strums and the 695 strums of running playing give the same counts as before.
- **Limit: ringing and buzz are only recognised when there is sound from before the strike.** Held notes judged by the sustain check don't have it, nor do strums in about the first 0.3 s of listening. Buzz that starts with the strike can still refuse a chord.
- **Limit: the low E string is better, not solved.** 160 of 600 wrong low notes still pass above, and nobody has recorded these grips on a real guitar. A strum cut off before about 0.17 s is too short to measure a low E, unless an earlier window ran longer.
- **Limit: other grips skip it.** With `alternates`, A and Am also accept a grip that uses the low E string, so a wrong fret there is left to the check per string. `102220` counted as A 16 times in 20 before `lowNote` (synthetic), and has not been measured again with `alternates` on.

### Quiet and slow strums

- **Kept: accepting a clean strum with one very quiet string**, if every other chord is nearly ruled out and at most one string is absent. Takes with a very quiet string that pass: 97 to 104 of 108 (synthetic). The price is 12 more wrong shapes credited in a set of 132 difficult cases, mostly power chords.
- **Kept: no "wrong chord" before enough is heard.** While a slow strum is still arriving, it can look like another chord.
- **Kept: a strum cut in its first 0.12 s is never credited.** The check per string has too little sound by then. Right strums stopped that early are `unclear` too.
- **Rejected: merging strikes that come close together**, to help slow strums. At 0.10 s it never did anything. At 0.14 s it lost real second strums.
- **Kept: lifting a quiet microphone by up to 20 dB.** Strikes found in real strumming recorded 30 dB down: 22 to 83%. The price is that quiet talk or a TV now strikes as often as loud talk always did.
- **Kept: turning down lows that drown the rest** (`LowCut`). The same strums, recorded at once on a laptop and a phone, were credited 69 and 42 times of 80: against the middle, the phone heard 60 to 120 Hz 26 dB louder. With the cut the phone gets 61 and the laptop stays at 69, and wrong chords credited go from 15 to 13 of 1,280 on the phone and stay at 24 on the laptop. Half of the strums gained had been refused for an extra open low E, which the cut makes too quiet to count. In running playing, right chords go from 466 to 474 of 695 and wrong ones from 4 to 3 of 5,560. The price is chords with one note moved, credited 33 times instead of 26 in about 3,550. Nine credits are new and two are gone. Eight of the nine are in one recording, and in 6 of those the right chord had been refused before. One player and one guitar, so the size of the gain is not settled.
- **Limit:** the cut starts at none and builds up over the first few strums. With a new listener for each take the phone gets 58 of 80, not 61. With a new one for each strum it gains nothing.
- **Kept: how far the level jumps at each strike** (`rise` on the listener's evidence). A ringing chord can swell enough to look like a strike. On GuitarSet comping, 368 of 451 strikes with no note within 0.1 s rise less than 1.1 times (14 of 22 with none within 0.3 s). Of 71 strums with 0.6 s clear before them, 54 were heard, and none of those is under it. In running playing about 1 strum in 5 is under it too, so it suits drills with a pause between strums. The engine reports it and leaves the decision to the app.
- **Kept: a 70 Hz high-pass before measuring it.** On the same recordings, a DC offset as loud as the guitar put 333 of 1,345 strums under 1.1, against 275 of 1,347 without the offset. With the filter it is 272. Hum 6 dB under the guitar: 295 without the filter and 272 with it at 60 Hz, 287 and 266 at 50 Hz with overtones (offset and hum both synthetic). Nearly all of that is running playing. Of 122 strums with 0.5 s clear before them, the filter saved one, and only from the offset or the hum with overtones.
- **Limit:** a burst of noise within 0.15 s before a strum takes its place, and the strum is judged on the wrong moment. That happened to 171 of 1,582 GuitarSet strums, and to 9 of 81 paced strums by a beginner on a phone (none on a laptop). Its rise is then measured early. Of the 122 GuitarSet strums with 0.5 s clear before them it happened to 4, and 2 of those fell under 1.1, besides 3 heard on time; none of the beginner's did. Measuring for 0.2 s instead of 0.12 s saves one of each, and 25 of the 272 in all playing, but lets 6 more of 341 swells through (1 of 44 on GuitarSet, 5 of 297 in the beginner's two recordings). It stays at 0.12 s, when the first evidence is due: that look couldn't use a longer window without waiting for it.

## Single notes

- **Kept: an attack detector of its own.** Waiting for the pitch to settle can't hear the same note twice while the string rings. Repeats heard in scales: 40 to 85% on one microphone and 4 to 87% on the other.
- **Kept: two attacks within 70 ms are one note and something else**, such as a click or a knock. The note starts at the attack where it grew most.
- **Kept: the app names its own metronome** (`clickHz`). In a simulated room with nobody playing, a click was reported as a note 205 times in 384. With the rules for the click it never was.
- **Kept: the level follows the room.** Solo notes heard through a quiet microphone went from 5 to 54%.
- **Kept: a note needs partials of its own**, or it is two ringing strings that share a lower period. Wrong notes in solos went from 13.3 to 10.6 per 100.
- **Kept: a low note may wait** while it could still be the thump of the pluck. Dark low notes come later because of it.
- **Kept: a steady pitch over 6 frames after an attack.** It keeps speech out: 65 to 6 notes a minute from people talking, for 6 points of solo notes.
- **Kept: a bend is known by its glide**, not by getting louder. Bends into a new note heard: 32 to 60%.
- **Rejected: forgetting the ringing note when the pitch is lost.** It reported 25 to 28 notes twice in every 100.
- **Rejected: a stricter rule against low notes nobody played.** It removed about 40 of 990 wrong notes and lost real ones. Losing a note that was played is worse for a player than an odd extra one.
- **Kept: reading the guitar's own tuning** from the pitches it hears (`readTuning`). A beginner's guitar was 28 cents sharp with its low E string 45 cents sharp, so its A was over the 40 cents a note may be off and was missed. With this and the wobble below, the right notes of his riff that a drill credits go from 96.9 to 99.5% on a phone and from 97.3 to 100% on a laptop (99 notes on each, from 20 start points). GuitarSet solos turned 30 cents sharp, players 03 to 05: 60.6 to 67.2% heard, and wrong notes 5.3 to 5.6 per 100. In tune as recorded: 82.4 to 82.5% and 4.3 both times. The price is a guitar almost halfway between two tunings: at 45 cents sharp, wrong notes go from 16.7 to 19.4 per 100, and few are heard either way. On players 00 to 02, 30 cents sharp, wrong notes go from 6.9 to 7.4 per 100 for 49.2 to 56.7% heard.
- **Kept: the learned tuning names struck notes only.** Used for held ones too, vibrato on a sharp guitar swung between two names, up to 120 reports for 8 notes instead of 16 (synthetic).
- **Limit: a guitar retuned while it is listening** keeps its old tuning until about half of the last 8 struck pitches are new ones. Between about 20 cents sharp and 45 flat, 2 to 5 notes came out a semitone low on the way (synthetic). `reset()` forgets it at once.
- **Kept: learning from pitches between two notes too.** Learning only from the notes that were named goes wrong near a quarter tone: on the same solos 45 cents sharp, wrong notes went from 16.7 to 57.8 per 100, because the few it could name were the ones on the wrong side.
- **Kept: a note struck again may wobble up to 20 cents** (`AGAIN_CENTS`), not 12. The same beginner picks a note twice in quick succession, and the second pluck spreads over 15 to 20 cents. Talk is taken for notes 8.9 times a minute, against 8.4.
- **Not done:** notes under a louder ringing string. That needs more than one pitch at a time.

## Following one string

For a tuner: `StringTracker`. Measured with Arpely's tuner on top, on real single notes at frets 0 to 4 from two electric guitarists, each through three microphones, from the pluck until the player stops the string. The settings were chosen on player 1 (93 notes). The figures are player 2 (87 notes), with `PitchTracker` first. They were looked at a few times along the way. One fix was found on them, the longer look back below, and its settings were checked on player 1.

| | Clean | Phone in a noisy room | Bass cut, 24 dB an octave under 300 Hz | 26 dB quieter, in hiss | Talk, 10 dB under |
|---|---|---|---|---|---|
| Said "in tune", then took it back while the string still rang | 30, now 8 | 71, now 7 | 21, now 7 | 1, now 6 | 83, now 4 |
| Another string named | 5, now 0 | 6, now 0 | 9, now 0 | 1, now 0 | 7, now 0 |
| Nothing shown | 2, now 0 | 0, now 1 | 17, now 0 | 72, now 15 | 0, now 2 |

- **Problem: the reading moved, not the string.** The first partial, taken from the pickup, moves 0 to 2 cents from half a second after the pluck to the end. The reading blends partials that are not in tune with each other, so it shifts as they die. When only the third is left, a low E reads as a B.
- **Kept: naming the string at the pluck, then following its partials**, each with its own offset learned while all of them ring.
- **Kept: forgetting the doubt at every pluck.** It grows while a damped string is silent. Carried over, it left the tracker deaf after a few plucks in a row: with the last of six turned 25 cents sharp, 39 of 87 notes stayed in tune on the screen. Now 1, and 3 before.
- **Kept: partials that rise together count as a pluck**, even when the level hardly moves. In quiet takes, notes that showed nothing went from 12 to 0 of 93 (player 1).
- **Kept: looking back 0.15 s for that**, longer than the longest window. At 0.1 s a new string was partly compared with itself, and missed over one still ringing. Six partials have to rise over a string being followed: with four, more were found, and more wrong names in a noisy room.
- **Kept: saying nothing when the string is no longer placed to 4 cents.** As it sinks into the room, its last partials are swapped for the room's.
- **Kept: letting go of a "string" at 60, 100 or 120 Hz that has not faded in a second.** That is mains hum being switched on. Refusing to name one there at all left real strings blank: up to 13 of 30 at the worst pitch.
- **Rejected: letting the reading leave its last sure place only when many partials agree.** It made a turning peg lag and stopped few false readings.
- **Tried: two open source tuners**, [fgnass/tuner](https://github.com/fgnass/tuner) and [Marukiee/GuitarTuner](https://github.com/Marukiee/GuitarTuner) (both MIT). On player 1's notes they went blank for 155 and 132 s in all while strings rang, against 1 s. No code is taken from them. The ideas of refining the pitch from its partials and of fixing the octave at the pluck are theirs too.
- **Limit: it goes silent before the string does.** A low string can sink under the room's noise a second after the pluck. What the app shows then is a memory.
- **Limit: a turning peg shows after about 120 ms**, against 70 ms before. The slowest tenth of first readings come after 0.16 s, against 0.09 s.
- **Limit: a softer string under a loud one.** Plucked 12 dB softer while the last string still rings, 42 of 69 were not named (68 before). At the same loudness, 2 (37 before), and 21 when it comes 0.45 s after the last (62 before).
- **Limit: music in the room.** With a synthetic chord bed 10 dB under the guitar, 6 of 93 strings that were 30 cents sharp were called in tune as they died away. `PitchTracker` did it 0 to 2 times, because it had gone blank by then. With no guitar at all, a TV playing music gave a reading for 22 s of 90, against 5. Speech alone gave 0.2 s, and a fan none.

## Timing strums

- **Problem:** a plain level detector heard 38% of strums, and none on a microphone 30 dB quieter.
- **Kept: the rise in level per frequency, compared with its neighbours.** Without the neighbours, strums heard next to a loud fan drop from 84 to 61%.
- **Kept: a scale that follows the playing**, halving every 4 s. With 8 s, a tap on the phone hid more of the strums after it (synthetic).
- **Kept: two rises within 0.1 s are one strum.** Without it, 62 of 72 slow chords counted twice. With it, 2 did.
- **Kept: a rise must be 3 times the usual one.** At 2 times, a steady hiss gave 47 to 70 strums a minute.
- **Kept: measuring how much the metronome spills** into the guitar's range, read above the click, where the guitar has almost nothing. Assuming a fixed amount either hid strums played on the click or let clicks through.
- **Kept: listening up to 1.7 kHz.** Lower loses fast up-strums. Higher lets the click in.
- **Rejected: a least level.** It changed nothing that could be measured.
