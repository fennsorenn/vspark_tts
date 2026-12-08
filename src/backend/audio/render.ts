/**
 * One render: generated pieces of speech (WAV) → effects → joined WAV. Runs
 * in the audio worker; pure, so tests call it directly.
 */
import type { Effects } from '../../shared/effects.js';
import { floatToWav } from '../wav.js';
import { RATE, applyEffects, join, levelMatch, readWav, resample } from './dsp.js';

export interface RenderPiece {
  /** WAV bytes (16-bit PCM or 32-bit float). */
  wav: Uint8Array;
  effects: Effects;
  /** 0..1, applied to the samples (advanced mode; basic mode plays at its
   *  volume instead and passes 1). */
  volume: number;
  /** Pause before this piece (the first piece's is ignored). */
  gapMs: number;
}

export interface RenderJob {
  pieces: RenderPiece[];
  /** Bring each piece to a common loudness first (voices of different
   *  engines differ by up to ~12 dB); off keeps the voice's own level. */
  levelMatch: boolean;
}

export class RenderError extends Error {}

export function render(job: RenderJob): Uint8Array {
  const out = job.pieces.map((p) => {
    const w = readWav(p.wav);
    if (!w) throw new RenderError('not_wav');
    let x = resample(w.samples, w.rate, RATE);
    if (job.levelMatch) x = levelMatch(x);
    const y = applyEffects(x, p.effects);
    return { samples: p.volume === 1 ? y : y.map((v) => v * p.volume), gapMs: p.gapMs };
  });
  return floatToWav(join(out), RATE);
}
