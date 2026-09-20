/**
 * Build hygiene: no hand-carried JavaScript beside a TypeScript source.
 *
 * `shared/` once held a committed .js mirror next to every .ts file. Nothing
 * at runtime loaded them (the bundles inline shared code at build time) - only
 * tests imported them. That made them a trap: editing the .ts left the .js
 * stale, typecheck still passed because it reads the .ts, and the tests kept
 * asserting against the old code. A silent false green.
 *
 * The same hazard is already documented for `service/*.js` in .gitignore.
 * These tests enforce it mechanically instead of relying on memory.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Build outputs the manifest genuinely ships, which are expected to exist. */
const ALLOWED_BUNDLES = new Set([
  path.join('service', 'main.js'),
  path.join('panel', 'main.js'),
  path.join('live', 'main.js'),
  path.join('live', 'worklet.js'),
]);

function sourceDirs() {
  return ['shared', 'service', 'panel'].filter((d) => fs.existsSync(path.join(root, d)));
}

describe('build hygiene', () => {
  test('no .ts source has a committed .js sibling that would shadow it', () => {
    const shadowed = [];

    for (const dir of sourceDirs()) {
      const entries = fs.readdirSync(path.join(root, dir));
      for (const entry of entries) {
        if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue;
        const twin = entry.replace(/\.ts$/, '.js');
        const rel = path.join(dir, twin);
        if (ALLOWED_BUNDLES.has(rel)) continue;
        if (fs.existsSync(path.join(root, rel))) shadowed.push(rel);
      }
    }

    assert.deepEqual(
      shadowed,
      [],
      'these .js files sit beside a .ts source and silently shadow it when ' +
        `imported as ./name.js - delete them or make them build output: ${shadowed.join(', ')}`
    );
  });

  test('tests import the built bundle, never a shared source mirror', () => {
    const testDir = path.join(root, 'test');
    const offenders = [];

    for (const file of fs.readdirSync(testDir)) {
      if (!file.endsWith('.test.js')) continue;
      const src = fs.readFileSync(path.join(testDir, file), 'utf8');
      if (/from\s+['"]\.\.\/shared\//.test(src)) offenders.push(file);
    }

    assert.deepEqual(
      offenders,
      [],
      'these tests import ../shared/*.js directly, which is untracked build ' +
        `output; import from ../service/main.js instead: ${offenders.join(', ')}`
    );
  });

  test('the manifest service entry exists as built output', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const entry = pkg.openchamber?.contributes?.service?.entry;
    assert.ok(entry, 'manifest declares no service entry');
    assert.ok(
      fs.existsSync(path.join(root, entry)),
      `manifest points at ${entry} but it is not built - run npm run build`
    );
  });

  test('a pretest hook keeps the bundle in sync with sources', () => {
    // Tests run against service/main.js. Without this hook `npm test` can pass
    // against a stale bundle while the sources say something different - which
    // happened in practice and cost a real debugging cycle.
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.ok(pkg.scripts?.pretest, 'package.json needs a pretest hook that builds');
    assert.match(
      pkg.scripts.pretest,
      /build/,
      'pretest must run the build so tests never see a stale bundle'
    );
  });
});
