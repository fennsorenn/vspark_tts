/**
 * What the local engine needs on disk, fetched on first use into the
 * plugin's data folder (`ctx.dataDir`):
 *   engine/<package>-<version>/   sherpa-onnx (wasm) and espeak-ng (wasm)
 *   models/<model id>/            catalog voices (hash-pinned)
 *   models/community/<owner>__<repo>/   community voices (not pinned)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ENGINE_PACKAGES,
  localVoice,
  modelDef,
  parseCommunityVoice,
  type EnginePackage,
  type ModelDef,
} from '../../shared/catalog.js';
import type { Fetch } from '../providers/types.js';
import { download, extractTgz } from './download.js';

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
  sid: number;
}

export async function ensurePackage(
  fetch: Fetch,
  dataDir: string,
  pkg: EnginePackage,
  progress?: InstallProgress
): Promise<string> {
  const dir = join(dataDir, 'engine', `${pkg.name}-${pkg.version}`);
  if (existsSync(join(dir, '.complete'))) return dir;
  rmSync(dir, { recursive: true, force: true });
  const tgzPath = `${dir}.tgz`;
  const tgz = await download(fetch, pkg.tarball, tgzPath, { integrity: pkg.integrity }, (r, t) => progress?.(pkg.name, r, t || pkg.size), true);
  extractTgz(tgz!, dir);
  writeFileSync(join(dir, '.complete'), pkg.version);
  rmSync(tgzPath, { force: true });
  return dir;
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
    sid: v.sid,
  };
}

/** The engine packages a voice needs (espeak-ng only for phoneme voices). */
export async function ensureEngine(
  fetch: Fetch,
  dataDir: string,
  needsEspeak: boolean,
  progress?: InstallProgress
): Promise<{ sherpaDir: string; espeakDir?: string }> {
  const sherpaDir = await ensurePackage(fetch, dataDir, ENGINE_PACKAGES.sherpa, progress);
  const espeakDir = needsEspeak ? await ensurePackage(fetch, dataDir, ENGINE_PACKAGES.espeak, progress) : undefined;
  return { sherpaDir, ...(espeakDir ? { espeakDir } : {}) };
}

/** What is installed (for logs / status). */
export function installedModels(dataDir: string): string[] {
  const dir = join(dataDir, 'models');
  return existsSync(dir) ? readdirSync(dir).filter((n) => n !== 'community') : [];
}
