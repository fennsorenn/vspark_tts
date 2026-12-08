/**
 * The voice field's controls (vspark 0.18.0 field controls): the catalog
 * voices' download statuses, the test-voice and download commands — and the
 * plugin still activating on hosts without them.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import factory from '../src/backend/index.js';
import { LOCAL_VOICES } from '../src/shared/catalog.js';
import { DOWNLOAD_VOICE_COMMAND, OPENAI_PROVIDER, TEST_VOICE_COMMAND } from '../src/shared/ids.js';
import { TEST_PHRASES } from '../src/shared/phrases.js';
import { fakeBackendSdk } from './fakeSdk.js';

type Handler = (values: Record<string, unknown>, ctx: { projectId: string; locale?: string }) => unknown;

function activate(withControls = true) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
    requests.push({ url, body: JSON.parse(init?.body ?? '{}') as Record<string, unknown> });
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
  });
  const statuses = new Map<string, unknown>();
  const commands = new Map<string, Handler>();
  const account = { id: 'acc', provider: OPENAI_PROVIDER, projectId: 'p' };
  const ctx = {
    dataDir: mkdtempSync(join(tmpdir(), 'tts-cmd-')),
    config: {},
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    media: { play: vi.fn(), stop: vi.fn() },
    nodes: { register: vi.fn() },
    projects: { onUnloaded: vi.fn() },
    onDispose: vi.fn(),
    accounts: {
      defineProvider: vi.fn(),
      get: () => account,
      defaultFor: () => account,
      credentials: () => ({ baseUrl: 'http://tts.test/v1' }),
    },
    ...(withControls
      ? {
          status: { set: (id: string, s: unknown) => statuses.set(id, s) },
          commands: {
            handle: (id: string, fn: Handler) => {
              commands.set(id, fn);
              return () => commands.delete(id);
            },
          },
        }
      : {}),
  };
  const plugin = factory({ ...fakeBackendSdk, fetch } as never);
  plugin.activate(ctx as never);
  return { statuses, commands, requests };
}

describe('voice field controls', () => {
  it('publishes each catalog voice as not downloaded, with a download action', () => {
    const { statuses } = activate();
    expect(statuses.size).toBe(LOCAL_VOICES.length);
    expect(statuses.get('voice:kokoro-de-anna')).toEqual({ state: 'missing', action: DOWNLOAD_VOICE_COMMAND });
  });

  it('the test button speaks the test sentence with the settings, in the editor language for a remote voice', async () => {
    const { commands, requests } = activate();
    const out = (await commands.get(TEST_VOICE_COMMAND)!(
      { provider: 'openai', voice: 'nova', speed: 1.5, volume: 0.4 },
      { projectId: 'p', locale: 'de' }
    )) as { audio: { data: Uint8Array; mime: string; volume: number } };
    expect(requests).toEqual([
      { url: 'http://tts.test/v1/audio/speech', body: expect.objectContaining({ input: TEST_PHRASES.de, voice: 'nova', speed: 1.5 }) },
    ]);
    expect(out.audio).toEqual({ data: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg', volume: 0.4 });
  });

  it('download does nothing for a remote provider', async () => {
    const { commands, requests } = activate();
    await commands.get(DOWNLOAD_VOICE_COMMAND)!({ provider: 'openai' }, { projectId: 'p' });
    expect(requests).toEqual([]);
  });

  it('activates on a host without field controls (vspark 0.17)', () => {
    expect(() => activate(false)).not.toThrow();
  });
});
