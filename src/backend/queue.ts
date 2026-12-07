/**
 * The speech queue: per project, named channels (default one, `main`). Each
 * utterance is generated as soon as it is submitted — while earlier ones
 * still play — and then plays according to its mode:
 *   queue            after the channel's current and waiting utterances
 *   overlap          right away, alongside whatever plays
 *   interrupt        stops the channel's current utterance, plays next
 *   interrupt_clear  as interrupt, and drops the waiting ones
 * An utterance can be held (the alert generates its speech while it waits
 * for its turn, and releases it when the alert shows).
 *
 * Playback happens in the viewers; the queue only knows each utterance's
 * length, so "finished" is that length after it was sent.
 */
import { DEFAULT_CHANNEL, type Mode } from '../shared/options.js';
import type { SpeechAudio } from './providers/types.js';

export type EndReason = 'done' | 'stopped' | 'failed';

export interface UtteranceHooks {
  /** Audio is generated (before it plays). */
  onReady?(audio: SpeechAudio): void;
  /** It is playing; `duration` seconds. */
  onStart?(duration: number): void;
  /** It ended — played out, stopped / dropped, or failed (`error`). Called once. */
  onEnd?(reason: EndReason, error?: string): void;
}

export interface QueueDeps {
  /** Generate the audio (the queue aborts `signal` when the utterance is dropped). */
  synth(signal: AbortSignal): Promise<SpeechAudio>;
}

export interface MediaOut {
  play(projectId: string, audio: SpeechAudio, volume: number): string | null;
  stop(projectId: string, cueId: string): void;
}

/** Slack after an utterance's length before it counts as finished. */
const END_SLACK_MS = 250;

type State = 'held' | 'waiting' | 'playing' | 'ended';

export class Utterance {
  state: State = 'waiting';
  audio: SpeechAudio | undefined;
  cueId: string | null = null;
  timer: NodeJS.Timeout | undefined;
  readonly abort = new AbortController();
  readonly audioReady: Promise<SpeechAudio | undefined>;
  error: string | undefined;

  constructor(
    readonly id: number,
    readonly projectId: string,
    readonly channel: string,
    readonly mode: Mode,
    readonly volume: number,
    readonly hooks: UtteranceHooks,
    synth: QueueDeps['synth'],
    private readonly owner: SpeechQueue
  ) {
    this.audioReady = synth(this.abort.signal).then(
      (a) => {
        this.audio = a;
        if (this.state !== 'ended') hooks.onReady?.(a);
        return a;
      },
      (e: unknown) => {
        this.error = (e as Error)?.message ?? String(e);
        // A held one would otherwise only fail once released: say so now
        // (the alert waiting for it shows without it).
        if (this.state === 'held') owner.end(this, 'failed', this.error);
        return undefined;
      }
    );
  }

  /** Let a held utterance take its turn (see `SpeechQueue.speak({ hold })`). */
  release(): void {
    if (this.state === 'held') this.owner.enter(this);
  }

  /** Stop it wherever it is (playing, waiting, generating, held). */
  cancel(): void {
    this.owner.end(this, 'stopped');
  }
}

export class SpeechQueue {
  private nextId = 1;
  /** `${projectId}\n${channel}` → its playing and waiting utterances. */
  private channels = new Map<string, { current: Utterance | undefined; waiting: Utterance[] }>();
  private overlapping = new Set<Utterance>();

  constructor(
    private readonly media: MediaOut,
    private readonly maxWaiting = 20
  ) {}

  private chan(projectId: string, channel: string) {
    const key = `${projectId}\n${channel}`;
    let c = this.channels.get(key);
    if (!c) this.channels.set(key, (c = { current: undefined, waiting: [] }));
    return c;
  }

  speak(
    req: { projectId: string; channel?: string; mode: Mode; volume: number; hold?: boolean },
    synth: QueueDeps['synth'],
    hooks: UtteranceHooks = {}
  ): Utterance {
    const u = new Utterance(
      this.nextId++,
      req.projectId,
      req.channel || DEFAULT_CHANNEL,
      req.mode,
      req.volume,
      hooks,
      synth,
      this
    );
    if (req.hold) u.state = 'held';
    else this.enter(u);
    return u;
  }

  /** @internal Put an utterance on its channel according to its mode. */
  enter(u: Utterance): void {
    if (u.state === 'ended') return;
    const c = this.chan(u.projectId, u.channel);
    switch (u.mode) {
      case 'overlap':
        u.state = 'waiting';
        this.overlapping.add(u);
        void u.audioReady.then(() => this.play(u));
        return;
      case 'interrupt_clear':
        for (const w of [...c.waiting]) this.end(w, 'stopped');
      // falls through
      case 'interrupt':
        u.state = 'waiting';
        c.waiting.unshift(u);
        if (c.current) this.end(c.current, 'stopped');
        else this.pump(u.projectId, u.channel);
        return;
      default:
        if (c.waiting.length >= this.maxWaiting) {
          u.state = 'waiting';
          this.end(u, 'failed', 'the speech queue is full');
          return;
        }
        u.state = 'waiting';
        c.waiting.push(u);
        this.pump(u.projectId, u.channel);
    }
  }

  private pump(projectId: string, channel: string): void {
    const c = this.chan(projectId, channel);
    if (c.current) return;
    const next = c.waiting.shift();
    if (!next) return;
    c.current = next;
    void next.audioReady.then(() => {
      if (c.current !== next) return;
      this.play(next);
    });
  }

  private play(u: Utterance): void {
    if (u.state === 'ended') return;
    if (!u.audio) return this.end(u, 'failed', u.error ?? 'no audio');
    u.state = 'playing';
    u.cueId = this.media.play(u.projectId, u.audio, u.volume);
    u.hooks.onStart?.(u.audio.duration);
    u.timer = setTimeout(() => this.end(u, 'done'), u.audio.duration * 1000 + END_SLACK_MS);
  }

  /** @internal End an utterance (once) and move its channel on. */
  end(u: Utterance, reason: EndReason, error?: string): void {
    if (u.state === 'ended') return;
    const wasPlaying = u.state === 'playing';
    u.state = 'ended';
    clearTimeout(u.timer);
    u.abort.abort();
    if (wasPlaying && reason !== 'done' && u.cueId) this.media.stop(u.projectId, u.cueId);
    this.overlapping.delete(u);
    const c = this.chan(u.projectId, u.channel);
    const i = c.waiting.indexOf(u);
    if (i >= 0) c.waiting.splice(i, 1);
    try {
      u.hooks.onEnd?.(reason, error);
    } finally {
      if (c.current === u) {
        c.current = undefined;
        this.pump(u.projectId, u.channel);
      }
    }
  }

  /** Skip what plays on a channel (the next one starts). */
  skip(projectId: string, channel: string = DEFAULT_CHANNEL): void {
    const c = this.chan(projectId, channel);
    if (c.current) this.end(c.current, 'stopped');
  }

  /** Drop what waits on a channel (what plays carries on). */
  clear(projectId: string, channel: string = DEFAULT_CHANNEL): void {
    const c = this.chan(projectId, channel);
    for (const w of [...c.waiting]) this.end(w, 'stopped');
  }

  /** Stop everything on a channel, overlapping utterances included. */
  stop(projectId: string, channel: string = DEFAULT_CHANNEL): void {
    this.clear(projectId, channel);
    this.skip(projectId, channel);
    for (const u of [...this.overlapping]) if (u.projectId === projectId && u.channel === channel) this.end(u, 'stopped');
  }

  /** Stop everything of a project (unloaded) or of every project. */
  stopAll(projectId?: string): void {
    for (const [key, c] of [...this.channels]) {
      const [p] = key.split('\n');
      if (projectId && p !== projectId) continue;
      for (const w of [...c.waiting]) this.end(w, 'stopped');
      if (c.current) this.end(c.current, 'stopped');
      this.channels.delete(key);
    }
    for (const u of [...this.overlapping]) if (!projectId || u.projectId === projectId) this.end(u, 'stopped');
  }

  /** Utterances waiting on a channel (tests / status). */
  waiting(projectId: string, channel: string = DEFAULT_CHANNEL): number {
    return this.chan(projectId, channel).waiting.length;
  }
}
