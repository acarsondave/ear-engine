# HANDOFF m5 (string-level veto)
State: branch m5 from m4 (c188655). Veto on by default for voiced targets. Details: docs/corpus-m5.md, DECISIONS M5.
Result vs m4: extra-low-2 87.5->0%, learner FA 44->25%, accept 87.6->85.4%, wrong-finger FA 53.7->35.2% (target 5% NOT met).

Code: packages/ear-engine/src/chords/{strings.ts (StringVeto), strings-model.ts (fitted weights)}; verify.ts StrumDecider.accept()/vetoed();
`VerifyOptions.stringVeto` ({wrongAt,extraAt,deferWrongAt,deferExtraAt} | false); verdict `reason:'wrong-string'` + `suspectStrings`.
Bench: corpus/string-lab.ts (collect rows / ident), corpus/veto-factory.ts (env EAR_VETO_{W,E,DW,DE,MODEL}, EAR_VETO=off).

Refit: for b in 101 102 103: `string-lab.js collect --base $b --reps 1 --aug --family synth,learner,confusable,drill-cp,drill-of,drill-omc,anchor --out rows-$b.jsonl`
(1 thread each, ~8 min); fit logistic (L2, standardised, pos x4; wrong features from rows + low/mid/interaction terms, see strings.ts f[]); paste weights into strings-model.ts.
Sweep: `EAR_VETO_MODEL=m.json EAR_VETO_W=.9 EAR_VETO_E=.6 EAR_VETO_DW=.4 EAR_VETO_DE=.25 run.js --factory .../veto-factory.js`.
Per-string ident: `string-lab.js ident --w .9 --e .6`.

Open: low-string faults are nearly invisible (phone high-pass); false vetoes cost drill-of/omc 5-6 pts; Daily Fret adapter patch not updated
(it does not pass a voicing for pc targets, so the veto is inactive there). Untried: GBDT, cross-checkpoint averaging.
