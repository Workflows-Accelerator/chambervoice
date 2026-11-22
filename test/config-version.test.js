/**
 * `/health.version` comes from `package.json`, not from a fixture.
 *
 * `service/config.ts` reads it at boot (`loadServiceConfig` → `readPackageVersion`
 * → `new URL('../package.json', import.meta.url)`), and `service/main.js` ships
 * in `service/`, so that URL lands on the repository's `package.json`. The
 * bundle below is written one directory up from `service/` (`test/`), which has
 * the same parent, so the real chain runs rather than a mock of it.
 *
 * The test exists because both the harness config and the `/health` assertion
 * used to pin the 1.x literal `1.1.0`, and nothing exercised the reader at all.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const outfile = path.join(root, 'test', `.config-version-${process.pid}.mjs`);

test('loadServiceConfig reads the version from package.json', async () => {
  try {
    await build({
      entryPoints: [path.join(root, 'service', 'config.ts')],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      packages: 'external',
      logLevel: 'silent',
    });
    const { loadServiceConfig } = await import(pathToFileURL(outfile).href);
    const config = loadServiceConfig({});
    assert.equal(config.version, packageJson.version);
    assert.notEqual(config.version, '0.0.0', 'the reader found package.json, not its failure fallback');
  } finally {
    rmSync(outfile, { force: true });
  }
});
