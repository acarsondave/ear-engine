# Contributing

Welcome. This project exists so that more people can make music detection better *and know whether it got better*.

## Ground rules
1. **Measure, don't guess.** Behaviour changes need a before/after from `npm run bench` (or a new fixture + test). Report regressions next to gains.
2. **Be honest about evidence.** Say whether a result is synthetic or from real recordings. Don't claim "works for guitar" from tones. Don't invent numbers.
3. **Preserve uncertainty.** Events carry `confidence` + `confidenceKind`; abstaining (`AbstainEvent`, `abstain` on frames) is a valid answer. Don't round away continuous information (cents contours) without saying so.
4. **Keep the core small.** `ear-engine` core has zero runtime dependencies and no DOM/Node APIs outside `src/node.ts` and `src/cli.ts`. Heavy things (ONNX runtimes) are optional peers.
5. **Licences.** Only add code/models/data you may redistribute under a compatible licence; record source, commit/version and SHA256 in NOTICE / fixtures/PROVENANCE.md. No private recordings. No large files (fixtures should stay a few hundred KB).

## CI runs locally
GitHub Actions is intentionally **not** used for now (billing-locked, and we avoid costly GitHub features). Run the full gate yourself before pushing:
```
npm run ci      # build + typecheck + unit tests + bench (M0 fixtures; GuitarSet rows if the data is fetched)
```
Plain `git push` is fine. Do not add workflows. For the GuitarSet rows run `python3 scripts/fetch-guitarset.py` once (~180 MB, outside git, checksummed, CC BY 4.0).
Tuning rule: choose parameters on the dev split (players 00-02) only; look at the held-out split (03-05) once per frozen candidate and report it even if worse.

## Setup
```
nvm use 20      # Node >= 20
npm install
npm test        # builds + runs node:test (needs onnxruntime-node, installed as devDependency)
npm run bench
```

## Adding a fixture
Short (≤ 10 s), mono, lawful, with reference notes and provenance. Add it to `fixtures/manifest.json`
(`scripts/build-fixtures.py` shows the format), regenerate golden output only if the parity target should change, and
say in the PR where the labels came from and how reliable they are.

## Pull requests
Small and focused. Include: what changed, which tests/bench rows moved, known failure modes. Code style: strict TypeScript, no `any`
without a comment, comments explain *why*.
