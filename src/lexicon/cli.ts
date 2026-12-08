/**
 * `pnpm lexicon [outDir]` — builds `de.tsv.gz` and `de.json` (what went
 * in, counts, hash) from pinned sources: OLaPh's wheel on PyPI (its
 * Wiktionary-derived lexicon), espeak-ng's `de_list` and the espeak-ng
 * build the plugin itself runs. Downloads are cached in `.cache/lexicon`.
 *
 * The result is CC BY-SA (Wiktionary's license): it is published apart from
 * the plugin, see dev-notes/modules/lexicon.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { ENGINE_PACKAGES } from '../shared/catalog.js';
import { download, extractTgz } from '../backend/local/download.js';
import { espeakListedWords, keepDiffering, lookupVariants, pronominalAdverbs, selectEntries, serialize, tombstones } from './build.js';
import { LEFT_TO_ESPEAK } from './corrections.js';
import { LEXICON_SOURCES } from './sources.js';

type EspeakFactory = (opts: { arguments: string[] }) => Promise<{
  FS: { readFile(path: string, opts: { encoding: 'utf8' }): string };
}>;

/** espeak's phonemes for each word, one call per chunk (words as sentences). */
async function espeakWords(espeakJs: string, words: string[]): Promise<string[]> {
  const E = (await import(pathToFileURL(espeakJs).href)).default as EspeakFactory;
  const run = async (ws: string[]) => {
    const es = await E({ arguments: ['--phonout', 'out', '-q', '--ipa', '--tie=^', '-v', 'de', '--', ws.join('.\n')] });
    return es.FS.readFile('out', { encoding: 'utf8' }).replace(/\n$/, '').split('\n');
  };
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 500) {
    const chunk = words.slice(i, i + 500);
    let lines = await run(chunk);
    // A word espeak split over two lines: one call per word instead.
    if (lines.length !== chunk.length) {
      lines = [];
      for (const w of chunk) lines.push((await run([w])).join(' '));
    }
    out.push(...lines.map((l) => l.trim()));
  }
  return out;
}

if (!isMainThread) {
  const { espeakJs, words } = workerData as { espeakJs: string; words: string[] };
  parentPort!.postMessage(await espeakWords(espeakJs, words));
} else {
  await main();
}

async function cached(cache: string, name: string, url: string, sha256: string): Promise<Buffer> {
  const path = join(cache, name);
  await download(fetch, url, path, { sha256 });
  return readFileSync(path);
}

async function main(): Promise<void> {
  // Run from the repository root (scripts/lexicon.mjs does).
  const root = process.cwd();
  const out = resolve(process.argv[2] ?? join(root, '.cache', 'lexicon', 'out'));
  const cache = join(root, '.cache', 'lexicon');
  mkdirSync(out, { recursive: true });
  const { olaph, deList } = LEXICON_SOURCES;

  console.log(`OLaPh ${olaph.version} …`);
  const wheel = await cached(cache, olaph.file, olaph.url, olaph.sha256);
  const deTxt = unzipSync(wheel, { filter: (f) => f.name === olaph.entry })[olaph.entry];
  if (!deTxt) throw new Error(`${olaph.entry} is not in ${olaph.file}`);
  const listed = espeakListedWords((await cached(cache, 'de_list', deList.url, deList.sha256)).toString('utf8'));
  for (const w of pronominalAdverbs()) listed.add(w);
  for (const w of Object.keys(LEFT_TO_ESPEAK)) listed.add(w.toLowerCase());

  const pkg = ENGINE_PACKAGES.espeak;
  const espeakDir = join(cache, `${pkg.name}-${pkg.version}`);
  if (!existsSync(join(espeakDir, 'dist', 'espeak-ng.js'))) {
    const tgz = await download(fetch, pkg.tarball, `${espeakDir}.tgz`, { integrity: pkg.integrity }, undefined, true);
    extractTgz(tgz!, espeakDir, 'package/');
  }
  const espeakJs = join(espeakDir, 'dist', 'espeak-ng.js');

  const { entries, stats } = selectEntries(Buffer.from(deTxt).toString('utf8'), listed);
  console.log(`${entries.length} entries`, stats);

  const workers = Math.max(1, Math.min(8, availableParallelism() - 1));
  const size = Math.ceil(entries.length / workers);
  const t0 = Date.now();
  console.log(`espeak on ${entries.length} words, ${workers} threads …`);
  const parts = await Promise.all(
    Array.from({ length: workers }, (_, i) => {
      const words = entries.slice(i * size, (i + 1) * size).map((e) => e.word);
      return new Promise<string[]>((res, rej) => {
        const w = new Worker(new URL(import.meta.url), { workerData: { espeakJs, words } });
        w.once('message', res);
        w.once('error', rej);
      });
    })
  );
  const own = new Map<string, string>();
  parts.flat().forEach((p, i) => own.set(entries[i]!.word, p));
  console.log(`espeak done in ${Math.round((Date.now() - t0) / 1000)} s`);

  const kept = keepDiffering(entries, own);
  const keptWords = new Set(kept.map((e) => e.word));
  const left = [...entries.filter((e) => !keptWords.has(e.word)).map((e) => e.word), ...[...listed].flatMap(lookupVariants)];
  const stones = tombstones(kept, left);
  const tsv = Buffer.from(serialize([...kept, ...stones]), 'utf8');
  const gz = gzipSync(tsv, { level: 9 });
  const sha256 = createHash('sha256').update(gz).digest('hex');
  writeFileSync(join(out, 'de.tsv.gz'), gz);
  const manifest = {
    language: 'de',
    format: 'word<TAB>phonemes per line, sorted by UTF-8 bytes; espeak-ng IPA (de), ties as ^; empty phonemes: leave the word to espeak',
    entries: kept.length,
    leftToEspeak: stones.length,
    sameAsEspeak: entries.length - kept.length,
    ...stats,
    bytes: { tsv: tsv.length, gz: gz.length },
    sha256,
    sources: LEXICON_SOURCES,
    espeak: `${pkg.name}@${pkg.version}`,
  };
  writeFileSync(join(out, 'de.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${kept.length} entries kept (${entries.length - kept.length} same as espeak) → ${join(out, 'de.tsv.gz')}`);
  console.log(`${(gz.length / 1e6).toFixed(1)} MB, sha256 ${sha256}`);
}
