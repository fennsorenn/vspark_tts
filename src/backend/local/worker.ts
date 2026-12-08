/**
 * local-engine.mjs — the local engine in a child process of the server
 * (`child_process.fork`, IPC with `serialization: 'advanced'`), so a crash
 * of native code ends only this process: onnxruntime-node (GPU / CPU, native.ts) or
 * sherpa-onnx (wasm), whichever of the job's `backends` loads first, and
 * espeak-ng (wasm) for phonemes. Keeps the last loaded voice.
 *
 * Protocol: `{ id, job: SynthJob }` → `{ id, ok: true, samples, sampleRate,
 * backend, notes }` or `{ id, ok: false, error, needWasm? }` — `needWasm`:
 * nothing native loaded and the job carried no sherpa-onnx folder yet.
 * The process exits when the server goes away (IPC disconnect).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pickBackend, type Backend } from './accel.js';
import { NativeVoice, loadOrt, type NativeBackend, type Ort } from './native.js';
import { Lexicon, lookupWord } from './lexicon.js';
import { fixEspeakIpa, misakiIpa, phonemeSentences, piperPhonemes, type Lookup } from './phonemes.js';

export interface SynthJob {
  /** Engines to try, in order (see accel.ts). */
  backends: Backend[];
  /** sherpa-onnx (wasm); absent until it is needed. */
  sherpaDir?: string;
  /** onnxruntime-node; absent when the native engine is not installed. */
  ortDir?: string;
  espeakDir?: string;
  engine: 'piper' | 'kokoro';
  model: string;
  /** Model for the GPU (full precision), if the voice has one. */
  gpuModel?: string;
  tokens: string;
  voices?: string;
  lexicon?: string;
  espeak?: string;
  /** `misaki`: espeak's IPA in Kokoro's notation (phonemes.ts). */
  phonemes?: 'misaki';
  /** Pronunciation lexicon (`.tsv.gz`) for the espeak language. */
  pronunciations?: string;
  sid: number;
  speed: number;
  text: string;
  /** CPU threads for the native engine. */
  threads: number;
}

export interface SynthResult {
  samples: Float32Array;
  sampleRate: number;
  backend: Backend;
  /** Why earlier backends were skipped (logged by the engine). */
  notes: string[];
}

interface SherpaTts {
  sampleRate: number;
  generateWithConfig(
    text: string,
    cfg: { sid: number; speed: number; phonemeCodepoints?: number[][] }
  ): { samples: Float32Array; sampleRate: number };
  free?: () => void;
}

type EspeakFactory = (opts: { arguments: string[] }) => Promise<{
  FS: { readFile(path: string, opts: { encoding: 'utf8' }): string };
}>;

let espeak: EspeakFactory | undefined;
let espeakDir = '';

function loadWasm(job: SynthJob & { sherpaDir: string }): SherpaTts {
  const sherpa = createRequire(join(job.sherpaDir, 'index.js'))(join(job.sherpaDir, 'index.js')) as {
    createOfflineTts(cfg: unknown): SherpaTts;
  };
  const empty = {
    model: '', tokens: '', lexicon: '', dataDir: '', dictDir: '', voices: '', lang: '',
    acousticModel: '', vocoder: '', noiseScale: 0.667, noiseScaleW: 0.8, lengthScale: 1.0,
  };
  const model =
    job.engine === 'piper'
      ? { offlineTtsVitsModelConfig: { ...empty, model: job.model, tokens: job.tokens }, offlineTtsKokoroModelConfig: empty }
      : {
          offlineTtsVitsModelConfig: empty,
          offlineTtsKokoroModelConfig: { ...empty, model: job.model, tokens: job.tokens, voices: job.voices ?? '', lexicon: job.lexicon ?? '' },
        };
  return sherpa.createOfflineTts({
    offlineTtsModelConfig: {
      ...model,
      offlineTtsMatchaModelConfig: empty,
      offlineTtsKittenModelConfig: empty,
      offlineTtsZipVoiceModelConfig: empty,
      offlineTtsPocketModelConfig: empty,
      numThreads: 1,
      debug: 0,
      provider: 'cpu',
    },
    ruleFsts: '',
    ruleFars: '',
    maxNumSentences: 1,
  });
}

async function phonemize(dir: string, lang: string, sentence: string, misaki = false): Promise<string> {
  if (!espeak || espeakDir !== dir) {
    espeak = (await import(pathToFileURL(join(dir, 'dist', 'espeak-ng.js')).href)).default as EspeakFactory;
    espeakDir = dir;
  }
  // `--` ends the options: a sentence starting with "-" stays text.
  const es = await espeak({
    arguments: ['--phonout', 'out', '-q', '--ipa', ...(misaki ? ['--tie=^'] : []), '-v', lang, '--', sentence],
  });
  const ipa = fixEspeakIpa(es.FS.readFile('out', { encoding: 'utf8' }), lang);
  return misaki ? misakiIpa(ipa) : ipa;
}

let lexicon: { path: string; lex: Lexicon } | undefined;

/** The job's lexicon as a lookup in the notation espeak gives this voice:
 *  entries are written with ties (`^`), as `--tie=^` writes them. */
function lexiconLookup(path: string, misaki: boolean): Lookup {
  if (lexicon?.path !== path) lexicon = { path, lex: Lexicon.parse(gunzipSync(readFileSync(path))) };
  const lex = lexicon.lex;
  return (token) => {
    const p = lookupWord(token, (w) => lex.get(w));
    return p === undefined ? undefined : misaki ? misakiIpa(p) : p.replace(/\^/g, '');
  };
}

type Loaded =
  | { key: string; backend: 'wasm'; tts: SherpaTts }
  | { key: string; backend: NativeBackend; voice: NativeVoice };

let loaded: Loaded | undefined;
let ort: Ort | undefined;
/** Backends that failed to load, for this worker's life: `gpu` / `cpu` when
 *  the runtime or the GPU itself failed, `<backend>|<voice key>` when only
 *  that voice did. */
const broken = new Map<string, string>();

class NeedWasm extends Error {}

async function unload(): Promise<void> {
  const l = loaded;
  loaded = undefined;
  if (l?.backend === 'wasm') l.tts.free?.();
  else await l?.voice.release().catch(() => undefined);
}

async function load(job: SynthJob, notes: string[]): Promise<Loaded> {
  const key = JSON.stringify([job.engine, job.model, job.gpuModel, job.tokens, job.voices, job.lexicon]);
  const order = job.backends.filter((b) => !broken.has(b) && !broken.has(`${b}|${key}`));
  if (loaded && loaded.key === key && loaded.backend === order[0]) return loaded;
  await unload();
  let needWasm = false;
  try {
    const picked = await pickBackend(order, async (b): Promise<Loaded> => {
      if (b === 'wasm') {
        if (!job.sherpaDir) {
          needWasm = true;
          throw new NeedWasm('not installed yet');
        }
        return { key, backend: 'wasm', tts: loadWasm({ ...job, sherpaDir: job.sherpaDir }) };
      }
      if (!job.ortDir) throw new Error('onnxruntime is not installed');
      try {
        ort ??= loadOrt(job.ortDir);
      } catch (e) {
        const msg = `onnxruntime does not load here: ${(e as Error)?.message ?? String(e)}`;
        broken.set('gpu', msg);
        broken.set('cpu', msg);
        throw new Error(msg);
      }
      try {
        const model = b === 'gpu' && job.gpuModel ? job.gpuModel : job.model;
        const spec = {
          engine: job.engine,
          model,
          tokens: job.tokens,
          ...(job.voices ? { voices: job.voices } : {}),
          ...(job.lexicon ? { lexicon: job.lexicon } : {}),
        };
        return { key, backend: b, voice: await NativeVoice.load(ort, spec, b, job.threads) };
      } catch (e) {
        // A GPU that does not come up stays off; a CPU failure is the voice's.
        broken.set(b === 'gpu' ? 'gpu' : `${b}|${key}`, (e as Error)?.message ?? String(e));
        throw e;
      }
    });
    for (const f of picked.failed) notes.push(`${f.backend} unavailable: ${f.error}`);
    loaded = picked.value;
    return loaded;
  } catch (e) {
    if (needWasm) throw new NeedWasm((e as Error).message);
    throw e;
  }
}

export async function synthesize(job: SynthJob, notes: string[] = []): Promise<SynthResult> {
  const l = await load(job, notes);
  let phonemes: string[] | undefined;
  if (job.espeak) {
    if (!job.espeakDir) throw new Error('espeak-ng is not installed');
    const dir = job.espeakDir;
    const lang = job.espeak;
    const misaki = job.phonemes === 'misaki';
    const lookup = job.pronunciations ? lexiconLookup(job.pronunciations, misaki) : undefined;
    phonemes = await phonemeSentences(job.text, (s) => phonemize(dir, lang, s, misaki), lookup);
    if (job.engine === 'piper') phonemes = phonemes.map(piperPhonemes);
  }
  if (l.backend === 'wasm') {
    const t = l.tts;
    if (phonemes?.length === 0) return { samples: new Float32Array(0), sampleRate: t.sampleRate, backend: 'wasm', notes };
    const out = phonemes
      ? t.generateWithConfig(job.text, {
          sid: job.sid,
          speed: job.speed,
          phonemeCodepoints: phonemes.map((p) => Array.from(p).map((c) => c.codePointAt(0)!)),
        })
      : t.generateWithConfig(job.text, { sid: job.sid, speed: job.speed });
    return { ...out, backend: 'wasm', notes };
  }
  try {
    const samples = await l.voice.synth({ text: job.text, ...(phonemes ? { phonemes } : {}) }, job.sid, job.speed);
    return { samples, sampleRate: l.voice.sampleRate, backend: l.backend, notes };
  } catch (e) {
    if (l.backend !== 'gpu') throw e;
    // A GPU that loaded but fails to run (out of memory, driver): stay on
    // the next backend from now on.
    const msg = (e as Error)?.message ?? String(e);
    broken.set('gpu', msg);
    notes.push(`gpu failed while speaking: ${msg}`);
    await unload();
    return synthesize(job, notes);
  }
}

const send = (m: unknown) => process.send?.(m);

if (process.send) {
  process.on('message', async (msg: { id: number; job: SynthJob }) => {
    try {
      const out = await synthesize(msg.job);
      send({ id: msg.id, ok: true, samples: out.samples, sampleRate: out.sampleRate, backend: out.backend, notes: out.notes });
    } catch (e) {
      send({
        id: msg.id,
        ok: false,
        error: (e as Error)?.message ?? String(e),
        ...(e instanceof NeedWasm ? { needWasm: true } : {}),
      });
    }
  });
  // The server exited or dropped us: leave at once. SIGKILL rather than
  // exit(): exiting while onnxruntime runs aborts with a core dump.
  process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
  process.on('SIGTERM', () => process.kill(process.pid, 'SIGKILL'));
}
