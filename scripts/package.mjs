// Zips dist/ into release/<id>-<version>.zip, writes its SHA-256 next to it and
// prints the registry entry to add to vspark's plugins/registry.json.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
const manifest = JSON.parse(readFileSync(join(dist, 'plugin.json'), 'utf8'));
const repo = process.env.GITHUB_REPOSITORY ?? '<owner>/<repo>';

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files[relative(dist, p).split('\\').join('/')] = readFileSync(p);
  }
})(dist);

const zip = zipSync(files, { level: 9 });
const out = join(root, 'release');
mkdirSync(out, { recursive: true });
const name = `${manifest.id}-${manifest.version}.zip`;
writeFileSync(join(out, name), zip);
const sha256 = createHash('sha256').update(zip).digest('hex');
writeFileSync(join(out, `${name}.sha256`), `${sha256}  ${name}\n`);

const entry = {
  version: manifest.version,
  apiVersion: manifest.apiVersion,
  vspark: manifest.vspark,
  channel: /-(alpha|beta)/.test(manifest.version) ? 'experimental' : 'stable',
  url: `https://github.com/${repo}/releases/download/v${manifest.version}/${name}`,
  sha256,
};
writeFileSync(join(out, 'registry-entry.json'), JSON.stringify(entry, null, 2) + '\n');
console.log(`${name}  sha256 ${sha256}\n\nregistry entry (add to plugins[id="${manifest.id}"].versions):`);
console.log(JSON.stringify(entry, null, 2));
