import { describe, expect, it } from 'vitest';
import { estimateDuration, floatToWav, pcm16ToWav, wavDuration } from '../src/backend/wav.js';

describe('wav', () => {
  it('wraps PCM and measures it', () => {
    const wav = pcm16ToWav(new Uint8Array(48_000), 24_000);
    expect(wav.byteLength).toBe(48_044);
    expect(wavDuration(wav)).toBe(1);
    expect(wavDuration(floatToWav(new Float32Array(11_025), 22_050))).toBe(0.5);
  });

  it('reads streamed WAVs whose data size is unset', () => {
    const wav = pcm16ToWav(new Uint8Array(24_000), 24_000);
    new DataView(wav.buffer).setUint32(40, 0xffffffff, true);
    expect(wavDuration(wav)).toBe(0.5);
  });

  it('is undefined for other formats; estimates from text', () => {
    expect(wavDuration(new Uint8Array([0xff, 0xfb, 0x90, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeUndefined();
    expect(estimateDuration('x'.repeat(28))).toBe(2);
    expect(estimateDuration('hi')).toBe(1);
  });

  it('clips float samples', () => {
    const wav = floatToWav(new Float32Array([2, -2]), 8000);
    const dv = new DataView(wav.buffer);
    expect([dv.getInt16(44, true), dv.getInt16(46, true)]).toEqual([32767, -32767]);
  });
});
