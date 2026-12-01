# HANDOFF m6 (chords-3): fixes from the Daily Fret pre-release review
Branch m6 from m5 (acf9559). API additions only. Details: docs/DECISIONS.md "M6".
- salience.ts: automatic tuning search (global offset); chroma.ts follows it. Em +15 c silent fail fixed; DF harness passes all open chords at +-30 c.
- voicings.ts: ALTERNATE_SHAPES (G/C/D/A/Am, chord tones + right bass) via targetFromName(.., {alternates:true}); verify.ts scores every voicing.
- verify.ts/strings.ts: suspects carry the competing pitch (altMidi).
Numbers: LOPO pure accept 0.951 / FA 0.008 (m5 0.962/0.009 in DECISIONS: -0.011 accept, still >= 0.95); all 0.680 / 0.016.
Corpus --quick (84 cases) m5 -> m6: accept 86.2 -> 85.3%, FA 2.9 -> 3.1% (~4 strums of 421; learner 87.1 -> 83.9, real-comp 88.9 -> 83.3 on n=93 / 18).
CPU in that run 25.0 -> 32.2 ms/audio-s (VPS load differs between runs; tuning search costs some). Not re-measured on a quiet machine.
Open: one-fret errors on the high e string and the two lowest strings remain weak (m5 finding). CI: `OMP_NUM_THREADS=3 npm run ci` green.
