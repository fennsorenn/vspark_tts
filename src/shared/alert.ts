/**
 * "Text to speech" on vspark's alert: a section in the alert's settings that
 * adds the `tts_alert` node to the alert's queue graph and wires it to the
 * alert's show sequencer (`seq`): the alert waits until the speech is
 * generated, the speech starts with the alert, and the alert's overrun policy
 * decides what happens when it is longer than the alert.
 */
import type {
  CompositeExtensionDef,
  CompositeSetting,
  CompositeView,
  FieldWrite,
  GraphEdgeDescriptor,
  SharedSdk,
} from '@vspark/plugin-sdk';
import { ALERT_EXTENSION, ALERT_KIND } from './ids.js';
import { VOICE_FORM, voiceDefaults } from './settings.js';

/** Default text: the alert's own message. Placeholders: the alert's data
 *  (e.g. `${displayName}`, `${amount}`) and `${message}`. */
export const DEFAULT_ALERT_TEMPLATE = '${message}';

type ExtSetting = CompositeExtensionDef['settings'][number];

export function alertExtension(sdk: SharedSdk): CompositeExtensionDef {
  const X = sdk.composites;
  const nodeId = X.extensionNodeId(ALERT_EXTENSION);
  const node = (v: CompositeView) => X.graphNode(v, 'queue', nodeId);
  const cfg = (v: CompositeView) =>
    (node(v)?.defaultConfig ?? {}) as Record<string, unknown>;

  const edges = (): GraphEdgeDescriptor[] => [
    X.edge('seq', 'prepare', nodeId, 'prepare', 'event'),
    X.edge('seq', 'started', nodeId, 'started', 'event'),
    X.edge('seq', 'stop', nodeId, 'stop', 'event'),
    X.edge('seq', 'finished', nodeId, 'finished', 'event'),
    X.edge(nodeId, 'claim', 'seq', 'claim', 'event'),
    X.edge(nodeId, 'ready', 'seq', 'ready', 'event'),
    X.edge(nodeId, 'done', 'seq', 'done', 'event'),
  ];

  /** A setting stored in the node's config under its own key. */
  const linked = (
    s: Omit<CompositeSetting, 'group'>,
    fallback: unknown
  ): ExtSetting => ({
    ...s,
    group: 'tts',
    get: (v) => (node(v) ? (cfg(v)[s.key] ?? fallback) : undefined),
    set: (v, value): FieldWrite[] => {
      const p = X.graphPart(v, 'queue');
      return p && node(v)
        ? [{ rtype: 'logic', id: p.id, path: X.nodeConfigPath(nodeId, s.key), value }]
        : [];
    },
  });

  const defaults = voiceDefaults('overlap');
  const voiceSettings: ExtSetting[] = VOICE_FORM.map((f) =>
    linked(
      {
        key: f.path,
        control: f.control as CompositeSetting['control'],
        ...(f.options ? { options: [...f.options] } : {}),
        ...(f.min !== undefined ? { min: f.min } : {}),
        ...(f.max !== undefined ? { max: f.max } : {}),
        ...(f.step !== undefined ? { step: f.step } : {}),
        ...(f.provider ? { provider: f.provider } : {}),
        ...(f.when ? { when: f.when } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.buttons ? { buttons: f.buttons } : {}),
        ...(f.fields ? { fields: f.fields } : {}),
        ...(f.newItem ? { newItem: f.newItem } : {}),
        ...(f.itemLabel ? { itemLabel: f.itemLabel } : {}),
        ...(f.addLabel ? { addLabel: f.addLabel } : {}),
      },
      defaults[f.path as keyof typeof defaults]
    )
  );

  return {
    id: ALERT_EXTENSION,
    type: 'alert',
    group: 'tts',
    enabled: (v) => (X.graphPart(v, 'queue') ? !!node(v) : undefined),
    enable: (v) =>
      X.nodeWrites(
        v,
        'queue',
        nodeId,
        { kind: ALERT_KIND, defaultConfig: { template: DEFAULT_ALERT_TEMPLATE, ...defaults } },
        edges()
      ),
    disable: (v) => X.nodeWrites(v, 'queue', nodeId, null, []),
    settings: [linked({ key: 'template', control: 'text' }, DEFAULT_ALERT_TEMPLATE), ...voiceSettings],
  };
}
