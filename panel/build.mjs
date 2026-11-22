/**
 * Build the panel bundle, with one version number and one content identity.
 *
 * §13.2 G9: the build id the panel reports to the service must be the version
 * in `package.json`. Two literals would drift, so there is only one: this
 * script reads the file, injects the value as `__PANEL_APP_VERSION__`, and
 * rewrites the cache-buster in `index.html`.
 *
 * The asset URL's identity is the version plus a hash of the bundle bytes, not
 * the version alone. Two different builds can both be 2.1.0, and a cached
 * `main.js?v=2.1.0` would then be reused across incompatible bytes. The hash
 * is computed from the bundle this run just wrote, so the same sources produce
 * the same URL and changed sources produce a different one. It is a cache
 * identity only: access is decided by the protocol capability in
 * `shared/protocol.ts`, never by this query string.
 *
 * Run: node panel/build.mjs
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const esbuild = path.join(root, 'node_modules', '.bin', 'esbuild');
execFileSync(
  esbuild,
  [
    path.join(here, 'main.ts'),
    '--bundle',
    '--format=iife',
    '--target=chrome100',
    '--preserve-symlinks',
    `--define:__PANEL_APP_VERSION__=${JSON.stringify(version)}`,
    `--outfile=${path.join(here, 'main.js')}`,
  ],
  { stdio: 'inherit' },
);

const htmlPath = path.join(here, 'index.html');
const bundle = readFileSync(path.join(here, 'main.js'));
const bundleHash = createHash('sha256').update(bundle).digest('hex').slice(0, 12);
const cacheId = `${version}-${bundleHash}`;
const html = readFileSync(htmlPath, 'utf8');
const busted = html.replace(/(src="\.\/main\.js\?v=)[^"]*(")/, `$1${cacheId}$2`);
if (busted === html && !html.includes(`main.js?v=${cacheId}`)) {
  throw new Error('panel/index.html has no main.js?v= cache-buster to update');
}
writeFileSync(htmlPath, busted);
console.log(`panel: main.js ${bundleHash} and index.html at ${cacheId}`);
