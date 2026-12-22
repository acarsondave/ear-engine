/**
 * Daily Fret-style chroma (ported from its Chromagram, browser-safe): log-compressed magnitude spectrum of a Hamming-windowed
 * segment zero-padded to 8192 points, then per pitch class the peak magnitude around its fundamental and 2nd harmonic over
 * two octaves above C3 (130.8 Hz). Used as a second, differently-built view of the strum next to the NNLS note activations
 * (the verifier fuses both), and scored against Daily Fret's signed chord templates.
 */
import { FFT } from '../pitch/fft.js';

const SIZE = 8192, GAIN = 50, REF = 130.8127, OCTAVES = 2, HARMONICS = 2, WIDTH = 3;

export class DfChroma {
  private readonly fft = new FFT(SIZE);
  private readonly re = new Float64Array(SIZE);
  private readonly im = new Float64Array(SIZE);
  readonly fs: number;
  constructor(fs: number) { this.fs = fs; }

  /**
   * `x`: audio at `fs` (the verifier passes its ~11 kHz decimated window, up to 4096 samples). `tuneCents`: the instrument's offset from A=440 (the salience fit's estimate).
   * `pcCents`: optional extra offset per pitch class (12 entries, cents) on top of `tuneCents`, for a note measured off pitch (third.ts).
   */
  analyze(x: ArrayLike<number>, tuneCents = 0, pcCents?: ArrayLike<number>): Float64Array {
    this.load(x);
    return this.read(tuneCents, pcCents);
  }

  /** The costly half of analyze(): the spectrum of `x`, kept until the next load, so one window can be read under several tunings. */
  load(x: ArrayLike<number>): void {
    const L = Math.min(x.length, SIZE), denom = L > 1 ? L - 1 : 1;
    this.re.fill(0); this.im.fill(0);
    for (let j = 0; j < L; j++) this.re[SIZE - L + j] = x[x.length - L + j]! * (0.54 - 0.46 * Math.cos((2 * Math.PI * j) / denom));
    this.fft.transform(this.re, this.im);
  }

  /** The chroma of the loaded window; arguments as in analyze(). */
  read(tuneCents = 0, pcCents?: ArrayLike<number>): Float64Array {
    const tune = 2 ** (tuneCents / 1200);
    const bw = this.fs / SIZE, maxBin = SIZE / 2;
    const out = new Float64Array(12);
    for (let n = 0; n < 12; n++) {
      let c = 0;
      for (let o = 1; o <= OCTAVES; o++) {
        for (let h = 1; h <= HARMONICS; h++) {
          const centre = Math.round((REF * tune * 2 ** (n / 12 + (pcCents ? pcCents[n]! / 1200 : 0)) * o * h) / bw);
          let peak = 0;
          for (let b = Math.max(0, centre - WIDTH * h); b <= Math.min(maxBin, centre + WIDTH * h); b++) {
            const m = Math.log(1 + GAIN * Math.hypot(this.re[b]!, this.im[b]!));
            if (m > peak) peak = m;
          }
          c += peak / h;
        }
      }
      out[n] = c;
    }
    return out;
  }
}

/** Daily Fret's signed chord template for a chord given as pitch classes [root, third, fifth, ...]: 1.0 / 0.9 / 0.8 on the tones, -0.5 elsewhere. */
export function dfTemplate(pcs: readonly number[]): Float64Array {
  const t = new Float64Array(12).fill(-0.5);
  const w = [1.0, 0.9, 0.8, 0.7];
  pcs.forEach((p, i) => { t[((p % 12) + 12) % 12] = w[Math.min(i, 3)]!; });
  return t;
}

/** Mean-centred cosine (Pearson) of a chroma against a template, as Daily Fret's matcher scores it. -1..1, 0 for a flat chroma. */
export function chromaCosine(chroma: ArrayLike<number>, template: ArrayLike<number>): number {
  return centredCosine(centre(chroma), template);
}

/** A chroma less its mean, and its energy: the part of the cosine that is the same for every template. */
function centre(chroma: ArrayLike<number>): { c: Float64Array; energy: number } {
  let mean = 0;
  for (let i = 0; i < 12; i++) mean += chroma[i]!;
  mean /= 12;
  const c = new Float64Array(12);
  let energy = 0;
  for (let i = 0; i < 12; i++) { const v = chroma[i]! - mean; c[i] = v; energy += v * v; }
  return { c, energy };
}
function centredCosine({ c, energy }: { c: Float64Array; energy: number }, template: ArrayLike<number>): number {
  let dot = 0, tm = 0;
  for (let i = 0; i < 12; i++) { dot += c[i]! * template[i]!; tm += template[i]! * template[i]!; }
  return energy <= 0 || tm <= 0 ? 0 : dot / Math.sqrt(energy * tm);
}

const pcKey = (pcs: readonly number[]): string => [...pcs].sort((a, b) => a - b).join(',');
const VOCAB: number[][] = [];
for (let r = 0; r < 12; r++) for (const q of [[0, 4, 7], [0, 3, 7], [0, 4, 7, 10]]) VOCAB.push(q.map((i) => (r + i) % 12));
const VOCAB_T = VOCAB.map((p) => ({ key: pcKey(p), t: dfTemplate(p) }));

/** Target's cosine and its margin over the best of the 36 maj/min/7 chords that are not the target. */
export function cosineVsVocab(chroma: ArrayLike<number>, target: readonly number[]): { cos: number; margin: number } {
  const key = pcKey(target), x = centre(chroma);
  const cos = centredCosine(x, dfTemplate(target));
  let best = -1;
  for (const v of VOCAB_T) if (v.key !== key) best = Math.max(best, centredCosine(x, v.t));
  return { cos, margin: cos - best };
}
