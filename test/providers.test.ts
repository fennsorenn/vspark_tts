import { describe, expect, it } from 'vitest';
import { openaiProvider, openaiSpeak } from '../src/backend/providers/openai.js';
import { elevenlabsProvider, elevenlabsSpeak } from '../src/backend/providers/elevenlabs.js';
import { pcm16ToWav } from '../src/backend/wav.js';

type Call = { url: string; init?: RequestInit };
function fake(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const c = { url: String(url), init };
    calls.push(c);
    return respond(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const body = (c: Call) => JSON.parse(String(c.init?.body));
const req = { text: 'Hallo', voice: '', speed: 1 };

describe('OpenAI-compatible', () => {
  it('posts to <base>/audio/speech asking for WAV, with the account defaults', async () => {
    const wav = pcm16ToWav(new Uint8Array(48_000), 24_000);
    const { f, calls } = fake(() => new Response(wav as BodyInit, { headers: { 'content-type': 'audio/wav' } }));
    const a = await openaiSpeak(f, { baseUrl: 'http://localhost:8880/v1/', model: 'kokoro', voice: 'af_bella' }, req);
    expect(calls[0]!.url).toBe('http://localhost:8880/v1/audio/speech');
    expect(body(calls[0]!)).toEqual({ model: 'kokoro', input: 'Hallo', voice: 'af_bella', response_format: 'wav' });
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(a).toMatchObject({ mime: 'audio/wav', duration: 1 });
  });

  it('defaults to OpenAI with a bearer key; the request voice and speed win', async () => {
    const { f, calls } = fake(() => new Response(new Uint8Array([0xff, 0xfb, 1, 2]), { headers: { 'content-type': 'audio/mpeg' } }));
    const a = await openaiSpeak(f, { apiKey: 'sk' }, { text: 'x'.repeat(28), voice: 'nova', speed: 2 });
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(body(calls[0]!)).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'nova', speed: 2 });
    expect((calls[0]!.init!.headers as Record<string, string>).Authorization).toBe('Bearer sk');
    // Not a WAV: played as sent, length estimated.
    expect(a).toMatchObject({ mime: 'audio/mpeg', duration: 1 });
  });

  it('reports the server error', async () => {
    const { f } = fake(() => new Response(JSON.stringify({ error: { message: 'bad voice' } }), { status: 400 }));
    await expect(openaiSpeak(f, {}, req)).rejects.toThrow(/HTTP 400 — bad voice/);
  });

  it('verify: key refused → error; no model list → fine', async () => {
    await expect(openaiProvider(fake(() => new Response('', { status: 401 })).f).verify!({ apiKey: 'x' })).rejects.toThrow(/refused/);
    await expect(openaiProvider(fake(() => new Response('', { status: 404 })).f).verify!({ baseUrl: 'http://h:1/v1' })).resolves.toEqual({ label: 'h:1' });
  });
});

describe('ElevenLabs', () => {
  it('asks for 24 kHz PCM and wraps it as WAV', async () => {
    const { f, calls } = fake(() => new Response(new Uint8Array(24_000)));
    const a = await elevenlabsSpeak(f, { apiKey: 'k' }, { text: 'Hi', voice: 'v 1', speed: 1.5 });
    expect(calls[0]!.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/v%201?output_format=pcm_24000');
    expect((calls[0]!.init!.headers as Record<string, string>)['xi-api-key']).toBe('k');
    expect(body(calls[0]!)).toEqual({ text: 'Hi', model_id: 'eleven_multilingual_v2', voice_settings: { speed: 1.2 } });
    expect(a).toMatchObject({ mime: 'audio/wav', duration: 0.5 });
  });

  it('needs a key', async () => {
    await expect(elevenlabsSpeak(fake(() => new Response('')).f, {}, req)).rejects.toThrow(/no API key/);
  });

  it('verify accepts a key limited to text to speech', async () => {
    const p = elevenlabsProvider(fake(() => new Response('{"detail":{"status":"missing_permissions"}}', { status: 401 })).f);
    await expect(p.verify!({ apiKey: 'k' })).resolves.toEqual({ label: 'ElevenLabs' });
    const q = elevenlabsProvider(fake(() => new Response('{"tier":"creator"}')).f);
    await expect(q.verify!({ apiKey: 'k' })).resolves.toEqual({ label: 'ElevenLabs (creator)' });
    const r = elevenlabsProvider(fake(() => new Response('{"detail":"invalid"}', { status: 401 })).f);
    await expect(r.verify!({ apiKey: 'k' })).rejects.toThrow(/refused/);
  });
});
