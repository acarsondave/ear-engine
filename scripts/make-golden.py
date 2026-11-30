#!/usr/bin/env python3
"""Generate fixtures/golden-basic-pitch.json with Spotify's *pinned Python source*.

Purpose: parity target for the TypeScript port (`transcribe/decode.ts`).  Not run in CI.
Needs the E1 research env (onnxruntime 1.20.1, numpy, scipy, librosa, mir_eval, pretty_midi, resampy)
and the pinned basic-pitch checkout (commit fa5997af0a8210982619003269994a1be25eddf3).
  E1=/path/to/e1 python scripts/make-golden.py
"""
import json, os, sys, pathlib, hashlib
import numpy as np, onnxruntime as ort, librosa
E1 = pathlib.Path(os.environ["E1"])
sys.path.insert(0, str(E1 / "upstream"))
from basic_pitch.constants import *  # noqa
from basic_pitch.inference import get_audio_input, unwrap_output, DEFAULT_OVERLAPPING_FRAMES
from basic_pitch.note_creation import output_to_notes_polyphonic, get_pitch_bends, model_frames_to_time

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODEL = ROOT / "packages/ear-engine/models/nmp.onnx"
so = ort.SessionOptions(); so.intra_op_num_threads = 1; so.inter_op_num_threads = 1
sess = ort.InferenceSession(str(MODEL), so, providers=["CPUExecutionProvider"])
NAMES = ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0"]
fixtures = json.load(open(ROOT / "fixtures/manifest.json"))["fixtures"]
out = dict(schema="ear-engine/golden@0",
           generator="scripts/make-golden.py",
           basic_pitch_source_commit="fa5997af0a8210982619003269994a1be25eddf3",
           model_sha256=hashlib.sha256(MODEL.read_bytes()).hexdigest(),
           onnxruntime=ort.__version__, numpy=np.__version__,
           params=dict(onset_threshold=0.5, frame_threshold=0.3, min_note_len=11, infer_onsets=True, melodia_trick=True),
           fixtures={})
ov = DEFAULT_OVERLAPPING_FRAMES * FFT_HOP
hop = AUDIO_N_SAMPLES - ov
for f in fixtures:
    path = ROOT / "fixtures" / f["file"]
    res = {"note": [], "onset": [], "contour": []}
    for win, _, n in get_audio_input(path, ov, hop):
        r = sess.run(NAMES, {"serving_default_input_2:0": win.astype(np.float32)})
        for k, v in zip(["note", "onset", "contour"], r):
            res[k].append(v)
    un = {k: unwrap_output(np.concatenate(res[k]), n, DEFAULT_OVERLAPPING_FRAMES, hop) for k in res}
    notes = output_to_notes_polyphonic(un["note"].copy(), un["onset"].copy(), 0.5, 0.3, 11, True, None, None)
    notes = get_pitch_bends(un["contour"], notes)
    t = model_frames_to_time(un["contour"].shape[0])
    ev = sorted([dict(onset=float(t[a]), offset=float(t[b]), midi=int(m), amplitude=float(amp), bends=[int(x) for x in bends])
                 for a, b, m, amp, bends in notes], key=lambda e: (e["onset"], e["midi"]))
    out["fixtures"][f["id"]] = dict(frames=int(un["note"].shape[0]), notes=ev,
        note_sum=float(un["note"].sum()), onset_sum=float(un["onset"].sum()), contour_sum=float(un["contour"].sum()))
    print(f["id"], un["note"].shape, len(ev))
json.dump(out, open(ROOT / "fixtures/golden-basic-pitch.json", "w"), indent=0)
