# HANDOFF-accuracy (branch m1-accuracy, pushed, not merged)
Run: `python3 scripts/fetch-guitarset.py` (~180 MB, outside git) then `npm run ci` (build+typecheck+tests+bench, ~45 s). No GitHub Actions.
Held-out (players 03-05, scored only): note F1 0.730 -> 0.755 with `profile:'guitar'`; onset F1 0.839 -> 0.872; contour bias +25 c -> -1 c; chords 0.538 frame acc (dev 0.751, so dev is optimistic).
New: `transcribe/refine.ts` (partial suppression, sub-bin contour), `onset/spectral-flux.ts`, `chords/chords.ts` (+CLI `ear-engine chords`, `--profile`), bench `guitarset.ts` + `tune-*.ts` (dev-only sweeps; --heldout only for frozen configs), `docs/DECISIONS.md`.
Daily Fret: use `chordsFromNotes(notes, dur)`; events have `label|null`, `confidence`, `abstain`, `alternatives` (drills should accept alternatives and treat abstain as "retry", not wrong). Do not edit DF until owner OKs.
Open: onnxruntime-web, quiet same-pitch reattack wiring (flux finds them synthetically only), chord generalisation (try posteriorgram chroma, beat alignment), hdim7/dim/aug, held-out offsets (F1 0.55).
Gotcha: main's node_modules vanished once; `npm ci` in the worktree.
