/**
 * local-worker.mjs — runs the local engine off the server's main thread
 * (synthesis takes seconds). Loads sherpa-onnx (wasm) and espeak-ng (wasm)
 * from the plugin's data folder; keeps the last loaded voice.
 *
 * Protocol: `{ id, job: SynthJob }` → `{ id, ok: true, samples, sampleRate }`
 * or `{ id, ok: false, error }`.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort } from 'node:worker_threads';
import { phonemeSentences } from './phonemes.js';

export interface SynthJob {
  sherpaDir: string;
  espeakDir?: string;
  engine: 'piper' | 'kokoro';
  model: string;
  tokens: string;
  voices?: string;
  lexicon?: string;
  espeak?: string;
  sid: number;
  speed: number;
  text: string;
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

let loadedKey = '';
let tts: SherpaTts | undefined;
let espeak: EspeakFactory | undefined;
let espeakDir = '';

function loadTts(job: SynthJob): SherpaTts {
  const key = JSON.stringify([job.sherpaDir, job.engine, job.model, job.tokens, job.voices, job.lexicon]);
  if (tts && key === loadedKey) return tts;
  tts?.free?.();
  tts = undefined;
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
  tts = sherpa.createOfflineTts({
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
  loadedKey = key;
  return tts;
}

async function phonemize(dir: string, lang: string, sentence: string): Promise<string> {
  if (!espeak || espeakDir !== dir) {
    espeak = (await import(pathToFileURL(join(dir, 'dist', 'espeak-ng.js')).href)).default as EspeakFactory;
    espeakDir = dir;
  }
  // `--` ends the options: a sentence starting with "-" stays text.
  const es = await espeak({ arguments: ['--phonout', 'out', '-q', '--ipa', '-v', lang, '--', sentence] });
  return es.FS.readFile('out', { encoding: 'utf8' });
}

export async function synthesize(job: SynthJob): Promise<{ samples: Float32Array; sampleRate: number }> {
  const t = loadTts(job);
  if (job.espeak) {
    if (!job.espeakDir) throw new Error('espeak-ng is not installed');
    const dir = job.espeakDir;
    const lang = job.espeak;
    const phonemes = await phonemeSentences(job.text, (s) => phonemize(dir, lang, s));
    if (phonemes.length === 0) return { samples: new Float32Array(0), sampleRate: t.sampleRate };
    return t.generateWithConfig(job.text, {
      sid: job.sid,
      speed: job.speed,
      phonemeCodepoints: phonemes.map((p) => Array.from(p).map((c) => c.codePointAt(0)!)),
    });
  }
  return t.generateWithConfig(job.text, { sid: job.sid, speed: job.speed });
}

parentPort?.on('message', async (msg: { id: number; job: SynthJob }) => {
  try {
    const out = await synthesize(msg.job);
    const samples = new Float32Array(out.samples);
    parentPort!.postMessage({ id: msg.id, ok: true, samples, sampleRate: out.sampleRate }, [samples.buffer]);
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, ok: false, error: (e as Error)?.message ?? String(e) });
  }
});
