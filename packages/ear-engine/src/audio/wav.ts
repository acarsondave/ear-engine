export interface DecodedAudio {
  sampleRate: number;
  /** One Float32Array per channel, samples in [-1, 1]. */
  channels: Float32Array[];
}

/** Minimal RIFF/WAVE reader: PCM 8/16/24/32-bit, IEEE float 32/64, WAVE_FORMAT_EXTENSIBLE. Throws on anything else. */
export function decodeWav(bytes: Uint8Array): DecodedAudio {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let dataOff = -1, dataLen = 0;
  let o = 12;
  while (o + 8 <= bytes.length) {
    const id = tag(o);
    let len = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      let format = dv.getUint16(body, true);
      const bits = dv.getUint16(body + 14, true);
      if (format === 0xfffe && len >= 26) format = dv.getUint16(body + 24, true); // extensible: sub-format GUID starts with format code
      fmt = { format, channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits };
    } else if (id === 'data') {
      dataOff = body;
      if (body + len > bytes.length) len = bytes.length - body; // truncated / streamed files
      dataLen = len;
      break;
    }
    o = body + len + (len & 1);
  }
  if (!fmt) throw new Error('WAV has no fmt chunk');
  if (dataOff < 0) throw new Error('WAV has no data chunk');
  const { format, channels, rate, bits } = fmt;
  if (channels < 1) throw new Error('WAV reports zero channels');
  const bps = bits / 8;
  const frames = Math.floor(dataLen / (bps * channels));
  const out = Array.from({ length: channels }, () => new Float32Array(frames));
  const read = sampleReader(dv, format, bits);
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++) out[c]![i] = read(dataOff + (i * channels + c) * bps);
  return { sampleRate: rate, channels: out };
}

function sampleReader(dv: DataView, format: number, bits: number): (o: number) => number {
  if (format === 1) {
    if (bits === 8) return (o) => (dv.getUint8(o) - 128) / 128;
    if (bits === 16) return (o) => dv.getInt16(o, true) / 32768;
    if (bits === 24)
      return (o) => {
        let v = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16);
        if (v & 0x800000) v |= ~0xffffff;
        return v / 8388608;
      };
    if (bits === 32) return (o) => dv.getInt32(o, true) / 2147483648;
  }
  if (format === 3) {
    if (bits === 32) return (o) => dv.getFloat32(o, true);
    if (bits === 64) return (o) => dv.getFloat64(o, true);
  }
  throw new Error(`Unsupported WAV encoding: format ${format}, ${bits}-bit (supported: PCM 8/16/24/32, float 32/64)`);
}

/** Average all channels. */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const n = channels[0]!.length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i]! += ch[i]!;
  const k = 1 / channels.length;
  for (let i = 0; i < n; i++) out[i]! *= k;
  return out;
}

/** Encode mono float samples as 16-bit PCM WAV (for tests/fixtures/debug). */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const dv = new DataView(out.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32768))), true);
  return out;
}
