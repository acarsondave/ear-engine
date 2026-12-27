/** Deterministic synthetic signals for tests. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Harmonic tone with 1/k partial amplitudes. */
export function tone(hz: number, sec: number, sr: number, amp = 0.3, partials = 4): Float32Array {
  const n = Math.round(sec * sr);
  const x = new Float32Array(n);
  for (let k = 1; k <= partials; k++) {
    if (hz * k >= sr / 2) break;
    for (let i = 0; i < n; i++) x[i]! += (amp / k) * Math.sin((2 * Math.PI * hz * k * i) / sr);
  }
  return x;
}

export function noise(sec: number, sr: number, amp = 0.2, seed = 1): Float32Array {
  const r = lcg(seed);
  const x = new Float32Array(Math.round(sec * sr));
  for (let i = 0; i < x.length; i++) x[i] = (r() * 2 - 1) * amp;
  return x;
}

/** Karplus-Strong pluck. Actual pitch = sr / (round(sr/hz) - 0.5): the loop averages line[p] with the NEWER sample line[p+1], so the filter leads by half a sample (checked against integer-lag autocorrelation in the test). */
export function pluck(hz: number, sec: number, sr: number, seed = 7, decay = 0.996): { x: Float32Array; actualHz: number } {
  const N = Math.round(sr / hz);
  const r = lcg(seed);
  const line = new Float32Array(N);
  for (let i = 0; i < N; i++) line[i] = r() * 2 - 1;
  const n = Math.round(sec * sr);
  const x = new Float32Array(n);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const a = line[p]!, b = line[(p + 1) % N]!;
    x[i] = a;
    line[p] = decay * 0.5 * (a + b);
    p = (p + 1) % N;
  }
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < n; i++) x[i]! *= 0.5 / peak;
  return { x, actualHz: sr / (N - 0.5) };
}

export function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function mix(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(Math.max(...parts.map((p) => p.length)));
  for (const p of parts) for (let i = 0; i < p.length; i++) out[i]! += p[i]!;
  return out;
}

export function chunks(x: Float32Array, size: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < x.length; i += size) out.push(x.subarray(i, Math.min(x.length, i + size)));
  return out;
}

/** A plucked string by the level of each of its partials, dB: there in 2 ms, then fading to 1/e every `tau` seconds. */
export function struck(hz: number, levels: readonly number[], sec: number, sr: number, tau: number): Float32Array {
  const x = new Float32Array(Math.round(sec * sr));
  levels.forEach((level, k) => {
    for (let i = 0; i < x.length; i++) {
      const t = i / sr;
      x[i]! += 0.2 * 10 ** (level / 20) * Math.min(1, t / 0.002) * Math.exp(-t / tau) * Math.sin(2 * Math.PI * hz * (k + 1) * t + k);
    }
  });
  return x;
}
