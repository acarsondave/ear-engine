# Decisions (M1 accuracy track)

Each line: decision - evidence - where to re-check. All numbers from `npm run bench` / the `packages/bench/src/tune-*.ts` scripts on GuitarSet.

- **Evaluate on GuitarSet with a player-disjoint split** (dev 00-02 / held-out 03-05), because the 9 M0 fixtures were too small to tune or claim on.
- **Kept**: no melodia trick + onset 0.6 + min length 7 + end tolerance 3 (seeded random search on dev; held-out confirmed note F1 0.730 -> 0.755).
- **Kept**: octave-partial suppression (12/24 semitones, drop if amplitude < 0.8x the simultaneous lower note). Searched on dev; folded into the same held-out gain above (precision 0.748 -> 0.834).
- **Kept**: sub-bin contour (parabolic) with a fitted -27.4 c constant: dev/held-out median error +25 c -> about -1 c. Whole-bin offsets (`contourOffsetBins`) only get to within 33 c steps.
- **Rejected as a default**: spectral-flux gating of Basic Pitch notes; flux onsets alone (F1 0.784 held-out) are worse than the model's onset head (0.839). Kept as a standalone detector. A flux gate experiment was run on dev but no conclusion is claimed.
- **Fixed during tests**: flux detector produced false onsets on a perfectly steady tone because its relative threshold collapsed; added an absolute `minFlux` floor (dev F1 unchanged).
- **Chords**: template cosine + softmax + sticky Viterbi from note chroma (1 s window, power 0.3, bass bonus 0.1, vocabulary maj/min/7). Only note-derived chroma was tried (not posteriorgram chroma). Adding sus2/sus4/5 templates dropped dev accuracy 0.728 -> 0.444 on GuitarSet (their pitch classes alias maj/min), so they are opt-in.
- **Chords generalise poorly**: dev 0.751 vs held-out 0.538 without abstain. Reported as is. Abstain threshold 0.4 (dev-chosen) gives held-out coverage 0.77 at 0.59 accuracy.
- **Reused** the realtime track's `pitch/fft.ts` (same interface) instead of a second FFT.
- **Not done**: onnxruntime-web, quiet-reattack note wiring, hdim7/dim/aug chords, beat-aligned chord scoring.
