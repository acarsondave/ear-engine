#!/usr/bin/env python3
"""Fetch a deterministic SUBSET of GuitarSet (CC BY 4.0, Zenodo record 3371780) into the data cache.

No registration. Uses HTTP Range reads of the remote audio_mono-mic.zip, so only the chosen
members (~1.8 MB each) are downloaded, not the 657 MB archive. Annotation zip (39 MB) is fetched whole.
Stdlib only. Usage: scripts/fetch-guitarset.py [--per-player 12] [--dest DIR]
Verifies annotation.zip against Zenodo's published md5; writes sha256 of every extracted file to
<dest>/guitarset/subset.json (compact: notes + chords).
"""
import argparse, hashlib, io, json, os, sys, urllib.request, zipfile

REC = "https://zenodo.org/api/records/3371780/files/%s/content"
ANN_MD5 = "b39b78e63d3446f2e54ddb7a54df9b10"  # from Zenodo API, record 3371780
MIC = "audio_mono-mic.zip"
# Player-disjoint split: dev tunes parameters, held-out is only ever scored, never tuned on.
DEV_PLAYERS = ("00", "01", "02")
HELDOUT_PLAYERS = ("03", "04", "05")


class RemoteFile(io.RawIOBase):
    def __init__(self, url):
        self.url, self.pos = url, 0
        req = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
        with urllib.request.urlopen(req) as r:
            self.size = int(r.headers["Content-Range"].split("/")[1])
        self.bytes_fetched = 0

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def read(self, n=-1):
        if n < 0: n = self.size - self.pos
        n = min(n, self.size - self.pos)
        if n <= 0: return b""
        req = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{self.pos + n - 1}"})
        with urllib.request.urlopen(req) as r: data = r.read()
        self.pos += len(data); self.bytes_fetched += len(data)
        return data

    def readinto(self, b):
        d = self.read(len(b)); b[:len(d)] = d; return len(d)


def compact_annotation(azip, eid):
    """Keep only notes (all 6 strings, merged) and both chord annotations; drop the huge pitch contours."""
    name = next(n for n in azip.namelist() if n.endswith(eid + ".jams"))
    j = json.loads(azip.read(name))
    notes, chords = [], {}
    for a in j["annotations"]:
        if a["namespace"] == "note_midi":
            notes += [{"onset": d["time"], "offset": d["time"] + d["duration"], "midi": d["value"]} for d in a["data"]]
        elif a["namespace"] == "chord":
            kind = "performed" if "Semi-automatic" in (a["annotation_metadata"].get("data_source") or "") else "instructed"
            chords[kind] = [{"start": d["time"], "end": d["time"] + d["duration"], "label": d["value"]} for d in a["data"]]
    notes.sort(key=lambda n: (n["onset"], n["midi"]))
    return {"durationSec": j["file_metadata"]["duration"], "notes": notes, "chords": chords}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-player", type=int, default=12)
    ap.add_argument("--dest", default=os.path.expanduser("~/.cache/ear-engine-data"))
    a = ap.parse_args()
    root = os.path.join(a.dest, "guitarset"); os.makedirs(root, exist_ok=True)
    total = 0

    ann_path = os.path.join(root, "annotation.zip")
    if not os.path.exists(ann_path):
        print("downloading annotation.zip (39 MB)")
        urllib.request.urlretrieve(REC % "annotation.zip", ann_path)
    md5 = hashlib.md5(open(ann_path, "rb").read()).hexdigest()
    if md5 != ANN_MD5: sys.exit(f"annotation.zip md5 mismatch {md5}")
    total += os.path.getsize(ann_path)
    azip = zipfile.ZipFile(ann_path)

    rf = RemoteFile(REC % MIC)
    z = zipfile.ZipFile(io.BufferedReader(rf, 1 << 16))
    names = sorted(n for n in z.namelist() if n.endswith("_mic.wav"))
    by_player = {}
    for n in names: by_player.setdefault(os.path.basename(n)[:2], []).append(n)
    chosen = []
    for p, lst in sorted(by_player.items()):
        step = max(1, len(lst) // a.per_player)  # every k-th excerpt: spans styles/progressions/comp+solo
        chosen += lst[::step][: a.per_player]
    out = []
    os.makedirs(os.path.join(root, "audio"), exist_ok=True)
    for n in chosen:
        base = os.path.basename(n); dst = os.path.join(root, "audio", base)
        want = z.getinfo(n).file_size
        if not os.path.exists(dst) or os.path.getsize(dst) != want:  # also repairs interrupted earlier runs
            with open(dst + ".part", "wb") as f: f.write(z.read(n))
            os.replace(dst + ".part", dst)
        data = open(dst, "rb").read(); total += len(data)
        pid = base[:2]
        ann = compact_annotation(azip, base[:-8])
        out.append({"id": base[:-8], "ref": ann, "player": pid, "file": base, "sha256": hashlib.sha256(data).hexdigest(),
                    "split": "dev" if pid in DEV_PLAYERS else "heldout"})
    meta = {"schema": "ear-engine/guitarset-subset@0", "source": "GuitarSet, Zenodo 3371780, CC BY 4.0 (Xi et al., ISMIR 2018)",
            "annotationZipMd5": ANN_MD5, "audioArchive": MIC, "perPlayer": a.per_player,
            "devPlayers": DEV_PLAYERS, "heldoutPlayers": HELDOUT_PLAYERS, "excerpts": out}
    json.dump(meta, open(os.path.join(root, "subset.json"), "w"), indent=1)
    print(f"{len(out)} excerpts; {total/1e6:.1f} MB on disk; remote bytes fetched for audio: {rf.bytes_fetched/1e6:.1f} MB")
    print("cache:", root)

main()
