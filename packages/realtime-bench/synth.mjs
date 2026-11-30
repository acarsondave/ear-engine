// Deterministic synthetic signals for the real-time measurements. Not recordings.
export function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

/** Daily Fret's own pluck model (tests/pitch.test.mjs): decaying harmonic series, optional weak fundamental, inharmonicity, noise. */
export function dfPluck(hz, sr, seconds, { weakFundamental = false, noise = 0, harmonics = 8, inharmonicity = 0, seed = 1 } = {}) {
  const r = lcg(seed);
  const n = Math.floor(sr * seconds);
  const out = new Float32Array(n);
  for (let h = 1; h <= harmonics; h++) {
    const f = hz * h * (1 + inharmonicity * h * h);
    if (f > sr / 2) break;
    let amp = 1 / h ** 1.2;
    if (h === 1 && weakFundamental) amp *= 0.15;
    const phase = (h * 1.7) % (2 * Math.PI);
    const decay = 1.2 + h * 0.5;
    for (let i = 0; i < n; i++) out[i] += amp * Math.sin((2 * Math.PI * f * i) / sr + phase) * Math.exp((-decay * i) / sr);
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  for (let i = 0; i < n; i++) { out[i] = (out[i] / peak) * 0.35; if (noise) out[i] += (r() * 2 - 1) * noise; }
  return out;
}

/**
 * Voice-like sung note: glottal-ish 1/k^1.3 spectrum with two formant bumps (700 and 1500 Hz, which makes the
 * fundamental weak for low voices), vibrato, slow random drift, jitter, shimmer and breath noise.
 * Returns the signal and the per-sample true pitch in cents relative to `hz`.
 */
export function voiceNote(hz, sr, seconds, { vibCents = 0, vibHz = 5.5, drift = 12, breath = 0.03, seed = 3, attack = 0.03 } = {}) {
  const r = lcg(seed);
  const n = Math.floor(sr * seconds);
  const x = new Float32Array(n);
  const cents = new Float32Array(n);
  let phase = 0;
  let walk = 0;
  const K = 24;
  const gain = (f) => 1 + 2.2 * Math.exp(-(((f - 700) / 250) ** 2)) + 1.6 * Math.exp(-(((f - 1500) / 400) ** 2));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (i % 441 === 0) walk = 0.9 * walk + (r() - 0.5) * drift * 0.5;
    const c = vibCents * Math.sin(2 * Math.PI * vibHz * t) + walk + (r() - 0.5) * 3;
    cents[i] = c;
    const f0 = hz * 2 ** (c / 1200);
    phase += (2 * Math.PI * f0) / sr;
    let v = 0;
    for (let k = 1; k <= K; k++) {
      if (f0 * k > sr / 2) break;
      v += (gain(f0 * k) / k ** 1.3) * Math.sin(k * phase);
    }
    const env = Math.min(1, t / attack) * (1 + 0.08 * (r() - 0.5));
    x[i] = env * v + (r() * 2 - 1) * breath;
  }
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < n; i++) x[i] *= 0.4 / peak;
  return { x, cents };
}

export function concat(...p) { const o = new Float32Array(p.reduce((s, a) => s + a.length, 0)); let k = 0; for (const a of p) { o.set(a, k); k += a.length; } return o; }
