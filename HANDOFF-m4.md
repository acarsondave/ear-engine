# HANDOFF m4 (branch m4, from main chords-2 + m3-corpus + m3-chords)
- Capo bug fixed: bass >= C3 leaked into the NNLS octave-below row; verify.ts folds it into the bass. Capo 0-7 all 92-98% accept.
- Voicing model refit (verify-model.ts) on corpus seeds 101,102 + old synth. Regenerate: `node packages/bench/dist/src/corpus/train-fit.js fit --bases 101,102 --near 20 --oldw 20 --out m.json`, then install the voicing arrays (pc model padded with 2 zeros; FEATURE_NAMES now 26).
- New: contra/nbr features, `poolMinAccept` option (off), corpus capo 0-7 x 7 chords, EAR_TARGET=pc / EAR_POOL=legacy env in corpus/score.ts (bench only), run.js --case a,b.
- MISSES: wrong-finger FA 54% (target 5), extra-low-2 87.5% (10), learner FA 44%, comping with real data 74.8% accept. LOPO unchanged (pure 0.962/0.009).
- docs/corpus-m4.md = report; docs/df-adapter-patch.diff = proposed DF patch (not applied; one regression noted in header).
- Next: a dedicated string-level wrong-note classifier (per-string pitch tracks, not NNLS) is the likely route for wrong-finger.
