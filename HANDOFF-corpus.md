# HANDOFF: chord-drill corpus (branch m3-corpus)

New: `packages/bench/src/corpus/*` (+ `test/corpus.test.ts`, 2 scripts in bench package.json, `docs/corpus-baseline.md`). `packages/ear-engine/src` untouched.

## Run
    npm run build
    OMP_NUM_THREADS=3 node packages/bench/dist/src/corpus/run.js --quick        # 82 cases, ~20 s
    OMP_NUM_THREADS=3 node packages/bench/dist/src/corpus/run.js --md docs/corpus-baseline.md --label "<version>"   # 1115 cases, ~4 min
Flags: `--seed N` (base seed), `--reps N`, `--family a,b`, `--case <id substring>` (e.g. `'learner/mute-s2/k0'`, replicate `#r2`), `--list`, `--dump-wav dir` (wav + truth json), `--out file.json`, `--workers <=3`, `--factory mod.js` (module exporting `factory({sampleRate,target,pool})`; default = public `ChordVerifier` of the checked-out ear-engine).

## Layout
dsp (FFT, biquads, noise) / synth (Karplus-Strong + dispersion, pick comb, steel/nylon, body IR, buzz/muted/dead) / phone (room IR, noise types at SNR, HP, spectral gate, AGC, clip) / players (shapes + learner faults) / scenarios (catalogue + builders; seed = hash(id, base seed)) / real (GuitarSet through the phone chain) / score (events -> per-strum outcomes) / report / run.

## Caveats
- Simulator, not calibrated. `anchor` family = old synth on which weights were fitted (98% accept): use it to catch harness regressions.
- Real-comp rows are contaminated by the shipped weights (fitted on GuitarSet). No other dataset was downloaded (none verified free + small enough in this session); GuitarSet is CC BY 4.0, read from the data dir, never committed.
- Truth classes (ok / degraded / wrong) are defined in score.ts; changing them changes every number.
