/**
 * Downloads for the local engine: streamed to `<file>.part`, hash-checked,
 * then renamed — a file that exists is complete. Plus a minimal `.tgz`
 * reader for npm packages (no dependency: the plugin bundles everything).
 */
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { dirname, join, normalize, sep } from 'node:path';
import { createInflateRaw, gunzipSync } from 'node:zlib';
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
 *  prefix (npm packages: `package/`). Only regular files are written (and of
 *  those only the ones `keep` accepts, by stripped path); paths leaving
 *  `destDir` are refused. */
export function extractTgz(
  tgz: Uint8Array,
  destDir: string,
  strip = 'package/',
  keep: (path: string) => boolean = () => true
): string[] {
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
    if (!keep(rel)) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
    written.push(rel);
  }
  return written;
}

/**
 * Copy entries out of a zip file (a NuGet package) into `destDir`, flat:
 * `wanted` maps entry path → file name. Streams each entry (the archive can
 * be hundreds of MB); stored and deflated entries only, no zip64.
 */
export async function extractZipEntries(zipPath: string, wanted: Record<string, string>, destDir: string): Promise<void> {
  const fd = openSync(zipPath, 'r');
  const at = (pos: number, len: number) => {
    const b = Buffer.alloc(len);
    readSync(fd, b, 0, len, pos);
    return b;
  };
  const found = new Map<string, { method: number; size: number; local: number }>();
  try {
    const size = fstatSync(fd).size;
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = at(size - tailLen, tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('not a zip file');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cd = at(tail.readUInt32LE(eocd + 16), cdSize);
    for (let o = 0, i = 0; i < count; i++) {
      if (cd.readUInt32LE(o) !== 0x02014b50) throw new Error('bad zip central directory');
      const method = cd.readUInt16LE(o + 10);
      const compressed = cd.readUInt32LE(o + 20);
      const nameLen = cd.readUInt16LE(o + 28);
      const extraLen = cd.readUInt16LE(o + 30);
      const commentLen = cd.readUInt16LE(o + 32);
      const local = cd.readUInt32LE(o + 42);
      const name = cd.toString('utf8', o + 46, o + 46 + nameLen);
      if (name in wanted) found.set(name, { method, size: compressed, local });
      o += 46 + nameLen + extraLen + commentLen;
    }
    for (const name of Object.keys(wanted)) if (!found.has(name)) throw new Error(`${name} is missing from the archive`);
    for (const [name, e] of found) {
      const head = at(e.local, 30);
      if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('bad zip entry');
      const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const file = wanted[name]!;
      if (file.includes('/') || file.includes('\\') || file.startsWith('.')) throw new Error(`bad target name ${file}`);
      const target = join(destDir, file);
      mkdirSync(destDir, { recursive: true });
      if (e.size === 0) {
        writeFileSync(target, new Uint8Array(0));
        continue;
      }
      const src = createReadStream(zipPath, { start, end: start + e.size - 1 });
      if (e.method === 8) await pipeline(src, createInflateRaw(), createWriteStream(`${target}.part`));
      else if (e.method === 0) await pipeline(src, createWriteStream(`${target}.part`));
      else throw new Error(`unsupported zip compression ${e.method}`);
      renameSync(`${target}.part`, target);
    }
  } finally {
    closeSync(fd);
  }
}
