// backend.mjs — runs inside the vspark server. Text to speech through an
// OpenAI-compatible endpoint, ElevenLabs, or a local engine downloaded on
// first use; spoken in the project's viewers through `ctx.media`.
import type { BackendFactory } from '@vspark/plugin-sdk';
import { LocalEngine } from './local/engine.js';
import { createNodes } from './nodes.js';
import { elevenlabsProvider } from './providers/elevenlabs.js';
import { openaiProvider } from './providers/openai.js';
import { SpeechService } from './service.js';

const factory: BackendFactory = (sdk) => {
  let service: SpeechService | undefined;
  const getService = () => {
    if (!service) throw new Error('tts plugin used before activate()');
    return service;
  };
  const nodes = createNodes(sdk, getService);

  return {
    activate(c) {
      const local = new LocalEngine({
        fetch: sdk.fetch,
        dataDir: () => c.dataDir,
        workerUrl: new URL('./local-worker.mjs', import.meta.url),
        log: c.log,
        accel: () => (c.config as { accel?: unknown }).accel,
      });
      service = new SpeechService(c, sdk.fetch, local);
      c.accounts.defineProvider(openaiProvider(sdk.fetch));
      c.accounts.defineProvider(elevenlabsProvider(sdk.fetch));
      c.nodes.register(...nodes);
      c.projects.onUnloaded((projectId) => service?.queue.stopAll(projectId));
      c.onDispose(() => {
        service?.dispose();
        service = undefined;
      });
      c.log.info('text to speech ready');
    },
  };
};

export default factory;
