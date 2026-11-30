# HANDOFF — ear-engine M0 (30 Nov 2026)
Repo: github.com/acarsondave/ear-engine (public, Apache-2.0). Local: /root/projects/ear-engine. Owner release: PROJECT-MODE.json `owner_release_2026_11_30` (engine yes; game NO; no spend/training).

## State
- 22 node:test tests pass locally (Node 26.12 — Node 20 NOT run locally); includes parity of TS decoder vs pinned Python Basic Pitch on 9 fixtures.
- GitHub Actions did NOT run: "account is locked due to a billing issue" (run 46496444923). Fix the account billing, re-run; workflow is .github/workflows/ci.yml (Node 20, CI=1 makes missing onnxruntime a failure). Fresh clone + `npm ci` + `npm test` passes locally.
- Bench: `npm run bench` → packages/bench/results/latest.json (gitignored). 9 fixtures = tripwire only.

## Layout
packages/ear-engine/src: events.ts, music.ts, pitch/{yin,segmenter,onset,stream}.ts, checks.ts, audio/{wav,resample}.ts, transcribe/{decode,basic-pitch}.ts, node.ts, cli.ts. fixtures/ (CC BY 4.0 excerpts, PROVENANCE.md, golden-basic-pitch.json). scripts/*.py regenerate fixtures/golden from the research E1 workspace (needs its venv).

## Known gaps (also in README)
Basic Pitch adds octave/harmonic notes on single guitar notes; contour +33c bias unfixed by default (`contourOffsetBins:-1` experimental); YIN is monophonic only; no chords, no browser runtime, no held-out split, own resampler != librosa.

## Next
1. Daily Fret adoption (do not edit DF until owner OKs): first swap DF `audio/tuning.ts` math + new pitch-check logic (lib/intervalEar.ts, lib/noteFinder.ts, components/practice/NoteFinder/IntervalEar/Tuner) onto `checkPitch`/`TargetHoldTracker`; then `audio/pitch.ts PitchDetector` -> `YinPitchTracker` behind a flag, A/B on DF's own recordings; chords.ts/chromagram.ts later (M1).
2. M1: held-out split, onsets (spectral flux), onnxruntime-web, chord recognition with abstain.
