/**
 * What the local engine needs on disk, fetched on first use into the
 * plugin's data folder (`ctx.dataDir`):
 *   engine/<package>-<version>/   sherpa-onnx (wasm), espeak-ng (wasm),
 *                                 onnxruntime-node (this platform's binaries;
 *                                 + the CUDA provider on Linux x64)
 *   models/<model id>/            catalog voices (hash-pinned)
 *   models/community/<owner>__<repo>/   community voices (not pinned)
 *   lexicons/<version>.tsv.gz      pronunciation lexicons (hash-pinned)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ENGINE_PACKAGES,
  ORT_CUDA,
  ORT_PACKAGES,
  localVoice,
  modelDef,
  parseCommunityVoice,
  type EnginePackage,
  type PronunciationLexicon,
  type ModelDef,
  type ModelFile,
} from '../../shared/catalog.js';
import type { Fetch } from '../providers/types.js';
import { download, extractTgz, extractZipEntries } from './download.js';

/** Reports download progress: what (file / package name), bytes so far, total. */
export type InstallProgress = (what: string, received: number, total: number) => void;

/** Largest community voice we download (model + voices + lexicons). */
export const COMMUNITY_MAX_BYTES = 1_500_000_000;

/** Where a voice's files are and how its text becomes phonemes. */
export interface ResolvedVoice {
  engine: 'piper' | 'kokoro';
  dir: string;
  model: string;
  tokens: string;
  voices?: string;
  lexicon?: string;
  /** espeak-ng voice: phonemes for the model (absent: use `lexicon`). */
  espeak?: string;
  /** How the phonemes are written (catalog `LocalVoice.phonemes`). */
  phonemes?: 'misaki';
  /** sherpa-onnx (wasm) cannot load the model. */
  nativeOnly?: boolean;
  sid: number;
  /** A full-precision model for the GPU (catalog Kokoro), not yet fetched. */
  gpu?: { file: ModelFile; path: string };
}

export async function ensurePackage(
  fetch: Fetch,
  dataDir: string,
  pkg: EnginePackage,
  progress?: InstallProgress,
  opts: { dir?: string; keep?: (path: string) => boolean } = {}
): Promise<string> {
  const dir = opts.dir ?? join(dataDir, 'engine', `${pkg.name}-${pkg.version}`);
  if (existsSync(join(dir, '.complete'))) return dir;
  rmSync(dir, { recursive: true, force: true });
  const tgzPath = `${dir}.tgz`;
  const tgz = await download(fetch, pkg.tarball, tgzPath, { integrity: pkg.integrity }, (r, t) => progress?.(pkg.name, r, t || pkg.size), true);
  extractTgz(tgz!, dir, 'package/', opts.keep);
  writeFileSync(join(dir, '.complete'), pkg.version);
  rmSync(tgzPath, { force: true });
  return dir;
}

/** A pronunciation lexicon's file (gzipped; the engine unzips it). */
export async function ensureLexicon(
  fetch: Fetch,
  dataDir: string,
  lex: PronunciationLexicon,
  progress?: InstallProgress
): Promise<string> {
  const path = join(dataDir, 'lexicons', `${lex.version}.tsv.gz`);
  await download(fetch, lex.url, path, { sha256: lex.sha256 }, (r, t) => progress?.(`lexicon ${lex.version}`, r, t || lex.size));
  return path;
}

export async function ensureModel(
  fetch: Fetch,
  dataDir: string,
  model: ModelDef,
  progress?: InstallProgress
): Promise<string> {
  const dir = join(dataDir, 'models', model.id);
  for (const f of model.files)
    await download(fetch, f.url, join(dir, f.name), { sha256: f.sha256 }, (r, t) => progress?.(`${model.id}/${f.name}`, r, t || f.size));
  return dir;
}

interface HfEntry {
  type: string;
  path: string;
  size: number;
  lfs?: { oid?: string };
}

interface CommunityMeta {
  engine: 'piper' | 'kokoro';
  model: string;
  tokens: string;
  voices?: string;
  lexicons: string[];
  espeak?: string;
}

/**
 * A community voice from a Hugging Face repository in sherpa-onnx layout:
 * Kokoro (`*.onnx` + `voices.bin` + `tokens.txt`, optional `lexicon*.txt`) or
 * Piper (`*.onnx` + `*.onnx.json`). Files carrying an LFS hash are checked
 * against it; nothing is pinned.
 */
export async function ensureCommunity(
  fetch: Fetch,
  dataDir: string,
  repo: string,
  progress?: InstallProgress
): Promise<{ dir: string; meta: CommunityMeta }> {
  const dir = join(dataDir, 'models', 'community', repo.replace('/', '__'));
  const metaPath = join(dir, 'voice.json');
  if (existsSync(metaPath)) return { dir, meta: JSON.parse(readFileSync(metaPath, 'utf8')) as CommunityMeta };

  const res = await fetch(`https://huggingface.co/api/models/${repo}/tree/main`);
  if (!res.ok) throw new Error(`community voice "${repo}" not found on Hugging Face (HTTP ${res.status})`);
  const files = ((await res.json()) as HfEntry[]).filter((f) => f.type === 'file' && !f.path.includes('/'));
  const by = (re: RegExp) => files.filter((f) => re.test(f.path));
  const onnx = by(/\.onnx$/i).sort((a, b) => Number(/int8/i.test(b.path)) - Number(/int8/i.test(a.path)) || b.size - a.size);
  const voicesBin = files.find((f) => f.path === 'voices.bin');
  const tokens = files.find((f) => f.path === 'tokens.txt');
  const onnxJson = by(/\.onnx\.json$/i)[0];
  let meta: CommunityMeta;
  let wanted: HfEntry[];
  if (onnx[0] && voicesBin && tokens) {
    const lexicons = by(/^lexicon.*\.txt$/i);
    meta = { engine: 'kokoro', model: onnx[0].path, tokens: 'tokens.txt', voices: 'voices.bin', lexicons: lexicons.map((l) => l.path) };
    wanted = [onnx[0], voicesBin, tokens, ...lexicons];
  } else if (onnx[0] && tokens) {
    meta = { engine: 'piper', model: onnx[0].path, tokens: 'tokens.txt', lexicons: [] };
    wanted = [onnx[0], tokens, ...(onnxJson ? [onnxJson] : [])];
  } else
    throw new Error(`"${repo}" is not a voice in sherpa-onnx layout (Kokoro: model .onnx, voices.bin, tokens.txt; Piper/VITS: model .onnx and tokens.txt)`);
  const total = wanted.reduce((n, f) => n + f.size, 0);
  if (total > COMMUNITY_MAX_BYTES) throw new Error(`community voice "${repo}" is too large (${Math.round(total / 1e6)} MB)`);
  mkdirSync(dir, { recursive: true });
  for (const f of wanted)
    await download(
      fetch,
      `https://huggingface.co/${repo}/resolve/main/${encodeURIComponent(f.path)}`,
      join(dir, f.path),
      f.lfs?.oid ? { sha256: f.lfs.oid } : {},
      (r, t) => progress?.(`${repo}/${f.path}`, r, t || f.size)
    );
  if (meta.engine === 'piper' && onnxJson) {
    const json = readFileSync(join(dir, onnxJson.path), 'utf8');
    const lang = (JSON.parse(json) as { espeak?: { voice?: string } }).espeak?.voice;
    if (lang) meta.espeak = lang;
  }
  writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return { dir, meta };
}

/** Install (if needed) and locate a voice: a catalog id or `community:…`. */
export async function resolveVoice(
  fetch: Fetch,
  dataDir: string,
  voiceId: string,
  progress?: InstallProgress
): Promise<ResolvedVoice> {
  const community = parseCommunityVoice(voiceId);
  if (community) {
    const { dir, meta } = await ensureCommunity(fetch, dataDir, community.repo, progress);
    const lexicon = community.espeak ? undefined : meta.lexicons[0];
    return {
      engine: meta.engine,
      dir,
      model: join(dir, meta.model),
      tokens: join(dir, meta.tokens),
      ...(meta.voices ? { voices: join(dir, meta.voices) } : {}),
      ...(lexicon ? { lexicon: join(dir, lexicon) } : { espeak: community.espeak ?? meta.espeak ?? 'en-us' }),
      sid: community.sid,
    };
  }
  const v = localVoice(voiceId);
  const m = v ? modelDef(v.model) : undefined;
  if (!v || !m) throw new Error(`unknown voice "${voiceId}"`);
  const dir = await ensureModel(fetch, dataDir, m, progress);
  return {
    engine: m.engine,
    dir,
    model: join(dir, 'model.onnx'),
    tokens: join(dir, 'tokens.txt'),
    ...(m.engine === 'kokoro' ? { voices: join(dir, 'voices.bin') } : {}),
    ...(v.lexicon ? { lexicon: join(dir, v.lexicon) } : { espeak: v.espeak ?? 'en-us' }),
    ...(v.phonemes ? { phonemes: v.phonemes } : {}),
    ...(m.nativeOnly ? { nativeOnly: true } : {}),
    sid: v.sid,
    ...(m.gpuModel ? { gpu: { file: m.gpuModel, path: join(dir, m.gpuModel.name) } } : {}),
  };
}

/** Fetch a voice's GPU model (if it has one); its path. */
export async function ensureGpuModel(fetch: Fetch, voice: ResolvedVoice, progress?: InstallProgress): Promise<string | undefined> {
  if (!voice.gpu) return undefined;
  const f = voice.gpu.file;
  await download(fetch, f.url, voice.gpu.path, { sha256: f.sha256 }, (r, t) => progress?.(f.name, r, t || f.size));
  return voice.gpu.path;
}

/** onnxruntime-node's native folder for this platform (inside its package). */
export const ortBinDir = (ortDir: string, platform: string = process.platform, arch: string = process.arch) =>
  join(ortDir, 'bin', 'napi-v6', platform, arch);

/** onnxruntime-node with only this platform's binaries, and
 *  onnxruntime-common next to it in `node_modules/`. Its folder. */
export async function ensureOrt(fetch: Fetch, dataDir: string, progress?: InstallProgress): Promise<string> {
  const pkg = ORT_PACKAGES.node;
  const bin = `bin/napi-v6/${process.platform}/${process.arch}/`;
  const dir = await ensurePackage(fetch, dataDir, pkg, progress, {
    keep: (p) => p === 'package.json' || p.startsWith('dist/') || p.startsWith(bin),
  });
  if (!existsSync(join(dir, bin, 'onnxruntime_binding.node')))
    throw new Error(`onnxruntime-node ${pkg.version} has no build for ${process.platform}/${process.arch}`);
  await ensurePackage(fetch, dataDir, ORT_PACKAGES.common, progress, {
    dir: join(dir, 'node_modules', ORT_PACKAGES.common.name),
  });
  return dir;
}

/** The CUDA execution provider (Linux x64), from its NuGet package, next to
 *  libonnxruntime where onnxruntime looks for it. */
export async function ensureCudaProvider(fetch: Fetch, dataDir: string, ortDir: string, progress?: InstallProgress): Promise<void> {
  const bin = ortBinDir(ortDir, 'linux', 'x64');
  const files = Object.values(ORT_CUDA.files);
  if (files.every((f) => existsSync(join(bin, f)))) return;
  const nupkg = join(dataDir, 'engine', 'onnxruntime-cuda.nupkg');
  await download(fetch, ORT_CUDA.url, nupkg, { integrity: ORT_CUDA.integrity }, (r, t) => progress?.('onnxruntime CUDA provider', r, t || ORT_CUDA.size));
  try {
    await extractZipEntries(nupkg, ORT_CUDA.files, bin);
  } finally {
    rmSync(nupkg, { force: true });
  }
}

/** What is installed (for logs / status). */
export function installedModels(dataDir: string): string[] {
  const dir = join(dataDir, 'models');
  return existsSync(dir) ? readdirSync(dir).filter((n) => n !== 'community') : [];
}

/** Whether a voice's own files are downloaded (a catalog voice's model
 *  files, a community voice's folder); the engines it runs on may still be
 *  missing. */
export function voiceInstalled(dataDir: string, voiceId: string): boolean {
  const community = parseCommunityVoice(voiceId);
  if (community) return existsSync(join(dataDir, 'models', 'community', community.repo.replace('/', '__'), 'voice.json'));
  const v = localVoice(voiceId);
  const m = v ? modelDef(v.model) : undefined;
  return !!m && m.files.every((f) => existsSync(join(dataDir, 'models', m.id, f.name)));
}
