/**
 * The voice settings every way of speaking shares (the node, the Action step
 * and the alert section): provider, account, voice, pronunciation lexicon,
 * speed, volume, play mode and channel. Field names are the speak node's input ports.
 */
import type { FieldButton, FormField } from '@vspark/plugin-sdk';
import { ELEVENLABS_PROVIDER, OPENAI_PROVIDER, TEST_VOICE_COMMAND } from './ids.js';
import { COMMUNITY_PREFIX, DEFAULT_LOCAL_VOICE, LOCAL_VOICES, lexiconFor, localVoice } from './catalog.js';
import { DEFAULT_CHANNEL, MODES, PROVIDERS, asProvider, type Mode } from './options.js';
import { EFFECT_FIELDS, EFFECT_FORM, NO_EFFECTS } from './effects.js';

/** `localVoice` value that uses `communityVoice` instead of the catalog. */
export const COMMUNITY_CHOICE = 'community';

export const VOICE_FIELDS = [
  'advanced',
  'voices',
  'viewerTags',
  'provider',
  'openaiAccount',
  'elevenlabsAccount',
  'voice',
  'localVoice',
  'communityVoice',
  'pronunciations',
  'speed',
  'volume',
  'mode',
  'channel',
  ...EFFECT_FIELDS,
] as const;
export type VoiceField = (typeof VOICE_FIELDS)[number];
export type VoiceSettings = Record<VoiceField, unknown>;

/** A new entry of the voice list. */
export const newVoiceEntry = (): Record<string, unknown> => ({
  name: '',
  provider: 'local',
  openaiAccount: '',
  elevenlabsAccount: '',
  voice: '',
  localVoice: DEFAULT_LOCAL_VOICE,
  communityVoice: '',
  pronunciations: true,
  speed: 1,
  volume: 1,
  ...NO_EFFECTS,
});

export const voiceDefaults = (mode: Mode = 'queue'): VoiceSettings => ({
  advanced: false,
  voices: [],
  viewerTags: false,
  ...NO_EFFECTS,
  provider: 'local',
  openaiAccount: '',
  elevenlabsAccount: '',
  voice: '',
  localVoice: DEFAULT_LOCAL_VOICE,
  communityVoice: '',
  pronunciations: true,
  speed: 1,
  volume: 1,
  mode,
  channel: DEFAULT_CHANNEL,
});

type Read = (key: string) => unknown;
const is = (p: string) => (r: Read) => asProvider(r('provider')) === p;
const remote = (r: Read) => asProvider(r('provider')) !== 'local';

/** Speaks a test sentence with the current settings (SDK 0.2.3). */
const TEST_BUTTON: FieldButton = { id: TEST_VOICE_COMMAND, icon: 'play', label: 'button.testVoice' };

/** The id of a local voice's download status (`ctx.status`): `voice:` and
 *  the voice id, with characters a status id may not have (`/` of a
 *  community repository) as `_`. */
export function voiceStatusId(voiceId: string): string {
  return `voice:${voiceId.replace(/[^A-Za-z0-9_.:-]/g, '_')}`;
}

/** One voice's fields (labels `field.<field>`, hints `hint.<field>`, select
 *  labels `option.<field>.<value>`): the basic form's, and a voice list
 *  entry's. */
const SINGLE_VOICE_FORM: FormField[] = [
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
  { path: 'voice', control: 'text', label: 'field.voice', hint: 'hint.voice', when: remote, buttons: [TEST_BUTTON] },
  {
    path: 'localVoice',
    control: 'select',
    label: 'field.localVoice',
    hint: 'hint.localVoice',
    options: [...LOCAL_VOICES.map((v) => v.id), COMMUNITY_CHOICE],
    when: is('local'),
    // The chosen voice's download (SDK 0.2.3; older hosts ignore it).
    status: (r) => voiceStatusId(effectiveLocalVoice(r('localVoice'), r('communityVoice'))),
    buttons: [TEST_BUTTON],
  },
  {
    path: 'communityVoice',
    control: 'text',
    label: 'field.communityVoice',
    hint: 'hint.communityVoice',
    when: (r) => is('local')(r) && r('localVoice') === COMMUNITY_CHOICE,
  },
  {
    path: 'pronunciations',
    control: 'toggle',
    label: 'field.pronunciations',
    hint: 'hint.pronunciations',
    when: (r) => is('local')(r) && hasLexicon(r('localVoice'), r('communityVoice')),
  },
  { path: 'speed', control: 'slider', label: 'field.speed', min: 0.5, max: 2, step: 0.05 },
  { path: 'volume', control: 'slider', label: 'field.volume', min: 0, max: 1, step: 0.05 },
  ...EFFECT_FORM,
];

// TEMPORARY cast until the SDK dependency is ^0.2.4 (see src/sdk-next.d.ts).
const RECORDS = 'records' as FormField['control'];

const advanced = (r: Read) => r('advanced') === true;
const basicOnly = (f: FormField): FormField => ({ ...f, when: (r) => !advanced(r) && (!f.when || f.when(r)) });

/** The fields as the host's generated form (Action steps; the alert section
 *  maps them to its settings). Basic mode: one voice with effects. Advanced
 *  mode: a list of named voices, switched by tags in the text. */
export const VOICE_FORM: FormField[] = [
  { path: 'advanced', control: 'toggle', label: 'field.advanced', hint: 'hint.advanced' },
  {
    path: 'voices',
    control: RECORDS,
    label: 'field.voices',
    hint: 'hint.voices',
    itemLabel: 'voices.item',
    addLabel: 'voices.add',
    newItem: newVoiceEntry,
    fields: [{ path: 'name', control: 'text', label: 'field.name', hint: 'hint.name' }, ...SINGLE_VOICE_FORM],
    when: advanced,
  },
  { path: 'viewerTags', control: 'toggle', label: 'field.viewerTags', hint: 'hint.viewerTags', when: advanced },
  ...SINGLE_VOICE_FORM.map(basicOnly),
  { path: 'mode', control: 'select', label: 'field.mode', hint: 'hint.mode', options: MODES },
  { path: 'channel', control: 'text', label: 'field.channel', hint: 'hint.channel' },
];

/** Whether the local voice the settings name may use a pronunciation
 *  lexicon: its language has one (community voices: their language is
 *  known only once downloaded, so yes). */
export function hasLexicon(localVoiceSetting: unknown, communityVoice: unknown): boolean {
  const id = effectiveLocalVoice(localVoiceSetting, communityVoice);
  return id.startsWith(COMMUNITY_PREFIX) || !!lexiconFor(localVoice(id)?.espeak);
}

/** The local voice the settings name: a catalog id, or `community:<repo…>`. */
export function effectiveLocalVoice(localVoice: unknown, communityVoice: unknown): string {
  const lv = typeof localVoice === 'string' && localVoice ? localVoice : DEFAULT_LOCAL_VOICE;
  if (lv !== COMMUNITY_CHOICE) return lv;
  const c = typeof communityVoice === 'string' ? communityVoice.trim() : '';
  return c ? `${COMMUNITY_PREFIX}${c.replace(/^https?:\/\/huggingface\.co\//, '')}` : DEFAULT_LOCAL_VOICE;
}
