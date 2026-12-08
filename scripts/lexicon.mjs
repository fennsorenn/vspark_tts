// Builds the German pronunciation lexicon (src/lexicon/cli.ts): bundled with
// esbuild, then run. `pnpm lexicon [outDir]`.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const outfile = join(root, '.cache', 'lexicon', 'cli.mjs');
mkdirSync(join(root, '.cache', 'lexicon'), { recursive: true });
await build({
  entryPoints: [join(root, 'src/lexicon/cli.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  logLevel: 'warning',
});
const r = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);
