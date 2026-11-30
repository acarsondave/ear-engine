/**
 * GuitarSet held-out benchmark. Reads the subset fetched by scripts/fetch-guitarset.py (outside git).
 * Dev players 00-02 were used to choose parameters; players 03-05 are scored only. Both are reported, never merged.
 * Systems: 'upstream' (Basic Pitch decoder defaults) vs 'guitar' (profile fitted on dev). Writes results/guitarset.json.
 */
import { execSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BASIC_PITCH_MODEL, GUITAR_PROFILE, chordsFromNotes, detectOnsetsFlux, notesToEvents, decodeNotes, refineNotes, DEFAULT_DECODE_PARAMS, modelFramesToTime,
  type PitchedNoteEvent, type Profile,
} from 'ear-engine';
import { createNodeRuntime } from 'ear-engine/node';
import { DATA_DIR, cachedModelOutput, loadAudio22k, loadGuitarSet } from './data.js';
import { addGroup, emptyGroup, scoreExcerpt, summarise, type GroupScore } from './gs-eval.js';
import { addChord, emptyChord, scoreChords, summariseChord } from './chord-eval.js';
import { addCounts, clusterTimes, matchTimes, prf, zeroCounts } from './metrics.js';
import { refOnsets } from './gs-eval.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const git = (c: string) => { try { return execSync(c, { cwd: root }).toString().trim(); } catch { return 'unknown'; } };

async function main() {
  const ds = loadGuitarSet();
  if (!ds) {
    console.log(`GuitarSet subset not found under ${DATA_DIR}. Run: python3 scripts/fetch-guitarset.py   (skipping; not an error)`);
    return;
  }
  const runtime = await createNodeRuntime({ threads: 3 });
  const profiles: Profile[] = ['upstream', 'guitar'];
  const notes: Record<string, GroupScore> = {};
  const chordAcc: Record<string, ReturnType<typeof emptyChord>> = {};
  const onsets: Record<string, ReturnType<typeof zeroCounts>> = {};
  const bump = (k: string, g: GroupScore) => (notes[k] = addGroup(notes[k] ?? emptyGroup(), g));
  const t0 = Date.now();
  for (const e of ds.excerpts) {
    const { audio } = loadAudio22k(e);
    const out = await cachedModelOutput(e, audio, runtime);
    const tt = modelFramesToTime(out.nFrames);
    for (const prof of profiles) {
      const p = prof === 'guitar' ? GUITAR_PROFILE : null;
      const raw = refineNotes(decodeNotes(out, { ...DEFAULT_DECODE_PARAMS, ...p?.decode }), out, null, p?.refine ?? {});
      const ev = notesToEvents(raw, out.nFrames, { contour: p?.contour }, out).filter((x): x is PitchedNoteEvent => x.kind === 'note');
      const est = ev.map((n) => ({ onset: n.onset, offset: n.offset!, midi: n.midi, contourCentsMean: n.contour ? n.contour.cents.reduce((a, b) => a + b, 0) / n.contour.cents.length : null }));
      const s = scoreExcerpt(e, { notes: est });
      bump(`${e.split}|${prof}`, s);
      if (e.kind === 'comp' && prof === 'guitar') {
        const k = `${e.split}|guitar`;
        const evs = chordsFromNotes(est.map((n, i) => ({ ...n, confidence: ev[i]!.confidence })), e.durationSec);
        chordAcc[k] = addChord(chordAcc[k] ?? emptyChord(), scoreChords(e, evs));
        const k0 = `${e.split}|guitar, no abstain`;
        chordAcc[k0] = addChord(chordAcc[k0] ?? emptyChord(), scoreChords(e, chordsFromNotes(est.map((n, i) => ({ ...n, confidence: ev[i]!.confidence })), e.durationSec, { abstainBelow: 0 })));
      }
      void tt;
    }
    const flux = detectOnsetsFlux(audio, 22050).onsets.map((o) => o.time);
    const k = `${e.split}|spectral-flux`;
    onsets[k] = addCounts(onsets[k] ?? zeroCounts(), matchTimes(refOnsets(e), clusterTimes(flux, 0.03), 0.05));
  }
  const noteRows = Object.fromEntries(Object.entries(notes).map(([k, g]) => [k, summarise(g)]));
  const onsetRows = Object.fromEntries(Object.entries(onsets).map(([k, c]) => { const m = prf(c); return [k, { P: +m.precision.toFixed(3), R: +m.recall.toFixed(3), F1: +m.f1.toFixed(3) }]; }));
  const chordRows = Object.fromEntries(Object.entries(chordAcc).map(([k, c]) => [k, summariseChord(c)]));
  const result = {
    schema: 'ear-engine/bench-guitarset@0', when: new Date().toISOString(),
    git: { commit: git('git rev-parse HEAD'), dirty: git('git status --porcelain') !== '' },
    node: process.version, model: BASIC_PITCH_MODEL, runtime: runtime.description,
    data: { source: ds.source, annotationZipMd5: ds.annotationZipMd5, excerpts: ds.excerpts.length, license: 'CC-BY-4.0 (GuitarSet, Xi et al. ISMIR 2018)' },
    scoring: 'note: onset ±50 ms + pitch ±50 cents (reference MIDI is fractional), one-to-one maximum matching, all 6 strings merged; +offset: offset within max(50 ms, 20% of ref duration). onsets: strums merged within 30 ms, ±50 ms. chords: 0.1 s frames vs instructed chords, maj/min/7 only, hdim7/N frames excluded.',
    notes: noteRows, onsets: onsetRows, chords: chordRows, wallSec: Math.round((Date.now() - t0) / 1000),
  };
  mkdirSync(root + 'packages/bench/results', { recursive: true });
  writeFileSync(root + 'packages/bench/results/guitarset.json', JSON.stringify(result, null, 1));
  console.log(`\nGuitarSet (${ds.excerpts.length} excerpts)  commit ${result.git.commit.slice(0, 10)}${result.git.dirty ? '+dirty' : ''}`);
  console.log(result.scoring);
  const lines = (title: string, rows: object) => { console.log(`\n${title}`); console.table(rows); };
  lines('NOTES (split|system)', noteRows);
  lines('ONSETS, spectral flux alone (Basic Pitch onsets are in NOTES.onsetF1)', onsetRows);
  lines('CHORDS (comp excerpts; accWhenAnswered is over frames the engine did not abstain on)', chordRows);
}
main().catch((e) => { console.error(e); process.exit(1); });
