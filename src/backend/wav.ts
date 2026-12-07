/**
 * WAV helpers. Every provider is asked for uncompressed audio so the plugin
 * knows each utterance's exact length — the queue and the alert need it, and
 * viewers report nothing back.
 */

/** 16-bit PCM mono/stereo samples → a WAV file. */
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number, channels = 1): Uint8Array {
  const out = new Uint8Array(44 + pcm.byteLength);
  const dv = new DataView(out.buffer);
  const ascii = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  dv.setUint32(4, 36 + pcm.byteLength, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  ascii(36, 'data');
  dv.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

/** Float samples (-1..1) → a 16-bit WAV file. */
export function floatToWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const pcm = new Uint8Array(samples.length * 2);
  const dv = new DataView(pcm.buffer);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    dv.setInt16(i * 2, Math.round(v * 32767), true);
  }
  return pcm16ToWav(pcm, sampleRate);
}

/** A WAV file's length in seconds; undefined when it is not a WAV we can read. */
export function wavDuration(data: Uint8Array): number | undefined {
  if (data.byteLength < 12) return undefined;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (o: number) => String.fromCharCode(data[o]!, data[o + 1]!, data[o + 2]!, data[o + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return undefined;
  let byteRate = 0;
  let o = 12;
  while (o + 8 <= data.byteLength) {
    const id = tag(o);
    let size = dv.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 20 <= data.byteLength) byteRate = dv.getUint32(o + 16, true);
    if (id === 'data') {
      if (!byteRate) return undefined;
      // Streamed WAVs (e.g. some OpenAI-compatible servers) leave the size at
      // 0 or 0xFFFFFFFF: use what is there.
      if (size === 0 || size === 0xffffffff || o + 8 + size > data.byteLength)
        size = data.byteLength - (o + 8);
      return size / byteRate;
    }
    o += 8 + size + (size % 2);
  }
  return undefined;
}

/** A rough length for audio we cannot measure (compressed formats): from the
 *  text, ~14 characters a second at normal speed. */
export const estimateDuration = (text: string, speed = 1): number =>
  Math.max(1, text.length / 14 / speed);
