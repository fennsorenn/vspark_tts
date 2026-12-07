/**
 * OpenAI-compatible `POST <base>/audio/speech` — OpenAI itself and the
 * self-hosted servers that copy its API (Kokoro-FastAPI, Speaches, LocalAI,
 * openedai-speech, …). Account values: `baseUrl` (default OpenAI), `apiKey`
 * (optional for local servers), `model`, `voice` (defaults).
 */
import type { AccountProviderDef } from '@vspark/plugin-sdk';
import { estimateDuration, wavDuration } from '../wav.js';
import { failure, TtsError, type Fetch, type SpeechAudio, type SynthRequest } from './types.js';

export const OPENAI_DEFAULTS = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini-tts',
  voice: 'alloy',
};

export const baseOf = (values: Record<string, string>): string =>
  (values.baseUrl?.trim() || OPENAI_DEFAULTS.baseUrl).replace(/\/+$/, '');

const headers = (values: Record<string, string>): Record<string, string> => ({
  'Content-Type': 'application/json',
  ...(values.apiKey ? { Authorization: `Bearer ${values.apiKey}` } : {}),
});

export async function openaiSpeak(
  fetch: Fetch,
  values: Record<string, string>,
  req: SynthRequest
): Promise<SpeechAudio> {
  const res = await fetch(`${baseOf(values)}/audio/speech`, {
    method: 'POST',
    headers: headers(values),
    body: JSON.stringify({
      model: values.model?.trim() || OPENAI_DEFAULTS.model,
      input: req.text,
      voice: req.voice || values.voice?.trim() || OPENAI_DEFAULTS.voice,
      response_format: 'wav',
      ...(req.speed !== 1 ? { speed: req.speed } : {}),
    }),
    ...(req.signal ? { signal: req.signal } : {}),
  });
  if (!res.ok) throw await failure(res, 'Speech request failed');
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength === 0) throw new TtsError('The speech server returned no audio');
  const type = res.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/wav';
  // Some servers ignore `response_format` and send mp3: play it anyway.
  const duration = wavDuration(data);
  return {
    data,
    mime: duration !== undefined ? 'audio/wav' : type.startsWith('audio/') ? type : 'audio/mpeg',
    duration: duration ?? estimateDuration(req.text, req.speed),
  };
}

export function openaiProvider(fetch: Fetch): AccountProviderDef {
  return {
    id: 'openai',
    label: 'account.openai.label',
    icon: '🗣️',
    setupHelp: 'account.openai.setup',
    auth: {
      kind: 'api_key',
      fields: [
        { path: 'baseUrl', control: 'text', label: 'account.baseUrl', hint: 'account.openai.baseUrlHint', placeholder: OPENAI_DEFAULTS.baseUrl },
        { path: 'apiKey', control: 'text', label: 'account.apiKey', hint: 'account.openai.apiKeyHint', secret: true, required: false },
        { path: 'model', control: 'text', label: 'account.model', placeholder: OPENAI_DEFAULTS.model },
        { path: 'voice', control: 'text', label: 'account.voice', placeholder: OPENAI_DEFAULTS.voice },
      ],
    },
    // A server that lists models is reachable and accepts the key; one
    // without a model list (404) is accepted as long as it answers.
    async verify(values) {
      const base = baseOf(values);
      const res = await fetch(`${base}/models`, { headers: headers(values) });
      if (res.status === 401 || res.status === 403) throw new Error('the API key was refused');
      if (!res.ok && res.status !== 404) throw await failure(res, 'The server answered');
      return { label: new URL(base).host };
    },
  };
}
