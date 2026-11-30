# ear-engine real-time track (tag realtime-3, on main)
- src/pitch/tracker.ts: PitchTracker (FFT autocorr, MPM default / YIN, abstain, stateless octave guard, any chunk size, reused frame object), presets TRACKER_PRESETS.guitar|voice. fft.ts. Core entry browser-safe (test walks import graph); node stuff in ear-engine/node.
- checks.ts: CHECK_PROFILES voice|guitar, TargetHoldTracker graceSec, checkSungInterval (octave 'exact'|'direction'|'register-free', direction + wrong-octave reasons).
- TS is erasable-syntax-only so consumers can vendor it.
- Bench: packages/realtime-bench (npm run measure -w ...), results/realtime.json. Measured: window 46.4 ms, hop 11.6 ms, first correct frame median 29.6 ms (max 41.2), 3 consecutive 52.8 ms; CPU 0.062 ms/frame (DF YIN 0.244).
- Real data: guitar P1 voiced 79.8% vs DF 69.9%; voice vocadito ok 95.2% vs 87.9%, gross 1.9% vs 7.2%. Only a few real files; synthetic is not recordings.
- Limits: one pitch at a time; voice hold check recalled 3/6 real notes (rest glide >100 c), 0 false accepts at +-1 st/+-1 oct, n=6 only; voice profile untuned; octave guard verified on synthetic only (DF adapter runs it off).
- CI is local: npm run ci (35 tests). No workflows.
