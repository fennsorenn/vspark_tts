import { describe, expect, it, vi } from 'vitest';
import { limitText, speakSettings, SpeechService } from '../src/backend/service.js';
import type { SpeechAudio } from '../src/backend/providers/types.js';

describe('speak settings', () => {
  it('normalizes raw inputs; the account follows the provider', () => {
    expect(speakSettings({ provider: 'elevenlabs', openaiAccount: 'a', elevenlabsAccount: 'b', volume: 3, mode: 'x', channel: ' ' })).toMatchObject({
      provider: 'elevenlabs',
      account: 'b',
      volume: 1,
      mode: 'queue',
      channel: 'main',
    });
    expect(speakSettings({}, 'overlap')).toMatchObject({ provider: 'local', localVoice: 'piper-de_DE-thorsten-medium', mode: 'overlap', speed: 1 });
    expect(speakSettings({ localVoice: 'community', communityVoice: 'https://huggingface.co/me/voice#2@de' }).localVoice).toBe('community:me/voice#2@de');
  });

  it('the pronunciation dictionary is on unless switched off', () => {
    expect(speakSettings({}).pronunciations).toBe(true);
    expect(speakSettings({ pronunciations: 'x' }).pronunciations).toBe(true);
    expect(speakSettings({ pronunciations: false }).pronunciations).toBe(false);
  });

  it('cuts long text at a word', () => {
    expect(limitText('one two three four', 15)).toBe('one two three…');
    expect(limitText('abcdefghijkl mn', 12)).toBe('abcdefghijkl…');
    expect(limitText('  a   b ', 10)).toBe('a b');
  });
});

describe('SpeechService', () => {
  const audio: SpeechAudio = { data: new Uint8Array([1]), mime: 'audio/wav', duration: 1 };
  const ctx = (accounts: Partial<Record<string, unknown>> = {}) => {
    const media = { play: vi.fn(() => 'cue'), stop: vi.fn() };
    const c = {
      accounts: {
        get: () => undefined,
        defaultFor: () => undefined,
        credentials: () => undefined,
        ...accounts,
      },
      media,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      config: { maxChars: 10 },
    };
    return c as never as ConstructorParameters<typeof SpeechService>[0] & { media: typeof media };
  };

  it('a switched-off dictionary reaches the local engine', async () => {
    const local = { synth: vi.fn(async () => audio), dispose: vi.fn() };
    const s = new SpeechService(ctx(), fetch, local as never);
    await s.synthesize('p', 'hi', speakSettings({}));
    await s.synthesize('p', 'hi', speakSettings({ pronunciations: false }));
    expect(local.synth.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      expect.not.objectContaining({ pronunciations: false }),
      expect.objectContaining({ pronunciations: false }),
    ]);
  });

  it('local voices go to the local engine; the text is limited', async () => {
    const local = { synth: vi.fn(async () => audio), dispose: vi.fn() };
    const c = ctx();
    const s = new SpeechService(c, fetch, local);
    const u = s.speak('p', 'hello you there', speakSettings({ volume: 0.5 }));
    await u!.audioReady;
    await Promise.resolve();
    expect(local.synth).toHaveBeenCalledWith('piper-de_DE-thorsten-medium', expect.objectContaining({ text: 'hello you…' }));
    expect(c.media.play).toHaveBeenCalledWith('p', { data: audio.data, mime: 'audio/wav', volume: 0.5 });
    expect(s.speak('p', ' !! ', speakSettings({}))).toBeUndefined();
    s.dispose();
    expect(local.dispose).toHaveBeenCalled();
  });

  it('remote providers need an account of the project', async () => {
    const local = { synth: vi.fn(), dispose: vi.fn() };
    const s = new SpeechService(ctx(), fetch, local);
    await expect(s.synthesize('p', 'hi', speakSettings({ provider: 'openai' }))).rejects.toThrow(/Accounts window/);
    const s2 = new SpeechService(
      ctx({ get: () => ({ id: 'a', projectId: 'other', provider: 'tts:openai' }) }),
      fetch,
      local
    );
    await expect(s2.synthesize('p', 'hi', speakSettings({ provider: 'openai', openaiAccount: 'a' }))).rejects.toThrow(/no longer exists/);
  });

  it('uses the default account and its values', async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([0xff, 0xfb]), { headers: { 'content-type': 'audio/mpeg' } }));
    const s = new SpeechService(
      ctx({
        defaultFor: () => ({ id: 'a', projectId: 'p', provider: 'tts:openai' }),
        credentials: () => ({ baseUrl: 'http://x/v1' }),
      }),
      f as unknown as typeof fetch,
      { synth: vi.fn(), dispose: vi.fn() }
    );
    await s.synthesize('p', 'hi', speakSettings({ provider: 'openai' }));
    expect(f).toHaveBeenCalledWith('http://x/v1/audio/speech', expect.anything());
  });
});
