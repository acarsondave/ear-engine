#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readWavFile, transcribeFile } from './node.js';
import { chordsFromNotes, type ChordEvent } from './chords/chords.js';
import { MonophonicStream } from './pitch/stream.js';
import { midiToName } from './music.js';
import type { EngineEvent, PitchedNoteEvent } from './events.js';

const USAGE = `ear-engine M1

Usage:
  ear-engine transcribe <file.wav> [--json] [--onset-threshold N] [--frame-threshold N]
                        [--min-confidence N] [--chroma-step SEC] [--contour-offset-bins N]
                        [--threads N] [--model PATH] [--profile upstream|guitar]
  ear-engine chords <file.wav> [--json] [--abstain-below P] [--threads N]
                        chord labels (maj/min/7 x 12 roots, N.C.) with confidence + abstain; guitar profile
  ear-engine pitch <file.wav> [--json]        monophonic YIN notes + frames (single melody line)

Input: WAV (PCM 8/16/24/32 or float). Output times are seconds. Confidences are NOT calibrated probabilities.`;

function fmt(e: EngineEvent): string {
  if (e.kind === 'note') {
    const c = e.contour;
    const mean = c && c.cents.length ? c.cents.reduce((a, b) => a + b, 0) / c.cents.length : null;
    return `note   ${e.onset.toFixed(3)}-${e.offset === null ? '....' : e.offset.toFixed(3)}  ${midiToName(e.midi).padEnd(4)} (midi ${e.midi})  conf ${e.confidence.toFixed(2)}  meanDev ${mean === null ? 'n/a' : mean.toFixed(0) + 'c'}`;
  }
  if (e.kind === 'abstain') return `abstain ${e.start.toFixed(3)}-${e.end.toFixed(3)}  ${e.reason}`;
  if (e.kind === 'onset') return `onset  ${e.time.toFixed(3)}  strength ${e.strength.toFixed(1)}`;
  return `chroma ${e.time.toFixed(3)}  ${e.abstain ?? e.chroma.map((v) => v.toFixed(1)).join(' ')}`;
}

function fmtChord(e: ChordEvent): string {
  const alt = e.alternatives.slice(0, 2).map((a) => `${a.label} ${a.posterior.toFixed(2)}`).join(', ');
  return `chord  ${e.start.toFixed(2)}-${e.end.toFixed(2)}  ${(e.label ?? 'abstain').padEnd(8)} conf ${e.confidence.toFixed(2)}  (alt: ${alt})`;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      'onset-threshold': { type: 'string' },
      'frame-threshold': { type: 'string' },
      'min-confidence': { type: 'string' },
      'chroma-step': { type: 'string' },
      'contour-offset-bins': { type: 'string' },
      threads: { type: 'string' },
      model: { type: 'string' },
      profile: { type: 'string' },
      'abstain-below': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [cmd, file] = positionals;
  if (values.help || !cmd || !file || !['transcribe', 'pitch', 'chords'].includes(cmd)) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const num = (v: string | undefined): number | undefined => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`not a number: ${v}`);
    return n;
  };
  if (cmd === 'pitch') {
    const { mono, sampleRate } = await readWavFile(file);
    const s = new MonophonicStream({ sampleRate });
    const { events } = s.push(mono);
    events.push(...s.flush());
    const notes = events.filter((e): e is PitchedNoteEvent => e.kind === 'note');
    if (values.json) console.log(JSON.stringify({ schema: 'ear-engine/events@0', sampleRate, events }, null, 1));
    else notes.forEach((n) => console.log(fmt(n)));
    return 0;
  }
  if (values.profile !== undefined && values.profile !== 'upstream' && values.profile !== 'guitar') throw new Error('--profile must be upstream or guitar');
  if (cmd === 'chords') {
    const res = await transcribeFile(file, { profile: 'guitar', threads: num(values.threads) });
    const notes = res.events.filter((e): e is PitchedNoteEvent => e.kind === 'note');
    const abstainBelow = num(values['abstain-below']);
    const chords = chordsFromNotes(notes, res.durationSec, abstainBelow === undefined ? {} : { abstainBelow });
    if (values.json) console.log(JSON.stringify({ schema: 'ear-engine/chords@0', durationSec: res.durationSec, provenance: res.provenance, events: chords }, null, 1));
    else chords.forEach((e) => console.log(fmtChord(e)));
    return 0;
  }
  const opts = {
    profile: values.profile as 'upstream' | 'guitar' | undefined,
    onsetThreshold: num(values['onset-threshold']),
    frameThreshold: num(values['frame-threshold']),
    minConfidence: num(values['min-confidence']),
    chromaStepSec: num(values['chroma-step']),
    contourOffsetBins: num(values['contour-offset-bins']),
    threads: num(values.threads),
    modelPath: values.model,
    allowUnpinnedModel: values.model !== undefined,
  };
  const clean = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
  const res = await transcribeFile(file, clean);
  if (values.json) console.log(JSON.stringify(res, null, 1));
  else {
    console.log(`# ${file}  ${res.durationSec.toFixed(2)} s  ${res.provenance.runtime}`);
    res.events.forEach((e) => console.log(fmt(e)));
  }
  return 0;
}

main().then(
  (c) => process.exit(c),
  (e: Error) => {
    console.error(`ear-engine: ${e.message}`);
    process.exit(1);
  },
);
