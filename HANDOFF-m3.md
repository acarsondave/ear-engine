# HANDOFF m3 (branch m3-chords, no merge to main)

Outcome: investigation + tooling; **no accuracy gain shipped**. LOPO numbers equal chords-2
(pure 0.962/min 0.882 FA 0.009; all 0.684/min 0.423 FA 0.017; open 0.713/FA 0.001). See DECISIONS "M3".

API changes (all backward compatible, defaults bit-identical):
- `StrumListener` now lives in `chords/listener.ts`; still exported from `verify.ts` / index.
- `SalienceParams.ringGamma` (default 0 = off): pre-strike spectral subtraction. Worse under LOPO; leave 0.
- No new per-string fields on verdicts: per-string P/R did not beat the existing `missing`/`strings[].presence`.

Tooling: `scripts/hex-strings.py` (GuitarSet hexaphonic -> strings.json, outside git);
`bench/diag.ts` (verdicts x hex truth), `bench/exp.ts` (one-line LOPO configs; env TRAIN, LISTENER, LABEL),
`bench/string-eval.ts` (per-string P/R), `lopo.ts trainOn:'ext'`, `Item.ext`.

Key finding: comping misses are mostly strums that pluck 7th/9th/6th tones under a plain-triad label.
Next: label-clean corpus (m3-corpus) and a policy decision on whether Am7 may satisfy an Am target.
