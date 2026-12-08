// shared.mjs — loaded by the vspark backend AND the editor. Pure: no Node
// APIs, no DOM, no network. Declares the Action steps, a ready-made action and
// the alert's "Text to speech" section.
import type { ActionSettings, PreviewToken, SharedFactory } from '@vspark/plugin-sdk';
import { CONTROL_KIND, PLUGIN_ID, SPEAK_KIND } from './ids.js';
import { CONTROL_ACTIONS, DEFAULT_CHANNEL } from './options.js';
import { VOICE_FIELDS, VOICE_FORM, voiceDefaults } from './settings.js';
import { alertExtension } from './alert.js';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

const speakPreview = (s: ActionSettings): PreviewToken[] => [
  { t: 'msg', key: `option.provider.${str(s.provider) || 'local'}` },
  { t: 'text', text: str((s.inputs as Record<string, unknown> | undefined)?.text) || '…' },
];

const factory: SharedFactory = (sdk) => ({
  stepTypes: [
    // Speak a text: the text is a template over the trigger's placeholders.
    sdk.actions.sinkStep(SPEAK_KIND, {
      nodeKind: SPEAK_KIND,
      entryPort: 'speak',
      icon: '🗣️',
      category: 'media',
      fields: VOICE_FIELDS,
      // Viewers' text arrives with `[`, `]` escaped (SDK 0.2.4): advanced
      // mode's tags then only come from the template, unless viewer tags are on.
      inputs: [{ name: 'text', type: 'text', required: true, label: 'input.text', default: '${message}', escape: '[]' }],
      form: VOICE_FORM,
      defaults: () => voiceDefaults('queue'),
      preview: speakPreview,
      defaultTrigger: 'chat_command',
    }),
    // Skip what is speaking / clear what waits / stop everything on a channel.
    sdk.actions.sinkStep(CONTROL_KIND, {
      nodeKind: CONTROL_KIND,
      entryPort: 'fire',
      icon: '⏭️',
      category: 'media',
      fields: ['action', 'channel'],
      form: [
        { path: 'action', control: 'select', label: 'field.action', options: CONTROL_ACTIONS },
        { path: 'channel', control: 'text', label: 'field.channel', hint: 'hint.channel' },
      ],
      defaults: () => ({ action: 'skip', channel: DEFAULT_CHANNEL }),
      preview: (s) => [{ t: 'msg', key: `option.action.${str(s.action) || 'skip'}` }],
      defaultTrigger: 'chat_command',
    }),
  ],

  actionPresets: [
    {
      id: `${PLUGIN_ID}_chat_command`,
      label: `presets.${PLUGIN_ID}_chat_command.label`,
      icon: '🗣️',
      trigger: { type: 'chat_command', command: '!tts' },
      steps: [{ type: SPEAK_KIND, ...voiceDefaults('queue'), inputs: { text: '${user}: ${args}' } }],
    },
    {
      id: `${PLUGIN_ID}_skip_command`,
      label: `presets.${PLUGIN_ID}_skip_command.label`,
      icon: '⏭️',
      trigger: { type: 'chat_command', command: '!skiptts' },
      steps: [{ type: CONTROL_KIND, action: 'skip', channel: DEFAULT_CHANNEL }],
      options: { minRank: 'mod' },
    },
  ],

  compositeExtensions: [alertExtension(sdk)],
});

export default factory;
