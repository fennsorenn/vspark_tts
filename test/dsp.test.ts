import { describe, expect, it } from 'vitest';
import {
  RATE,
  applyEffects,
  compress,
  join,
  levelMatch,
  limit,
  pitchShift,
  pitchTrack,
  readWav,
  resample,
  vocoder,
} from '../src/backend/audio/dsp.js';
import { render } from '../src/backend/audio/render.js';
import { asEffects } from '../src/shared/effects.js';
import { floatToWav, pcm16ToWav } from '../src/backend/wav.js';

const sine = (hz: number, seconds: number, rate = RATE, amp = 0.3) =>
  new Float32Array(Math.round(rate * seconds)).map((_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (x: Float32Array) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
/** Frequency from upward zero crossings (a clean tone). */
const freq = (x: Float32Array) => {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++;
  return n / (x.length / RATE);
};
const finite = (x: Float32Array) => x.every((v) => Number.isFinite(v));

describe('dsp', () => {
  it('reads 16-bit and float WAVs, stereo mixed down', () => {
    const w = readWav(floatToWav(sine(200, 0.1, 16000), 16000))!;
    expect(w.rate).toBe(16000);
    expect(w.samples.length).toBe(1600);
    const stereo = new Uint8Array(8);
    new DataView(stereo.buffer).setInt16(0, 16384, true); // L = 0.5, R = 0
    expect(readWav(pcm16ToWav(stereo, 8000, 2))!.samples[0]).toBeCloseTo(0.25);
    expect(readWav(new Uint8Array([0xff, 0xfb, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeUndefined();
  });

  it('resamples keeping the frequency', () => {
    const y = resample(sine(300, 0.5, 22050), 22050, RATE);
    expect(y.length).toBe(Math.round(0.5 * RATE));
    expect(freq(y)).toBeCloseTo(300, -1);
  });

  it('pitch shift moves the frequency, not the length', () => {
    const x = sine(200, 0.6);
    const up = pitchShift(x, 12);
    expect(up.length).toBeGreaterThan(x.length * 0.95);
    expect(up.length).toBeLessThan(x.length * 1.05);
    expect(freq(up.subarray(2000, up.length - 2000)) / 400).toBeCloseTo(1, 1);
  });

  it('tracks a tone’s pitch; snap rounds to semitones; shift transposes', () => {
    const f0 = pitchTrack(sine(150, 0.5));
    expect(f0[6000]).toBeGreaterThan(145);
    expect(f0[6000]).toBeLessThan(155);
    // 150 Hz is between D3 (146.8) and D#3 (155.6): snaps to D3
    expect(pitchTrack(sine(150, 0.5), { snap: true })[6000]).toBeCloseTo(146.83, 0);
    expect(pitchTrack(sine(150, 0.5), { shift: 12 })[6000]).toBeGreaterThan(290);
  });

  it('the vocoder makes sound from sound, at the buzz’s pitch', () => {
    const y = vocoder(sine(220, 0.4, RATE, 0.3).map((v, i) => v + 0.2 * Math.sin((2 * Math.PI * 1200 * i) / RATE)), 100, 0.5);
    expect(finite(y)).toBe(true);
    expect(rms(y)).toBeGreaterThan(1e-4);
  });

  it('every effect keeps the level and gives finite samples', () => {
    const x = levelMatch(sine(180, 0.5));
    for (const raw of [
      { pitch: -5 },
      { robot: 'fixed' },
      { robot: 'follow', robotShift: -3 },
      { robot: 'snap', ring: 40 },
      { compress: 1 },
      { lowpass: 800 },
      { radio: true },
      { reverb: 0.6 },
    ]) {
      const y = applyEffects(x, asEffects(raw));
      expect(finite(y), JSON.stringify(raw)).toBe(true);
      expect(rms(y.subarray(0, x.length)) / rms(x), JSON.stringify(raw)).toBeCloseTo(1, 0);
    }
    expect(applyEffects(x, asEffects({ reverb: 0.6 })).length).toBeGreaterThan(x.length); // its tail
    expect(applyEffects(x, asEffects({}))).toBe(x);
  });

  it('the compressor narrows loud against quiet', () => {
    const x = new Float32Array(RATE).map((_, i) => (i < RATE / 2 ? 0.05 : 0.5) * Math.sin(i / 3));
    const y = compress(x, 1);
    const ratio = (a: Float32Array) => rms(a.subarray(RATE / 2 + 2000)) / rms(a.subarray(2000, RATE / 2));
    expect(ratio(y)).toBeLessThan(ratio(x) / 2);
  });

  it('the limiter keeps peaks under the ceiling', () => {
    const y = limit(sine(100, 0.2, RATE, 1.8), 0.95);
    expect(Math.max(...y.map(Math.abs))).toBeLessThanOrEqual(0.95);
  });

  it('joins with pauses before all but the first piece', () => {
    const a = sine(200, 0.1);
    const out = join([
      { samples: a, gapMs: 500 },
      { samples: a, gapMs: 100 },
    ]);
    expect(out.length).toBe(a.length * 2 + RATE * 0.1);
  });
});

describe('render', () => {
  it('joins pieces of different rates, matched in loudness, with their volumes', () => {
    const quiet = floatToWav(sine(200, 0.3, 16000, 0.02), 16000);
    const loud = floatToWav(sine(200, 0.3, 22050, 0.6), 22050);
    const none = asEffects({});
    const out = readWav(
      render({
        levelMatch: true,
        pieces: [
          { wav: quiet, effects: none, volume: 1, gapMs: 0 },
          { wav: loud, effects: none, volume: 1, gapMs: 100 },
          { wav: loud, effects: none, volume: 0.5, gapMs: 100 },
        ],
      })
    )!;
    expect(out.rate).toBe(RATE);
    const n = Math.round(0.3 * RATE);
    const g = Math.round(0.1 * RATE);
    const a = rms(out.samples.subarray(500, n - 500));
    const b = rms(out.samples.subarray(n + g + 500, 2 * n + g - 500));
    const c = rms(out.samples.subarray(2 * n + 2 * g + 500, 3 * n + 2 * g - 500));
    expect(a / b).toBeCloseTo(1, 1);
    expect(c / b).toBeCloseTo(0.5, 1);
  });

  it('keeps the voice’s own level without level matching (basic mode)', () => {
    const wav = floatToWav(sine(200, 0.3, RATE, 0.05), RATE);
    const out = readWav(render({ levelMatch: false, pieces: [{ wav, effects: asEffects({ lowpass: 2000 }), volume: 1, gapMs: 0 }] }))!;
    expect(rms(out.samples) / rms(sine(200, 0.3, RATE, 0.05))).toBeCloseTo(1, 1);
  });

  it('refuses audio that is not a WAV', () => {
    expect(() => render({ levelMatch: false, pieces: [{ wav: new Uint8Array([0xff, 0xfb]), effects: asEffects({}), volume: 1, gapMs: 0 }] })).toThrow(
      'not_wav'
    );
  });
});
