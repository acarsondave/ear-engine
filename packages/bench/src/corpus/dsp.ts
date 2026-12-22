/** Small DSP toolbox for the corpus simulator (radix-2 FFT, FFT convolution, RBJ biquads, noise colouring). Deterministic: all randomness comes from a passed-in rng. */
export { rng } from '../synth-guitar.js';
export type Rand = () => number;

const twCache = new Map<number, { cos: Float64Array; sin: Float64Array }>();
function tw(n: number): { cos: Float64Array; sin: Float64Array } {
  let t = twCache.get(n);
  if (!t) {
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { c[i] = Math.cos((2 * Math.PI * i) / n); s[i] = -Math.sin((2 * Math.PI * i) / n); }
    t = { cos: c, sin: s }; twCache.set(n, t);
  }
  return t;
}
/** In-place complex FFT (forward; `inverse` conjugates and scales). n must be a power of two. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]!; re[i] = re[j]!; re[j] = t; t = im[i]!; im[i] = im[j]!; im[j] = t; }
  }
  const { cos, sin } = tw(n);
  const sg = inverse ? -1 : 1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0, ti = 0; k < half; k++, ti += step) {
        const wr = cos[ti]!, wi = sg * sin[ti]!;
        const a = i + k, b = a + half;
        const xr = re[b]! * wr - im[b]! * wi, xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr; im[b] = im[a]! - xi; re[a]! += xr; im[a]! += xi;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i]! /= n; im[i]! /= n; }
}
export const nextPow2 = (n: number): number => { let p = 1; while (p < n) p <<= 1; return p; };

/** Linear convolution by overlap-add. Output length = x.length (tail cut). */
export function fftConvolve(x: Float32Array, h: Float32Array): Float32Array {
  const L = 1 << 15, N = nextPow2(L + h.length - 1);
  const Hr = new Float64Array(N), Hi = new Float64Array(N);
  for (let i = 0; i < h.length; i++) Hr[i] = h[i]!;
  fft(Hr, Hi);
  const out = new Float32Array(x.length);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let s = 0; s < x.length; s += L) {
    re.fill(0); im.fill(0);
    const e = Math.min(x.length, s + L);
    let any = false;
    for (let i = s; i < e; i++) { re[i - s] = x[i]!; if (x[i] !== 0) any = true; }
    if (!any) continue;
    fft(re, im);
    for (let k = 0; k < N; k++) { const a = re[k]!, b = im[k]!; re[k] = a * Hr[k]! - b * Hi[k]!; im[k] = a * Hi[k]! + b * Hr[k]!; }
    fft(re, im, true);
    const m = Math.min(N, x.length - s);
    for (let i = 0; i < m; i++) out[s + i]! += re[i]!;
  }
  return out;
}
/** Full convolution of two short impulse responses. */
export function convolveIR(a: Float32Array, b: Float32Array): Float32Array {
  const n = a.length + b.length - 1, N = nextPow2(n);
  const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N);
  a.forEach((v, i) => (ar[i] = v)); b.forEach((v, i) => (br[i] = v));
  fft(ar, ai); fft(br, bi);
  for (let k = 0; k < N; k++) { const x = ar[k]!, y = ai[k]!; ar[k] = x * br[k]! - y * bi[k]!; ai[k] = x * bi[k]! + y * br[k]!; }
  fft(ar, ai, true);
  return Float32Array.from(ar.subarray(0, n));
}

export type Coef = [number, number, number, number, number];
export function biquadHP(f: number, q: number, fs: number): Coef {
  const w = (2 * Math.PI * f) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0];
}
export function biquadLP(f: number, q: number, fs: number): Coef {
  const w = (2 * Math.PI * Math.min(f, fs * 0.45)) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0];
}
export function biquadBP(f: number, q: number, fs: number): Coef {
  const w = (2 * Math.PI * f) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  return [al / a0, 0, -al / a0, (-2 * c) / a0, (1 - al) / a0];
}
export function biquadPeak(f: number, q: number, gainDb: number, fs: number): Coef {
  const A = Math.pow(10, gainDb / 40), w = (2 * Math.PI * f) / fs, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al / A;
  return [(1 + al * A) / a0, (-2 * c) / a0, (1 - al * A) / a0, (-2 * c) / a0, (1 - al / A) / a0];
}
export function applyBiquad(x: Float32Array, c: Coef): void {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i]!;
    const y0 = c[0] * x0 + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0; x[i] = y0;
  }
}
export const rms = (x: ArrayLike<number>, a = 0, b = x.length): number => { let s = 0; for (let i = a; i < b; i++) s += x[i]! * x[i]!; return Math.sqrt(s / Math.max(1, b - a)); };
export const peak = (x: ArrayLike<number>): number => { let p = 0; for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]!)); return p; };
export const db = (x: number): number => 20 * Math.log10(Math.max(x, 1e-12));
export const gauss = (r: Rand): number => Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());
export function whiteNoise(n: number, r: Rand): Float32Array { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = r() * 2 - 1; return o; }
/** Pink-ish noise (Paul Kellet's 3-pole approximation). */
export function pinkNoise(n: number, r: Rand): Float32Array {
  const o = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) { const w = r() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; o[i] = (b0 + b1 + b2 + w * 0.1848) * 0.25; }
  return o;
}
