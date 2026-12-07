/**
 * The native engine: Piper and Kokoro on onnxruntime-node (downloaded into
 * the data folder like the other engine packages), on the GPU — CUDA on
 * Linux x64, DirectML on Windows — or on the CPU with several threads. Runs
 * in the local worker thread; the input handling is in ortfront.ts.
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  concat,
  kokoroChunks,
  kokoroLexiconIds,
  kokoroPhonemeIds,
  kokoroStyle,
  onnxMetadata,
  parseLexicon,
  parseTokens,
  piperIds,
  scaleSilence,
  type Lexicon,
  type Tokens,
} from './ortfront.js';

export type NativeBackend = 'gpu' | 'cpu';

/** The parts of onnxruntime-node used here. */
export interface Ort {
  InferenceSession: {
    create(path: string, options: Record<string, unknown>): Promise<OrtSession>;
  };
  Tensor: new (type: 'int64' | 'float32', data: BigInt64Array | Float32Array, dims: number[]) => unknown;
  env?: { logLevel?: string };
}

export interface OrtSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown }>>;
  release?(): Promise<void>;
}

/** onnxruntime-node from its folder (`<dir>/dist/index.js`, with
 *  onnxruntime-common in `<dir>/node_modules`). Throws when the native
 *  library cannot load on this system. */
export function loadOrt(dir: string): Ort {
  const entry = join(dir, 'dist', 'index.js');
  const ort = createRequire(entry)(entry) as Ort;
  // onnxruntime's own logger (read once, at the first session): errors only.
  // Its warnings go straight to stderr — e.g. three ScatterND notes per load
  // of the German Kokoro export, which are harmless.
  if (ort.env) ort.env.logLevel = 'error';
  return ort;
}

/** The GPU execution provider onnxruntime-node offers on this platform. */
export function gpuProvider(platform: string = process.platform, arch: string = process.arch): 'cuda' | 'dml' | undefined {
  if (platform === 'linux' && arch === 'x64') return 'cuda';
  if (platform === 'win32') return 'dml';
  return undefined;
}

/** Pause shortening both models get in sherpa-onnx (its default). */
const SILENCE_SCALE = 0.2;
/** Piper's sampling scales, as the wasm engine is configured. */
const PIPER_NOISE = 0.667;
const PIPER_NOISE_W = 0.8;

export interface NativeVoiceSpec {
  engine: 'piper' | 'kokoro';
  model: string;
  tokens: string;
  voices?: string;
  lexicon?: string;
}

function sessionOptions(backend: NativeBackend, threads: number): Record<string, unknown> {
  const base = { graphOptimizationLevel: 'all', executionMode: 'sequential', interOpNumThreads: 1, logSeverityLevel: 3 };
  if (backend === 'cpu') return { ...base, intraOpNumThreads: threads, executionProviders: ['cpu'] };
  const ep = gpuProvider();
  if (!ep) throw new Error(`no GPU support for ${process.platform}/${process.arch}`);
  // DirectML needs memory patterns off and sequential execution.
  return {
    ...base,
    intraOpNumThreads: 1,
    ...(ep === 'dml' ? { enableMemPattern: false } : {}),
    executionProviders: [{ name: ep, deviceId: 0 }],
  };
}

function readMetadata(path: string): Record<string, string> {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    return onnxMetadata((pos, len) => {
      const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos)));
      readSync(fd, b, 0, b.length, pos);
      return b;
    }, size);
  } finally {
    closeSync(fd);
  }
}

const int = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);

export class NativeVoice {
  private constructor(
    private readonly ort: Ort,
    private readonly session: OrtSession,
    readonly backend: NativeBackend,
    readonly spec: NativeVoiceSpec,
    readonly sampleRate: number,
    private readonly speakers: number,
    private readonly tokens: Tokens,
    private readonly kokoro?: { styles: Float32Array; styleDim: number[]; lexicon?: Lexicon }
  ) {}

  static async load(ort: Ort, spec: NativeVoiceSpec, backend: NativeBackend, threads: number): Promise<NativeVoice> {
    const meta = readMetadata(spec.model);
    const tokens = parseTokens(readFileSync(spec.tokens, 'utf8'));
    const session = await ort.InferenceSession.create(spec.model, sessionOptions(backend, threads));
    const sampleRate = int(meta.sample_rate, spec.engine === 'kokoro' ? 24000 : 22050);
    const speakers = int(meta.n_speakers, 1);
    if (spec.engine === 'piper') {
      if (!/piper|coqui/.test(meta.comment ?? ''))
        throw new Error('this VITS model is not a Piper model (the native engine runs Piper and Kokoro only)');
      return new NativeVoice(ort, session, backend, spec, sampleRate, speakers, tokens);
    }
    if (!spec.voices) throw new Error('Kokoro needs voices.bin');
    const buf = readFileSync(spec.voices);
    const styles = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength - (buf.byteLength % 4)));
    const styleDim = (meta.style_dim ?? '510,1,256').split(',').map(Number);
    let lexicon: Lexicon | undefined;
    for (const f of (spec.lexicon ?? '').split(',').filter(Boolean)) lexicon = parseLexicon(readFileSync(f, 'utf8'), lexicon);
    // Fail on a mismatching voices.bin now rather than on the first sentence.
    kokoroStyle(styles, styleDim, speakers, 0, 2);
    return new NativeVoice(ort, session, backend, spec, sampleRate, speakers, tokens, {
      styles,
      styleDim,
      ...(lexicon ? { lexicon } : {}),
    });
  }

  private async run(ids: number[], sid: number, speed: number): Promise<Float32Array> {
    const { Tensor } = this.ort;
    const x = new Tensor('int64', BigInt64Array.from(ids, (n) => BigInt(n)), [1, ids.length]);
    const names = this.session.inputNames;
    let feeds: Record<string, unknown>;
    if (this.kokoro) {
      const style = kokoroStyle(this.kokoro.styles, this.kokoro.styleDim, this.speakers, sid, ids.length);
      feeds = {
        [names[0]!]: x,
        [names[1]!]: new Tensor('float32', style, [1, style.length]),
        [names[2]!]: new Tensor('float32', Float32Array.of(speed), [1]),
      };
    } else {
      const lengthScale = speed !== 1 && speed > 0 ? 1 / speed : 1;
      feeds = {
        [names[0]!]: x,
        [names[1]!]: new Tensor('int64', BigInt64Array.of(BigInt(ids.length)), [1]),
        [names[2]!]: new Tensor('float32', Float32Array.of(PIPER_NOISE, lengthScale, PIPER_NOISE_W), [3]),
      };
      if (names[3] === 'sid') {
        const s = sid >= 0 && sid < this.speakers ? sid : 0;
        feeds.sid = new Tensor('int64', BigInt64Array.of(BigInt(s)), [1]);
      }
    }
    const out = await this.session.run(feeds);
    const audio = out[this.session.outputNames[0]!]!.data as Float32Array;
    return scaleSilence(audio, this.sampleRate, SILENCE_SCALE);
  }

  /** Speak `text` (Kokoro with a lexicon) or `phonemes` (one IPA string per
   *  sentence, from espeak-ng). */
  async synth(input: { text: string; phonemes?: string[] }, sid: number, speed: number): Promise<Float32Array> {
    const runs: number[][] = [];
    if (this.kokoro?.lexicon && !input.phonemes) {
      for (const chunk of kokoroChunks(input.text)) {
        const ids = kokoroLexiconIds(chunk, this.kokoro.lexicon, this.tokens);
        if (ids) runs.push(ids);
      }
    } else if (input.phonemes) {
      for (const p of input.phonemes) {
        if (this.kokoro) runs.push(...kokoroPhonemeIds(p, this.tokens));
        else runs.push(piperIds(p, this.tokens));
      }
    } else throw new Error('this voice needs phonemes (espeak-ng)');
    const parts: Float32Array[] = [];
    for (const ids of runs) if (ids.length > 2) parts.push(await this.run(ids, sid, speed));
    return concat(parts);
  }

  async release(): Promise<void> {
    await this.session.release?.();
  }
}
