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
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Build outputs the manifest genuinely ships, which are expected to exist. */
const ALLOWED_BUNDLES = new Set([
  path.join('service', 'main.js'),
  path.join('panel', 'main.js'),
]);

/**
 * The panel bundle is versioned at build time: `panel/build.mjs` injects
 * `package.json`'s version as `__PANEL_APP_VERSION__`. A rebuild that omits the
 * define emits `typeof __PANEL_APP_VERSION__ === "string" ? ... : ...` where the
 * build emits the folded literal, so the two artefacts differ by that expression
 * and nothing else - a permanent red that says nothing about the sources. The
 * number is read here the same way the build reads it, so both sides obey one
 * rule and a real drift still shows.
 */
const { version: appVersion } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

/**
 * Each shipped bundle with the flags `npm run build` uses for it. Keeping them
 * here rather than shelling out to the scripts is deliberate: two builds of the
 * same sources with the same flags are byte-identical, which is what makes a
 * comparison meaningful.
 */
const SHIPPED_BUNDLES = [
  {
    file: path.join('panel', 'main.js'),
    entry: path.join('panel', 'main.ts'),
    options: {
      bundle: true,
      format: 'iife',
      target: 'chrome100',
      preserveSymlinks: true,
      define: { __PANEL_APP_VERSION__: JSON.stringify(appVersion) },
    },
  },
  {
    file: path.join('service', 'main.js'),
    entry: path.join('service', 'main.ts'),
    options: {
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      packages: 'external',
    },
  },
];

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/**
 * The bundle as committed, not as it happens to sit on disk: `pretest` rebuilds
 * the working tree on every `npm test`, so a working-tree comparison could
 * never see the stale artefact that ships.
 */
function committedBundle(relativePath) {
  try {
    return execFileSync('git', ['show', `HEAD:${relativePath.split(path.sep).join('/')}`], {
      cwd: root,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (cause) {
    const reason = cause.stderr?.toString().trim() || cause.message;
    assert.fail(`cannot read ${relativePath} from HEAD: ${reason}`);
  }
}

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

  test('tests load the module they name, never the service entry bundle', () => {
    const testDir = path.join(root, 'test');
    const offenders = [];

    for (const file of fs.readdirSync(testDir)) {
      if (!file.endsWith('.test.js')) continue;
      const src = fs.readFileSync(path.join(testDir, file), 'utf8');
      // `service/main.js` is the host's boot bundle. It is not a barrel: the
      // v2 entry point deliberately exports nothing, so a test that imports it
      // is testing nothing (that is how 28 of 32 files broke at once). A raw
      // `../service/*.ts` import bypasses the bundling helper and cannot
      // resolve the source's own `.js` specifiers. Both are offenders.
      if (/from\s+['"]\.\.\/(service|shared|panel|live)\//.test(src)) offenders.push(file);
    }

    assert.deepEqual(
      offenders,
      [],
      'these tests import the tree directly instead of through test/helpers/load.js: ' +
        offenders.join(', ')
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

  test('contract guard: the manifest declares no integration and setup strings are present', () => {
    // Setup used to be host Settings: an `integration` block declared 13 ids,
    // the service read them, and a missing declaration silently became `''`.
    // That path is gone. The panel's setup sheet pushes provider, model, voice
    // and key over `POST /control` and nothing reads host Settings.
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(
      pkg.openchamber?.contributes?.integration,
      undefined,
      'package.json must declare no contributes.integration: the panel is the only setup path',
    );

    const walk = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const next = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...walk(next));
        } else if (entry.name.endsWith('.ts')) {
          out.push(next);
        }
      }
      return out;
    };

    // Ids that only ever named a host setting. `model` and `voice` are also
    // config field names, so they are not distinctive enough to scan for.
    const removedSettings = [
      'active-provider',
      'api-key',
      'openai-api-key',
      'openai-realtime-model',
      'fish-audio-api-key',
      'fish-audio-model',
      'openai-compatible-base-url',
      'openai-compatible-api-key',
      'openai-compatible-model',
      'board-repo',
      'board-token',
    ];
    const offenders = [];
    const files = [...walk('service'), ...walk('panel'), ...walk('shared')];
    for (const file of files) {
      const src = fs.readFileSync(path.join(root, file), 'utf8');
      if (/from\s+['"][^'"]*\/board(\.js)?['"]/.test(src)) offenders.push(`${file}: imports the deleted board module`);
      if (/\bGitHubBoard\b/.test(src)) offenders.push(`${file}: names GitHubBoard`);
      if (/\bhost\.readSettings\b/.test(src)) {
        offenders.push(`${file}: reads host Settings`);
      }
      for (const id of removedSettings) {
        if (src.includes(`'${id}'`) || src.includes(`"${id}"`)) {
          offenders.push(`${file}: names the removed setting id ${id}`);
        }
      }
    }
    const pkgText = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
    for (const id of removedSettings) {
      if (pkgText.includes(`"${id}"`)) offenders.push(`package.json: names the removed setting id ${id}`);
    }
    assert.deepEqual(offenders, [], 'no shipped source may use the deleted board or the removed settings');

    // The other half of "the panel is the only path": the panel really pushes
    // the setup, and it carries the key field the host no longer declares.
    const panelSession = fs.readFileSync(path.join(root, 'panel', 'session.ts'), 'utf8');
    assert.match(panelSession, /action:\s*'config'/, 'the panel pushes config over the control route');
    assert.match(panelSession, /keyPrefix:\s*'key:'/, 'per-provider keys live under `key:<provider>`');
    const panelMain = fs.readFileSync(path.join(root, 'panel', 'main.ts'), 'utf8');
    assert.match(panelMain, /apiKey/, 'the setup sheet submits the key beside the config');
  });

  test('the panel bundle carries no service-side specifier or adapter', () => {
    // The panel is a sandboxed frame with one network door, the host proxy. A
    // `node:` import, a raw ws require, an openUrl call or an adapter symbol in
    // its bundle means service code was pulled into the frame.
    const bundle = fs.readFileSync(path.join(root, 'panel', 'main.js'), 'utf8');
    const forbidden = [
      [/\bnode:[a-z]/, 'a node: specifier'],
      [/require\(\s*['"]ws['"]\s*\)/, 'a require("ws")'],
      [/\bopenUrl\s*\(/, 'an openUrl() call'],
      [
        /\b(GeminiLiveSession|createGeminiProvider|OpenAIRealtimeProvider|createProvider|ComposedProvider)\b/,
        'an adapter symbol',
      ],
    ];
    const found = forbidden.filter(([pattern]) => pattern.test(bundle)).map(([, label]) => label);
    assert.deepEqual(found, [], `the panel bundle contains ${found.join(', ')}`);
  });

  test('each committed bundle is exactly what its sources build', async () => {
    // The committed bundle is a shipped artefact: `contributes.service.entry`
    // points at it and the panel loads it. `pretest` rebuilds it on every run,
    // so a stale commit stays invisible - the working tree is always fresh by
    // the time any other test looks. This test compares the build of today's
    // sources with the bytes actually committed.
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-bundles-'));
    const drift = [];
    try {
      for (const { file, entry, options } of SHIPPED_BUNDLES) {
        const outfile = path.join(outDir, file.split(path.sep).join('__'));
        await build({
          absWorkingDir: root,
          entryPoints: [entry],
          outfile,
          logLevel: 'silent',
          ...options,
        });
        const fresh = fs.readFileSync(outfile);
        const committed = committedBundle(file);
        if (!fresh.equals(committed)) {
          drift.push(
            `${file}: committed sha256 ${sha256(committed)} (${committed.length} bytes), ` +
              `built sha256 ${sha256(fresh)} (${fresh.length} bytes)`
          );
        }
      }
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }

    assert.deepEqual(
      drift,
      [],
      'the committed bundle does not match its sources; rebuild and commit it in its own ' +
        'build commit, never as a side effect of a test change:\n' +
        drift.join('\n')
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

  test('the panel asset URL carries the package version and the bundle content identity', () => {
    // The cache-buster is the only thing that makes a host reuse a fresh panel
    // after an upgrade. The version alone is not enough: a cached 2.1.0 panel
    // and a repaired 2.1.0 panel would share `main.js?v=2.1.0`. `panel/build.mjs`
    // writes the version and a hash of the bundle bytes it just produced, and
    // this asserts the committed HTML agrees with the committed bundle. This is
    // a cache identity only; the scope-confirmation capability decides access.
    // The committed HTML, not the working tree: `pretest` rebuilds both, so a
    // working-tree read can never see the split where the rebuilt bundle was
    // committed without the HTML the build rewrote beside it.
    const html = execFileSync('git', ['show', 'HEAD:panel/index.html'], {
      cwd: root,
      encoding: 'utf8',
    });
    const urls = [...html.matchAll(/<script[^>]+src="\.\/main\.js\?v=([^"]+)"/g)].map((m) => m[1]);
    const bundleHash = sha256(committedBundle(path.join('panel', 'main.js'))).slice(0, 12);
    assert.deepEqual(
      urls,
      [`${appVersion}-${bundleHash}`],
      'panel/index.html loads main.js at the package version plus its own bundle hash',
    );
    assert.match(urls[0], new RegExp(`^${appVersion.replaceAll('.', '\\.')}-[0-9a-f]{12}$`));
  });
});
