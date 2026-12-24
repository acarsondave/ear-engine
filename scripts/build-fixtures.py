#!/usr/bin/env python3
"""How the short recordings in fixtures/ were cut. Kept as a record: the results are committed.

It reads single-note crops of Guitar-TECHS and one Vocadito take from a folder that is not in this
repo, laid out as below. To add a recording, edit fixtures/manifest.json instead (CONTRIBUTING.md).
  E1=/path/to/crops python scripts/build-fixtures.py   (needs numpy, soundfile, librosa)
Sources are CC BY 4.0 (fixtures/PROVENANCE.md). All outputs: mono, 22050 Hz, PCM16.
"""
import json, os, hashlib, pathlib
import numpy as np, soundfile as sf, librosa

E1 = pathlib.Path(os.environ["E1"])
OUT = pathlib.Path(__file__).resolve().parent.parent / "fixtures"
OUT.mkdir(exist_ok=True)
manifest = {m["id"]: m for m in json.load(open(E1 / "results/sample-manifest.json"))}
GUITAR = [("P1-E-f02", "directinput"), ("P1-A-f07", "directinput"), ("P1-D-f14", "directinput"),
          ("P1-G-f07", "directinput"), ("P1-e-f14", "directinput"), ("P2-A-f02", "directinput"),
          ("P2-D-f21", "directinput"), ("P2-A-f02", "micamp")]
CROP_S = 2.2
fixtures = []
for ident, view in GUITAR:
    m = manifest[ident]
    y, sr = sf.read(E1 / f"results/crops/{ident}-{view}.wav", dtype="float32")
    assert sr == 22050 and y.ndim == 1
    y = y[: int(CROP_S * sr)]
    name = f"guitar-{ident.lower()}-{view}.wav"
    sf.write(OUT / name, y, sr, subtype="PCM_16")
    seg = m["midi_overlaps"][0]
    onset = max(0.0, seg["start"] - m["slot_start"])
    fixtures.append(dict(
        id=name[:-4], file=name, kind="guitar-single-note", instrument="electric guitar", view=view,
        source="Guitar-TECHS single notes (Zenodo 14963133, CC BY 4.0), player %s" % m["player"],
        truth=dict(type="notes", onsetOnlyReliable=True, offsetReliable=False,
                   notes=[dict(onset=round(onset, 4), offset=CROP_S, midi=m["pitch"])],
                   caveat="Label onset from MIDI; dataset release warns of up to 100 ms misalignment; offset is crop end, not a label."),
    ))
# vocal melody crop (human-annotated notes, Tony/pYIN-assisted)
y, sr = librosa.load(E1 / "data/Audio/vocadito_10.wav", sr=22050, mono=True)
END = 8.0
y = y[: int(END * 22050)]
sf.write(OUT / "vocal-vocadito10-0-8s.wav", y, 22050, subtype="PCM_16")
notes = []
for line in open(E1 / "data/Annotations/Notes/vocadito_10_notesA1.csv"):
    t, hz, d = [float(v) for v in line.strip().split(",")]
    if t + d <= END:
        notes.append(dict(onset=round(t, 4), offset=round(t + d, 4), midi=round(float(librosa.hz_to_midi(hz)), 3)))
fixtures.append(dict(
    id="vocal-vocadito10-0-8s", file="vocal-vocadito10-0-8s.wav", kind="vocal-melody", instrument="voice",
    source="Vocadito track 10, first 8 s (Zenodo 5578807, CC BY 4.0), annotator A1",
    truth=dict(type="notes", onsetOnlyReliable=True, offsetReliable=True, notes=notes,
               caveat="Human-corrected Tony/pYIN annotation, subjective segmentation; not algorithm-neutral."),
))
for f in fixtures:
    f["sha256"] = hashlib.sha256((OUT / f["file"]).read_bytes()).hexdigest()
    f["bytes"] = (OUT / f["file"]).stat().st_size
json.dump(dict(schema="ear-engine/fixtures@0", fixtures=fixtures), open(OUT / "manifest.json", "w"), indent=1)
print(len(fixtures), "fixtures,", sum(f["bytes"] for f in fixtures), "bytes")
