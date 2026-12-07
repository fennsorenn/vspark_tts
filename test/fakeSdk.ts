/** Minimal stand-ins for the SDK vspark injects (enough for unit tests). */
import type { CompositeView, FieldWrite, GraphEdgeDescriptor, SharedSdk } from '@vspark/plugin-sdk';

type Doc = Record<string, unknown>;

export const fakeComposites: SharedSdk['composites'] = {
  graphPart(v, role) {
    const id = v.marker.parts[role];
    const doc = id ? v.get('logic', id) : undefined;
    return id && doc ? { id, doc } : undefined;
  },
  graphNode(v, role, nodeId) {
    const p = fakeComposites.graphPart(v, role);
    const nodes = ((p?.doc.descriptor as Doc | undefined)?.nodes ?? {}) as Record<string, never>;
    return nodes[nodeId];
  },
  nodeWrites(v, role, nodeId, node, edges) {
    const p = fakeComposites.graphPart(v, role);
    if (!p) return [];
    const w = (path: string, value: unknown): FieldWrite => ({ rtype: 'logic', id: p.id, path, value });
    const out: FieldWrite[] = [w(`descriptor.nodes.${nodeId}`, node ? { id: nodeId, position: { x: 0, y: 0 }, ...node } : null)];
    const existing = ((p.doc.descriptor as Doc).edges ?? {}) as Record<string, GraphEdgeDescriptor>;
    for (const [k, e] of Object.entries(existing))
      if (e.fromNodeId === nodeId || e.toNodeId === nodeId) out.push(w(`descriptor.edges.${k}`, null));
    for (const e of edges) out.push(w(`descriptor.edges.${e.fromNodeId}:${e.fromPort}:${e.toNodeId}:${e.toPort}`, e));
    return out;
  },
  edge: (fromNodeId, fromPort, toNodeId, toPort, kind = 'value') =>
    ({ fromNodeId, fromPort, toNodeId, toPort, kind }) as GraphEdgeDescriptor,
  nodeConfigPath: (nodeId, key) => `descriptor.nodes.${nodeId}.defaultConfig.${key}`,
  extensionNodeId: (id) => `x_${id}`,
  EXTENSION_NODE_PREFIX: 'x_',
};

export const fakeShared = {
  apiVersion: 2,
  composites: fakeComposites,
  actions: {
    sinkStep: (type: string, def: Record<string, unknown>) => ({ type, ...def }),
  },
} as unknown as SharedSdk;

/** An alert view over plain documents; `apply` writes like the mesh. */
export function alertWorld() {
  const docs: Record<string, Doc> = {
    root: { id: 'root' },
    g: { id: 'g', descriptor: { nodes: { seq: { id: 'seq', kind: 'show_sequencer' } }, edges: {} } },
  };
  const view = (): CompositeView => ({
    rtype: 'compose_layer',
    rootId: 'root',
    marker: { type: 'alert', parts: { queue: 'g' } },
    get: (_r, id) => docs[id],
  });
  const apply = (writes: FieldWrite[]) => {
    for (const w of writes) {
      const keys = w.path.split('.');
      let cur = docs[w.id] as Doc;
      for (const k of keys.slice(0, -1)) cur = (cur[k] ??= {}) as Doc;
      const last = keys.at(-1)!;
      if (w.value === null) delete cur[last];
      else cur[last] = w.value;
    }
  };
  return { docs, view, apply };
}

// ── signal ──

type Fn = (...a: unknown[]) => unknown;
const noop = () => () => {};
export class FakeNode {
  _config: Record<string, unknown> = {};
  get config() {
    return this._config;
  }
  protected onUnbind(): void {}
  unbind(): void {
    this.onUnbind();
  }
}

export const fakeBackendSdk = {
  ...fakeShared,
  signal: {
    Node: FakeNode,
    SignalNode: () => () => {},
    eventIn: noop,
    eventOut: noop,
    valueIn: noop,
    valueOut: noop,
    listIn: noop,
    mkEvent: (payload: unknown) => ({ payload }),
  },
  text: {
    render: (tpl: string, values: Record<string, unknown>) =>
      tpl.replace(/\$\{(\w+)\}/g, (_m, k: string) => (values[k] === undefined ? '' : String(values[k]))),
  },
  fetch: (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch,
};

/** Give a node instance value inputs (thunks) and recording emitters. */
export function wire(node: object, values: Record<string, unknown>, outs: string[]) {
  const emitted: [string, unknown][] = [];
  const n = node as Record<string, unknown>;
  for (const [k, v] of Object.entries(values)) n[k] = () => v;
  for (const o of outs) n[o] = { emit: (p: unknown) => emitted.push([o, p]) };
  return { emitted, call: (method: string, payload?: unknown) => (n[method] as Fn).call(node, { payload }) };
}
