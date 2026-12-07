/**
 * Downloads for the local engine: streamed to `<file>.part`, hash-checked,
 * then renamed — a file that exists is complete. Plus a minimal `.tgz`
 * reader for npm packages (no dependency: the plugin bundles everything).
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Fetch } from '../providers/types.js';

export interface Expected {
  /** Hex SHA-256 of the file. */
  sha256?: string;
  /** npm `dist.integrity` (`sha512-<base64>`). */
  integrity?: string;
}

export type Progress = (received: number, total: number) => void;

/** Download `url` to `dest` (skipped when `dest` exists); returns the bytes
 *  when `keep` (for archives), else nothing. Throws on a hash mismatch. */
export async function download(
  fetch: Fetch,
  url: string,
  dest: string,
  expected: Expected,
  onProgress?: Progress,
  keep = false
): Promise<Uint8Array | undefined> {
  if (existsSync(dest) && !keep) return undefined;
  mkdirSync(dirname(dest), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status}): ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const sha256 = createHash('sha256');
  const sha512 = createHash('sha512');
  const part = `${dest}.part`;
  const out = createWriteStream(part);
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sha256.update(value);
      sha512.update(value);
      if (keep) chunks.push(value);
      received += value.byteLength;
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      onProgress?.(received, total);
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    rmSync(part, { force: true });
    throw e;
  }
  const hex = sha256.digest('hex');
  const integrity = `sha512-${sha512.digest('base64')}`;
  if ((expected.sha256 && hex !== expected.sha256) || (expected.integrity && integrity !== expected.integrity)) {
    rmSync(part, { force: true });
    throw new Error(`downloaded file does not match its checksum: ${url}`);
  }
  renameSync(part, dest);
  if (!keep) return undefined;
  const all = new Uint8Array(received);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return all;
}

/** Unpack a gzipped tar into `destDir`, dropping the leading `strip` path
 *  prefix (npm packages: `package/`). Only regular files are written; paths
 *  leaving `destDir` are refused. */
export function extractTgz(tgz: Uint8Array, destDir: string, strip = 'package/'): string[] {
  const tar = gunzipSync(tgz);
  const written: string[] = [];
  const text = (o: number, n: number) => {
    const b = tar.subarray(o, o + n);
    const end = b.indexOf(0);
    return Buffer.from(end < 0 ? b : b.subarray(0, end)).toString('utf8');
  };
  const root = normalize(destDir + sep);
  let longName: string | undefined;
  let o = 0;
  while (o + 512 <= tar.length) {
    if (tar[o] === 0) break; // end-of-archive blocks
    let name = text(o, 100);
    const size = parseInt(text(o + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(tar[o + 156] || 48);
    const prefix = text(o + 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const body = tar.subarray(o + 512, o + 512 + size);
    o += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      // PAX header: a `path=` record overrides the next entry's name.
      const m = /\d+ path=([^\n]*)\n/.exec(Buffer.from(body).toString('utf8'));
      if (m) longName = m[1];
      continue;
    }
    if (type === 'L') {
      longName = Buffer.from(body).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (longName) {
      name = longName;
      longName = undefined;
    }
    if (type !== '0' && type !== '\0') continue;
    const rel = name.startsWith(strip) ? name.slice(strip.length) : name;
    const target = normalize(join(destDir, rel));
    if (!target.startsWith(root)) throw new Error(`archive entry outside its folder: ${name}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
    written.push(rel);
  }
  return written;
}
