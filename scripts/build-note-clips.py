#!/usr/bin/env python3
"""Rebuild fixtures/notes/ (NOT run in CI; the clips are committed).

Needs ffmpeg, the Guitar-TECHS zips (Zenodo 14963133), GuitarSet's audio_mono-mic (scripts/fetch-guitarset.py) and
Mini LibriSpeech dev-clean-2 (OpenSLR 31).
  GUITAR_TECHS=/path/to/zips GUITARSET=/path/to/audio SPEECH=/path/to/dev-clean-2 python scripts/build-note-clips.py
All are CC BY 4.0 (see fixtures/PROVENANCE.md). Clips: mono, 22050 Hz, PCM16. fixtures/notes/notes.json says where each
comes from and what was played: [seconds into the clip, MIDI note].
"""
import json, os, pathlib, subprocess, tempfile, zipfile

OUT = pathlib.Path(__file__).resolve().parent.parent / "fixtures" / "notes"
FOLDERS = {"guitarset": "GUITARSET", "speech": "SPEECH"}


def cut(src, start, end, dst):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-ss", str(start), "-to", str(end), "-ac", "1", "-ar", "22050", "-c:a", "pcm_s16le", "-bitexact", dst], check=True)


for c in json.loads((OUT / "notes.json").read_text()):
    dst, (top, rest) = OUT / c["file"], c["source"].split("/", 1)
    if top in FOLDERS:
        cut(pathlib.Path(os.environ[FOLDERS[top]]) / rest, c["from"], c["to"], dst)
    else:
        with zipfile.ZipFile(pathlib.Path(os.environ["GUITAR_TECHS"]) / f"{top}.zip") as z, tempfile.NamedTemporaryFile(suffix=pathlib.Path(rest).suffix) as src:
            src.write(z.read(c["source"]))
            src.flush()
            cut(src.name, c["from"], c["to"], dst)
    print(c["file"], dst.stat().st_size, "bytes")
