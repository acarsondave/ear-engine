/**
 * Phone capture chain: room reverb (synthetic exponential-noise IR), additive background noise at a stated SNR
 * (fan / TV-babble-and-music / traffic), phone-mic response (high-pass 100-150 Hz kills most of the low-E fundamental, roll-off above
 * ~9 kHz), a spectral-gate "noise suppression" (iOS-voice-processing-like approximation, not Apple's algorithm), slow AGC + compressor,
 * clipping and 16-bit quantisation. Everything is approximate; it exists to stress the verifier, not to model one device.
 */
import { fft as cfft, applyBiquad, biquadHP, biquadLP, biquadBP, biquadPeak, convolveIR, db, fftConvolve, gauss, pinkNoise, rms, type Rand, rng, peak } from './dsp.js';

export type NoiseType = 'none' | 'fan' | 'babble' | 'tv' | 'traffic';
export interface Room { rt60: number; /** direct-to-reverberant energy ratio, dB */ drrDb: number }
export interface PhoneParams {
  room: Room | null;
  noise: NoiseType; snrDb: number;
  /** mic high-pass corner, Hz (0 = none) and order (1 or 2 cascaded biquads) */
  hpHz: number; hpOrder: 1 | 2;
  lpHz: number;
  /** 0 off, 1 mild, 2 aggressive spectral gate */
  ns: 0 | 1 | 2;
  /** 0 off, 1 compressor + moderate AGC, 2 heavy AGC (+30 dB, slow release: lifts noise between strums) */
  agc: 0 | 1 | 2;
  /** extra gain before the hard clip, dB (0 = none) */
  clipDb: number;
  /** capture level re. peak 0.5 scene, dB */
  levelDb: number;
}
export const CLEAN_PHONE: PhoneParams = { room: null, noise: 'none', snrDb: 99, hpHz: 0, hpOrder: 1, lpHz: 20000, ns: 0, agc: 0, clipDb: 0, levelDb: 0 };

export function randomPhone(r: Rand, o: Partial<PhoneParams> = {}): PhoneParams {
  const noiseTypes: NoiseType[] = ['fan', 'babble', 'tv', 'traffic'];
  return {
    room: { rt60: 0.2 + r() * 0.6, drrDb: -2 + r() * 14 },
    noise: noiseTypes[Math.floor(r() * 4)]!, snrDb: [30, 20, 10][Math.floor(r() * 3)]!,
    hpHz: 100 + r() * 50, hpOrder: r() < 0.4 ? 2 : 1, lpHz: 8000 + r() * 4000,
    ns: [0, 1, 1, 2][Math.floor(r() * 4)] as 0 | 1 | 2,
    agc: [0, 1, 1, 2][Math.floor(r() * 4)] as 0 | 1 | 2,
    clipDb: [0, 0, 0, 6, 12][Math.floor(r() * 5)]!,
    levelDb: -14 + r() * 16,
    ...o,
  };
}

export function makeRoomIR(room: Room, fs: number, r: Rand): Float32Array {
  const n = Math.round(Math.min(1.1, room.rt60 * 1.15) * fs), start = Math.round(0.006 * fs);
  const ir = new Float32Array(n);
  const k = 6.9078 / (room.rt60 * fs);
  let lp = 0, e = 0;
  const a = Math.exp((-2 * Math.PI * 5000) / fs); // tail loses highs
  for (let i = start; i < n; i++) { lp = (1 - a) * gauss(r) + a * lp; ir[i] = lp * Math.exp(-k * (i - start)); e += ir[i]! * ir[i]!; }
  const tailGain = Math.sqrt(Math.pow(10, -room.drrDb / 10) / (e + 1e-12));
  for (let i = 0; i < n; i++) ir[i]! *= tailGain;
  ir[0]! += 1;
  return ir;
}

/** body and (optional) room as one linear filter */
export function applyScene(dry: Float32Array, bodyIR: Float32Array, room: Room | null, fs: number, r: Rand): Float32Array {
  const ir = room ? convolveIR(bodyIR, makeRoomIR(room, fs, r)) : bodyIR;
  return fftConvolve(dry, ir);
}

// ------------------------------------------------------------------ noises
function bp(x: Float32Array, f: number, q: number, fs: number): void { applyBiquad(x, biquadBP(f, q, fs)); }

function fanNoise(n: number, fs: number, r: Rand): Float32Array {
  const x = pinkNoise(n, r); applyBiquad(x, biquadLP(500 + r() * 1500, 0.7, fs));
  const hum = (r() < 0.5 ? 100 : 120) * (0.98 + 0.04 * r()), am = 0.2 + r() * 0.5;
  const sx = rms(x) || 1;
  for (let i = 0; i < n; i++) { const t = i / fs; x[i] = x[i]! / sx + 0.45 * Math.sin(2 * Math.PI * hum * t) * (1 + 0.4 * Math.sin(2 * Math.PI * am * t)) + 0.2 * Math.sin(2 * Math.PI * hum * 2 * t); }
  return x;
}
function voice(n: number, fs: number, r: Rand): Float32Array {
  const f0Base = 90 + r() * 140, y = new Float32Array(n);
  let phase = 0;
  const env = new Float32Array(n);
  let t = r() * 0.5;
  while (t < n / fs) {
    const dur = 0.12 + r() * 0.3, gap = r() * 0.35;
    const a = Math.round(t * fs), b = Math.min(n, Math.round((t + dur) * fs)), amp = 0.4 + r() * 0.6;
    for (let i = a; i < b; i++) env[i] = amp * Math.sin((Math.PI * (i - a)) / (b - a));
    t += dur + gap;
  }
  for (let i = 0; i < n; i++) {
    const f0 = f0Base * (1 + 0.15 * Math.sin(2 * Math.PI * 0.7 * (i / fs) + f0Base));
    phase += f0 / fs; if (phase >= 1) { phase -= 1; y[i] = 1; }
  }
  const mix = new Float32Array(n);
  for (const [f, q, g] of [[450 + r() * 350, 5, 1], [1100 + r() * 900, 6, 0.6], [2500 + r() * 400, 6, 0.3]] as const) {
    const c = Float32Array.from(y); bp(c, f, q, fs); for (let i = 0; i < n; i++) mix[i]! += g * c[i]!;
  }
  const hiss = new Float32Array(n); for (let i = 0; i < n; i++) hiss[i] = r() * 2 - 1; bp(hiss, 4500, 1.2, fs);
  for (let i = 0; i < n; i++) mix[i] = (mix[i]! * 3 + 0.25 * hiss[i]!) * env[i]!;
  return mix;
}
function musicBed(n: number, fs: number, r: Rand): Float32Array {
  const y = new Float32Array(n);
  let t = 0;
  while (t < n / fs) {
    const dur = 1.5 + r() * 2.5, root = 48 + Math.floor(r() * 18), notes = [0, [3, 4][Math.floor(r() * 2)]!, 7].map((i) => root + i);
    const a = Math.round(t * fs), b = Math.min(n, Math.round((t + dur) * fs));
    for (const m of notes) {
      const f = 440 * Math.pow(2, (m - 69) / 12);
      for (let i = a; i < b; i++) { const e = Math.sin((Math.PI * (i - a)) / (b - a)), tt = i / fs; y[i]! += e * (Math.sin(2 * Math.PI * f * tt) + 0.5 * Math.sin(4 * Math.PI * f * tt) + 0.25 * Math.sin(6 * Math.PI * f * tt)); }
    }
    t += dur;
  }
  return y;
}
function noiseOf(type: NoiseType, n: number, fs: number, r: Rand): Float32Array {
  if (type === 'fan') return fanNoise(n, fs, r);
  if (type === 'babble' || type === 'tv') {
    const y = new Float32Array(n);
    const k = type === 'babble' ? 4 : 2;
    for (let v = 0; v < k; v++) { const c = voice(n, fs, r); for (let i = 0; i < n; i++) y[i]! += c[i]!; }
    if (type === 'tv') { const m = musicBed(n, fs, r), sm = rms(m) || 1, sy = rms(y) || 1; for (let i = 0; i < n; i++) y[i]! += (0.7 * sy / sm) * m[i]!; }
    return y;
  }
  if (type === 'traffic') {
    const x = pinkNoise(n, r); applyBiquad(x, biquadLP(250 + r() * 200, 0.7, fs));
    const s = rms(x) || 1;
    for (let i = 0; i < n; i++) x[i]! /= s;
    const pass = pinkNoise(n, r); applyBiquad(pass, biquadHP(120, 0.7, fs)); applyBiquad(pass, biquadLP(2500, 0.7, fs));
    const sp = rms(pass) || 1;
    let t = r() * 2;
    const env = new Float32Array(n);
    while (t < n / fs) { const dur = 2 + r() * 2.5, a = Math.round(t * fs), b = Math.min(n, a + Math.round(dur * fs)); for (let i = a; i < b; i++) env[i] = Math.max(env[i]!, 0.9 * Math.pow(Math.sin((Math.PI * (i - a)) / (b - a)), 2)); t += dur + 1 + r() * 4; }
    for (let i = 0; i < n; i++) x[i]! += (pass[i]! / sp) * env[i]!;
    return x;
  }
  return new Float32Array(n);
}

/** RMS over the loud part of the clip (50 ms frames within 25 dB of the loudest) */
export function activeRms(x: Float32Array, fs: number): number {
  const F = Math.round(0.05 * fs), fr: number[] = [];
  for (let i = 0; i + F <= x.length; i += F) fr.push(rms(x, i, i + F));
  const mx = Math.max(...fr, 1e-9), thr = mx * Math.pow(10, -25 / 20);
  const sel = fr.filter((v) => v >= thr);
  return Math.sqrt(sel.reduce((s, v) => s + v * v, 0) / Math.max(1, sel.length));
}

// ------------------------------------------------------------------ noise suppression / AGC
function spectralGate(x: Float32Array, strength: 1 | 2): Float32Array {
  const N = 1024, H = 256, win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const out = new Float32Array(x.length);
  const floor = strength === 1 ? 0.32 : 0.1, over = strength === 1 ? 1.4 : 2.6;
  const noise = new Float64Array(N / 2 + 1).fill(-1), gPrev = new Float64Array(N / 2 + 1).fill(1);
  const re = new Float64Array(N), im = new Float64Array(N);
  const frame = new Float64Array(N);
  for (let s = -N + H; s < x.length; s += H) {
    for (let i = 0; i < N; i++) { const j = s + i; frame[i] = j >= 0 && j < x.length ? x[j]! * win[i]! : 0; }
    re.set(frame); im.fill(0); cfft(re, im);
    const spec = { re, im };
    const g = new Float64Array(N / 2 + 1);
    for (let k = 0; k <= N / 2; k++) {
      const p = spec.re[k]! ** 2 + spec.im[k]! ** 2;
      if (noise[k]! < 0) noise[k] = p; else noise[k] = p < noise[k]! ? 0.8 * noise[k]! + 0.2 * p : noise[k]! * 1.004;
      let gain = Math.max(floor, 1 - (over * noise[k]!) / (p + 1e-18));
      gain = Math.sqrt(gain);
      gPrev[k] = g[k] = 0.5 * gPrev[k]! + 0.5 * gain;
    }
    for (let k = 0; k <= N / 2; k++) { spec.re[k]! *= g[k]!; spec.im[k]! *= g[k]!; if (k > 0 && k < N / 2) { spec.re[N - k] = spec.re[k]!; spec.im[N - k] = -spec.im[k]!; } }
    cfft(re, im, true);
    for (let i = 0; i < N; i++) { const j = s + i; if (j >= 0 && j < x.length) out[j]! += re[i]! * 0.5; }
  }
  return out;
}
function agcCompress(x: Float32Array, fs: number, mode: 1 | 2): void {
  const target = -20, maxBoost = mode === 2 ? 30 : 12, upTau = mode === 2 ? 0.8 : 2.0, downTau = 0.03;
  const aE = Math.exp(-1 / (0.05 * fs)), up = Math.exp(-1 / (upTau * fs)), down = Math.exp(-1 / (downTau * fs));
  const aAtt = Math.exp(-1 / (0.005 * fs)), aRel = Math.exp(-1 / (0.12 * fs));
  let e2 = 1e-6, gdb = 0, env = 0, gr = 0;
  const thr = -14, ratio = 4;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    e2 = aE * e2 + (1 - aE) * v * v;
    const want = Math.min(maxBoost, Math.max(-6, target - 10 * Math.log10(e2 + 1e-12)));
    gdb = want < gdb ? down * gdb + (1 - down) * want : up * gdb + (1 - up) * want;
    const y = v * Math.pow(10, gdb / 20);
    const a = Math.abs(y);
    env = a > env ? aAtt * env + (1 - aAtt) * a : aRel * env + (1 - aRel) * a;
    const over = 20 * Math.log10(env + 1e-9) - thr;
    const want2 = over > 0 ? over * (1 - 1 / ratio) : 0;
    gr = want2 > gr ? aAtt * gr + (1 - aAtt) * want2 : aRel * gr + (1 - aRel) * want2;
    x[i] = y * Math.pow(10, -gr / 20);
  }
}

/** Run the whole chain on a scene signal (body and room already applied). Output at the same sample rate, 16-bit-quantised, |x| <= 1. */
export function capture(scene: Float32Array, fs: number, p: PhoneParams, seed: number): Float32Array {
  const r = rng(seed);
  const x = Float32Array.from(scene);
  const pk = peak(x) || 1;
  for (let i = 0; i < x.length; i++) x[i]! *= 0.5 / pk;
  if (p.noise !== 'none') {
    const nz = noiseOf(p.noise, x.length, fs, r), sg = activeRms(x, fs), sn = rms(nz) || 1;
    const g = (sg * Math.pow(10, -p.snrDb / 20)) / sn;
    for (let i = 0; i < x.length; i++) x[i]! += g * nz[i]!;
  }
  const lvl = Math.pow(10, p.levelDb / 20);
  for (let i = 0; i < x.length; i++) x[i]! *= lvl;
  if (p.hpHz > 0) { applyBiquad(x, biquadHP(p.hpHz, 0.707, fs)); if (p.hpOrder === 2) applyBiquad(x, biquadHP(p.hpHz, 0.707, fs)); applyBiquad(x, biquadPeak(2800, 0.8, 3, fs)); }
  if (p.lpHz < fs * 0.45) applyBiquad(x, biquadLP(p.lpHz, 0.707, fs));
  let y: Float32Array = x;
  if (p.ns) y = spectralGate(y, p.ns);
  if (p.agc) agcCompress(y, fs, p.agc);
  const cg = Math.pow(10, p.clipDb / 20);
  for (let i = 0; i < y.length; i++) { const v = y[i]! * cg; y[i] = Math.max(-1, Math.min(1, v)); }
  for (let i = 0; i < y.length; i++) y[i] = Math.round(y[i]! * 32767) / 32768;
  void db;
  return y;
}
