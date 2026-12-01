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

# Decisions (chords track: closed-set verification for Coached drills)

All numbers: `node packages/bench/dist/src/lopo.js` (leave-one-player-out over the 6 GuitarSet players plus synthetic guitars; each fold fits on the other 5 players + synthetic dev guitars and scores the 6th). DF = Daily Fret's `ChordDetector` at `ac0dc05`, uncalibrated, restricted to its 9 chords, run on identical strums (`scripts/bundle-df.sh`, `bench/src/df-run.ts`).

- **Headline metric is LOPO, mean over players (min in tables)**, not the 03-05 split: that split was tuned on and had n=147. Secondary only. Pool = 12 roots x maj/min/7 restricted to DF's 9 chords, so both systems answer the same question.
- **Strike misses**: added a sustain fallback (a ringing chord with no strike for 0.5 s is judged on its last window, `source:'sustain'`, `changeAt:null`) and loosened the flux detector (fluxK 2.6->2.0, floor 0.9->0.5; swept in `tune-listener2.ts`). No-own-onset rate on pure strums 18.7% -> 13.7% (the rest are fast strums served by the previous strike's window); every pure strum now has evidence. Lower fluxK/refractory alone gave no accept gain; the gain came from fusion.
- **Fusion kept**: DF-style chroma (`chords/chroma.ts`, port of DF's Chromagram + signed templates) and the same template cosine on the NNLS chroma, plus their margin over the best other of 36 chords, as 4 extra logistic features. LOPO pure accept 0.865 -> 0.955-0.962 (engine-only -> fusion). Ablation (`tune-fusion.ts`): +cosAct 0.931, +cosDf 0.958 (fa 0.008), cosines only 0.954, DF chroma alone 0.906.
- **Fit**: l2 0.01 -> 1 (+0.007 accept, same fa). Training on all strums (not pure only) was worse (0.869, 0.078 unclear): impure strums have wrong labels. Pool accept thresholds 0.7/0.55/0.45 lowered fa to 0.006 but cost accept and latency (120 -> 190 ms), so not default.
- **Per-string missing threshold 0.2 -> 0.1**: synthetic held-out dead/dropped strings P/R 0.43/0.75 (0.2) vs 0.42/0.65 (0.1) vs 0.26/0.83 (0.3) — precision stays low; presence is relative and neighbouring harmonics leak. Do not rely on `missing` for strict feedback.
- **Shipped weights** are fitted on all 6 players, so any score computed with `VERIFY_MODELS` on GuitarSet is contaminated; only `lopo.ts` numbers are honest.
- **Not solved**: the ALL-strums set (impure/ambiguous comping labels). Engine 0.684 vs DF 0.696; worse than DF on players 03 and 05 (0.57, 0.42 vs 0.72, 0.68), better on 00, 01, 04. Mixed-label strums make the closed-set label itself questionable.

## chords-2 (found by the Daily Fret adapter review)
- **`ChordVerifier.setTarget` cancels checks in flight.** A `StrumDecider` was bound to the target in force when its first evidence arrived and kept emitting under that name after the drill moved on (a Daily Fret adapter that filters by name cannot tell a stale G verdict from a fresh one). `setTarget(t, graceSec = 0.15)` now clears open deciders and drops evidence whose strike began before `now - graceSec`: strikes are reported ~0.12 s late, so a strike inside the grace belongs to the new target. Setting the target already in force is a no-op. API addition only; verdict shapes unchanged.
- **Sustain accepts are held 0.2 s (`sustainHoldSec`, 0 = off) and cancelled by a strike whose onset is within 0.06 s before the verdict window's end.** The sustain timer can fire just before a strike the flux detector has not reported yet, judging a window that is mostly the previous chord, and accept the old chord. Moved here from the Daily Fret adapter. Costs 0.2 s latency on sustain accepts only; strike verdicts are not delayed. LOPO does not use `ChordVerifier`, so its numbers are unaffected (re-run, see below).
- **`StrumListener` ODF history is a 512-frame ring** (was two arrays growing ~94 entries/s, ~1 MB/hour per listener). Lookback needed is the 86-frame median and the attack walk-back; the walk-back is clamped to the ring (never reached in practice, ~5.9 s). Bit-identical detection; test streams 10 minutes and checks retained <= 512 and that a strike at minute 10 is found on time.
