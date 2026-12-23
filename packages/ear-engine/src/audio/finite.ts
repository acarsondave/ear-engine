/** `samples` with silence in place of NaN and infinity: a single one would stay in a listener's running levels for good. */
export function finite(samples: Float32Array): Float32Array {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]!;
  return Number.isFinite(sum) ? samples : samples.map((v) => (Number.isFinite(v) ? v : 0));
}
