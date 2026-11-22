/**
 * Model identity: one default, one normalizer, no substring hijacking.
 *
 * The default model id was hardcoded in 21 places across the manifest, the
 * panel markup, the panel logic and the service, and `normalizeModel` existed
 * twice in two files that could drift apart. Ten of those hardcodes were
 * user-facing status strings, so overriding the model left the UI confidently
 * reporting a model that was not running.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSource } from './helpers/load.js';

const { DEFAULT_GEMINI_MODEL, normalizeGeminiModel, modelDisplayName } = await loadSource('shared/model.ts');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('DEFAULT_GEMINI_MODEL', () => {
  test('is a fully qualified model id', () => {
    assert.match(DEFAULT_GEMINI_MODEL, /^models\/.+/);
  });

  test('the service starts from it, and no manifest setting restates it', () => {
    // The default used to be repeated in the manifest's model setting. The
    // setting is gone; the one runtime source is `shared/model.ts`.
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.openchamber.contributes.integration, undefined, 'no integration setting may restate the model');

    const server = fs.readFileSync(path.join(root, 'service', 'server.ts'), 'utf8');
    assert.match(server, /DEFAULT_GEMINI_MODEL/, 'the service imports the shared default');
    assert.match(server, /model:\s*DEFAULT_GEMINI_MODEL/, 'a panel-less service starts on the shared default');
  });
});

describe('normalizeGeminiModel', () => {
  test('falls back to the default for empty or non-string input', () => {
    assert.equal(normalizeGeminiModel(undefined), DEFAULT_GEMINI_MODEL);
    assert.equal(normalizeGeminiModel(null), DEFAULT_GEMINI_MODEL);
    assert.equal(normalizeGeminiModel(''), DEFAULT_GEMINI_MODEL);
    assert.equal(normalizeGeminiModel('   '), DEFAULT_GEMINI_MODEL);
    assert.equal(normalizeGeminiModel(42), DEFAULT_GEMINI_MODEL);
  });

  test('qualifies a bare model name', () => {
    assert.equal(normalizeGeminiModel('gemini-2.5-flash'), 'models/gemini-2.5-flash');
  });

  test('leaves an already qualified id untouched', () => {
    assert.equal(normalizeGeminiModel('models/gemini-2.5-flash'), 'models/gemini-2.5-flash');
  });

  test('trims surrounding whitespace', () => {
    assert.equal(normalizeGeminiModel('  models/gemini-2.5-flash  '), 'models/gemini-2.5-flash');
  });

  test('normalizes the bare default to its qualified form', () => {
    const bare = DEFAULT_GEMINI_MODEL.replace(/^models\//, '');
    assert.equal(normalizeGeminiModel(bare), DEFAULT_GEMINI_MODEL);
  });

  test('does NOT hijack a different model that merely contains the version substring', () => {
    // The old implementation did `if (trimmed.includes('3.8')) return default`,
    // so any model id containing "3.8" was silently rewritten. A caller asking
    // for gemini-13.8-pro got the default instead, with no warning.
    assert.equal(normalizeGeminiModel('models/gemini-13.8-pro'), 'models/gemini-13.8-pro');
    assert.equal(normalizeGeminiModel('gemini-23.8-ultra'), 'models/gemini-23.8-ultra');
  });

  test('is idempotent', () => {
    for (const input of ['gemini-2.5-flash', 'models/gemini-13.8-pro', '', DEFAULT_GEMINI_MODEL]) {
      const once = normalizeGeminiModel(input);
      assert.equal(normalizeGeminiModel(once), once, `not idempotent for "${input}"`);
    }
  });
});

describe('modelDisplayName', () => {
  test('strips the models/ prefix for display', () => {
    assert.equal(modelDisplayName('models/gemini-2.5-flash'), 'gemini-2.5-flash');
  });

  test('reflects the actual model rather than a baked-in name', () => {
    // The bug this prevents: status text hardcoded to "gemini-3.8-live" while
    // a different model is connected.
    assert.equal(modelDisplayName('models/gemini-13.8-pro'), 'gemini-13.8-pro');
  });

  test('falls back to the default when given nothing', () => {
    assert.equal(modelDisplayName(''), DEFAULT_GEMINI_MODEL.replace(/^models\//, ''));
    assert.equal(modelDisplayName(undefined), DEFAULT_GEMINI_MODEL.replace(/^models\//, ''));
  });
});

describe('test fixtures name real models', () => {
  test('no fixture references a model id that does not exist', () => {
    // A fixture of 'models/gemini-3.8-flash-live' once sat in three test files.
    // No such model exists. It survived because the old normalizer rewrote any
    // id containing "3.8" into the default, so the bogus value never reached a
    // real API and the tests passed while asserting nothing.
    // Assembled from parts so this file, which must name the id to ban it, does
    // not trip its own check.
    const KNOWN_FAKE = ['gemini-3.8-' + 'flash-live'];
    const testDir = path.join(root, 'test');
    const offenders = [];
    const self = path.basename(fileURLToPath(import.meta.url));

    for (const file of fs.readdirSync(testDir)) {
      if (!file.endsWith('.test.js')) continue;
      if (file === self) continue;
      const src = fs.readFileSync(path.join(testDir, file), 'utf8');
      for (const raw of src.split('\n')) {
        // Comments may name the retired fixture to explain why it was wrong.
        const line = raw.replace(/\/\/.*$/, '');
        for (const fake of KNOWN_FAKE) {
          if (line.includes(fake)) offenders.push(`${file}: ${fake}`);
        }
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `these fixtures name a model that does not exist:\n${offenders.join('\n')}`
    );
  });
});

describe('no stray hardcoded model ids', () => {
  test('source files reference the constant, not a literal model id', () => {
    const offenders = [];
    for (const dir of ['service', 'panel', 'shared', 'live']) {
      const abs = path.join(root, dir);
      if (!fs.existsSync(abs)) continue;
      for (const file of fs.readdirSync(abs)) {
        if (!file.endsWith('.ts')) continue;
        // The constant's own definition is the one allowed literal.
        if (path.join(dir, file) === path.join('shared', 'model.ts')) continue;
        const src = fs.readFileSync(path.join(abs, file), 'utf8');
        const matches = src.match(/['"`]models\/gemini-[^'"`]+['"`]/g);
        if (matches) offenders.push(`${dir}/${file}: ${[...new Set(matches)].join(', ')}`);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `hardcoded model ids must use DEFAULT_GEMINI_MODEL from shared/model.ts:\n${offenders.join('\n')}`
    );
  });

  test('no source file hardcodes a model version in user-facing text', () => {
    // Scoped to code that renders status text. cost.ts is exempt: its pricing
    // table is keyed by literal model id, which is data rather than a label and
    // must stay verbatim to match what the API bills for.
    const EXEMPT = new Set([path.join('service', 'cost.ts')]);
    const offenders = [];

    for (const dir of ['service', 'panel', 'live']) {
      const abs = path.join(root, dir);
      if (!fs.existsSync(abs)) continue;
      for (const file of fs.readdirSync(abs)) {
        if (!file.endsWith('.ts')) continue;
        if (EXEMPT.has(path.join(dir, file))) continue;

        const src = fs.readFileSync(path.join(abs, file), 'utf8');
        const hits = new Set();

        for (const raw of src.split('\n')) {
          // Comments describe the protocol and may name a model freely.
          const line = raw.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
          const matches = line.match(/(Gemini|Model:)\s*[a-z-]*\d+\.\d+[a-z-]*/gi);
          if (matches) matches.forEach((m) => hits.add(m.trim()));
        }

        if (hits.size > 0) offenders.push(`${dir}/${file}: ${[...hits].join(', ')}`);
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `status text must derive the model name at runtime:\n${offenders.join('\n')}`
    );
  });
});
