# Fitting the chord models

`ChordVerifier` uses three small sets of fitted weights. You only need this page if you change the features they are fitted on.

Run `npm run build` first. The synthetic test set has numbered seeds: seed 1 is for scoring only, 101 and 102 are for fitting, and 103 is for checking a fit.

## Is the whole chord right?

The weights are in `packages/ear-engine/src/chords/verify-model.ts`.

`pc` judges by note names alone. Fit it on the synthetic guitars and the GuitarSet players:

```sh
node packages/bench/dist/src/verify-bench.js fit
```

`voicing` judges a known shape. The command above overwrites it with a weaker fit, so fit it again afterwards and paste the two `voicing` arrays from `m.json` into `verify-model.ts`:

```sh
node packages/bench/dist/src/corpus/train-fit.js fit --bases 101,102 --near 20 --oldw 20 --out m.json
```

## Is one string wrong?

The weights are in `packages/ear-engine/src/chords/strings-model.ts`.

1. Collect rows for seeds 101, 102 and 103. Each takes several minutes.

   ```sh
   node packages/bench/dist/src/corpus/string-lab.js collect --base 101 --reps 1 --aug \
     --family synth,learner,confusable,drill-cp,drill-of,drill-omc,anchor --out rows-101.jsonl
   ```

2. Fit a logistic model on the rows of 101 and 102, with L2, standardised features and positives weighted four times. The order of the features is `f[]` in `strings.ts`. Check it on 103 and paste the weights into `strings-model.ts`.

The `moved` weights in the same file come from `scripts/moved-note`.

## Check the result

```sh
npm run corpus -w ear-engine-bench
```

This scores about 1,300 cases with seed 1 and prints the results by kind of case. Then run `node packages/bench/dist/src/lopo.js` for the real recordings, as described in [BENCHMARKS.md](BENCHMARKS.md).
