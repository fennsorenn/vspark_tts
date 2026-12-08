/**
 * The backend's side of the audio worker: sends render jobs, starts the
 * worker on first use and ends it when idle. `inline` renders on the calling
 * thread (tests).
 */
import { Worker } from 'node:worker_threads';
import { TtsError } from '../providers/types.js';
import { render, type RenderJob } from './render.js';

const IDLE_MS = 60_000;
const JOB_TIMEOUT_MS = 60_000;

type Pending = { resolve: (wav: Uint8Array) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class AudioMixer {
  private worker: Worker | undefined;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: { entryUrl?: URL; inline?: boolean }) {}

  async render(job: RenderJob): Promise<Uint8Array> {
    if (this.opts.inline || !this.opts.entryUrl) return render(job);
    const w = this.ensure();
    clearTimeout(this.idle);
    const id = this.nextId++;
    const transfer = [...new Set(job.pieces.map((p) => p.wav.buffer as ArrayBuffer))];
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TtsError('the audio effects took too long'));
        this.dispose();
      }, JOB_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      // The pieces' bytes are copies made for this job: move, not copy.
      w.postMessage({ id, job }, transfer);
    }).finally(() => {
      if (this.pending.size === 0) {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.dispose(), IDLE_MS);
        this.idle.unref?.();
      }
    });
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.opts.entryUrl!);
    w.unref();
    w.on('message', (m: { id: number; wav?: Uint8Array; error?: string }) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.wav) p.resolve(new Uint8Array(m.wav));
      else p.reject(new TtsError(m.error === 'not_wav' ? 'this audio cannot take effects (not a WAV)' : `audio effects failed: ${m.error}`));
    });
    const fail = (e: Error) => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new TtsError(`audio effects failed: ${e.message}`));
      }
      this.pending.clear();
      this.worker = undefined;
    };
    w.on('error', fail);
    w.on('exit', (code) => {
      if (this.worker === w) fail(new Error(`worker exited (${code})`));
    });
    this.worker = w;
    return w;
  }

  dispose(): void {
    clearTimeout(this.idle);
    const w = this.worker;
    this.worker = undefined;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new TtsError('cancelled'));
    }
    this.pending.clear();
    void w?.terminate();
  }
}
