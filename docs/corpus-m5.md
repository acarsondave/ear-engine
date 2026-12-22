# Corpus M5: string-level veto (same seeds as m4)

Branch m5, cut from m4 (c188655). Eval seed 1, 1299 cases, `OMP_NUM_THREADS=3`, 3 workers. m4 numbers re-run on this machine today (`m4-full`), not copied.
Veto = `strings.ts` (`StringVeto`) between the accept model and the verdict; see docs/DECISIONS.md M5.

## Result against the targets

| target | m4 | m5 | met |
|---|---|---|---|
| corpus correct-accept >= 85% | 87.6% | 85.4% | yes (2.2 pts spent) |
| wrong-finger FA <= 5% | 53.7% | **35.2%** | **NO** |
| extra-low-2 FA <= 10% | 87.5% | 0.0% (24 strums) | yes |
| confusable FA <= 1% | 0.8% | 0.3% | yes |
| capo 0-7 accept within 5 pts | 92-98% | 92.3-97.6% (same as m4 +-0.6) | yes |
| LOPO pure accept >= .95 / FA <= .009 | .962/.009 | .962/.009; all .684/.017 (unchanged) | yes |
| latency median <= 160 ms | 114 | 115 (p90 185 -> 264, deferred accepts) | yes |
| CPU <= 25 ms/audio-s | 13.3 | 16.8 | yes |
| learner FA (all learner faults) | 44.0% | 25.0% | n/a |

Wrong-finger <= 5% is not reachable with this approach; best points on the curve below. The fallback (FA <= 10% at accept >= 80%) is not reachable either: the lowest wrong-finger FA measured was 23.1% at 81.1% accept.

## Operating curve (full corpus, one run per row; W/E = veto probability for wrong-note / extra, d = defer level at earlier checkpoints)

| veto thresholds (P) | corpus accept | wrong-finger FA | extra-low-2 FA | confusable FA | wrong-finger ctl accept | latency med/p90 ms |
|---|---|---|---|---|---|---|
| m4 (no veto) | 87.6% | 53.7% | 87.5% | 0.8% | 90.7% | 114/185 |
| W0.9 E0.9 dW0.4 dE0.4 | 86.1% | 36.1% | 33.3% | 0.5% | 89.8% | 115/187 |
| W0.97 E0.6 dW0.5 dE0.25 | 85.7% | 42.6% | 8.3% | 0.8% | 89.8% | 115/189 |
| W0.9 E0.6 dW0.4 dE0.25 | 85.5% | 36.1% | 4.2% | 0.5% | 89.8% | 115/212 |
| W0.75 E0.75 dW0.3 dE0.3 | 85.0% | 31.5% | 16.7% | 0.1% | 88.0% | 115/220 |
| W0.7 E0.5 dW0.3 dE0.2 | 83.7% | 29.6% | 0.0% | 0.1% | 86.1% | 115/269 |
| W0.6 E0.6 dW0.3 dE0.3 | 83.7% | 25.9% | 4.2% | 0.1% | 87.0% | 115/197 |
| W0.9 E0.4 dW0.4 dE0.15 | 82.9% | 34.3% | 0.0% | 0.5% | 86.1% | 116/270 |
| W0.5 E0.5 dW0.2 dE0.2 | 81.1% | 23.1% | 0.0% | 0.1% | 84.3% | 117/271 |
| W0.8 E0.3 dW0.3 dE0.1 | 77.0% | 30.6% | 0.0% | 0.1% | 81.5% | 117/272 |
| **m5 DEFAULT** W0.9 E0.6 (defer .36/.24) | 85.4% | 35.2% | 0.0% | 0.3% | 89.8% | 115/264 |

Rule: `P(wrong note)` or `P(extra)` of any string >= its threshold at checkpoint >= 1 -> `partial` (reason `wrong-string`, `suspectStrings`); at/above the defer level -> wait for the next checkpoint instead of accepting. The shipped default maximises accept with extra-low-2 <= 10%, confusable <= 1%, accept >= 85%. Lowering W buys wrong-finger FA at ~1 pt accept per 3 pts FA and is not worth it on this model: rows below W0.75 lose >= 1.3 pts accept for <= 6 pts FA.
(Thresholds were picked on the eval seed; the model itself was fitted only on seeds 101-102 and checked on 103. Treat the table as an in-sample choice of 2 thresholds.)

## m4 -> m5 per family

| family | accept | false-accept (wrong n) | degraded n:acc |
|:--|:--|:--|:--|
| anchor | 91.7% -> 88.3% | - | - |
| confusable | 77.0% -> 75.3% | 0.8% -> 0.3% | 2:0.0% |
| drill-cp | 87.5% -> 87.3% | 3.1% -> 1.8% | - |
| drill-of | 85.5% -> **79.1%** | 2.5% -> 0.0% | - |
| drill-omc | 85.7% -> **80.6%** | - | - |
| learner | 92.5% -> 92.0% | 44.0% -> 25.0% | 564: 90.4% -> 85.8% |
| real-comp | 74.8% -> 74.8% | - | 377: 28.9% -> 27.3% |
| synth | 92.1% -> 90.9% | - | - |
| ALL | 87.6% -> 85.4% | 9.6% -> 5.3% | 943: 65.6% -> 62.2% |

The drill-of / drill-omc accept loss (5-6 pts) is the veto firing on correct fast/continuous strums (short windows, overlapping notes). It is the main cost of the stage.

## Per-string identification (eval seed 1, learner family, last checkpoint, veto thresholds as shipped)

`node packages/bench/dist/src/corpus/string-lab.js ident --w 0.9 --e 0.6` -> `wrongN 33, wrongTop1 25, wrongFlag 16, wrongFlagAny 20, extraN 21, extraTop1 21, extraFlag 12, cleanN 627, cleanFlag 2`.
- wrong-note strums: top-ranked wrong-note suspect is the truly wrong string 25/33 (76%); flagged above threshold on the right string 16/33 (48%); anything flagged 20/33.
- extra-string strums: top-ranked extra suspect is the truly sounding string 21/21; flagged above threshold 12/21 (57%).
- clean strums falsely flagged: 2/627 (0.3%).
- Held-out per-string AUC of the 15-feature wrong-note model (rows from seeds 101-102 fit, 20% strum holdout): 0.989 virtual / 0.915 real-fault rows (the shipped 25-feature model was only checked at strum level); strum-level at 5% FPR the wrong-note TPR is ~0.68 (cp1-2). Faults on the two lowest strings are almost undetectable (phone high-pass removes the fundamental, partials coincide with the octave strings).

## Tried / rejected

- Rival-voicing pool scoring (alternative route) was not built: m4's contra/nbr features already carry that signal (AUC 0.77/0.83) and the string-level fit supersedes them (strum-level AUC above).
- First model (15 features, no pitch-range terms, hard veto at the accept checkpoint): wrong-finger 54 -> 47% at -1.8 pts accept (W0.9/E0.75, still pre-deferral). Adding unique-partial features + low/mid-string interactions: strum-level TPR at 1% FPR 0.29 -> 0.55.
- Veto with no deferral (cp0 accepts passed unchecked): extra-low-2 87.5 -> 29-42%. Deferral to the next checkpoint when the score is above the defer level fixed it at the cost of p90 latency.
- Untested: GBDT tables, cross-checkpoint score averaging, per-string-index thresholds.

## Full generated report (m5)

## Families

| scenario | cases | ok n | accept | false-rej | unclear | wrong n | false-acc | degr n:acc | lat med/p90 ms | counted/true | str P/R | cpu ms/s |
|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| anchor | 6 | 60 | 88.3% | 6.7% | 5.0% | 0 | - | - | 118/188 | ph 1 | - | 21.9 |
| confusable | 393 | 786 | 75.3% | 15.5% | 9.2% | 784 | 0.3% | 2:0.0% | 115/270 | ph 66 | - | 15.4 |
| drill-cp | 76 | 576 | 87.3% | 10.2% | 2.4% | 224 | 1.8% | - | 117/267 | 1369/576 (ph 8, dup 810) | - | 15.9 |
| drill-of | 64 | 344 | 79.1% | 17.4% | 3.5% | 40 | 0.0% | - | 117/270 | ph 1 | - | 18.7 |
| drill-omc | 108 | 1724 | 80.6% | 15.2% | 4.2% | 0 | - | - | 116/267 | 2372/1724 (ph 5, dup 924) | - | 15.8 |
| learner | 512 | 2256 | 92.0% | 6.0% | 2.0% | 252 | 25.0% | 564:85.8% | 115/217 | ph 194 | 0.09/0.55 | 16.9 |
| real-comp | 18 | 147 | 74.8% | 10.9% | 14.3% | 0 | - | 377:27.3% | 107/179 | 0 ph | - | 19.4 |
| real-solo | 6 | 0 | - | - | - | 0 | - | - | -/- | ph 5 | - | 17.1 |
| synth | 116 | 696 | 90.9% | 7.2% | 1.9% | 0 | - | - | 115/221 | ph 2 | - | 18.7 |
| ALL | 1299 | 6589 | 85.4% | 10.7% | 3.9% | 1300 | 5.3% | 943:62.2% | 115/264 | 3741/2300 (ph 282, dup 1734) | 0.04/0.55 | 16.8 |

## Sub-scenarios

| scenario | cases | ok n | accept | false-rej | unclear | wrong n | false-acc | degr n:acc | lat med/p90 ms | counted/true | str P/R | cpu ms/s |
|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| anchor: legacy-synth | 6 | 60 | 88.3% | 6.7% | 5.0% | 0 | - | - | 118/188 | ph 1 | - | 21.9 |
| confusable: highlight | 92 | 184 | 78.3% | 13.0% | 8.7% | 184 | 0.5% | - | 115/264 | ph 21 | - | 15.9 |
| confusable: other | 301 | 602 | 74.4% | 16.3% | 9.3% | 600 | 0.2% | 2:0.0% | 115/271 | ph 45 | - | 15.2 |
| drill-cp: placements-ring | 24 | 288 | 90.3% | 6.6% | 3.1% | 0 | - | - | 117/270 | 714/288 (ph 0, dup 440) | - | 17.4 |
| drill-cp: placements-silent | 24 | 288 | 84.4% | 13.9% | 1.7% | 0 | - | - | 116/203 | 648/288 (ph 1, dup 370) | - | 16.0 |
| drill-cp: wrong-chord | 28 | 0 | - | - | - | 224 | 1.8% | - | -/- | 7/0 (ph 7, dup 0) | - | 13.8 |
| drill-of: cont | 16 | 96 | 57.3% | 34.4% | 8.3% | 0 | - | - | 118/269 | ph 1 | - | 20.8 |
| drill-of: late | 16 | 56 | 64.3% | 30.4% | 5.4% | 40 | 0.0% | - | 118/273 | 0 ph | - | 21.1 |
| drill-of: palm | 16 | 96 | 90.6% | 8.3% | 1.0% | 0 | - | - | 177/273 | 0 ph | - | 20.5 |
| drill-of: single | 16 | 96 | 97.9% | 2.1% | 0.0% | 0 | - | - | 114/187 | 0 ph | - | 13.5 |
| drill-omc: rate-100 | 20 | 420 | 71.2% | 21.4% | 7.4% | 0 | - | - | 115/269 | 317/420 (ph 0, dup 16) | - | 17.9 |
| drill-omc: rate-20 | 20 | 260 | 83.5% | 15.0% | 1.5% | 0 | - | - | 114/196 | 707/260 (ph 1, dup 463) | - | 13.6 |
| drill-omc: rate-40 | 20 | 260 | 91.5% | 7.3% | 1.2% | 0 | - | - | 118/267 | 510/260 (ph 3, dup 252) | - | 15.5 |
| drill-omc: rate-60 | 20 | 260 | 79.2% | 14.2% | 6.5% | 0 | - | - | 119/271 | 264/260 (ph 0, dup 52) | - | 17.9 |
| drill-omc: rate-80 | 20 | 420 | 77.6% | 18.1% | 4.3% | 0 | - | - | 118/268 | 353/420 (ph 0, dup 25) | - | 17.2 |
| drill-omc: restrum-no-change | 8 | 104 | 99.0% | 1.0% | 0.0% | 0 | - | - | 116/181 | 221/104 (ph 1, dup 116) | - | 17.9 |
| learner: buzz-s0 | 8 | 0 | - | - | - | 0 | - | 24:87.5% | -/- | 0 ph | 0.00/0.00 | 18.9 |
| learner: buzz-s0/ctl | 8 | 24 | 91.7% | 8.3% | 0.0% | 0 | - | - | 125/185 | 0 ph | - | 18.9 |
| learner: buzz-s1 | 8 | 0 | - | - | - | 0 | - | 24:91.7% | -/- | ph 2 | 0.00/0.00 | 19.9 |
| learner: buzz-s1/ctl | 8 | 24 | 79.2% | 20.8% | 0.0% | 0 | - | - | 115/272 | ph 2 | - | 19.9 |
| learner: buzz-s2 | 8 | 0 | - | - | - | 0 | - | 24:100.0% | -/- | 0 ph | 0.35/0.71 | 19.2 |
| learner: buzz-s2/ctl | 8 | 24 | 87.5% | 12.5% | 0.0% | 0 | - | - | 113/179 | 0 ph | - | 19.2 |
| learner: buzz-s3 | 8 | 0 | - | - | - | 0 | - | 24:100.0% | -/- | 0 ph | 0.25/0.50 | 17.5 |
| learner: buzz-s3/ctl | 8 | 24 | 95.8% | 4.2% | 0.0% | 0 | - | - | 179/186 | 0 ph | - | 17.5 |
| learner: buzz-s4 | 8 | 0 | - | - | - | 0 | - | 24:100.0% | -/- | 0 ph | 0.32/0.50 | 19.0 |
| learner: buzz-s4/ctl | 8 | 24 | 100.0% | 0.0% | 0.0% | 0 | - | - | 113/186 | 0 ph | - | 19.0 |
| learner: buzz-s5 | 8 | 0 | - | - | - | 0 | - | 24:100.0% | -/- | 0 ph | 0.54/0.83 | 15.9 |
| learner: buzz-s5/ctl | 8 | 24 | 95.8% | 4.2% | 0.0% | 0 | - | - | 114/183 | 0 ph | - | 15.9 |
| learner: capo-0 | 28 | 168 | 92.3% | 4.2% | 3.6% | 0 | - | - | 115/267 | 0 ph | - | 16.5 |
| learner: capo-1 | 28 | 168 | 94.6% | 4.2% | 1.2% | 0 | - | - | 114/184 | 0 ph | - | 17.2 |
| learner: capo-2 | 28 | 168 | 97.6% | 1.8% | 0.6% | 0 | - | - | 115/187 | 0 ph | - | 16.1 |
| learner: capo-3 | 28 | 168 | 94.0% | 4.2% | 1.8% | 0 | - | - | 113/184 | 0 ph | - | 18.0 |
| learner: capo-4 | 28 | 168 | 95.8% | 2.4% | 1.8% | 0 | - | - | 115/187 | 0 ph | - | 17.6 |
| learner: capo-5 | 28 | 168 | 94.0% | 4.8% | 1.2% | 0 | - | - | 115/272 | 0 ph | - | 17.9 |
| learner: capo-6 | 28 | 168 | 95.8% | 2.4% | 1.8% | 0 | - | - | 114/267 | ph 1 | - | 15.9 |
| learner: capo-7 | 28 | 168 | 93.5% | 5.4% | 1.2% | 0 | - | - | 114/264 | ph 1 | - | 15.9 |
| learner: capo-forgotten | 8 | 0 | - | - | - | 24 | 0.0% | - | -/- | 0 ph | - | 11.1 |
| learner: capo-forgotten/ctl | 8 | 0 | - | - | - | 24 | 0.0% | - | -/- | 0 ph | - | 11.1 |
| learner: dead-s0 | 4 | 0 | - | - | - | 0 | - | 12:91.7% | -/- | 0 ph | 0.00/0.00 | 20.1 |
| learner: dead-s0/ctl | 4 | 12 | 91.7% | 8.3% | 0.0% | 0 | - | - | 111/180 | 0 ph | - | 20.1 |
| learner: dead-s1 | 4 | 0 | - | - | - | 0 | - | 12:91.7% | -/- | 0 ph | 0.29/0.58 | 17.1 |
| learner: dead-s1/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 181/272 | 0 ph | - | 17.1 |
| learner: dead-s2 | 4 | 0 | - | - | - | 0 | - | 12:83.3% | -/- | 0 ph | 0.11/0.08 | 15.5 |
| learner: dead-s2/ctl | 4 | 12 | 75.0% | 8.3% | 16.7% | 0 | - | - | 114/265 | 0 ph | - | 15.5 |
| learner: dead-s3 | 4 | 0 | - | - | - | 0 | - | 12:83.3% | -/- | 0 ph | 0.63/1.00 | 17.0 |
| learner: dead-s3/ctl | 4 | 12 | 91.7% | 8.3% | 0.0% | 0 | - | - | 114/181 | 0 ph | - | 17.0 |
| learner: dead-s4 | 4 | 0 | - | - | - | 0 | - | 12:91.7% | -/- | 0 ph | 0.43/1.00 | 18.5 |
| learner: dead-s4/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 114/180 | 0 ph | - | 18.5 |
| learner: dead-s5 | 4 | 0 | - | - | - | 0 | - | 12:83.3% | -/- | 0 ph | 0.42/0.92 | 15.4 |
| learner: dead-s5/ctl | 4 | 12 | 41.7% | 25.0% | 33.3% | 0 | - | - | 119/181 | 0 ph | - | 15.4 |
| learner: extra-low-1 | 20 | 0 | - | - | - | 0 | - | 60:58.3% | -/- | 0 ph | - | 16.4 |
| learner: extra-low-1/ctl | 20 | 60 | 96.7% | 3.3% | 0.0% | 0 | - | - | 115/217 | 0 ph | - | 16.4 |
| learner: extra-low-2 | 8 | 0 | - | - | - | 24 | 0.0% | - | -/- | 0 ph | - | 15.2 |
| learner: extra-low-2/ctl | 8 | 24 | 95.8% | 4.2% | 0.0% | 0 | - | - | 117/271 | 0 ph | - | 15.2 |
| learner: mute-s0 | 12 | 0 | - | - | - | 0 | - | 36:97.2% | -/- | ph 2 | 0.00/0.00 | 17.5 |
| learner: mute-s0/ctl | 12 | 36 | 91.7% | 8.3% | 0.0% | 0 | - | - | 119/191 | ph 2 | - | 17.5 |
| learner: mute-s1 | 12 | 0 | - | - | - | 0 | - | 36:86.1% | -/- | 0 ph | 0.26/0.39 | 18.2 |
| learner: mute-s1/ctl | 12 | 36 | 86.1% | 13.9% | 0.0% | 0 | - | - | 114/194 | 0 ph | - | 18.2 |
| learner: mute-s2 | 12 | 0 | - | - | - | 0 | - | 36:72.2% | -/- | 0 ph | 0.21/0.19 | 17.0 |
| learner: mute-s2/ctl | 12 | 36 | 75.0% | 22.2% | 2.8% | 0 | - | - | 117/267 | 0 ph | - | 17.0 |
| learner: mute-s3 | 12 | 0 | - | - | - | 24 | 75.0% | 12:100.0% | -/- | ph 57 | 0.46/1.00 | 16.8 |
| learner: mute-s3/ctl | 12 | 36 | 86.1% | 2.8% | 11.1% | 0 | - | - | 116/265 | ph 57 | - | 16.8 |
| learner: mute-s4 | 12 | 0 | - | - | - | 12 | 16.7% | 24:62.5% | -/- | ph 6 | 0.48/0.97 | 16.2 |
| learner: mute-s4/ctl | 12 | 36 | 72.2% | 22.2% | 5.6% | 0 | - | - | 121/186 | ph 6 | - | 16.2 |
| learner: mute-s5 | 12 | 0 | - | - | - | 12 | 16.7% | 24:87.5% | -/- | ph 3 | 0.55/1.00 | 15.3 |
| learner: mute-s5/ctl | 12 | 36 | 88.9% | 11.1% | 0.0% | 0 | - | - | 174/273 | ph 3 | - | 15.3 |
| learner: no-barre-buzz | 4 | 0 | - | - | - | 0 | - | 12:83.3% | -/- | 0 ph | 0.54/0.42 | 18.2 |
| learner: no-barre-buzz/ctl | 4 | 12 | 91.7% | 8.3% | 0.0% | 0 | - | - | 115/272 | 0 ph | - | 18.2 |
| learner: no-barre-mute | 4 | 0 | - | - | - | 0 | - | 12:83.3% | -/- | 0 ph | 0.96/0.69 | 15.2 |
| learner: no-barre-mute/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 118/185 | 0 ph | - | 15.2 |
| learner: no-barre-open | 8 | 0 | - | - | - | 24 | 12.5% | - | -/- | ph 6 | 0.67/0.53 | 16.2 |
| learner: no-barre-open/ctl | 8 | 24 | 100.0% | 0.0% | 0.0% | 0 | - | - | 146/264 | ph 6 | - | 16.2 |
| learner: tune-all+10 | 4 | 12 | 41.7% | 41.7% | 16.7% | 0 | - | - | 178/271 | ph 2 | - | 14.3 |
| learner: tune-all+10/ctl | 4 | 12 | 50.0% | 25.0% | 25.0% | 0 | - | - | 274/275 | ph 2 | - | 14.3 |
| learner: tune-all+20 | 8 | 24 | 87.5% | 8.3% | 4.2% | 0 | - | - | 112/182 | ph 1 | - | 18.4 |
| learner: tune-all+20/ctl | 8 | 24 | 91.7% | 8.3% | 0.0% | 0 | - | - | 113/180 | ph 1 | - | 18.4 |
| learner: tune-all+35 | 4 | 0 | - | - | - | 0 | - | 12:91.7% | -/- | 0 ph | - | 17.3 |
| learner: tune-all+35/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 118/181 | 0 ph | - | 17.3 |
| learner: tune-all-10 | 4 | 12 | 91.7% | 0.0% | 8.3% | 0 | - | - | 120/183 | 0 ph | - | 12.0 |
| learner: tune-all-10/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 115/264 | 0 ph | - | 12.0 |
| learner: tune-all-20 | 8 | 24 | 91.7% | 8.3% | 0.0% | 0 | - | - | 173/186 | 0 ph | - | 19.8 |
| learner: tune-all-20/ctl | 8 | 24 | 87.5% | 12.5% | 0.0% | 0 | - | - | 131/185 | 0 ph | - | 19.8 |
| learner: tune-all-35 | 4 | 0 | - | - | - | 0 | - | 12:91.7% | -/- | 0 ph | - | 16.3 |
| learner: tune-all-35/ctl | 4 | 12 | 100.0% | 0.0% | 0.0% | 0 | - | - | 111/118 | 0 ph | - | 16.3 |
| learner: tune-one-30 | 24 | 0 | - | - | - | 0 | - | 72:90.3% | -/- | 0 ph | - | 17.3 |
| learner: tune-one-30/ctl | 24 | 72 | 84.7% | 13.9% | 1.4% | 0 | - | - | 114/186 | 0 ph | - | 17.3 |
| learner: wrong-finger | 36 | 0 | - | - | - | 108 | 35.2% | - | -/- | ph 113 | 0.38/0.62 | 16.7 |
| learner: wrong-finger/ctl | 36 | 108 | 89.8% | 7.4% | 2.8% | 0 | - | - | 115/271 | ph 113 | - | 16.7 |
| real-comp: phone-snr10 | 6 | 51 | 60.8% | 13.7% | 25.5% | 0 | - | 136:19.1% | 109/186 | 0 ph | - | 20.3 |
| real-comp: phone-typical | 6 | 18 | 88.9% | 5.6% | 5.6% | 0 | - | 116:42.2% | 107/176 | 0 ph | - | 19.7 |
| real-comp: unprocessed | 6 | 78 | 80.8% | 10.3% | 9.0% | 0 | - | 125:22.4% | 106/172 | 0 ph | - | 18.2 |
| synth: clean | 24 | 144 | 94.4% | 4.9% | 0.7% | 0 | - | - | 112/182 | 0 ph | - | 20.9 |
| synth: room | 20 | 120 | 88.3% | 8.3% | 3.3% | 0 | - | - | 115/270 | 0 ph | - | 16.3 |
| synth: snr10 | 24 | 144 | 90.3% | 6.9% | 2.8% | 0 | - | - | 116/223 | ph 1 | - | 20.8 |
| synth: snr20 | 24 | 144 | 92.4% | 5.6% | 2.1% | 0 | - | - | 115/186 | ph 1 | - | 17.7 |
| synth: snr30 | 24 | 144 | 88.9% | 10.4% | 0.7% | 0 | - | - | 116/264 | 0 ph | - | 17.3 |

## Confusable false accepts (played -> target)

| played->target | accepted/n |
|:---|---:|
| A7->C | 1/1 |
| G->G5 | 1/4 |

## Lowest accept rate of the correct chord, confusable set (per target)

| target | accepted/n |
|:---|---:|
| C5 | 9/28 |
| Cadd9 | 9/28 |
| D5 | 12/28 |
| Esus4 | 12/27 |
| A5 | 14/28 |
| Em | 17/34 |
| G5 | 16/28 |
| Fmaj7 | 17/28 |
| A7 | 18/28 |
| E5 | 18/28 |

## Worst 10 failures (one per case)

Reproduce one with `node packages/bench/dist/src/corpus/run.js --seed 1 --case <id> [--dump-wav dir]`.

| # | kind | case id | seed | t (s) | conf | what |
|:---|:---|:---|---:|---:|---:|:---|
| 1 | false-accept | `learner/wrong-finger/E#r1` | 68661675 | 2.77 | 0.91 | played E (string 2 fretted -1 semitone) vs target E: accepted |
| 2 | false-accept | `learner/wrong-finger/G#r2` | 2506215856 | 3.08 | 0.90 | played G (string 1 fretted +1 semitone) vs target G: accepted |
| 3 | false-accept | `learner/wrong-finger/A#r2` | 707518746 | 6.33 | 0.89 | played A (string 2 fretted +1 semitone) vs target A: accepted |
| 4 | false-accept | `learner/wrong-finger/D#r2` | 4219622699 | 6.53 | 0.86 | played D (string 3 fretted +1 semitone) vs target D: accepted |
| 5 | false-accept | `learner/wrong-finger/G#r1` | 2522995449 | 6.11 | 0.86 | played G (string 4 fretted +1 semitone) vs target G: accepted |
| 6 | false-accept | `learner/wrong-finger/Am#r1` | 2528421586 | 2.61 | 0.85 | played Am (string 2 fretted +1 semitone) vs target Am: accepted |
| 7 | false-accept | `learner/wrong-finger/Em#r1` | 3187676158 | 10.38 | 0.85 | played Em (string 2 fretted +1 semitone) vs target Em: accepted |
| 8 | false-accept | `learner/wrong-finger/D#r1` | 4202844854 | 9.97 | 0.85 | played D (string 3 fretted +1 semitone) vs target D: accepted |
| 9 | false-accept | `learner/wrong-finger/G` | 2965256297 | 10.40 | 0.85 | played G (string 6 fretted -1 semitone) vs target G: accepted |
| 10 | false-accept | `learner/wrong-finger/G#r3` | 2489442271 | 6.45 | 0.84 | played G (string 1 fretted +1 semitone) vs target G: accepted |

## Refit
1. For each base seed 101, 102 and 103: `node packages/bench/dist/src/corpus/string-lab.js collect --base 101 --reps 1 --aug --family synth,learner,confusable,drill-cp,drill-of,drill-omc,anchor --out rows-101.jsonl` (one thread, about 8 minutes each). Seed 103 is held out.
2. Fit the logistic models on the rows (L2, standardised, positives weighted x4; the feature order is `f[]` in `strings.ts`) and paste the weights into `strings-model.ts`.
3. Try thresholds without editing code: `EAR_VETO_MODEL=m.json EAR_VETO_W=.9 EAR_VETO_E=.6 EAR_VETO_DW=.4 EAR_VETO_DE=.25 node packages/bench/dist/src/corpus/run.js --factory <path to veto-factory.js>`. `m.json` replaces the whole model, so it needs `moved` as well as `wrong` and `extra`: without it the moved-note check is silently off. Copy the shipped array, or refit it with `scripts/moved-note`.
