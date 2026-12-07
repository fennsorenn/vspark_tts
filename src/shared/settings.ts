/**
 * The voice settings every way of speaking shares (the node, the Action step
 * and the alert section): provider, account, voice, speed, volume, play mode
 * and channel. Field names are the speak node's input ports.
 */
import type { FormField } from '@vspark/plugin-sdk';
import { ELEVENLABS_PROVIDER, OPENAI_PROVIDER } from './ids.js';
import { COMMUNITY_PREFIX, DEFAULT_LOCAL_VOICE, LOCAL_VOICES } from './catalog.js';
import { DEFAULT_CHANNEL, MODES, PROVIDERS, asProvider, type Mode } from './options.js';

/** `localVoice` value that uses `communityVoice` instead of the catalog. */
export const COMMUNITY_CHOICE = 'community';

export const VOICE_FIELDS = [
  'provider',
  'openaiAccount',
  'elevenlabsAccount',
  'voice',
  'localVoice',
  'communityVoice',
  'speed',
  'volume',
  'mode',
  'channel',
] as const;
export type VoiceField = (typeof VOICE_FIELDS)[number];
export type VoiceSettings = Record<VoiceField, unknown>;

export const voiceDefaults = (mode: Mode = 'queue'): VoiceSettings => ({
  provider: 'local',
  openaiAccount: '',
  elevenlabsAccount: '',
  voice: '',
  localVoice: DEFAULT_LOCAL_VOICE,
  communityVoice: '',
  speed: 1,
  volume: 1,
  mode,
  channel: DEFAULT_CHANNEL,
});

type Read = (key: string) => unknown;
const is = (p: string) => (r: Read) => asProvider(r('provider')) === p;
const remote = (r: Read) => asProvider(r('provider')) !== 'local';

/** The fields as the host's generated form (Action steps). Select labels:
 *  `option.<field>.<value>`; field labels `field.<field>`, hints `hint.<field>`. */
export const VOICE_FORM: FormField[] = [
  { path: 'provider', control: 'select', label: 'field.provider', options: PROVIDERS },
  {
    path: 'openaiAccount',
    control: 'account',
    label: 'field.account',
    provider: OPENAI_PROVIDER,
    when: is('openai'),
  },
  {
    path: 'elevenlabsAccount',
    control: 'account',
    label: 'field.account',
    provider: ELEVENLABS_PROVIDER,
    when: is('elevenlabs'),
  },
  { path: 'voice', control: 'text', label: 'field.voice', hint: 'hint.voice', when: remote },
  {
    path: 'localVoice',
    control: 'select',
    label: 'field.localVoice',
    hint: 'hint.localVoice',
    options: [...LOCAL_VOICES.map((v) => v.id), COMMUNITY_CHOICE],
    when: is('local'),
  },
  {
    path: 'communityVoice',
    control: 'text',
    label: 'field.communityVoice',
    hint: 'hint.communityVoice',
    when: (r) => is('local')(r) && r('localVoice') === COMMUNITY_CHOICE,
  },
  { path: 'speed', control: 'slider', label: 'field.speed', min: 0.5, max: 2, step: 0.05 },
  { path: 'volume', control: 'slider', label: 'field.volume', min: 0, max: 1, step: 0.05 },
  { path: 'mode', control: 'select', label: 'field.mode', hint: 'hint.mode', options: MODES },
  { path: 'channel', control: 'text', label: 'field.channel', hint: 'hint.channel' },
];

/** The local voice the settings name: a catalog id, or `community:<repo…>`. */
export function effectiveLocalVoice(localVoice: unknown, communityVoice: unknown): string {
  const lv = typeof localVoice === 'string' && localVoice ? localVoice : DEFAULT_LOCAL_VOICE;
  if (lv !== COMMUNITY_CHOICE) return lv;
  const c = typeof communityVoice === 'string' ? communityVoice.trim() : '';
  return c ? `${COMMUNITY_PREFIX}${c.replace(/^https?:\/\/huggingface\.co\//, '')}` : DEFAULT_LOCAL_VOICE;
}
