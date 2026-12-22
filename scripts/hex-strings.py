#!/usr/bin/env python3
"""Per-string note truth from GuitarSet's hexaphonic annotations (note_midi, one annotation per string 0=low E).
Writes <data>/guitarset/strings.json: {excerptId: [{s, onset, offset, midi}]}. Outside git, like the audio."""
import json, os, zipfile
d = os.path.expanduser(os.environ.get('EAR_ENGINE_DATA', '~/.cache/ear-engine-data')) + '/guitarset'
sub = json.load(open(d + '/subset.json'))
z = zipfile.ZipFile(d + '/annotation.zip')
names = {n.split('/')[-1]: n for n in z.namelist()}
out = {}
for e in sub['excerpts']:
    j = json.loads(z.read(names[e['id'] + '.jams']))
    notes = []
    for a in j['annotations']:
        if a['namespace'] == 'note_midi':
            s = int(a['annotation_metadata']['data_source'])
            for n in a['data']:
                notes.append({'s': s, 'onset': n['time'], 'offset': n['time'] + n['duration'], 'midi': n['value']})
    notes.sort(key=lambda n: n['onset'])
    out[e['id']] = notes
json.dump(out, open(d + '/strings.json', 'w'))
print(len(out), 'excerpts', sum(len(v) for v in out.values()), 'notes')
