import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendSdk } from '@vspark/plugin-sdk';
import { createNodes } from '../src/backend/nodes.js';
import { SpeechService } from '../src/backend/service.js';
import { AudioMixer } from '../src/backend/audio/mixer.js';
import { floatToWav } from '../src/backend/wav.js';
import type { SpeechAudio } from '../src/backend/providers/types.js';
import { fakeBackendSdk, wire } from './fakeSdk.js';
import { VOICE_FIELDS } from '../src/shared/settings.js';

const audio = (duration: number): SpeechAudio => ({ data: new Uint8Array([1]), mime: 'audio/wav', duration });

function setup(synth: (voice: string, req: { text: string }) => Promise<SpeechAudio>) {
  const media = { play: vi.fn(() => 'cue'), stop: vi.fn() };
  const ctx = {
    accounts: { get: () => undefined, defaultFor: () => undefined, credentials: () => undefined },
    media,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    config: {},
  } as never;
  const local = { synth: vi.fn(synth), dispose: vi.fn() };
  const service = new SpeechService(ctx, fetch, local, new AudioMixer({ inline: true }));
  const [Speak, Control, Alert] = createNodes(fakeBackendSdk as unknown as BackendSdk, () => service) as unknown as (new () => {
    _config: Record<string, unknown>;
    unbind(): void;
  })[];
  const make = (C: new () => { _config: Record<string, unknown>; unbind(): void }, values: Record<string, unknown>, outs: string[]) => {
    const n = new C();
    n._config = { _projectId: 'p' };
    const all = Object.fromEntries([...VOICE_FIELDS, 'template', 'text', 'action'].map((k) => [k, undefined]));
    return { node: n, ...wire(n, { ...all, ...values }, outs) };
  };
  return { service, media, local, Speak: Speak!, Control: Control!, Alert: Alert!, make };
}

const VOICE = { provider: 'local', localVoice: 'piper-en_US-amy-medium', mode: undefined, channel: undefined };
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('tts_speak', () => {
  it('speaks its text input (or a string payload) and reports started / finished', async () => {
    const s = setup(async () => audio(2));
    const n = s.make(s.Speak, { ...VOICE, text: 'Hello' }, ['started', 'finished', 'failed']);
    n.call('onSpeak');
    await flush();
    expect(s.local.synth).toHaveBeenCalledWith('piper-en_US-amy-medium', expect.objectContaining({ text: 'Hello' }));
    expect(n.emitted).toEqual([['started', { duration: 2 }]]);
    await flush(2300);
    expect(n.emitted.at(-1)).toEqual(['finished', undefined]);

    const m = s.make(s.Speak, { ...VOICE, text: '' }, ['started', 'finished', 'failed']);
    m.call('onSpeak', 'from payload');
    await flush();
    expect(s.local.synth).toHaveBeenLastCalledWith('piper-en_US-amy-medium', expect.objectContaining({ text: 'from payload' }));
  });

  it('reports failures', async () => {
    const s = setup(async () => {
      throw new Error('no voice');
    });
    const n = s.make(s.Speak, { ...VOICE, text: 'Hello' }, ['started', 'finished', 'failed']);
    n.call('onSpeak');
    await flush();
    expect(n.emitted).toEqual([['failed', 'no voice']]);
  });
});

describe('tts_control', () => {
  it('skips / clears a channel', async () => {
    const s = setup(async () => audio(5));
    const speak = s.make(s.Speak, { ...VOICE, text: 'a' }, ['started', 'finished', 'failed']);
    speak.call('onSpeak');
    speak.call('onSpeak');
    await flush();
    const c = s.make(s.Control, { action: 'clear', channel: '' }, []);
    c.call('onFire');
    expect(s.service.queue.waiting('p')).toBe(0);
    c.call('onSkip');
    expect(s.media.stop).toHaveBeenCalledWith('p', 'cue');
  });
});

describe('tts_alert', () => {
  const item = { text: 'Ada raids!', data: { displayName: 'Ada', viewerCount: 5 } };

  it('claims synchronously, is ready once generated, speaks on started, done at the end', async () => {
    const s = setup(async () => audio(3));
    const n = s.make(s.Alert, { ...VOICE, template: '${displayName} brings ${viewerCount}. ${message}' }, ['claim', 'ready', 'done']);
    n.call('onPrepare', { instance: 7, item });
    expect(n.emitted).toEqual([['claim', { instance: 7 }]]);
    expect(s.local.synth).toHaveBeenCalledWith('piper-en_US-amy-medium', expect.objectContaining({ text: 'Ada brings 5. Ada raids!' }));
    await flush();
    expect(n.emitted.at(-1)).toEqual(['ready', { instance: 7 }]);
    expect(s.media.play).not.toHaveBeenCalled(); // held until the alert shows
    n.call('onStarted', { instance: 7 });
    await flush();
    expect(s.media.play).toHaveBeenCalled();
    await flush(3300);
    expect(n.emitted.at(-1)).toEqual(['done', { instance: 7 }]);
  });

  it('does not take part without text; stop cancels; a failure does not hold the alert', async () => {
    const s = setup(async () => audio(3));
    const quiet = s.make(s.Alert, { ...VOICE, template: '   ' }, ['claim', 'ready', 'done']);
    quiet.call('onPrepare', { instance: 1, item });
    expect(quiet.emitted).toEqual([]);

    const n = s.make(s.Alert, { ...VOICE, template: '${message}' }, ['claim', 'ready', 'done']);
    n.call('onPrepare', { instance: 2, item });
    await flush();
    n.call('onStarted', { instance: 2 });
    await flush();
    n.call('onStop', { instance: 2 });
    expect(s.media.stop).toHaveBeenCalledWith('p', 'cue');
    expect(n.emitted.map((e) => e[0])).toEqual(['claim', 'ready', 'done']);

    const f = setup(async () => {
      throw new Error('down');
    });
    const m = f.make(f.Alert, { ...VOICE, template: '${message}' }, ['claim', 'ready', 'done']);
    m.call('onPrepare', { instance: 3, item });
    await flush();
    expect(m.emitted.map((e) => e[0])).toEqual(['claim', 'ready', 'done']);
  });

  it("in advanced mode only the template's tags count, unless viewers may use tags", async () => {
    vi.useRealTimers();
    const wavAudio = async (): Promise<SpeechAudio> => ({ data: floatToWav(new Float32Array(2400).fill(0.1), 24000), mime: 'audio/wav', duration: 0.1 });
    const voices = [
      { name: 'one', localVoice: 'a' },
      { name: 'two', localVoice: 'b' },
    ];
    const said = async (viewerTags: boolean) => {
      const s = setup(wavAudio);
      const n = s.make(s.Alert, { ...VOICE, advanced: true, voices, viewerTags, template: '[two] ${displayName}: ${message}' }, ['claim', 'ready', 'done']);
      n.call('onPrepare', { instance: 1, item: { text: '[one] hi [x]', data: { displayName: 'A[two]' } } });
      await vi.waitFor(() => expect(s.local.synth).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      return s.local.synth.mock.calls.map(([v, r]) => [v, (r as { text: string }).text]);
    };
    expect(await said(false)).toEqual([['b', 'A[two]: [one] hi [x]']]);
    // (the lone ':' between two tags is not speakable: skipped)
    expect(await said(true)).toEqual([
      ['b', 'A'],
      ['a', 'hi'],
    ]);
  });

  it('an alert that finishes before its speech started drops it; unbind drops held ones', async () => {
    const s = setup(async () => audio(3));
    const n = s.make(s.Alert, { ...VOICE, template: '${message}' }, ['claim', 'ready', 'done']);
    n.call('onPrepare', { instance: 4, item });
    await flush();
    n.call('onFinished', { instance: 4 });
    n.call('onPrepare', { instance: 5, item });
    n.node.unbind();
    await flush();
    expect(s.media.play).not.toHaveBeenCalled();
  });
});
