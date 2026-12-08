/**
 * The local provider: installs what a voice needs on first use, then
 * synthesizes in a child process (local-engine.mjs), one utterance at a
 * time. A separate process, not a worker thread: native code (onnxruntime)
 * that crashes or aborts ends only the child, never the server. The child is
 * stopped after a while without work (a loaded voice holds a few hundred MB)
 * and started again on the next job.
 *
 * Engine choice (accel.ts): the native engine (onnxruntime-node, GPU or CPU)
 * when it installs and loads, else sherpa-onnx (wasm) — installed only once
 * something needs it.
 */
import { availableParallelism } from 'node:os';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENGINE_PACKAGES, ORT_CUDA, lexiconFor } from '../../shared/catalog.js';
import type { Fetch, SpeechAudio, SynthRequest } from '../providers/types.js';
import { TtsError } from '../providers/types.js';
import { floatToWav, wavDuration } from '../wav.js';
import { asAccel, backendOrder, missingLibs, type Accel, type Backend } from './accel.js';
import { ensureCudaProvider, ensureGpuModel, ensureLexicon, ensureOrt, ensurePackage, resolveVoice, type InstallProgress } from './install.js';
import { gpuProvider } from './native.js';
import type { SynthJob, SynthResult } from './worker.js';

const IDLE_MS = 5 * 60_000;
/** Longest one utterance may take to synthesize (Kokoro on a slow CPU). */
const JOB_TIMEOUT_MS = 120_000;
/** After SIGTERM, how long the child gets before SIGKILL. */
const KILL_GRACE_MS = 2_000;

export interface LocalEngineOptions {
  fetch: Fetch;
  dataDir: () => string;
  /** The child's script (dist/local-engine.mjs). */
  entryUrl: URL;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** The plugin config's `accel` (default `auto`). */
  accel?: () => unknown;
  /** Replaces the worker (tests); throw a `NeedWasm` to ask for sherpa-onnx. */
  run?: (job: SynthJob) => Promise<SynthResult>;
  /** Replaces the GPU library check (tests). */
  gpuState?: () => GpuState;
  /** A voice's downloads: in progress, done, failed (only changes). */
  onStatus?: (voiceId: string, status: VoiceStatus) => void;
}

/** Where a voice's downloads stand. `progress`: of the file in progress. */
export type VoiceStatus =
  | { state: 'busy'; progress?: number }
  | { state: 'ready' }
  | { state: 'error'; error: string };

/** GPU execution provider on this machine: `ready` (its libraries are
 *  there), `missing` (some are not: `missing` lists them), `none`. */
export type GpuState = { state: 'ready' } | { state: 'missing'; missing: string[] } | { state: 'none'; why: string };

/** The worker could not load a native backend and has no wasm engine yet. */
export class NeedWasm extends Error {}

/** CPU threads for the native engine: half the cores, at most 4 (measured:
 *  Kokoro 1 → 4 threads ≈ 2.5× faster, 8 only ≈ 20 % more). */
const THREADS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

export function detectGpu(): GpuState {
  const ep = gpuProvider();
  if (!ep) return { state: 'none', why: `no GPU support for ${process.platform}/${process.arch}` };
  if (ep === 'dml') return { state: 'ready' };
  const missing = missingLibs(ORT_CUDA.requires);
  if (missing.includes('libcuda.so.1')) return { state: 'none', why: 'no NVIDIA driver (libcuda.so.1)' };
  return missing.length ? { state: 'missing', missing } : { state: 'ready' };
}

const describe = (b: Backend) =>
  b === 'gpu' ? `the GPU (${gpuProvider() === 'dml' ? 'DirectML' : 'CUDA'})` : b === 'cpu' ? `the CPU (onnxruntime, ${THREADS} threads)` : 'the CPU (WebAssembly)';

export class LocalEngine {
  private child: ChildProcess | undefined;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: SynthResult) => void; reject: (e: Error) => void }>();
  private chain: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;
  private lastLogged = new Map<string, number>();
  /** The last status reported per voice (only changes are reported). */
  private lastStatus = new Map<string, string>();
  private logged = new Set<string>();
  private gpu: GpuState | undefined;
  /** onnxruntime failed to install: native backends are off (until restart). */
  private nativeFailed = false;
  /** Something needed the wasm engine: install it up front from now on. */
  private wasmNeeded = false;
  private lastBackend: Backend | undefined;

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

  private once(level: 'info' | 'warn', msg: string): void {
    if (this.logged.has(msg)) return;
    this.logged.add(msg);
    this.opts.log[level](msg);
  }

  private gpuState(accel: Accel): GpuState {
    this.gpu ??= (this.opts.gpuState ?? detectGpu)();
    const g = this.gpu;
    if (g.state === 'missing' && accel !== 'cpu' && accel !== 'wasm')
      this.once(
        'warn',
        `local voices: GPU (CUDA) ${accel === 'gpu' ? 'may not load' : 'not used'} — missing ${g.missing.join(', ')}. ` +
          'It needs the CUDA 13 runtime and cuDNN 9 for CUDA 13 on the library path; using the CPU.'
      );
    if (g.state === 'none' && accel === 'gpu') this.once('warn', `local voices: accel "gpu" but ${g.why}; using the CPU`);
    return g;
  }

  /** Download what a voice needs (if anything), without speaking. */
  prepare(voiceId: string): Promise<void> {
    const run = this.chain.then(() => this.prepareJob(voiceId, { text: '', voice: '', speed: 1 }).then(() => undefined));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private report(voiceId: string, status: VoiceStatus): void {
    const key = JSON.stringify(status);
    if (this.lastStatus.get(voiceId) === key) return;
    this.lastStatus.set(voiceId, key);
    this.opts.onStatus?.(voiceId, status);
  }

  /** Install what the voice needs and build its job; reports the voice's
   *  status (busy while downloading, then ready, or the error). */
  private async prepareJob(voiceId: string, req: SynthRequest): Promise<SynthJob> {
    const progress: InstallProgress = (what, received, total) => {
      this.progress(what, received, total);
      this.report(voiceId, { state: 'busy', ...(total ? { progress: Math.floor((received / total) * 100) / 100 } : {}) });
    };
    try {
      const job = await this.buildJob(voiceId, req, progress);
      this.report(voiceId, { state: 'ready' });
      return job;
    } catch (e) {
      if (!req.signal?.aborted) this.report(voiceId, { state: 'error', error: (e as Error).message });
      throw e;
    }
  }

  private async buildJob(voiceId: string, req: SynthRequest, progress: InstallProgress): Promise<SynthJob> {
    if (req.signal?.aborted) throw new TtsError('cancelled');
    const dataDir = this.opts.dataDir();
    const fetch = this.opts.fetch;
    const accel = asAccel(this.opts.accel?.());
    const voice = await resolveVoice(fetch, dataDir, voiceId, progress);
    let order = backendOrder(accel, !!voice.gpu, this.gpuState(accel).state);
    if (this.nativeFailed) order = order.filter((b) => b === 'wasm');
    if (voice.nativeOnly) {
      order = order.filter((b) => b !== 'wasm');
      if (!order.length)
        throw new TtsError(
          accel === 'wasm'
            ? 'this voice does not run on the WebAssembly engine (accel "wasm"); choose another accel or voice'
            : 'this voice needs the native engine (onnxruntime), which could not be installed here'
        );
    }
    const espeakDir = voice.espeak ? await ensurePackage(fetch, dataDir, ENGINE_PACKAGES.espeak, progress) : undefined;
    const lex = req.pronunciations === false ? undefined : lexiconFor(voice.espeak);
    let pronunciations: string | undefined;
    if (lex) {
      try {
        pronunciations = await ensureLexicon(fetch, dataDir, lex, progress);
      } catch (e) {
        this.once('warn', `local voices: the pronunciation lexicon could not be downloaded (${(e as Error).message}); speaking without it`);
      }
    }

    let ortDir: string | undefined;
    if (order[0] !== 'wasm') {
      try {
        ortDir = await ensureOrt(fetch, dataDir, progress);
      } catch (e) {
        this.nativeFailed = true;
        this.opts.log.warn(`local voices: onnxruntime could not be installed (${(e as Error).message}); using WebAssembly`);
        if (voice.nativeOnly) throw new TtsError('this voice needs the native engine (onnxruntime), which could not be installed here');
        order = ['wasm'];
      }
    }
    let gpuModel: string | undefined;
    if (order[0] === 'gpu' && ortDir) {
      try {
        if (gpuProvider() === 'cuda') await ensureCudaProvider(fetch, dataDir, ortDir, progress);
        gpuModel = await ensureGpuModel(fetch, voice, progress);
      } catch (e) {
        this.once('warn', `local voices: GPU files could not be downloaded (${(e as Error).message}); using the CPU`);
        order = order.filter((b) => b !== 'gpu');
      }
    }
    const sherpa = () => ensurePackage(fetch, dataDir, ENGINE_PACKAGES.sherpa, progress);
    const sherpaDir = order[0] === 'wasm' || this.wasmNeeded ? await sherpa() : undefined;
    if (req.signal?.aborted) throw new TtsError('cancelled');

    const job: SynthJob = {
      backends: order,
      ...(sherpaDir ? { sherpaDir } : {}),
      ...(ortDir ? { ortDir } : {}),
      ...(espeakDir ? { espeakDir } : {}),
      engine: voice.engine,
      model: voice.model,
      ...(gpuModel ? { gpuModel } : {}),
      tokens: voice.tokens,
      ...(voice.voices ? { voices: voice.voices } : {}),
      ...(voice.lexicon ? { lexicon: voice.lexicon } : {}),
      ...(voice.espeak ? { espeak: voice.espeak } : {}),
      ...(voice.phonemes ? { phonemes: voice.phonemes } : {}),
      ...(pronunciations ? { pronunciations } : {}),
      sid: voice.sid,
      speed: req.speed,
      text: req.text,
      threads: THREADS,
    };
    return job;
  }

  private async synthNow(voiceId: string, req: SynthRequest): Promise<SpeechAudio> {
    const job = await this.prepareJob(voiceId, req);
    const run = this.opts.run ?? ((j: SynthJob) => this.runInChild(j));
    let out: SynthResult;
    try {
      out = await run(job);
    } catch (e) {
      if (!(e instanceof NeedWasm)) throw e;
      this.once('warn', `local voices: the native engine did not load (${e.message}); using WebAssembly`);
      this.wasmNeeded = true;
      out = await run({ ...job, sherpaDir: await ensurePackage(this.opts.fetch, this.opts.dataDir(), ENGINE_PACKAGES.sherpa, this.progress) });
    }
    for (const n of out.notes) this.once('warn', `local voices: ${n}`);
    if (out.backend !== this.lastBackend) {
      this.lastBackend = out.backend;
      this.opts.log.info(`local voices run on ${describe(out.backend)}`);
    }
    if (out.samples.length === 0) throw new TtsError('nothing to say');
    const data = floatToWav(out.samples, out.sampleRate);
    return { data, mime: 'audio/wav', duration: wavDuration(data) ?? out.samples.length / out.sampleRate };
  }

  private runInChild(job: SynthJob): Promise<SynthResult> {
    const c = this.ensureChild();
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
      c.send({ id, job }, (e) => {
        if (e) this.pending.get(id)?.reject(new TtsError(`local voice engine unreachable: ${e.message}`));
      });
    }).finally(() => {
      if (this.pending.size === 0) this.idle = setTimeout(() => this.dispose(), IDLE_MS);
    }) as Promise<SynthResult>;
  }

  private ensureChild(): ChildProcess {
    if (this.child) return this.child;
    const c = fork(fileURLToPath(this.opts.entryUrl), [], {
      serialization: 'advanced',
      // Not the server's flags (a dev loader, --inspect ports).
      execArgv: [],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      // Under Electron, execPath is Electron itself: make it act as Node.
      env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env,
    });
    c.on('message', (m: { id: number; ok: boolean; error?: string; needWasm?: boolean } & Partial<SynthResult>) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve({ samples: m.samples!, sampleRate: m.sampleRate!, backend: m.backend!, notes: m.notes ?? [] });
      else if (m.needWasm) p.reject(new NeedWasm(m.error ?? 'no native engine'));
      else p.reject(new TtsError(m.error ?? 'local voice failed'));
    });
    c.on('error', (e) => {
      if (this.child !== c) return;
      this.opts.log.warn('local voice engine could not start:', e);
      this.child = undefined;
      this.failAll(new TtsError(`local voice engine failed: ${e.message}`));
    });
    c.on('exit', (code, signal) => {
      // Expected after restart() (which already failed what waited).
      if (this.child !== c) return;
      this.child = undefined;
      const how = signal ? `signal ${signal}` : `code ${code}`;
      this.opts.log.warn(`local voice engine stopped unexpectedly (${how}); it restarts with the next message`);
      this.failAll(new TtsError(`local voice engine crashed (${how})`));
    });
    this.child = c;
    return c;
  }

  private failAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }

  /** Stop the child (SIGTERM, then SIGKILL after a grace period) and fail
   *  what waits; the next job starts a new one. */
  private restart(): void {
    const c = this.child;
    this.child = undefined;
    this.failAll(new TtsError('local voice stopped'));
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    c.kill('SIGTERM');
    setTimeout(() => {
      if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    }, KILL_GRACE_MS).unref();
  }

  dispose(): void {
    clearTimeout(this.idle);
    this.restart();
  }
}
