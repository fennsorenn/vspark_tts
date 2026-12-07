/**
 * ElevenLabs' own API (it is not OpenAI-compatible). Account values:
 * `apiKey`, `model` and `voice` (a voice id) defaults. Audio comes as raw
 * 24 kHz PCM and is wrapped in a WAV header.
 */
import type { AccountProviderDef } from '@vspark/plugin-sdk';
import { pcm16ToWav, wavDuration } from '../wav.js';
import { failure, TtsError, type Fetch, type SpeechAudio, type SynthRequest } from './types.js';

export const ELEVENLABS_API = 'https://api.elevenlabs.io/v1';
export const ELEVENLABS_DEFAULTS = {
  model: 'eleven_multilingual_v2',
  // "Rachel", one of the default voices every account has.
  voice: '21m00Tcm4TlvDq8ikWAM',
};
const SAMPLE_RATE = 24_000;

export async function elevenlabsSpeak(
  fetch: Fetch,
  values: Record<string, string>,
  req: SynthRequest
): Promise<SpeechAudio> {
  if (!values.apiKey) throw new TtsError('The ElevenLabs account has no API key');
  const voice = encodeURIComponent(req.voice || values.voice?.trim() || ELEVENLABS_DEFAULTS.voice);
  const res = await fetch(`${ELEVENLABS_API}/text-to-speech/${voice}?output_format=pcm_${SAMPLE_RATE}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': values.apiKey },
    body: JSON.stringify({
      text: req.text,
      model_id: values.model?.trim() || ELEVENLABS_DEFAULTS.model,
      ...(req.speed !== 1 ? { voice_settings: { speed: Math.min(1.2, Math.max(0.7, req.speed)) } } : {}),
    }),
    ...(req.signal ? { signal: req.signal } : {}),
  });
  if (!res.ok) throw await failure(res, 'ElevenLabs request failed');
  const pcm = new Uint8Array(await res.arrayBuffer());
  if (pcm.byteLength === 0) throw new TtsError('ElevenLabs returned no audio');
  const data = pcm16ToWav(pcm, SAMPLE_RATE);
  return { data, mime: 'audio/wav', duration: wavDuration(data) ?? pcm.byteLength / (SAMPLE_RATE * 2) };
}

export function elevenlabsProvider(fetch: Fetch): AccountProviderDef {
  return {
    id: 'elevenlabs',
    label: 'account.elevenlabs.label',
    icon: '🗣️',
    setupHelp: 'account.elevenlabs.setup',
    auth: {
      kind: 'api_key',
      fields: [
        { path: 'apiKey', control: 'text', label: 'account.apiKey', secret: true },
        { path: 'model', control: 'text', label: 'account.model', placeholder: ELEVENLABS_DEFAULTS.model },
        { path: 'voice', control: 'text', label: 'account.voiceId', hint: 'account.elevenlabs.voiceHint', placeholder: ELEVENLABS_DEFAULTS.voice },
      ],
    },
    async verify(values) {
      const res = await fetch(`${ELEVENLABS_API}/user/subscription`, {
        headers: { 'xi-api-key': values.apiKey ?? '' },
      });
      if (res.status === 401 || res.status === 403) {
        // A key restricted to text-to-speech may not read the subscription:
        // it is valid all the same.
        const body = await res.text().catch(() => '');
        if (/missing_permissions/.test(body)) return { label: 'ElevenLabs' };
        throw new Error('the API key was refused');
      }
      if (!res.ok) throw await failure(res, 'ElevenLabs answered');
      const j = (await res.json().catch(() => ({}))) as { tier?: string };
      return { label: `ElevenLabs${j.tier ? ` (${j.tier})` : ''}` };
    },
  };
}
