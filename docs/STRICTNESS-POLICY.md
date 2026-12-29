# Chord strictness policy

Decided on 16 Dec 2026 after practice sessions with a real guitar and a laptop microphone. It applies to every app that uses the chord verifier, which today means Daily Fret and Arpely.

## The rule in one line

Credit the chord the player meant whenever the notes that define it are present. Show a tip for anything a teacher would mention but not mark down. Never credit a different chord.

## What earns credit

- The target chord with all of its chord tones, in any normal open voicing.
- The target with an **extra open string that is a chord tone**. Examples: D with the open A ringing (x00232), Dm with the open A (x00231), C with the open low E (032010). The tip reads "Got it · next time mute the A string". It is credited on the first strum, graded partial, once the string's own pitch has been measured and is the open one (`chords/open-string.ts`). The string model alone can't say that: it reports an extra string by its open pitch, so a fretted A# reads as the open A, and a first version built on that report put Fmaj7 down as Am and Bbmaj7 as Dm. When the pitch can't be measured, the strum stays `partial wrong-string`, and an app may still credit it on a repeat.
- The target over a **ringing open string that is not in the chord**, on the same terms: D or Dm strummed from the low E (000232), B7 with the open low E (021202). A beginner does this all the time, the shape under the fingers is right, and the tip says which string to mute. It is credited, graded partial, once the string is measured and is the open one. One thing more is asked of it: the strum must be mostly notes. A chord cut off dead is an attack too, and its thud can pass for a low string.
- The target with **one string out of tune**, provided the note is still nearer the right semitone than the neighbouring one (within about 48 cents). The chord is credited and the tip reads "Got it · tune the high e string". Strumming from the wrong string is treated the same way when the extra note is a chord tone, with the same caveat as above.
- A quiet strum, a hot or clipped input, or a strum on a different mic route (44.1 or 48 kHz) is credited when the chord tones are present. Level is never a reason to fail a chord.

## What earns a tip, with no credit ("Almost · ...")

- One fretted note that is wrong but does not turn the chord into another chord, such as a buzzing or a half-muted string. After three strums in a row with the same fault the strum is credited anyway with the tip. This is the existing stuck escape, so nobody gets locked out of a drill.

## What is a real miss

- **The wrong chord.** That includes the parallel major or minor: Dm played for D, D for Dm, Am for A, Em for E. This holds even when the third is a little out of tune, as long as it is nearer the other chord's third. These strums never count. They are the whole point of the drill.
- A missing third, such as D played as xx023x (a D5 power chord). With no third, the quality cannot be judged, so the strum is not credited.
- A wrong fret that adds a foreign note, or an extra open string whose pitch could not be measured. On a silent string below the shape the note is measured (`lowNote`). The verdict names the string, with the note in `altMidi` when it isn't the open one.

## Two strings are not a chord

Two plucked strings can pass for a chord: open D and B as a G without its G, or low E and G as an Em whose B is only an overtone of the low E. `onlyTwoStrings` (`chords/two-strings.ts`) reads the judged sound and says so. It refuses a chord when one of its notes is missing and fewer than four of its strings sound, or, on a strike, when two strings and their overtones make everything heard. It is for an ear quiz that listens for F, G, Am, Em and Dm.

**Don't use it where D7 or Fmaj7 can be asked for.** With one string muted these often leave two strings' worth of notes: on real notes it refused 66 of 108 right D7s and 48 of 89 right Fmaj7s.

Measured on 29 Dec 2026 with those five chords. Two players' real single notes, four microphones each, were laid together into two-string plucks and into chords with up to two strings muted. The rule was fitted on the first row, the second was seen while tuning, and the last two were looked at once, afterwards.

| Set | Two strings taken for a chord | Right chords |
|---|---|---|
| Open position | 73, now 28 of 1,376 | 584, now 582 |
| Capo 2 and 4 | 55, now 23 of 1,584 | 880, now 877 |
| Capo 1 and 3 | 80, now 30 of 1,588 | 897, now 893 |
| Other takes, from the players' scales | 37, now 26 of 1,472 | 287, now 287 |

GuitarSet strums and a phone and a laptop recording of open chords keep every answer. Most of the chords lost had only two of their notes left, as when Am is played without its C. What still passes is mostly two strings that do hold every note of a chord once their overtones count. A bright low E with the open G is one: computer-made plucks of that pair, all answered as Em before, still are. In the sixth of a second a strike is judged on, that looks like a chord with strings muted.

## Grades: clean, partial, close

`gradeStrum(verdict)` (`chords/grade.ts`) says how well a strum of the target was played. Every app uses it, so a clean strum means the same thing everywhere.

- **clean**: accepted with confidence 0.5 or more, and at most one string silent.
- **partial**: accepted, but below that confidence, with two or more strings silent, or with an open string ringing that the shape leaves out.
- **close**: not accepted because a string is silent, though every note of the chord sounds, no string looks wrong or extra and no other chord of the pool fits about as well. Only a forgiving setting may count it.
- No grade: everything else. A wrong chord never gets one, in any setting.

Measured on 22 Dec 2026 on accepted strums: 4% of clean synthetic strums (47) and 3% of clean GuitarSet strums (36) grade partial. Of the faulty ones that are accepted, 38% with two muted strings, 16% with one wrong fret and 39% of GuitarSet strums with dropped strings grade partial. So "partial" is trustworthy and "clean" is generous. A higher confidence bar catches more faults but marks good strums down (at 0.7, 15% of clean synthetic strums). Per-string presence alone doesn't separate the two on real audio (AUC 0.60). Doing better needs a stronger string model, not another threshold.

## One string on another chord's note

Cadd9 is C with one string two semitones up, Am7 is Am with one string two down. The one-fret check never looked that far, so these counted. `StringVeto.moved` tries each string two and three semitones either way, skipping notes of the chord, and a string at 0.9 or more turns the accept into 'wrong-string' (`stringVeto.movedAt`, above 1 = off).

Measured on 22 Dec 2026, check off and then on:

| Strums | Off | On |
|---|---|---|
| Synthetic, strum has a note the target doesn't, credited | 59 of 5721 | 32 of 5721 |
| Synthetic, right chord (one take in three has a string dropped), credited | 155 of 180 | 155 of 180 |
| GuitarSet running playing, right chord, credited | 470 of 695 | about 462 of 695 |

The synthetic seeds (from 3000001) were not used in the fit; 0.95 was also tried on them and let more wrong chords through (38). The GuitarSet row is an estimate with each player left out of the fit in turn: the model flagged 8 of the 470. The 0.9 was picked from that same table and the players share lead sheets, so expect somewhat worse. With those players in the fit it loses 3.

That GuitarSet set keeps only strums where every note annotated as sounding, new or still ringing, belongs to the chord. A strum with a foreign note left ringing from the chord before is not in it, so chord changes with ring-over are not measured on real recordings.

A first version was fitted on synthetic and isolated GuitarSet strums only and cut at 0.6. On a different batch of synthetic strums it left 16 wrong chords of 5708, and it lost 1 isolated real strum, but it turned down 132 of these 470. Ringing notes are the likely cause, not a proven one. The model was refitted with this set and the bar raised to 0.9. Judge any change here on this set (`APP=1`), not just the isolated one.

On isolated GuitarSet strums with one expected note shifted, 30 of 3530 were credited before and 26 after. Those strums are in the fit too, so expect less help on a real guitar than the synthetic row suggests. Nobody has tried it on a guitar in a room yet.

### Notes above the top of the chord

Until 22 Dec 2026 the check skipped every note above the chord's highest one, because the strings' own overtones read as higher notes there. So Am with the high e at the third fret (Am7) nearly always counted as Am. Those notes now have their own model, `movedUp`, with the same 0.9 bar. It roughly halves these wrong credits; it doesn't end them.

"Before" is the check above without the new part (`UP=0 MOVED=0.9`), "after" is with it (`MOVED=0.9`), both with `REAL=1 N=20 BASE=4000000`; the running row uses `APP=1 N=1`. The rows are counted from `acc` in the output, grouped by `name` (played) and `T` (asked).

| Strums | Before | After |
|---|---|---|
| Synthetic, a drill chord with only its high e moved up to a foreign note, credited as that chord | 117 of 207 | 55 of 207 |
| Synthetic, those same shapes asked as any chord they don't fit, credited | 119 of 2104 | 56 of 2104 |
| Synthetic, every other wrong chord, credited | 29 of 5697 | 28 of 5697 |
| Synthetic, right chord, credited | 157 of 180 | 152 of 180 |
| GuitarSet running playing, right chord, credited | 466 of 695 | 466 of 695 |
| GuitarSet isolated, one expected note shifted, credited | 26 of 3530 | 26 of 3530 |

- The synthetic takes are new, but the shapes and the synthesizer are the ones it was fitted on.
- It costs right strums: 5 of 180, four of them among the 45 takes with both a harsh tone and a chord played just before.
- The GuitarSet rows are in the fit. With each player left out in turn, it flags 0 of the 469 right strums that were credited with the whole check off. The fit's weighting (`WA=4`) was picked from that same table, so that is a little optimistic. As above, this set has no foreign notes left ringing from the chord before.
- The last row is flat, so the help is only shown on synthetic strums.
- It gets weaker with a capo. Six such shapes were credited 33 times of 120 with no capo, 66 at the third fret and 81 at the seventh (89, 90 and 104 before). That is a separate, easier probe (typical tones, no chord before), and there right chords were unchanged at every capo tried. The model also leans on tuning, so expect it to catch less on a guitar that is off pitch; that is not measured.

When an extra open string is flagged too, the wrong notes are asked about again with that string counted in (`withoutOvertones`): the open A under D sounds an E that reads as the high e let go. If the open string is then all that is wrong, its pitch decides whether the strum counts. Otherwise only the named strings change. An app that forgives a repeated chord-tone extra (Arpely counts the third in a row) will therefore forgive more of these strums.

The same question is asked when only the open string was flagged, because its overtones can also hide a wrong note: the open A's octave is the very A the G string should play under D, so a G string let go or pressed at the wrong fret went unnoticed. There the wrong note needs to be only 0.8 sure. On synthetic D and Dm strums over the open A, alone or with the low E:

| | Not asked | Asked | Asked, overtones excused |
|---|---|---|---|
| Wrong G string, credited | 307 of 2,880 | 135 of 2,880 | 150 of 2,880 |
| Right chord, credited | 425 of 576 | 410 of 576 | 423 of 576 |

The last column is the rule in use. The right chords lost in the middle one were a false alarm: a ringing string's own overtone, such as the open A's E beside Dm's high F, was taken for a finger one fret off. An overtone is excused only within two semitones of the string's own note. Without that limit, a B string left open over a ringing low E counted more often again, because B is an overtone of E.

The 0.8 was picked on five of the six sets of takes behind this table, before overtones were excused. One player's 80 real strums and the GuitarSet rows are the same in all three columns.

Still credited at times, worst first: E with F# on top (Eadd9) as E, G with the high e at the fifth fret as G, Fadd9 as F, Am7 as Am, Am6 as Am, A6 as A, Em9 as Em. Also G6 as G, Cadd9 as C, Am7 as C, Dm7 as F, Em7 as Em. Regenerate with `scripts/moved-note`.

## Why this line

Yousician, Fender Play and Simply Guitar all grade a chord on whether the chord sounds, not on how clean each string is. Partial and messy strums pass, and string hygiene becomes coaching rather than a fail. Simply Guitar and Yousician still fail the wrong chord. The aim is to be fun and not rigid, but never to credit the wrong chord.

The quality (major or minor) is the one thing we never relax, because confusing D with Dm is the mistake a beginner most needs to hear about. Everything else that a teacher would wave through, we wave through with a tip.

## Measured cause behind this policy (16 Dec 2026 export)

- On fresh D strums that the built-in detector also heard as D, the engine credited 90 and rejected 166 as "wrong-chord" at about 0.99 confidence. Synthetic repro: the same D with **only the high e string 35 to 50 cents flat** is rejected 100% as Dm. D's only third is the F# on that string, and the salience fit (semitone atoms with a single global tuning offset) splits a flat F# between F and F#, so Dm wins. Every other chord tested (Dm, A, G, C, Am, Em, E) survives any single string 50 cents off.
- Dm Chord Perfect held back 49 strums as "partial wrong-string" because of a ringing open A. 18 of them were credited only through the three-strike stuck escape.

Fix shipped in chords-5: `chords/third.ts` (third tie-break, nearest semitone decides, only when the parallel chord is in the pool).

## Known gaps

- Am played with its B-string C 35 to 45 cents sharp can be credited as A, and Em with its G string sharp as E. The tie-break skips B- and G-string thirds at the 0.17 s checkpoint where those accepts happen, because there are too few cycles there to place the pitch. Next step: a longer-window measurement for those strings.
- An extra open string is often too quiet on a phone for its pitch to be measured, so some of those strums still wait for a repeat. C over the open low E is the weakest case: on synthetic strums the measurement credited 2 of 24.
