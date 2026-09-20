/**
 * Syntax and wiring gates for the voice window client.
 *
 * History worth keeping: this client used to be built as a string inside
 * service/live-page.ts. Neither tsc nor esbuild parses a string, so a stray
 * bracket produced a page that died with SyntaxError before rendering a single
 * pixel while typecheck, build and all 297 tests stayed green - verified by
 * injecting `if ( { {` and watching every gate pass.
 *
 * The client is now live/main.ts, bundled to live/main.js, so tsc checks it and
 * esbuild refuses to emit broken syntax. These tests guard the remaining gap:
 * that what is actually *served* parses, and that the program and the markup
 * agree about which elements exist. A bundle can be stale or truncated on disk
 * even when the sources are perfect.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderLivePage,
  readLiveScript,
  readLiveWorklet,
  readLiveStyles,
} from '../service/main.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Compile with the real parser. Throws a SyntaxError carrying the offending
 * line when the source is not valid JavaScript.
 *
 * `vm.Script` compiles without executing, so no DOM is needed and no side
 * effect can escape. Module sources are wrapped in an async function, which
 * makes top-level `import`/`export` parseable by the script parser without
 * requiring --experimental-vm-modules on every test run.
 */
function assertCompiles(source, label, { isModule = false } = {}) {
  // esbuild emits `export { ... }` at the end of an ESM bundle. Strip those
  // statements so the remaining program is parseable as a script: they are
  // declarations, so removing them cannot mask a syntax error in real code.
  const parseable = isModule
    ? source.replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '')
    : source;

  try {
    new vm.Script(parseable, { filename: `${label}.generated.js` });
  } catch (err) {
    assert.fail(`${label} is not valid JavaScript: ${err.message}`);
  }
}

const LIVE_PAGE_OPTIONS = { token: 'test-token-abc123', wsPath: '/live/ws', needsAuth: false };

describe('the served client bundle is valid JavaScript', () => {
  test('live/main.js compiles', () => {
    const source = readLiveScript();
    assert.ok(source.length > 5000, `client bundle looks truncated (${source.length} chars)`);
    assertCompiles(source, 'live/main.js', { isModule: true });
  });

  test('live/worklet.js compiles', () => {
    // A syntax error here does not fail loudly: capture silently drops to a
    // ScriptProcessorNode, which iOS throttles the moment the screen locks.
    const source = readLiveWorklet();
    assert.ok(source.length > 500, `worklet bundle looks truncated (${source.length} chars)`);
    assertCompiles(source, 'live/worklet.js', { isModule: true });
  });

  test('the bundle is not stale relative to its sources', () => {
    const bundle = fs.statSync(path.join(root, 'live', 'main.js')).mtimeMs;
    const sources = ['main.ts', 'audio.ts', 'orb.ts', 'config.ts', 'dom.ts']
      .map((f) => path.join(root, 'live', f))
      .filter((f) => fs.existsSync(f))
      .map((f) => fs.statSync(f).mtimeMs);

    const newest = Math.max(...sources);
    assert.ok(
      bundle >= newest,
      'live/main.js is older than its sources - the served page would run stale code. Run npm run build.'
    );
  });

  test('the registered worklet name matches what the client asks for', () => {
    // These are matched by string across two separate bundles, so nothing but a
    // test can catch a rename on one side. Mismatch means silent fallback.
    assert.match(readLiveWorklet(), /registerProcessor\(\s*['"]chambervoice-capture['"]/);
    assert.match(readLiveScript(), /['"]chambervoice-capture['"]/);
  });
});

describe('the served page carries no unchecked program', () => {
  test('the page has no executable inline script', () => {
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)];
    const executable = inline.filter(([, attrs]) => !/type=["']application\/json["']/.test(attrs));

    assert.deepEqual(
      executable.map(([, , body]) => body.trim().slice(0, 80)),
      [],
      'inline script is invisible to tsc and esbuild; it belongs in live/main.ts'
    );
  });

  test('the page loads the external bundle', () => {
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    assert.match(html, /<script[^>]+src="\/live\/main\.js"/);
  });

  test('the config block is data and parses as JSON', () => {
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    const match = html.match(/id="live-config"[^>]*>([\s\S]*?)<\/script>/i);
    assert.ok(match, 'page must carry a live-config block');

    const parsed = JSON.parse(match[1]);
    assert.equal(parsed.token, LIVE_PAGE_OPTIONS.token);
    assert.equal(parsed.wsPath, LIVE_PAGE_OPTIONS.wsPath);
    assert.equal(parsed.needsAuth, false);
  });

  test('a hostile token cannot break out of the config block', () => {
    // The old page interpolated the token straight into JavaScript source, so a
    // crafted value could close the string and execute. As JSON data it cannot.
    const hostile = `</script><script>window.__pwned = 1;//`;
    const html = renderLivePage({ ...LIVE_PAGE_OPTIONS, token: hostile });

    assert.ok(!html.includes('<script>window.__pwned'), 'token escaped its block');

    const match = html.match(/id="live-config"[^>]*>([\s\S]*?)<\/script>/i);
    assert.ok(match, 'config block must survive a hostile token');
    assert.equal(JSON.parse(match[1]).token, hostile, 'the token must round-trip intact');
  });

  test('both auth branches render a parseable config', () => {
    for (const needsAuth of [true, false]) {
      const html = renderLivePage({ ...LIVE_PAGE_OPTIONS, needsAuth });
      const match = html.match(/id="live-config"[^>]*>([\s\S]*?)<\/script>/i);
      assert.ok(match, `needsAuth=${needsAuth} must still carry config`);
      assert.equal(JSON.parse(match[1]).needsAuth, needsAuth);
    }
  });
});

describe('the client is wired to elements that exist', () => {
  test('every required element lookup has a matching id in the markup', () => {
    const client = fs.readFileSync(path.join(root, 'live', 'main.ts'), 'utf8');
    const markup = renderLivePage(LIVE_PAGE_OPTIONS).replace(/<script[\s\S]*?<\/script>/gi, '');

    const required = new Set();
    for (const m of client.matchAll(/mustFind(?:<[^>]+>)?\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      required.add(m[1]);
    }

    assert.ok(required.size > 5, `expected required element lookups, found ${required.size}`);

    const missing = [...required].filter((id) => !markup.includes(`id="${id}"`));
    assert.deepEqual(
      missing,
      [],
      `mustFind() would throw at runtime for these ids: ${missing.join(', ')}`
    );
  });

  test('optional element lookups are still real ids where present', () => {
    // findOptional tolerates absence, so a typo here fails silently forever.
    // Anything it looks up should either exist or be deliberately conditional.
    const client = fs.readFileSync(path.join(root, 'live', 'main.ts'), 'utf8');
    const markup = renderLivePage(LIVE_PAGE_OPTIONS).replace(/<script[\s\S]*?<\/script>/gi, '');

    const optional = new Set();
    for (const m of client.matchAll(/findOptional(?:<[^>]+>)?\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      optional.add(m[1]);
    }

    const missing = [...optional].filter((id) => !markup.includes(`id="${id}"`));
    assert.deepEqual(
      missing,
      [],
      `these optional lookups match no element, so they are dead: ${missing.join(', ')}`
    );
  });

  test('the stylesheet carries the design tokens the markup relies on', () => {
    const css = readLiveStyles();
    for (const token of ['--bg:', '--surf:', '--txt:', '--txt-muted:', '--surf-muted:']) {
      assert.ok(css.includes(token), `stylesheet lost ${token} in the move`);
    }
  });
});
