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
import { asEffects, hasEffects, type Effects } from '../shared/effects.js';
import { effectiveLocalVoice } from '../shared/settings.js';
import { parseTagged, plainText } from '../shared/tags.js';
import type { AudioMixer } from './audio/mixer.js';
import { wavDuration } from './wav.js';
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
  effects: Effects;
  /** Advanced mode: `voices` switched by tags in the text. */
  advanced: boolean;
  /** Raw entries (each normalized when used). */
  voices: Record<string, unknown>[];
  /** Advanced mode: tags in placeholder values (viewers' text) count too. */
  viewerTags: boolean;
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
    effects: asEffects(raw),
    advanced: raw.advanced === true,
    voices: Array.isArray(raw.voices)
      ? raw.voices.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v))
      : [],
    viewerTags: raw.viewerTags === true,
  };
}

/** Normalized settings back as one voice list entry. */
function singleVoice(s: SpeakSettings): Record<string, unknown> {
  return {
    provider: s.provider,
    openaiAccount: s.provider === 'openai' ? s.account : '',
    elevenlabsAccount: s.provider === 'elevenlabs' ? s.account : '',
    voice: s.voice,
    localVoice: s.localVoice,
    pronunciations: s.pronunciations,
    speed: s.speed,
    volume: s.volume,
    ...s.effects,
  };
}

/** Pause before a piece that switches voice / that only changes settings. */
const GAP_VOICE_MS = 140;
const GAP_SETTINGS_MS = 60;

/** Cut segments so their text is at most `max` characters in all. */
function limitSegments<T extends { text: string }>(segs: T[], max: number): T[] {
  const out: T[] = [];
  let left = max;
  for (const s of segs) {
    if (left <= 0) break;
    const text = s.text.length <= left ? s.text : limitText(s.text, left);
    out.push({ ...s, text });
    left -= text.length;
  }
  return out;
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
    private readonly local: Pick<LocalEngine, 'synth' | 'dispose'>,
    private readonly mixer: Pick<AudioMixer, 'render' | 'dispose'>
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

  private warned = new Set<string>();
  private warnOnce(msg: string): void {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    this.ctx.log.warn(msg);
  }

  /** Speech for a text with the settings: one voice with its effects, or
   *  (advanced) the voices its tags switch between, joined. No queue. */
  async render(projectId: string, text: string, s: SpeakSettings, signal?: AbortSignal): Promise<SpeechAudio> {
    if (s.advanced) return this.renderTagged(projectId, text, s, signal);
    const audio = await this.synthesize(projectId, plainText(text), s, signal);
    if (!hasEffects(s.effects)) return audio;
    if (audio.mime !== 'audio/wav') {
      this.warnOnce('effects skipped: the server sent compressed audio, not WAV');
      return audio;
    }
    return this.mix([{ wav: audio.data, effects: s.effects, volume: 1, gapMs: 0 }], false);
  }

  private async renderTagged(projectId: string, text: string, s: SpeakSettings, signal?: AbortSignal): Promise<SpeechAudio> {
    // No list yet: the form's single voice is the only one (tags still change
    // speed, volume and effects).
    const voices = s.voices.length ? s.voices : [singleVoice(s)];
    const segs = limitSegments(parseTagged(text, voices, { viewerTags: s.viewerTags }), this.maxChars);
    if (!segs.length) throw new TtsError('nothing to say');
    const settings = segs.map((g) => speakSettings(g.settings));
    const pieces = await Promise.all(segs.map((g, i) => this.synthesize(projectId, g.text, settings[i]!, signal)));
    if (pieces.some((p) => p.mime !== 'audio/wav'))
      throw new TtsError('a voice sent compressed audio (not WAV): it cannot be joined with other voices or take effects');
    return this.mix(
      pieces.map((p, i) => ({
        wav: p.data,
        effects: settings[i]!.effects,
        volume: settings[i]!.volume,
        gapMs: i === 0 ? 0 : segs[i - 1]!.voice !== segs[i]!.voice ? GAP_VOICE_MS : GAP_SETTINGS_MS,
      })),
      true
    );
  }

  private async mix(
    pieces: { wav: Uint8Array; effects: Effects; volume: number; gapMs: number }[],
    levelMatch: boolean
  ): Promise<SpeechAudio> {
    // Copies: the worker takes the bytes over.
    const data = await this.mixer.render({ pieces: pieces.map((p) => ({ ...p, wav: p.wav.slice() })), levelMatch });
    return { data, mime: 'audio/wav', duration: wavDuration(data) ?? 0 };
  }

  /** Generate one voice's speech, without effects (no queue). */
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
    // Advanced mode cuts after reading the tags (a cut must not split one).
    const t = s.advanced ? text.trim() : limitText(text, this.maxChars);
    if (!projectId || !/[\p{L}\p{N}]/u.test(t)) return undefined;
    return this.queue.speak(
      // Advanced mode's volumes are in the audio already.
      { projectId, channel: s.channel, mode: s.mode, volume: s.advanced ? 1 : s.volume, hold },
      (signal) => this.render(projectId, t, s, signal),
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
    this.mixer.dispose();
  }
}
