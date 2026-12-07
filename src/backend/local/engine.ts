/**
 * The local provider: installs what a voice needs on first use, then
 * synthesizes in a worker thread, one utterance at a time. The worker exits
 * after a while without work (a loaded voice holds a few hundred MB).
 */
import { Worker } from 'node:worker_threads';
import type { Fetch, SpeechAudio, SynthRequest } from '../providers/types.js';
import { TtsError } from '../providers/types.js';
import { floatToWav, wavDuration } from '../wav.js';
import { ensureEngine, resolveVoice, type InstallProgress } from './install.js';
import type { SynthJob } from './worker.js';

const IDLE_MS = 5 * 60_000;
/** Longest one utterance may take to synthesize (Kokoro on a slow CPU). */
const JOB_TIMEOUT_MS = 120_000;

export interface LocalEngineOptions {
  fetch: Fetch;
  dataDir: () => string;
  /** The worker script (dist/local-worker.mjs). */
  workerUrl: URL;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Replaces the worker (tests). */
  run?: (job: SynthJob) => Promise<{ samples: Float32Array; sampleRate: number }>;
}

export class LocalEngine {
  private worker: Worker | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: { samples: Float32Array; sampleRate: number }) => void; reject: (e: Error) => void }>();
  private chain: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;
  private lastLogged = new Map<string, number>();

  constructor(private readonly opts: LocalEngineOptions) {}

  /** Generate speech; calls run one after another. */
  synth(voiceId: string, req: SynthRequest): Promise<SpeechAudio> {
    const run = this.chain.then(() => this.synthNow(voiceId, req));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private readonly progress: InstallProgress = (what, received, total) => {
    // A line per 10 % of each file, so the server log shows the first download.
    const step = total ? Math.floor((received / total) * 10) : 0;
    if (this.lastLogged.get(what) === step) return;
    this.lastLogged.set(what, step);
    if (step === 0 || step === 10) this.opts.log.info(`downloading ${what}: ${Math.round(received / 1e6)} / ${Math.round(total / 1e6)} MB`);
  };

  private async synthNow(voiceId: string, req: SynthRequest): Promise<SpeechAudio> {
    if (req.signal?.aborted) throw new TtsError('cancelled');
    const dataDir = this.opts.dataDir();
    const voice = await resolveVoice(this.opts.fetch, dataDir, voiceId, this.progress);
    const engine = await ensureEngine(this.opts.fetch, dataDir, !!voice.espeak, this.progress);
    if (req.signal?.aborted) throw new TtsError('cancelled');
    const job: SynthJob = {
      sherpaDir: engine.sherpaDir,
      ...(engine.espeakDir ? { espeakDir: engine.espeakDir } : {}),
      engine: voice.engine,
      model: voice.model,
      tokens: voice.tokens,
      ...(voice.voices ? { voices: voice.voices } : {}),
      ...(voice.lexicon ? { lexicon: voice.lexicon } : {}),
      ...(voice.espeak ? { espeak: voice.espeak } : {}),
      sid: voice.sid,
      speed: req.speed,
      text: req.text,
    };
    const out = await (this.opts.run ?? ((j: SynthJob) => this.runInWorker(j)))(job);
    if (out.samples.length === 0) throw new TtsError('nothing to say');
    const data = floatToWav(out.samples, out.sampleRate);
    return { data, mime: 'audio/wav', duration: wavDuration(data) ?? out.samples.length / out.sampleRate };
  }

  private runInWorker(job: SynthJob): Promise<{ samples: Float32Array; sampleRate: number }> {
    const w = this.ensureWorker();
    clearTimeout(this.idle);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TtsError('the local voice took too long'));
        this.restart();
      }, JOB_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      w.postMessage({ id, job });
    }).finally(() => {
      if (this.pending.size === 0) this.idle = setTimeout(() => this.dispose(), IDLE_MS);
    }) as Promise<{ samples: Float32Array; sampleRate: number }>;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.opts.workerUrl);
    w.on('message', (m: { id: number; ok: boolean; samples?: Float32Array; sampleRate?: number; error?: string }) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve({ samples: m.samples!, sampleRate: m.sampleRate! });
      else p.reject(new TtsError(m.error ?? 'local voice failed'));
    });
    w.on('error', (e) => {
      this.opts.log.warn('local voice worker failed:', e);
      this.failAll(new TtsError(`local voice failed: ${e.message}`));
      this.worker = undefined;
    });
    w.on('exit', () => {
      if (this.worker === w) this.worker = undefined;
      this.failAll(new TtsError('local voice stopped'));
    });
    this.worker = w;
    return w;
  }

  private failAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  private restart(): void {
    const w = this.worker;
    this.worker = undefined;
    void w?.terminate();
  }

  dispose(): void {
    clearTimeout(this.idle);
    this.restart();
  }
}
