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

/** A metronome's click as a speaker plays it: two high tones, 1 ms in and 6 ms out. */
export function clicks(sec: number, sr: number, at: number[], gain: number): Float32Array {
  const x = new Float32Array(Math.round(sec * sr));
  for (const t0 of at) for (let i = 0; i < 0.03 * sr; i++) {
    const t = i / sr;
    x[Math.round(t0 * sr) + i]! += gain * Math.min(1, t / 0.001) * Math.exp(-t / 0.006) * (Math.sin(2 * Math.PI * 2600 * t) + Math.sin(2 * Math.PI * 3900 * t));
  }
  return x;
}

/**
 * One click at 0 in a room: its sound, then an echo like noise that takes `rt60` seconds to fade 60 dB, 8 dB under it in all.
 * A speaker too small for it cuts it off at `clip` times `gain`.
 */
export function clickInRoom(rt60: number, sr: number, gain: number, clip = Infinity): Float32Array {
  const dry = clicks(0.03, sr, [0], gain).map((v) => Math.max(-clip * gain, Math.min(clip * gain, v)));
  const n = Math.round(1.2 * rt60 * sr), start = Math.round(0.006 * sr), echo = noise(1.2 * rt60, sr, 1, 5);
  for (let i = 0; i < n; i++) echo[i] = i < start ? 0 : echo[i]! * 10 ** ((-3 * (i - start)) / (rt60 * sr));
  const by = Math.sqrt(10 ** (-8 / 10) / echo.reduce((s, v) => s + v * v, 0)), wet = new Float32Array(dry.length + n);
  dry.forEach((v, i) => { wet[i]! += v; for (let j = start; j < n; j++) wet[i + j]! += v * by * echo[j]!; });
  return wet;
}
