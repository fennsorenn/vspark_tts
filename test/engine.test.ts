import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENGINE_PACKAGES, LEXICONS, MODELS, ORT_CUDA, ORT_PACKAGES } from '../src/shared/catalog.js';
import { LocalEngine, NeedWasm, type GpuState, type VoiceStatus } from '../src/backend/local/engine.js';
import { voiceInstalled } from '../src/backend/local/install.js';
import { gpuProvider } from '../src/backend/local/native.js';
import type { SynthJob, SynthResult } from '../src/backend/local/worker.js';

const touch = (p: string) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, 'x');
};

/** A data folder with everything "installed", so nothing is downloaded. */
function dataDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'tts-engine-'));
  const ort = join(d, 'engine', `${ORT_PACKAGES.node.name}-${ORT_PACKAGES.node.version}`);
  const bin = join(ort, 'bin', 'napi-v6', process.platform, process.arch);
  touch(join(ort, '.complete'));
  touch(join(bin, 'onnxruntime_binding.node'));
  for (const f of Object.values(ORT_CUDA.files)) touch(join(bin, f));
  touch(join(ort, 'node_modules', 'onnxruntime-common', '.complete'));
  for (const p of Object.values(ENGINE_PACKAGES)) touch(join(d, 'engine', `${p.name}-${p.version}`, '.complete'));
  for (const m of MODELS) for (const f of [...m.files, ...(m.gpuModel ? [m.gpuModel] : [])]) touch(join(d, 'models', m.id, f.name));
  for (const l of LEXICONS) touch(join(d, 'lexicons', `${l.version}.tsv.gz`));
  return d;
}

function setup(
  accel: string,
  gpu: GpuState,
  run: (job: SynthJob, n: number) => Promise<SynthResult>,
  extra: Partial<ConstructorParameters<typeof LocalEngine>[0]> = {}
) {
  const d = dataDir();
  const logs: string[] = [];
  const jobs: SynthJob[] = [];
  const engine = new LocalEngine({
    fetch: (() => Promise.reject(new Error('no network in tests'))) as unknown as typeof fetch,
    dataDir: () => d,
    entryUrl: new URL('file:///nowhere'),
    log: { info: (...a) => logs.push(`info ${a.join(' ')}`), warn: (...a) => logs.push(`warn ${a.join(' ')}`) },
    accel: () => accel,
    gpuState: () => gpu,
    run: (job) => {
      jobs.push(job);
      return run(job, jobs.length);
    },
    ...extra,
  });
  return { engine, logs, jobs, dir: d };
}

const ok = (backend: SynthResult['backend'], notes: string[] = []) => async (): Promise<SynthResult> => ({
  samples: new Float32Array(2205).fill(0.1),
  sampleRate: 22050,
  backend,
  notes,
});
const req = { text: 'Hallo', voice: '', speed: 1 };

describe('local engine: choosing the backend', () => {
  it('cpu: native first, wasm not installed up front', async () => {
    const { engine, jobs, logs } = setup('cpu', { state: 'ready' }, ok('cpu'));
    const audio = await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(audio.duration).toBeCloseTo(0.1);
    expect(jobs[0]!.backends).toEqual(['cpu', 'wasm']);
    expect(jobs[0]!.ortDir).toMatch(/onnxruntime-node-1\.31\.1$/);
    expect(jobs[0]!.sherpaDir).toBeUndefined();
    expect(jobs[0]!.espeak).toBe('de');
    expect(jobs[0]!.pronunciations).toMatch(/lexicons[/\\]de-1\.tsv\.gz$/);
    expect(logs).toEqual([expect.stringMatching(/^info local voices run on the CPU \(onnxruntime/)]);
  });

  it('installs and retries with wasm when nothing native loads', async () => {
    const { engine, jobs, logs } = setup('auto', { state: 'none', why: 'no NVIDIA driver' }, async (job, n) => {
      if (n === 1) throw new NeedWasm('no native engine');
      return ok('wasm', ['cpu unavailable: onnxruntime does not load here'])();
    });
    await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(jobs.map((j) => !!j.sherpaDir)).toEqual([false, true]);
    expect(logs).toContain('warn local voices: cpu unavailable: onnxruntime does not load here');
    // From now on sherpa-onnx comes with every job.
    await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(jobs[2]!.sherpaDir).toBeDefined();
  });

  it('wasm: only sherpa-onnx', async () => {
    const { engine, jobs } = setup('wasm', { state: 'ready' }, ok('wasm'));
    await engine.synth('kokoro-af_heart', req);
    expect(jobs[0]!.backends).toEqual(['wasm']);
    expect(jobs[0]!.sherpaDir).toBeDefined();
    expect(jobs[0]!.ortDir).toBeUndefined();
    expect(jobs[0]!.lexicon).toMatch(/lexicon-us-en\.txt$/);
  });

  it('a native-only voice (German Kokoro) never goes to wasm, and says so under accel wasm', async () => {
    const { engine, jobs } = setup('cpu', { state: 'ready' }, ok('cpu'));
    await engine.synth('kokoro-de-anna', req);
    expect(jobs[0]!.backends).toEqual(['cpu']);
    expect(jobs[0]!.espeak).toBe('de');
    expect(jobs[0]!.phonemes).toBe('misaki');
    expect(jobs[0]!.voices).toMatch(/kokoro-de-anna[/\\]voices\.bin$/);
    const wasm = setup('wasm', { state: 'ready' }, ok('wasm'));
    await expect(wasm.engine.synth('kokoro-de-anna', req)).rejects.toThrow(/does not run on the WebAssembly engine/);
    expect(wasm.jobs).toEqual([]);
  });

  it.runIf(!!gpuProvider())('auto: Kokoro on the GPU with the full-precision model, Piper on the CPU', async () => {
    const { engine, jobs } = setup('auto', { state: 'ready' }, ok('gpu'));
    await engine.synth('kokoro-af_heart', req);
    expect(jobs[0]!.backends).toEqual(['gpu', 'cpu', 'wasm']);
    expect(jobs[0]!.gpuModel).toMatch(/model\.fp32\.onnx$/);
    await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(jobs[1]!.backends).toEqual(['cpu', 'wasm']);
    expect(jobs[1]!.gpuModel).toBeUndefined();
  });

  it('auto with GPU libraries missing: says which, once, and uses the CPU', async () => {
    const { engine, jobs, logs } = setup('auto', { state: 'missing', missing: ['libcudnn.so.9'] }, ok('cpu'));
    await engine.synth('kokoro-af_heart', req);
    await engine.synth('kokoro-af_heart', req);
    expect(jobs[0]!.backends).toEqual(['cpu', 'wasm']);
    expect(logs.filter((l) => l.includes('libcudnn.so.9'))).toHaveLength(1);
    expect(logs.filter((l) => l.startsWith('info'))).toHaveLength(1);
  });
});

describe('local engine: the pronunciation lexicon', () => {
  it('is passed for voices of its language, not for others, and not when switched off', async () => {
    const { engine, jobs } = setup('cpu', { state: 'ready' }, ok('cpu'));
    await engine.synth('piper-en_US-lessac-medium', req);
    await engine.synth('piper-de_DE-thorsten-medium', { ...req, pronunciations: false });
    expect(jobs.map((j) => j.pronunciations)).toEqual([undefined, undefined]);
  });

  it('missing and not downloadable: speaks without it and says so once', async () => {
    const { engine, jobs, logs, dir } = setup('cpu', { state: 'ready' }, ok('cpu'));
    rmSync(join(dir, 'lexicons'), { recursive: true });
    await engine.synth('piper-de_DE-thorsten-medium', req);
    await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(jobs.map((j) => j.pronunciations)).toEqual([undefined, undefined]);
    expect(logs.filter((l) => l.includes('lexicon'))).toEqual([
      'warn local voices: the pronunciation lexicon could not be downloaded (no network in tests); speaking without it',
    ]);
  });
});

describe('local engine: the child process', () => {
  /** A stand-in for local-engine.mjs: crashes on "crash", hangs on "hang". */
  function fakeChild(): URL {
    const f = join(mkdtempSync(join(tmpdir(), 'tts-child-')), 'child.mjs');
    writeFileSync(
      f,
      `process.on('message', (m) => {
        if (m.job.text === 'crash') process.kill(process.pid, 'SIGSEGV');
        if (m.job.text === 'hang') return;
        process.send({ id: m.id, ok: true, samples: new Float32Array(2205).fill(0.1), sampleRate: 22050, backend: 'cpu', notes: [], pid: process.pid });
      });
      process.on('disconnect', () => process.exit(0));`
    );
    return pathToFileURL(f);
  }

  it('a crash fails only the current job, is logged, and the next job gets a new child', async () => {
    const d = dataDir();
    const logs: string[] = [];
    const engine = new LocalEngine({
      fetch: (() => Promise.reject(new Error('no network'))) as unknown as typeof fetch,
      dataDir: () => d,
      entryUrl: fakeChild(),
      log: { info: (...a) => logs.push(`info ${a.join(' ')}`), warn: (...a) => logs.push(`warn ${a.join(' ')}`) },
      accel: () => 'cpu',
      gpuState: () => ({ state: 'none', why: 'test' }),
    });
    try {
      const first = await engine.synth('piper-de_DE-thorsten-medium', req);
      expect(first.duration).toBeCloseTo(0.1);
      await expect(engine.synth('piper-de_DE-thorsten-medium', { ...req, text: 'crash' })).rejects.toThrow(/crashed \(signal SIGSEGV\)/);
      expect(logs.some((l) => l.startsWith('warn local voice engine stopped unexpectedly'))).toBe(true);
      const again = await engine.synth('piper-de_DE-thorsten-medium', req);
      expect(again.duration).toBeCloseTo(0.1);
    } finally {
      engine.dispose();
    }
  });
});

describe('local engine: a voice\'s download status', () => {
  it('prepare downloads without speaking and reports ready once', async () => {
    const seen: [string, VoiceStatus][] = [];
    const { engine, jobs } = setup('cpu', { state: 'ready' }, ok('cpu'), { onStatus: (v, s) => seen.push([v, s]) });
    await engine.prepare('piper-de_DE-thorsten-medium');
    await engine.synth('piper-de_DE-thorsten-medium', req);
    expect(jobs).toHaveLength(1);
    expect(seen).toEqual([['piper-de_DE-thorsten-medium', { state: 'ready' }]]);
  });

  it('reports progress while downloading, then the error', async () => {
    const seen: VoiceStatus[] = [];
    const body = new Uint8Array(1000);
    const { engine, dir } = setup('cpu', { state: 'ready' }, ok('cpu'), {
      fetch: (async () => new Response(body, { headers: { 'content-length': '1000' } })) as unknown as typeof fetch,
      onStatus: (_v, s) => seen.push(s),
    });
    const m = MODELS.find((x) => x.id === 'piper-de_DE-thorsten-medium')!;
    rmSync(join(dir, 'models', m.id, m.files[0]!.name));
    expect(voiceInstalled(dir, 'piper-de_DE-thorsten-medium')).toBe(false);
    await expect(engine.prepare('piper-de_DE-thorsten-medium')).rejects.toThrow(/checksum/);
    expect(seen[0]).toEqual({ state: 'busy', progress: 1 });
    expect(seen.at(-1)).toMatchObject({ state: 'error', error: expect.stringMatching(/checksum/) });
  });

  it('knows which voices are downloaded', () => {
    const { dir } = setup('cpu', { state: 'ready' }, ok('cpu'));
    expect(voiceInstalled(dir, 'kokoro-de-anna')).toBe(true);
    expect(voiceInstalled(dir, 'community:me/voice')).toBe(false);
    expect(voiceInstalled(dir, 'nope')).toBe(false);
  });
});
