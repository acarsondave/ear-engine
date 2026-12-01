# HANDOFF: chords-1 (verifier for Coached drills)

Browser-safe (nothing from node:; covered by the core-import-graph test).

```ts
import { ChordVerifier, targetFromName, VERIFY_MODELS } from 'ear-engine';
const pool = ['A','Am','C','D','Dm','E','Em','G','F'].map((n) => targetFromName(n, { anyVoicing: true }));
const v = new ChordVerifier({ sampleRate: ctx.sampleRate, target: pool[7], pool });
// per audio chunk (Float32Array, ANY length, ANY sample rate):
for (const e of v.push(chunk)) { /* e.type 'strum' | 'verdict' */ }
v.flush();            // end of stream
v.setTarget(t);       // drill moved on (null = just report strums)
```
- Verdict: `verdict` accept|partial|reject|unclear, `confidence`, `reason`, `latencySec`, `onsetTime`/`time` (stream s), `strings[{midi,status ok|weak|missing,presence}]`, `missing`, `source` strike|sustain, `changeAt` (s, strike time; null for sustain).
- Abstain: `unclear` = too quiet/short/ambiguous; never treat as wrong. Reject only when sure.
- `pool` (rivals) enables accept on weaker evidence while rejecting rivals; give it the drill's chord set.
- Fast strums share the previous strike's window; a ringing chord with no strike is judged after 0.5 s (`source:'sustain'`).
- Do not trust `missing` strictly (P/R 0.42/0.65).
- Numbers: README. Honest eval: `node packages/bench/dist/src/lopo.js`. Refit: `verify-bench.js fit` (contaminates GuitarSet scores).
- DF baseline needs `scripts/bundle-df.sh` (reads daily-fret, read-only).
