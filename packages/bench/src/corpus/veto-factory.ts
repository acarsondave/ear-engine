/** Corpus factory for veto sweeps: EAR_VETO_W / EAR_VETO_E / EAR_VETO_DW / EAR_VETO_DE = thresholds (default: the shipped ones; EAR_VETO=off disables), EAR_VETO_MODEL = json {wrong:[..],extra:[..]} (default: shipped). */
import { readFileSync } from 'node:fs';
import { ChordVerifier, STRING_MODEL, type StringModel } from 'ear-engine';
import type { VerifierFactory } from './score.js';

const model: StringModel = process.env.EAR_VETO_MODEL ? (JSON.parse(readFileSync(process.env.EAR_VETO_MODEL, 'utf8')) as StringModel) : STRING_MODEL;
const num = (v: string | undefined, d: number): number => (v === undefined || v === '' ? d : Number(v));
export const factory: VerifierFactory = (a) => new ChordVerifier({
  sampleRate: a.sampleRate, target: a.target, pool: a.pool,
  stringVeto: process.env.EAR_VETO === 'off' ? false : { model, wrongAt: num(process.env.EAR_VETO_W, 0.9), extraAt: num(process.env.EAR_VETO_E, 0.6), deferWrongAt: num(process.env.EAR_VETO_DW, NaN) || undefined, deferExtraAt: num(process.env.EAR_VETO_DE, NaN) || undefined },
});
export default factory;
