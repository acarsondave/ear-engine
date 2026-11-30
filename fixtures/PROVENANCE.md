# Fixture provenance

Tiny excerpts only (9 files, ~0.6 MB, mono, 22 050 Hz, 16-bit PCM). Rebuilt by `scripts/build-fixtures.py`
from the research workspace; `manifest.json` carries per-file SHA256 and the reference notes.

| Files | Source | Licence |
|---|---|---|
| `guitar-*.wav` (8): first 2.2 s of single-note slots, electric guitar, DI and mic'd-amp views | **Guitar-TECHS** — Pedroza, Abreu, Corey, Roman, ICASSP 2025, Zenodo record 14963133, players P1/P2 single-note sets | CC BY 4.0 |
| `vocal-vocadito10-0-8s.wav`: first 8 s of track 10, annotator A1 notes | **Vocadito** — Bittner, Pasalo, Bosch, Meseguer Brocal, Rubinstein, 2021, Zenodo record 5578807 | CC BY 4.0 |

Changes made: channel/crop to the first seconds, resampled to 22 050 Hz, re-encoded to PCM16. Reference
notes in `manifest.json` are derived from the datasets' MIDI / annotation CSVs (vocal midi converted from Hz).

Caveats that travel with the labels:
- Guitar-TECHS warns its MIDI can be misaligned by up to ~100 ms; guitar onsets are indicative, offsets are the crop end (not labels).
- Vocadito notes are human-corrected pYIN/Tony output by one annotator; segmentation is subjective.
- Real instruments in these files: one electric guitar player pair, one singer. NOT synthetic. Synthetic tests (tones, Karplus-Strong) live in test/ and are generated in code.

`golden-basic-pitch.json` is the output of Spotify's Python Basic Pitch (commit fa5997af…, ONNX Runtime 1.20.1) on these
fixtures, used as the parity target for the TypeScript decoder. Regenerate with `scripts/make-golden.py`.
