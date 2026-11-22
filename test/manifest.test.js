/**
 * The extension manifest, checked by the tools that actually load it.
 *
 * `parseManifestJson` comes from the SDK this extension depends on. Package
 * inspection does not: `inspectGuestPackage` belongs to the OpenChamber host,
 * which is not a dependency of an extension - it is the program that loads
 * one. Hardcoding `/usr/local/lib/node_modules/...` made this file pass on one
 * machine and nowhere else, so the path is resolved, and an absent host skips
 * the inspection with a printed reason instead of pretending it ran.
 *
 * Only absence is a skip. A catalog that resolves and then fails still fails
 * the test: that is a real disagreement between manifest and host.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseManifestJson } from '@openchamber/sdk/schemas';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/** The host's package inspection, by package specifier, not by absolute path. */
const CATALOG_SPECIFIER = '@openchamber/web/server/lib/guests/catalog.js';

/**
 * Where an installed host keeps the catalog, in the order it can plausibly be
 * found: the package specifier resolved from this repository (a local or
 * hoisted install), the same file under the repository's own `node_modules`,
 * then the conventional global install prefix.
 */
function resolveCatalog() {
  const attempts = [
    () => require.resolve(CATALOG_SPECIFIER),
    () => {
      const local = path.join(root, 'node_modules', ...CATALOG_SPECIFIER.split('/'));
      return fs.existsSync(local) ? local : null;
    },
    () => {
      const global = path.join('/usr/local/lib/node_modules', ...CATALOG_SPECIFIER.split('/'));
      return fs.existsSync(global) ? global : null;
    },
  ];

  for (const attempt of attempts) {
    try {
      const found = attempt();
      if (found) return found;
    } catch {
      // `require.resolve` throws when the package is absent; try the next.
    }
  }
  return null;
}

const catalogPath = resolveCatalog();
const hostMissing =
  catalogPath === null
    ? `the OpenChamber host is not installed (no resolve of ${CATALOG_SPECIFIER}), ` +
      'so the on-disk package inspection cannot run'
    : false;

if (hostMissing) {
  // Printed as well as attached to the test: a log that drops skip reasons must
  // still show why this coverage is absent.
  console.log(`manifest.test.js: skipping host inspection - ${hostMissing}`);
}

describe('ChamberVoice Extension Manifest', () => {
  test('package.json passes parseManifestJson', () => {
    const raw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    const result = parseManifestJson(raw);
    assert.equal(result.ok, true, `Parse failed: ${JSON.stringify(result)}`);
    // v2 is a major release. Assert what the rewrite promises rather than one
    // release's number: the version the host parses is the one `package.json`
    // carries (the SDK schema must not rewrite it), and it is 2.x. A literal
    // pinned 1.1.0 and rotted at the next bump; the major catches a silent
    // revert to the 1.x manifest.
    assert.equal(result.version, pkg.version, "the parsed manifest must report package.json's version");
    assert.match(
      result.version,
      /^2\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
      'ChamberVoice v2: a 1.x version means the rewrite was rolled back'
    );
    assert.equal(result.manifest.contributes.panel.id, 'chambervoice');
    assert.equal(result.manifest.contributes.panel.name, 'ChamberVoice');
    assert.equal(result.manifest.contributes.panel.icon, 'icon.svg');
    assert.equal(result.manifest.contributes.service?.entry, 'service/main.js');
    assert.equal(result.manifest.contributes.service?.runtime, 'host');
    assert.deepEqual(result.manifest.contributes.capabilities, [
      'sessions',
      'prompt',
      'files',
      'microphone',
    ]);
  });

  test(
    'OpenChamber inspectGuestPackage verifies built package on disk',
    { skip: hostMissing },
    async () => {
      // Loaded only when it resolved; a skip must not hide a broken import.
      const { inspectGuestPackage } = await import(pathToFileURL(catalogPath).href);
      const inspected = await inspectGuestPackage(root, { openchamberVersion: '2.7.2' });
      assert.equal(inspected.ok, true, `Package inspection failed: ${JSON.stringify(inspected)}`);
      assert.equal(inspected.guest.id, 'chambervoice');
      assert.equal(inspected.guest.entry, 'panel/index.html');
      assert.equal(inspected.guest.service.entry, 'service/main.js');
      assert.equal(
        inspected.guest.integration,
        undefined,
        'the manifest declares no integration: the panel setup is the only configuration path'
      );
      assert.equal(
        inspected.guest.engines.openchamber,
        '>=2.7.2',
        'the manifest must state the SDK floor the v2 service is built on'
      );
    }
  );
});
