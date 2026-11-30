/**
 * Band-limited resampler: windowed-sinc (Kaiser-ish via Blackman-Harris), 16 zero crossings,
 * anti-alias cutoff when downsampling. Good enough for analysis input; it is NOT bit-compatible
 * with librosa/soxr (which the Python Basic Pitch uses), so transcriptions of non-22.05 kHz files
 * can differ slightly from the Python reference. Fixtures are stored at 22.05 kHz to avoid this
 * in the parity tests.
 */
export function resample(x: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return x;
  if (!(fromRate > 0 && toRate > 0)) throw new Error('sample rates must be positive');
  const ratio = fromRate / toRate; // input samples per output sample
  const nOut = Math.floor(x.length / ratio);
  const out = new Float32Array(nOut);
  const cutoff = Math.min(1, toRate / fromRate); // fraction of input Nyquist kept
  const ZC = 16;
  const half = ZC / cutoff; // kernel half-width in input samples
  const PHASES = 512;
  const tableLen = Math.ceil(half * PHASES) + 2;
  const table = new Float32Array(tableLen);
  for (let i = 0; i < tableLen; i++) {
    const t = i / PHASES; // input-sample distance
    const s = t * cutoff;
    const sinc = s === 0 ? 1 : Math.sin(Math.PI * s) / (Math.PI * s);
    const u = Math.min(1, t / half);
    const w = 0.35875 + 0.48829 * Math.cos(Math.PI * u) + 0.14128 * Math.cos(2 * Math.PI * u) + 0.01168 * Math.cos(3 * Math.PI * u);
    table[i] = cutoff * sinc * w;
  }
  const n = x.length;
  for (let i = 0; i < nOut; i++) {
    const c = i * ratio;
    const lo = Math.max(0, Math.ceil(c - half));
    const hi = Math.min(n - 1, Math.floor(c + half));
    let acc = 0;
    for (let j = lo; j <= hi; j++) {
      const p = Math.abs(j - c) * PHASES;
      const k = p | 0;
      const f = p - k;
      acc += x[j]! * (table[k]! * (1 - f) + table[k + 1]! * f);
    }
    out[i] = acc;
  }
  return out;
}
