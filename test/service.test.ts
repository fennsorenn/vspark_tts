import { describe, expect, it, vi } from 'vitest';
import { limitText, speakSettings, SpeechService } from '../src/backend/service.js';
import type { SpeechAudio } from '../src/backend/providers/types.js';
import { AudioMixer } from '../src/backend/audio/mixer.js';
import { readWav } from '../src/backend/audio/dsp.js';
import { floatToWav } from '../src/backend/wav.js';

const mixer = () => new AudioMixer({ inline: true });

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
    const s = new SpeechService(ctx(), fetch, local as never, mixer());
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
    const s = new SpeechService(c, fetch, local, mixer());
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
    const s = new SpeechService(ctx(), fetch, local, mixer());
    await expect(s.synthesize('p', 'hi', speakSettings({ provider: 'openai' }))).rejects.toThrow(/Accounts window/);
    const s2 = new SpeechService(
      ctx({ get: () => ({ id: 'a', projectId: 'other', provider: 'tts:openai' }) }),
      fetch,
      local,
      mixer()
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
      { synth: vi.fn(), dispose: vi.fn() },
      mixer()
    );
    await s.synthesize('p', 'hi', speakSettings({ provider: 'openai' }));
    expect(f).toHaveBeenCalledWith('http://x/v1/audio/speech', expect.anything());
  });

  describe('effects and advanced mode', () => {
    const wav = (rate: number, seconds = 0.2) =>
      floatToWav(new Float32Array(Math.round(rate * seconds)).map((_, i) => 0.2 * Math.sin(i / 5)), rate);
    const setup = (maxChars = 500, mime = 'audio/wav') => {
      const c = ctx();
      (c as unknown as { config: Record<string, unknown> }).config = { maxChars };
      const local = {
        synth: vi.fn(async (voice: string, req: { text: string; speed?: number }) => {
          const data = mime === 'audio/wav' ? wav(voice === 'b' ? 16000 : 22050) : new Uint8Array([0xff, 0xfb]);
          return { data, mime, duration: 0.2, text: req.text };
        }),
        dispose: vi.fn(),
      };
      const m = mixer();
      const render = vi.spyOn(m, 'render');
      return { c, local, render, s: new SpeechService(c, fetch, local as never, m) };
    };
    const voices = [
      { name: 'one', localVoice: 'a', speed: 1.2, volume: 0.8 },
      { name: 'two', localVoice: 'b', radio: true },
    ];

    it('speaks each tagged piece with its voice and joins them; volumes are in the audio', async () => {
      const { c, local, render, s } = setup();
      const u = s.speak('p', 'Hi there. [two] Over. [one speed=2] Out.', speakSettings({ advanced: true, voices, volume: 0.3 }));
      await u!.audioReady;
      await Promise.resolve();
      expect(local.synth.mock.calls.map(([v, r]) => [v, (r as { text: string; speed: number }).text, (r as { speed: number }).speed])).toEqual([
        ['a', 'Hi there.', 1.2],
        ['b', 'Over.', 1],
        ['a', 'Out.', 2],
      ]);
      const job = render.mock.calls[0]![0];
      expect(job.levelMatch).toBe(true);
      expect(job.pieces.map((p) => [p.volume, p.effects.radio, p.gapMs])).toEqual([
        [0.8, false, 0],
        [1, true, 140],
        [0.8, false, 140],
      ]);
      const played = (c.media.play.mock.calls[0] as unknown as [string, { data: Uint8Array; volume: number }])[1];
      expect(played.volume).toBe(1);
      expect(readWav(played.data)!.samples.length).toBeGreaterThan(0.6 * 24000);
    });

    it('without a voice list, the form’s own voice takes the tags', async () => {
      const { local, s } = setup();
      await s.render('p', 'a [speed=1.5] b', speakSettings({ advanced: true, localVoice: 'b', speed: 0.8 }));
      expect(local.synth.mock.calls.map(([v, r]) => [v, (r as { speed: number }).speed])).toEqual([
        ['b', 0.8],
        ['b', 1.5],
      ]);
    });

    it('limits the spoken text, not the tags', async () => {
      const { local, s } = setup(12);
      await s.render('p', '[two] one two [one] three four five', speakSettings({ advanced: true, voices }));
      expect(local.synth.mock.calls.map(([, r]) => (r as { text: string }).text)).toEqual(['one two', 'three…']);
    });

    it('basic mode: effects through the mixer at the voice’s level; none = the audio as it came', async () => {
      const { render, s } = setup();
      const plain = await s.render('p', 'hi \\[x\\]', speakSettings({}));
      expect(render).not.toHaveBeenCalled();
      expect(readWav(plain.data)!.rate).toBe(22050);
      const out = await s.render('p', 'hi', speakSettings({ lowpass: 1000 }));
      expect(render.mock.calls[0]![0]).toMatchObject({ levelMatch: false, pieces: [{ volume: 1 }] });
      expect(readWav(out.data)!.rate).toBe(24000);
    });

    it('basic mode speaks escaped brackets as text', async () => {
      const { local, s } = setup();
      await s.render('p', 'a \\[b\\]', speakSettings({}));
      expect((local.synth.mock.calls[0]![1] as { text: string }).text).toBe('a [b]');
    });

    it('compressed audio: basic mode skips the effects, advanced mode fails', async () => {
      const { c, s } = setup(500, 'audio/mpeg');
      expect((await s.render('p', 'hi', speakSettings({ radio: true }))).mime).toBe('audio/mpeg');
      expect(c.log.warn).toHaveBeenCalledWith(expect.stringMatching(/effects skipped/));
      await expect(s.render('p', 'hi', speakSettings({ advanced: true, voices }))).rejects.toThrow(/not WAV/);
    });

    it('nothing to say in tags only', async () => {
      const { s } = setup();
      await expect(s.render('p', '[two] [one]', speakSettings({ advanced: true, voices }))).rejects.toThrow(/nothing to say/);
    });
  });
});
