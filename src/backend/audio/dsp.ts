/**
 * Audio processing for effects and advanced mode: WAV reading, resampling,
 * effects and joining. Mono Float32 samples at {@link RATE}. Pure functions,
 * run in the audio worker (worker.ts) so the server's thread stays free.
 */
import type { Effects } from '../../shared/effects.js';

/** Everything is processed (and joined) at this rate. */
export const RATE = 24_000;

/** A WAV's samples (mixed to mono) and rate; undefined if not a WAV we read
 *  (16-bit PCM or 32-bit float). */
export function readWav(data: Uint8Array): { samples: Float32Array; rate: number } | undefined {
  if (data.byteLength < 12) return undefined;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (o: number) => String.fromCharCode(data[o]!, data[o + 1]!, data[o + 2]!, data[o + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let rate = 0;
  let ch = 1;
  let bits = 16;
  let fmt = 1;
  let o = 12;
  while (o + 8 <= data.byteLength) {
    const id = tag(o);
    let size = dv.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 24 <= data.byteLength) {
      fmt = dv.getUint16(o + 8, true);
      ch = dv.getUint16(o + 10, true);
      rate = dv.getUint32(o + 12, true);
      bits = dv.getUint16(o + 22, true);
    }
    if (id === 'data') {
      const pcm16 = fmt === 1 && bits === 16;
      const f32 = fmt === 3 && bits === 32;
      if (!rate || !ch || (!pcm16 && !f32)) return undefined;
      // Streamed WAVs leave the size at 0 / 0xFFFFFFFF: use what is there.
      if (size === 0 || size === 0xffffffff || o + 8 + size > data.byteLength) size = data.byteLength - (o + 8);
      const bps = bits / 8;
      const n = Math.floor(size / (bps * ch));
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let c = 0; c < ch; c++) {
          const p = o + 8 + (i * ch + c) * bps;
          acc += f32 ? dv.getFloat32(p, true) : dv.getInt16(p, true) / 32768;
        }
        s[i] = acc / ch;
      }
      return { samples: s, rate };
    }
    o += 8 + size + (size % 2);
  }
  return undefined;
}

/** Windowed-sinc resampler (32 taps). */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to || x.length === 0) return x;
  const ratio = to / from;
  const n = Math.max(1, Math.round(x.length * ratio));
  const y = new Float32Array(n);
  const cutoff = Math.min(1, ratio);
  const half = 16;
  for (let i = 0; i < n; i++) {
    const t = i / ratio;
    const c = Math.floor(t);
    let acc = 0;
    let wsum = 0;
    for (let k = c - half + 1; k <= c + half; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const a = Math.PI * d * cutoff;
      const h = (d === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos((Math.PI * d) / half));
      acc += x[k]! * h;
      wsum += h;
    }
    y[i] = wsum ? acc / wsum : 0;
  }
  return y;
}

const rms = (x: Float32Array, from = 0, to = x.length): number => {
  let e = 0;
  for (let i = from; i < to; i++) e += x[i]! * x[i]!;
  return Math.sqrt(e / Math.max(1, to - from));
};
const scale = (x: Float32Array, g: number) => x.map((v) => v * g);

/** Bring speech to a common loudness (RMS of its sounding 50 ms blocks), so
 *  voices of different engines match. */
export function levelMatch(x: Float32Array, targetDb = -20): Float32Array {
  const blk = Math.round(RATE * 0.05);
  let sum = 0;
  let count = 0;
  for (let s = 0; s < x.length; s += blk) {
    const r = rms(x, s, Math.min(x.length, s + blk));
    if (r * r > 1e-5) {
      sum += r * r;
      count++;
    }
  }
  if (!count) return x;
  return scale(x, 10 ** (targetDb / 20) / Math.sqrt(sum / count));
}

/** `after` at the RMS `before` had (effects change colour, not level). */
export function keepLevel(before: Float32Array, after: Float32Array): Float32Array {
  const a = rms(after, 0, Math.min(after.length, before.length));
  return a > 0 ? scale(after, rms(before) / a) : after;
}

// ── filters ─────────────────────────────────────────────────────────────────

type Biquad = 'lp' | 'hp' | 'bp';

/** RBJ biquad (band-pass: 0 dB peak). */
function biquad(x: Float32Array, type: Biquad, f: number, q = Math.SQRT1_2): Float32Array {
  const w = (2 * Math.PI * Math.min(f, RATE * 0.45)) / RATE;
  const cw = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  const [b0, b1, b2] =
    type === 'lp' ? [(1 - cw) / 2, 1 - cw, (1 - cw) / 2] : type === 'hp' ? [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2] : [al, 0, -al];
  const a0 = 1 + al;
  const a1 = -2 * cw;
  const a2 = 1 - al;
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i]! + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x[i]!;
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** 24 dB/octave low-pass. */
export const lowpass = (x: Float32Array, hz: number) => biquad(biquad(x, 'lp', hz), 'lp', hz);

/** A seeded noise source (the same audio every time). */
function noise(n: number, seed: number): Float32Array {
  let s = seed >>> 0;
  return new Float32Array(n).map(() => {
    s = (s * 1103515245 + 12345) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  });
}

/** Radio: 350–3200 Hz, driven, a little hiss. */
export function radio(x: Float32Array): Float32Array {
  let y = biquad(biquad(x, 'hp', 350), 'hp', 350);
  y = biquad(biquad(y, 'lp', 3200), 'lp', 3200);
  const drive = 5;
  const norm = Math.tanh(drive);
  const hiss = noise(y.length, 1234567);
  for (let i = 0; i < y.length; i++) y[i] = (Math.tanh(y[i]! * 2.2 * drive) / norm) * 0.55 + hiss[i]! * 0.012;
  return biquad(y, 'lp', 4000);
}

/** Freeverb (mono), tunings scaled from 44.1 kHz; the tail is kept. */
export function reverb(x: Float32Array, wet: number): Float32Array {
  const k = RATE / 44100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((d) => ({ buf: new Float32Array(Math.round(d * k)), i: 0, store: 0 }));
  const aps = [556, 441, 341, 225].map((d) => ({ buf: new Float32Array(Math.round(d * k)), i: 0 }));
  const room = 0.84;
  const damp = 0.3;
  const n = x.length + Math.round(RATE * 1.6);
  const y = new Float32Array(n);
  for (let s = 0; s < n; s++) {
    const dry = s < x.length ? x[s]! : 0;
    const inp = dry * 0.015;
    let out = 0;
    for (const c of combs) {
      const o = c.buf[c.i]!;
      c.store = o * (1 - damp) + c.store * damp;
      c.buf[c.i] = inp + c.store * room;
      c.i = (c.i + 1) % c.buf.length;
      out += o;
    }
    for (const a of aps) {
      const b = a.buf[a.i]!;
      a.buf[a.i] = out + b * 0.5;
      a.i = (a.i + 1) % a.buf.length;
      out = b - out;
    }
    y[s] = dry * (1 - wet * 0.5) + out * wet * 3;
  }
  let end = n;
  while (end > x.length && Math.abs(y[end - 1]!) < 1e-3) end--;
  return y.subarray(0, end);
}

// ── pitch ───────────────────────────────────────────────────────────────────

/** WSOLA time-stretch: output ≈ `x.length * factor`. */
function stretch(x: Float32Array, factor: number): Float32Array {
  const N = Math.round(RATE * 0.04);
  const Hs = N / 2;
  const tol = Math.round(RATE * 0.01);
  const Ha = Hs / factor;
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const outLen = Math.ceil(x.length * factor) + N;
  const y = new Float32Array(outLen);
  const norm = new Float32Array(outLen);
  let prev = 0;
  for (let k = 0; k * Hs + N < outLen; k++) {
    const nominal = Math.round(k * Ha);
    let best = nominal;
    if (k > 0) {
      // the frame that best continues the previous one
      const ref = prev + Hs;
      let bestC = -Infinity;
      for (let d = -tol; d <= tol; d++) {
        const p = nominal + d;
        if (p < 0 || p + N > x.length) continue;
        let c = 0;
        for (let i = 0; i < N; i += 2) c += x[p + i]! * (x[ref + i] ?? 0);
        if (c > bestC) {
          bestC = c;
          best = p;
        }
      }
    }
    if (best + N > x.length) break;
    for (let i = 0; i < N; i++) {
      y[k * Hs + i]! += x[best + i]! * win[i]!;
      norm[k * Hs + i]! += win[i]!;
    }
    prev = best;
  }
  for (let i = 0; i < outLen; i++) if (norm[i]! > 1e-3) y[i]! /= norm[i]!;
  return y.subarray(0, Math.round(x.length * factor));
}

/** Pitch shift by `semitones`, keeping the tempo (stretch, then resample). */
export function pitchShift(x: Float32Array, semitones: number): Float32Array {
  if (!semitones || x.length < RATE * 0.05) return x;
  const r = 2 ** (semitones / 12);
  return resample(stretch(x, r), Math.round(RATE * r), RATE);
}

/**
 * The voice's pitch per sample (YIN on a half-rate copy, 5 ms hop, 60–500
 * Hz, median-smoothed); unvoiced stretches hold the neighbouring pitch.
 * `snap` rounds to semitones, `shift` transposes.
 */
export function pitchTrack(x: Float32Array, opts: { snap?: boolean; shift?: number } = {}): Float32Array {
  const half = resample(x, RATE, RATE / 2);
  const R = RATE / 2;
  const W = 512;
  const hop = 60;
  const minLag = Math.floor(R / 500);
  const maxLag = Math.ceil(R / 60);
  const frames: number[] = [];
  const d = new Float32Array(maxLag + 1);
  for (let s = 0; s + W + maxLag < half.length; s += hop) {
    let energy = 0;
    for (let i = 0; i < W; i++) energy += half[s + i]! * half[s + i]!;
    if (energy / W < 1e-4) {
      frames.push(0);
      continue;
    }
    for (let tau = 1; tau <= maxLag; tau++) {
      let acc = 0;
      for (let i = 0; i < W; i++) {
        const q = half[s + i]! - half[s + i + tau]!;
        acc += q * q;
      }
      d[tau] = acc;
    }
    let run = 0;
    let f = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      run += d[tau]!;
      const cm = run ? (d[tau]! * tau) / run : 1;
      if (tau >= minLag && cm < 0.15) {
        while (tau + 1 <= maxLag && d[tau + 1]! < d[tau]!) tau++;
        const a = d[tau - 1]!;
        const b = d[tau]!;
        const c = d[tau + 1] ?? b;
        const den = a - 2 * b + c;
        f = R / (tau + (den ? (0.5 * (a - c)) / den : 0));
        break;
      }
    }
    frames.push(f);
  }
  // median of 5 against octave slips
  const med = frames.map((v, i) => {
    if (v <= 0) return 0;
    const w = frames
      .slice(Math.max(0, i - 2), i + 3)
      .filter((u) => u > 0)
      .sort((p, q) => p - q);
    return w[w.length >> 1]!;
  });
  const first = med.find((v) => v > 0) ?? 110;
  let last = first;
  const held = med.map((v) => (v > 0 ? (last = v) : last));
  const k = 2 ** ((opts.shift ?? 0) / 12);
  const snap = (f: number) => (opts.snap ? 440 * 2 ** (Math.round(12 * Math.log2(f / 440)) / 12) : f);
  const out = new Float32Array(x.length);
  const glide = Math.exp(-1 / (RATE * (opts.snap ? 0.008 : 0.02)));
  const hopFull = hop * 2;
  let cur = snap(held[0] ?? first) * k;
  for (let i = 0; i < x.length; i++) {
    const fi = Math.max(0, Math.min(held.length - 1, Math.floor((i - W) / hopFull)));
    const target = snap(held[fi] ?? first) * k;
    cur = glide * cur + (1 - glide) * target;
    out[i] = Math.min(1000, Math.max(30, cur));
  }
  return out;
}

// ── robot (channel vocoder) ─────────────────────────────────────────────────

/** Band-limited (PolyBLEP) sawtooth following a per-sample frequency. */
function sawtooth(freq: Float32Array): Float32Array {
  const y = new Float32Array(freq.length);
  let ph = 0;
  for (let i = 0; i < freq.length; i++) {
    const dt = freq[i]! / RATE;
    let v = 2 * ph - 1;
    if (ph < dt) {
      const t = ph / dt;
      v -= t + t - t * t - 1;
    } else if (ph > 1 - dt) {
      const t = (ph - 1) / dt;
      v -= t * t + t + t + 1;
    }
    y[i] = v * 0.5;
    ph += dt;
    if (ph >= 1) ph -= 1;
  }
  return y;
}

/**
 * Channel vocoder: the voice's loudness in 22 bands (90–9000 Hz) imposed on
 * a buzz (`hz`: fixed, or per sample from {@link pitchTrack}); hiss in the
 * top bands keeps consonants. `balance` (0..1) brings each band's output
 * toward a speech-like level, so dark recordings stay understandable.
 */
export function vocoder(x: Float32Array, hz: number | Float32Array, balance: number): Float32Array {
  const bands = 22;
  const lo = 90;
  const hi = 9000;
  const saw = sawtooth(typeof hz === 'number' ? new Float32Array(x.length).fill(hz) : hz);
  const hiss = noise(x.length, 98765);
  const ratio = (hi / lo) ** (1 / bands);
  const q = (Math.sqrt(ratio) / (ratio - 1)) * 1.2;
  const att = Math.exp(-1 / (RATE * 0.004));
  const rel = Math.exp(-1 / (RATE * 0.025));
  const out = new Float32Array(x.length);
  const car = new Float32Array(x.length);
  for (let b = 0; b < bands; b++) {
    const f = lo * ratio ** (b + 0.5);
    const mod = biquad(biquad(x, 'bp', f, q), 'bp', f, q);
    const mix = f > 3500 ? 0.65 : f > 2000 ? 0.25 : 0;
    for (let i = 0; i < x.length; i++) car[i] = saw[i]! * (1 - mix) + hiss[i]! * mix * 0.5;
    const cb = biquad(biquad(car, 'bp', f, q), 'bp', f, q);
    let e = 0;
    let energy = 0;
    for (let i = 0; i < x.length; i++) {
      const r = Math.abs(mod[i]!);
      e = r > e ? att * e + (1 - att) * r : rel * e + (1 - rel) * r;
      cb[i] = cb[i]! * e;
      energy += cb[i]! * cb[i]!;
    }
    let g = 1;
    if (balance > 0) {
      const level = Math.sqrt(energy / x.length) + 1e-9;
      const ref = f < 200 ? f / 200 : f > 2500 ? 2500 / f : 1;
      g = (ref / level) ** balance;
    }
    for (let i = 0; i < x.length; i++) out[i]! += cb[i]! * g;
  }
  return out;
}

/** Ring modulation. */
export const ringMod = (x: Float32Array, hz: number) => x.map((v, i) => v * Math.sin((2 * Math.PI * hz * i) / RATE));

// ── dynamics ────────────────────────────────────────────────────────────────

/** Compressor. `amount` 0..1: threshold −14..−32 dBFS (speech sits near −20
 *  after levelMatch), ratio 1.5:1..8:1, soft knee; 5 ms RMS detector
 *  looking 3 ms ahead, 2 ms attack, 100 ms release. */
export function compress(x: Float32Array, amount: number): Float32Array {
  if (amount <= 0) return x;
  const thr = -14 - 18 * amount;
  const ratio = 1.5 + 6.5 * amount;
  const knee = 6;
  const la = Math.round(RATE * 0.003);
  const det = Math.exp(-1 / (RATE * 0.005));
  const att = Math.exp(-1 / (RATE * 0.002));
  const rel = Math.exp(-1 / (RATE * 0.1));
  const y = new Float32Array(x.length);
  let ms = 0;
  let gr = 0;
  for (let i = 0; i < x.length + la; i++) {
    const a = x[i] ?? 0;
    ms = det * ms + (1 - det) * a * a;
    const over = 10 * Math.log10(ms + 1e-12) - thr;
    const target =
      over <= -knee / 2 ? 0 : over >= knee / 2 ? over * (1 - 1 / ratio) : ((over + knee / 2) ** 2 / (2 * knee)) * (1 - 1 / ratio);
    gr = target > gr ? att * gr + (1 - att) * target : rel * gr + (1 - rel) * target;
    const j = i - la;
    if (j >= 0) y[j] = x[j]! * 10 ** (-gr / 20);
  }
  return y;
}

/** Look-ahead peak limiter: nothing above `ceiling`. */
export function limit(x: Float32Array, ceiling = 0.95): Float32Array {
  const la = Math.round(RATE * 0.003);
  const rel = Math.exp(-1 / (RATE * 0.06));
  const need = x.map((v) => Math.min(1, ceiling / (Math.abs(v) + 1e-9)));
  const y = new Float32Array(x.length);
  let g = 1;
  for (let i = 0; i < x.length; i++) {
    let m = 1;
    for (let k = i; k < Math.min(x.length, i + la); k++) m = Math.min(m, need[k]!);
    g = m < g ? m : rel * g + (1 - rel) * m;
    y[i] = Math.max(-ceiling, Math.min(ceiling, x[i]! * g));
  }
  return y;
}

// ── putting it together ─────────────────────────────────────────────────────

/** The effects on mono samples at {@link RATE}, each keeping the level. */
export function applyEffects(x: Float32Array, e: Effects): Float32Array {
  let y = x;
  if (e.pitch) y = keepLevel(y, pitchShift(y, e.pitch));
  if (e.robot !== 'off') {
    const carrier = e.robot === 'fixed' ? e.robotHz : pitchTrack(y, { snap: e.robot === 'snap', shift: e.robotShift });
    y = keepLevel(y, vocoder(y, carrier, e.robotBalance));
  }
  if (e.ring > 0) y = keepLevel(y, ringMod(y, e.ring));
  if (e.compress > 0) y = keepLevel(y, compress(y, e.compress));
  if (e.lowpass > 0) y = keepLevel(y, lowpass(y, e.lowpass));
  if (e.radio) y = keepLevel(y, radio(y));
  if (e.reverb > 0) y = keepLevel(y, reverb(y, e.reverb));
  return y;
}

/** Short fades at both ends (no clicks at a cut). */
function fade(x: Float32Array): Float32Array {
  const n = Math.min(Math.round(RATE * 0.008), x.length >> 1);
  const y = x.slice();
  for (let i = 0; i < n; i++) {
    const g = i / n;
    y[i]! *= g;
    y[y.length - 1 - i]! *= g;
  }
  return y;
}

/** Join pieces with a pause before each (`gapMs`), then limit the peaks. */
export function join(pieces: { samples: Float32Array; gapMs: number }[]): Float32Array {
  const gaps = pieces.map((p, i) => (i === 0 ? 0 : Math.round((RATE * p.gapMs) / 1000)));
  const total = pieces.reduce((a, p, i) => a + p.samples.length + gaps[i]!, 0);
  const out = new Float32Array(total);
  let o = 0;
  pieces.forEach((p, i) => {
    o += gaps[i]!;
    out.set(fade(p.samples), o);
    o += p.samples.length;
  });
  return limit(out);
}
