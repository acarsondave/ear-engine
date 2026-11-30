/** Node-only helpers: file IO and the onnxruntime-node adapter. Import from "ear-engine/node". */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { decodeWav, toMono } from './audio/wav.js';
import type { TranscriptionResult } from './events.js';
import {
  BASIC_PITCH_MODEL, transcribe, type BasicPitchRuntime, type TranscribeOptions,
} from './transcribe/basic-pitch.js';
import { FRAMES_PER_WINDOW, N_CONTOUR_BINS, N_NOTE_BINS, WINDOW_SAMPLES } from './transcribe/decode.js';

/** Works from dist/ (published layout) and from dist-test/src/ (test build). */
export const DEFAULT_MODEL_PATH = [
  new URL('../models/nmp.onnx', import.meta.url),
  new URL('../../models/nmp.onnx', import.meta.url),
]
  .map((u) => fileURLToPath(u))
  .find((p) => existsSync(p)) ?? fileURLToPath(new URL('../models/nmp.onnx', import.meta.url));

export interface NodeRuntimeOptions {
  modelPath?: string;
  /** Accept a model file whose SHA256 differs from the pinned one (you then own provenance). Default false. */
  allowUnpinnedModel?: boolean;
  /** ONNX Runtime intra-op threads. Default 1 (shared hosts; raise for speed). */
  threads?: number;
}

/** Load onnxruntime-node (optional peer dependency) and the pinned Basic Pitch ONNX model. */
export async function createNodeRuntime(opts: NodeRuntimeOptions = {}): Promise<BasicPitchRuntime & { modelSha256: string }> {
  const modelPath = opts.modelPath ?? DEFAULT_MODEL_PATH;
  const bytes = await readFile(modelPath);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== BASIC_PITCH_MODEL.sha256 && !opts.allowUnpinnedModel)
    throw new Error(`Model ${modelPath} has SHA256 ${sha}, expected ${BASIC_PITCH_MODEL.sha256}. Pass allowUnpinnedModel to override.`);
  // Minimal structural type: avoids a hard type dependency on the optional peer.
  interface OrtLike {
    InferenceSession: { create(model: Uint8Array, o: object): Promise<{ run(feeds: object): Promise<Record<string, { data: unknown }>> }> };
    Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
    env?: { versions?: { common?: string } };
  }
  let ort: OrtLike;
  try {
    const modName = 'onnxruntime-node';
    ort = (await import(modName)) as OrtLike;
  } catch (e) {
    throw new Error(`onnxruntime-node is not installed (optional peer dependency): npm install onnxruntime-node@1.20.1. Cause: ${(e as Error).message}`);
  }
  const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['cpu'],
    intraOpNumThreads: opts.threads ?? 1,
    interOpNumThreads: 1,
  });
  const version = ort.env?.versions?.common ?? 'unknown';
  return {
    modelSha256: sha,
    description: `onnxruntime-node ${version} cpu, threads=${opts.threads ?? 1}`,
    async run(window) {
      if (window.length !== WINDOW_SAMPLES) throw new Error(`window must be ${WINDOW_SAMPLES} samples`);
      const res = await session.run({ 'serving_default_input_2:0': new ort.Tensor('float32', window, [1, WINDOW_SAMPLES, 1]) });
      const get = (name: string, n: number) => {
        const d = res[name]?.data as Float32Array | undefined;
        if (!d || d.length !== FRAMES_PER_WINDOW * n) throw new Error(`unexpected model output ${name}`);
        return d;
      };
      return {
        note: get('StatefulPartitionedCall:1', N_NOTE_BINS),
        onset: get('StatefulPartitionedCall:2', N_NOTE_BINS),
        contour: get('StatefulPartitionedCall:0', N_CONTOUR_BINS),
      };
    },
  };
}

export async function readWavFile(path: string): Promise<{ mono: Float32Array; sampleRate: number; channels: number }> {
  const a = decodeWav(await readFile(path));
  return { mono: toMono(a.channels), sampleRate: a.sampleRate, channels: a.channels.length };
}

export async function transcribeFile(
  path: string,
  opts: TranscribeOptions & NodeRuntimeOptions = {},
): Promise<TranscriptionResult> {
  const [{ mono, sampleRate }, runtime] = await Promise.all([readWavFile(path), createNodeRuntime(opts)]);
  return transcribe(mono, sampleRate, runtime, opts);
}
