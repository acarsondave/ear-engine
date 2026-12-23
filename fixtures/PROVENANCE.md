# Fixture provenance

Tiny excerpts only (9 files, ~0.6 MB, mono, 22 050 Hz, 16-bit PCM). Rebuilt by `scripts/build-fixtures.py`
from the research workspace; `manifest.json` carries per-file SHA256 and the reference notes. The clips in `notes/`
have their own section below.

| Files | Source | Licence |
|---|---|---|
| `guitar-*.wav` (8): first 2.2 s of single-note slots, electric guitar, DI and mic'd-amp views | **Guitar-TECHS**: Pedroza, Abreu, Corey, Roman, ICASSP 2025, Zenodo record 14963133, players P1/P2 single-note sets | CC BY 4.0 |
| `vocal-vocadito10-0-8s.wav`: first 8 s of track 10, annotator A1 notes | **Vocadito**: Bittner, Pasalo, Bosch, Meseguer Brocal, Rubinstein, 2021, Zenodo record 5578807 | CC BY 4.0 |

Changes made: channel/crop to the first seconds, resampled to 22 050 Hz, re-encoded to PCM16. Reference
notes in `manifest.json` are derived from the datasets' MIDI / annotation CSVs (vocal midi converted from Hz).

Caveats that travel with the labels:
- Guitar-TECHS warns its MIDI can be misaligned by up to ~100 ms; guitar onsets are indicative, offsets are the crop end (not labels).
- Vocadito notes are human-corrected pYIN/Tony output by one annotator; segmentation is subjective.
- Real instruments in these files: one electric guitar player pair, one singer. NOT synthetic. Synthetic tests (tones, Karplus-Strong) live in test/ and are generated in code.

`golden-basic-pitch.json` is the output of Spotify's Python Basic Pitch (commit fa5997af…, ONNX Runtime 1.20.1) on these
fixtures, used as the parity target for the TypeScript decoder. Regenerate with `scripts/make-golden.py`.

## Playing clips for the note listener (`notes/`)
Seven clips, 0.9 to 3.4 s each, ~0.6 MB together, mono, 22 050 Hz, 16-bit PCM. Rebuilt by `scripts/build-note-clips.py`.
`notes/notes.json` says which file and which seconds each clip is, and what was played.

| Files | Source | Licence |
|---|---|---|
| `scale-room.wav`, `scale-soft.wav`: three notes of a scale, head-mounted microphone in a room | **Guitar-TECHS** (as above), player P2 scales | CC BY 4.0 |
| `twice.wav`, `bend.wav`, `vibrato.wav`: the same note picked twice, a bend, a shaken note, mic'd amp | **Guitar-TECHS**, player P1 scales and techniques | CC BY 4.0 |
| `fast.wav`: four notes 0.15 to 0.18 s apart, microphone in front of an acoustic guitar | **GuitarSet**: Xi, Bittner, Pauwels, Ye, Bello, ISMIR 2018, Zenodo record 3371780, player 01 solo | CC BY 4.0 |
| `talk.wav`: one sentence read aloud, no guitar | **Mini LibriSpeech** dev-clean-2, OpenSLR 31, from LibriSpeech: Panayotov, Chen, Povey, Khudanpur, ICASSP 2015, speaker 1272 | CC BY 4.0 |

Changes made: cropped, mixed to mono, resampled to 22 050 Hz, re-encoded to PCM16. The notes come from the datasets'
labels. The times were moved to where the note starts in the sound, because Guitar-TECHS labels can be off by up to 100 ms.

## GuitarSet subset (not in git)
Source: https://zenodo.org/records/3371780 (Xi, Bittner, Pauwels, Ye, Bello, "GuitarSet: a dataset for guitar transcription", ISMIR 2018). Licence CC BY 4.0, no registration. 
Fetched by `scripts/fetch-guitarset.py` with HTTP Range reads of `audio_mono-mic.zip` (md5 275966d6610ac34999b58426beb119c3) and `annotation.zip` (md5 b39b78e63d3446f2e54ddb7a54df9b10); 12 excerpts per player (players 00-05; dev = 00-02, held-out = 03-05), stored under `~/.cache/ear-engine-data/guitarset` (override `EAR_ENGINE_DATA`), per-file sha256 in `subset.json`. Annotations compacted to notes (all strings) + instructed/performed chords. Reference notes come from the hexaphonic pickup annotation; chord truth used in the bench is the *instructed* annotation.
