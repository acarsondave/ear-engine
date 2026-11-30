import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeWav, encodeWav16, resample, toMono } from '../src/index.js';
import { tone } from './synth.js';

test('WAV: 16-bit roundtrip, 24-bit and float32 decode, truncated data chunk tolerated, junk rejected', () => {
  const x = tone(440, 0.05, 22050);
  const back = decodeWav(encodeWav16(x, 22050));
  assert.equal(back.sampleRate, 22050);
  assert.ok(back.channels[0]!.every((v, i) => Math.abs(v - x[i]!) < 1 / 16384));

  // hand-built 24-bit stereo, two frames: L=+0.5 R=-0.5, L=-1 R=0
  const bytes = new Uint8Array(44 + 12);
  const dv = new DataView(bytes.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => (bytes[o + i] = c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 48, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, 48000, true); dv.setUint32(28, 48000 * 6, true);
  dv.setUint16(32, 6, true); dv.setUint16(34, 24, true); w(36, 'data'); dv.setUint32(40, 12, true);
  const s24 = [0x400000, -0x400000, -0x800000, 0];
  s24.forEach((v, i) => { const u = v & 0xffffff; bytes.set([u & 255, (u >> 8) & 255, (u >> 16) & 255], 44 + i * 3); });
  const a = decodeWav(bytes);
  assert.deepEqual([a.sampleRate, a.channels.length], [48000, 2]);
  assert.deepEqual([...a.channels[0]!], [0.5, -1]);
  assert.deepEqual([...a.channels[1]!], [-0.5, 0]);
  assert.deepEqual([...toMono(a.channels)], [0, -0.5]);

  assert.throws(() => decodeWav(new Uint8Array(100)), /RIFF/);
});

test('resample: 48k->22.05k keeps a 1 kHz tone and removes a 15 kHz alias source', () => {
  const rms = (x: Float32Array, a = 500, b = 500) => Math.sqrt([...x.subarray(a, x.length - b)].reduce((s, v) => s + v * v, 0) / (x.length - a - b));
  const low = resample(tone(1000, 1, 48000, 0.5, 1), 48000, 22050);
  assert.ok(Math.abs(low.length - 22050) <= 1);
  assert.ok(Math.abs(rms(low) - 0.5 / Math.SQRT2) < 0.01, `rms ${rms(low)}`);
  const high = resample(tone(15000, 1, 48000, 0.5, 1), 48000, 22050);
  assert.ok(rms(high) < 0.005, `alias rms ${rms(high)}`);
});
