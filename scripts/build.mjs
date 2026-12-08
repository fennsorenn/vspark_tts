// Builds the plugin into dist/ in the layout vspark loads:
//   dist/plugin.json, backend.mjs, shared.mjs, [ui.mjs], locales/, help/, assets/
//
// Every entry is a self-contained ESM file. The SDK is NOT bundled: vspark
// injects it into each entry's default-exported factory, so source files may
// only `import type` from '@vspark/plugin-sdk'.
import { build, context } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');
const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));

const entries = {
  backend: { src: 'src/backend/index.ts', platform: 'node' },
  shared: { src: 'src/shared/index.ts', platform: 'neutral' },
  ui: { src: 'src/ui/index.tsx', platform: 'browser' },
  // The local engine's child process (forked by backend.mjs, not loaded by vspark).
  'local-engine': { src: 'src/backend/local/worker.ts', platform: 'node' },
  // The audio effects' worker thread (started by backend.mjs).
  'audio-worker': { src: 'src/backend/audio/worker.ts', platform: 'node' },
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const options = Object.entries(entries)
  .filter(([, e]) => existsSync(join(root, e.src)))
  .map(([name, e]) => ({
    entryPoints: [join(root, e.src)],
    outfile: join(dist, `${name}.mjs`),
    bundle: true,
    format: 'esm',
    platform: e.platform,
    target: 'es2022',
    sourcemap: 'inline',
    // React etc. come from the injected SDK; fail loudly if someone imports them.
    external: ['@vspark/plugin-sdk'],
    logLevel: 'info',
  }));

for (const dir of ['locales', 'help', 'assets']) {
  if (existsSync(join(root, dir))) cpSync(join(root, dir), join(dist, dir), { recursive: true });
}
writeFileSync(join(dist, 'plugin.json'), JSON.stringify(manifest, null, 2));

if (watch) {
  for (const o of options) await (await context(o)).watch();
  console.log(`watching — point vspark's config.json "plugins.dev" at ${dist}`);
} else {
  await Promise.all(options.map((o) => build(o)));
}
