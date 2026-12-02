/**
 * The service bundle must run without node_modules.
 *
 * OpenChamber installs an extension by copying its files; it never runs
 * `npm install`. When build:service used `--packages=external`, `ws` stayed a
 * bare import in service/main.js and the installed service crashed on start
 * with ERR_MODULE_NOT_FOUND - while every in-repo test stayed green, because
 * the repo's own node_modules resolved the import.
 *
 * These tests copy the bundle to a temp directory outside the repo (so no
 * ancestor node_modules can resolve anything) and check it from there.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = path.join(root, 'service', 'main.js');

/** ws probes these native add-ons inside try/catch; their absence is fine. */
const OPTIONAL_PEERS = new Set(['bufferutil', 'utf-8-validate']);

describe('service bundle is self-contained', () => {
  let tmp;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-bundle-'));
    fs.mkdirSync(path.join(tmp, 'service'));
    fs.copyFileSync(bundlePath, path.join(tmp, 'service', 'main.js'));
    // Mirror the installed extension layout: package.json marks it ESM.
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
  });

  after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('imports and requires only Node builtins (plus optional ws add-ons)', () => {
    const src = fs.readFileSync(bundlePath, 'utf8');
    const specifiers = new Set();
    for (const m of src.matchAll(/^\s*(?:import|export)\b[^'"\n]*?\bfrom\s*["']([^"']+)["']/gm)) {
      specifiers.add(m[1]);
    }
    for (const m of src.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) specifiers.add(m[1]);
    for (const m of src.matchAll(/\b(?:__require|require)\(\s*["']([^"']+)["']\s*\)/g)) {
      specifiers.add(m[1]);
    }

    const external = [...specifiers].filter(
      (s) => !s.startsWith('.') && !s.startsWith('/') && !isBuiltin(s) && !OPTIONAL_PEERS.has(s)
    );
    assert.deepEqual(
      external,
      [],
      `service/main.js still depends on packages that are not shipped: ${external.join(', ')}. ` +
        'Bundle them in build:service instead of marking them external.'
    );
  });

  test('loads and serves /health from a directory without node_modules', () => {
    const script = `
      const m = await import(${JSON.stringify(path.join(tmp, 'service', 'main.js'))});
      const server = new m.ChamberVoiceServer({
        port: 0, token: 't', geminiApiKey: null,
        model: 'models/gemini-3.8-live', voice: 'Puck', systemPromptContext: '',
      });
      const port = await server.start();
      const res = await fetch('http://127.0.0.1:' + port + '/health', {
        headers: { Authorization: 'Bearer t' },
      });
      await server.stop();
      console.log('STATUS=' + res.status);
      process.exit(0);
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, NODE_PATH: '' },
    });

    const output = `${result.stdout}\n${result.stderr}`;
    assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND|Cannot find (package|module)/, output);
    assert.equal(result.signal, null, `bundle process hung or was killed:\n${output}`);
    assert.equal(result.status, 0, output);
    assert.match(result.stdout, /STATUS=200/, output);
  });
});
