/** Settings shared by the node, the Action step and the alert section. */

/** Where speech comes from. */
export const PROVIDERS = ['local', 'openai', 'elevenlabs'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * What a new utterance does on its channel:
 * - `queue` — plays after the ones already queued;
 * - `overlap` — plays now, alongside whatever plays;
 * - `interrupt` — stops the channel's current utterance and plays now (the
 *   waiting ones stay queued);
 * - `interrupt_clear` — as interrupt, and drops the waiting ones.
 */
export const MODES = ['queue', 'overlap', 'interrupt', 'interrupt_clear'] as const;
export type Mode = (typeof MODES)[number];

/** Queue control actions. */
export const CONTROL_ACTIONS = ['skip', 'clear', 'stop'] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** The channel everything uses unless told otherwise (one per project). */
export const DEFAULT_CHANNEL = 'main';

export const asProvider = (v: unknown): Provider =>
  (PROVIDERS as readonly unknown[]).includes(v) ? (v as Provider) : 'local';
export const asMode = (v: unknown, d: Mode = 'queue'): Mode =>
  (MODES as readonly unknown[]).includes(v) ? (v as Mode) : d;
export const asControl = (v: unknown): ControlAction =>
  (CONTROL_ACTIONS as readonly unknown[]).includes(v) ? (v as ControlAction) : 'skip';
export const asChannel = (v: unknown): string =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : DEFAULT_CHANNEL;
export const asVolume = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
};
/** The pronunciation lexicon setting: on unless switched off. */
export const asPronunciations = (v: unknown): boolean => v !== false;

export const asSpeed = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(3, Math.max(0.25, n)) : 1;
};
