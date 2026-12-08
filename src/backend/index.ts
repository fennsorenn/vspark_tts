// backend.mjs — runs inside the vspark server. Text to speech through an
// OpenAI-compatible endpoint, ElevenLabs, or a local engine downloaded on
// first use; spoken in the project's viewers through `ctx.media`.
import type { BackendFactory, PluginFieldStatus } from '@vspark/plugin-sdk';
import { COMMUNITY_PREFIX, LOCAL_VOICES, localVoice } from '../shared/catalog.js';
import { DOWNLOAD_VOICE_COMMAND, TEST_VOICE_COMMAND } from '../shared/ids.js';
import { testPhrase } from '../shared/phrases.js';
import { voiceStatusId } from '../shared/settings.js';
import { LocalEngine, type VoiceStatus } from './local/engine.js';
import { voiceInstalled } from './local/install.js';
import { createNodes } from './nodes.js';
import { elevenlabsProvider } from './providers/elevenlabs.js';
import { openaiProvider } from './providers/openai.js';
import { SpeechService, speakSettings } from './service.js';

/** A voice's download as the circle beside the voice field shows it. */
const fieldStatus = (s: VoiceStatus): PluginFieldStatus =>
  s.state === 'busy'
    ? { state: 'busy', ...(s.progress !== undefined ? { progress: s.progress } : {}) }
    : s.state === 'ready'
      ? { state: 'ready' }
      : { state: 'error', message: s.error, action: DOWNLOAD_VOICE_COMMAND };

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
        entryUrl: new URL('./local-engine.mjs', import.meta.url),
        log: c.log,
        accel: () => (c.config as { accel?: unknown }).accel,
        onStatus: (voiceId, s) => c.status?.set(voiceStatusId(voiceId), fieldStatus(s)),
      });
      const svc = new SpeechService(c, sdk.fetch, local);
      service = svc;

      // Field controls (vspark 0.18.0; absent before): each catalog voice's
      // download as a circle, a button that speaks a test sentence.
      for (const v of LOCAL_VOICES)
        c.status?.set(
          voiceStatusId(v.id),
          voiceInstalled(c.dataDir, v.id) ? { state: 'ready' } : { state: 'missing', action: DOWNLOAD_VOICE_COMMAND }
        );
      c.commands?.handle(DOWNLOAD_VOICE_COMMAND, async (values) => {
        const s = speakSettings(values);
        if (s.provider !== 'local') return;
        await local.prepare(s.localVoice);
      });
      c.commands?.handle(TEST_VOICE_COMMAND, async (values, { projectId, locale }) => {
        const s = speakSettings(values);
        // A local voice speaks its own language; others the editor's.
        const v = s.provider === 'local' && !s.localVoice.startsWith(COMMUNITY_PREFIX) ? localVoice(s.localVoice) : undefined;
        const lang = v ? (v.espeak ?? 'en') : locale;
        const audio = await svc.synthesize(projectId, testPhrase(lang), s);
        return { audio: { data: audio.data, mime: audio.mime, volume: s.volume } };
      });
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
