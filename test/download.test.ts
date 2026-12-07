import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { download, extractTgz, extractZipEntries } from '../src/backend/local/download.js';

/** A tar with the given files (ustar, regular files). */
function tar(files: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const [name, body] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write(Buffer.byteLength(body).toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0', 257);
    blocks.push(h, Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const fakeFetch = (bytes: Uint8Array) =>
  (async () => new Response(bytes as BodyInit, { headers: { 'content-length': String(bytes.byteLength) } })) as unknown as typeof fetch;

describe('local engine downloads', () => {
  it('extracts an npm tarball, stripping package/', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-tgz-'));
    const files = extractTgz(tar({ 'package/index.js': 'x', 'package/dist/a.wasm': 'wasm' }), dir);
    expect(files).toEqual(['index.js', 'dist/a.wasm']);
    expect(readFileSync(join(dir, 'dist/a.wasm'), 'utf8')).toBe('wasm');
  });

  it('refuses entries leaving the folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-tgz-'));
    expect(() => extractTgz(tar({ 'package/../../evil': 'x' }), dir)).toThrow(/outside/);
  });

  it('checks sha256 / integrity, keeps nothing on a mismatch, skips existing files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-dl-'));
    const body = new TextEncoder().encode('hello model');
    const sha256 = createHash('sha256').update(body).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`;
    const dest = join(dir, 'm/model.onnx');
    await expect(download(fakeFetch(body), 'u', dest, { sha256: '00' })).rejects.toThrow(/checksum/);
    expect(existsSync(dest) || existsSync(`${dest}.part`)).toBe(false);
    const progress: number[] = [];
    await download(fakeFetch(body), 'u', dest, { sha256, integrity }, (r) => progress.push(r));
    expect(readFileSync(dest, 'utf8')).toBe('hello model');
    expect(progress.at(-1)).toBe(body.byteLength);
    // Present: not fetched again.
    await download((() => Promise.reject(new Error('no'))) as unknown as typeof fetch, 'u', dest, { sha256 });
    const kept = await download(fakeFetch(body), 'u', join(dir, 'p.tgz'), { integrity }, undefined, true);
    expect(kept && new TextDecoder().decode(kept)).toBe('hello model');
  });

  it('fails on HTTP errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-dl-'));
    const f = (async () => new Response('no', { status: 404 })) as unknown as typeof fetch;
    await expect(download(f, 'u', join(dir, 'x'), {})).rejects.toThrow(/404/);
  });

  it('extracts only the entries the filter keeps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-tgz-'));
    const files = extractTgz(
      tar({ 'package/dist/index.js': 'x', 'package/bin/linux/x64/a.node': 'a', 'package/bin/win32/x64/a.dll': 'w' }),
      dir,
      'package/',
      (p) => !p.startsWith('bin/') || p.startsWith('bin/linux/x64/')
    );
    expect(files).toEqual(['dist/index.js', 'bin/linux/x64/a.node']);
    expect(existsSync(join(dir, 'bin/win32'))).toBe(false);
  });

  it('copies chosen zip entries (deflated and stored) flat into a folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tts-zip-'));
    const zip = join(dir, 'p.nupkg');
    const big = 'cuda'.repeat(10_000);
    writeFileSync(
      zip,
      zipSync({
        'runtimes/linux-x64/native/libbig.so': [new TextEncoder().encode(big), { level: 9 }],
        'runtimes/linux-x64/native/libsmall.so': [new TextEncoder().encode('s'), { level: 0 }],
        'README.md': new TextEncoder().encode('readme'),
      })
    );
    const out = join(dir, 'bin');
    await extractZipEntries(zip, { 'runtimes/linux-x64/native/libbig.so': 'libbig.so', 'runtimes/linux-x64/native/libsmall.so': 'libsmall.so' }, out);
    expect(readFileSync(join(out, 'libbig.so'), 'utf8')).toBe(big);
    expect(readFileSync(join(out, 'libsmall.so'), 'utf8')).toBe('s');
    expect(existsSync(join(out, 'README.md'))).toBe(false);
    await expect(extractZipEntries(zip, { 'nope.so': 'nope.so' }, out)).rejects.toThrow(/missing/);
    await expect(extractZipEntries(zip, { 'README.md': '../evil' }, out)).rejects.toThrow(/bad target/);
  });
});
