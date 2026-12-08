/**
 * Ties providers, accounts and the queue together: turns the settings of a
 * speak node / step / alert section into an utterance.
 */
import type { BackendContext } from '@vspark/plugin-sdk';
import { ELEVENLABS_PROVIDER, OPENAI_PROVIDER } from '../shared/ids.js';
import {
  asChannel,
  asMode,
  asPronunciations,
  asProvider,
  asSpeed,
  asVolume,
  type Mode,
  type Provider,
} from '../shared/options.js';
import { effectiveLocalVoice } from '../shared/settings.js';
import { elevenlabsSpeak } from './providers/elevenlabs.js';
import { openaiSpeak } from './providers/openai.js';
import { TtsError, type Fetch, type SpeechAudio, type SynthRequest } from './providers/types.js';
import type { LocalEngine } from './local/engine.js';
import { SpeechQueue, type Utterance, type UtteranceHooks } from './queue.js';

/** Longest text spoken (longer is cut at a word). */
export const DEFAULT_MAX_CHARS = 500;

export interface SpeakSettings {
  provider: Provider;
  account: string;
  voice: string;
  localVoice: string;
  /** Local voices: use the pronunciation lexicon. */
  pronunciations: boolean;
  speed: number;
  volume: number;
  mode: Mode;
  channel: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Normalize raw values (node inputs / config) into speak settings. */
export function speakSettings(raw: Record<string, unknown>, defaultMode: Mode = 'queue'): SpeakSettings {
  const provider = asProvider(raw.provider);
  return {
    provider,
    account: provider === 'openai' ? str(raw.openaiAccount) : provider === 'elevenlabs' ? str(raw.elevenlabsAccount) : '',
    voice: str(raw.voice).trim(),
    localVoice: effectiveLocalVoice(raw.localVoice, raw.communityVoice),
    pronunciations: asPronunciations(raw.pronunciations),
    speed: asSpeed(raw.speed),
    volume: asVolume(raw.volume ?? 1),
    mode: asMode(raw.mode, defaultMode),
    channel: asChannel(raw.channel),
  };
}

/** Cut text to `max` characters at a word boundary. */
export function limitText(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${sp > max * 0.6 ? cut.slice(0, sp) : cut}…`;
}

export class SpeechService {
  readonly queue: SpeechQueue;

  constructor(
    private readonly ctx: Pick<BackendContext, 'accounts' | 'media' | 'log' | 'config'>,
    private readonly fetch: Fetch,
    private readonly local: Pick<LocalEngine, 'synth' | 'dispose'>
  ) {
    const maxQueue = Number((ctx.config as { maxQueue?: unknown }).maxQueue);
    this.queue = new SpeechQueue(
      {
        play: (projectId, audio, volume) => ctx.media.play(projectId, { data: audio.data, mime: audio.mime, volume }),
        stop: (projectId, cueId) => ctx.media.stop(projectId, cueId),
      },
      Number.isFinite(maxQueue) && maxQueue > 0 ? maxQueue : 20
    );
  }

  get maxChars(): number {
    const n = Number((this.ctx.config as { maxChars?: unknown }).maxChars);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_CHARS;
  }

  /** The account values of a remote provider (`account` empty = the default). */
  private credentials(projectId: string, provider: string, account: string): Record<string, string> {
    const row = account ? this.ctx.accounts.get(account) : this.ctx.accounts.defaultFor(projectId, provider);
    if (!row || row.provider !== provider || row.projectId !== projectId)
      throw new TtsError(account ? 'the chosen account no longer exists' : 'set up an account in the Accounts window first');
    const values = this.ctx.accounts.credentials(row.id);
    if (!values) throw new TtsError('the account has no values');
    return values;
  }

  /** Generate speech (no queue). */
  async synthesize(projectId: string, text: string, s: SpeakSettings, signal?: AbortSignal): Promise<SpeechAudio> {
    const req: SynthRequest = { text, voice: s.voice, speed: s.speed, ...(signal ? { signal } : {}) };
    switch (s.provider) {
      case 'openai':
        return openaiSpeak(this.fetch, this.credentials(projectId, OPENAI_PROVIDER, s.account), req);
      case 'elevenlabs':
        return elevenlabsSpeak(this.fetch, this.credentials(projectId, ELEVENLABS_PROVIDER, s.account), req);
      default:
        return this.local.synth(s.localVoice, s.pronunciations ? req : { ...req, pronunciations: false });
    }
  }

  /** Speak `text` through the queue; undefined when there is nothing to say. */
  speak(
    projectId: string,
    text: string,
    s: SpeakSettings,
    hooks: UtteranceHooks = {},
    hold = false
  ): Utterance | undefined {
    const t = limitText(text, this.maxChars);
    if (!projectId || !/[\p{L}\p{N}]/u.test(t)) return undefined;
    return this.queue.speak(
      { projectId, channel: s.channel, mode: s.mode, volume: s.volume, hold },
      (signal) => this.synthesize(projectId, t, s, signal),
      {
        ...hooks,
        onEnd: (reason, error) => {
          if (reason === 'failed' && error && error !== 'cancelled') this.ctx.log.warn(`speech failed: ${error}`);
          hooks.onEnd?.(reason, error);
        },
      }
    );
  }

  dispose(): void {
    this.queue.stopAll();
    this.local.dispose();
  }
}
