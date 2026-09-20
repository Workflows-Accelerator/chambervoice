/**
 * The voice page is a real frontend, not a string.
 *
 * Its client logic used to live inside a template literal in a 2550-line
 * service module: ~921 lines of CSS, ~243 of markup and ~1265 of browser
 * JavaScript, none of it visible to tsc or esbuild. A syntax error there
 * produced a page that died on load while typecheck, build and the whole test
 * suite stayed green (verified by injecting one).
 *
 * Splitting it into live/styles.css, live/index.html and a bundled
 * live/main.ts puts that code under the same gates as the rest of the
 * codebase. These tests pin the split: the assets exist, they are served with
 * correct types, config reaches the page without string interpolation, and the
 * page keeps the properties the microphone depends on.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChamberVoiceLiveServer } from '../service/main.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('live frontend assets exist as real files', () => {
  test('the client program is a TypeScript source, not a string in a .ts module', () => {
    assert.ok(
      fs.existsSync(path.join(root, 'live', 'main.ts')),
      'live/main.ts must hold the client program so tsc can check it'
    );
  });

  test('the client program is bundled to live/main.js', () => {
    assert.ok(
      fs.existsSync(path.join(root, 'live', 'main.js')),
      'live/main.js must be built - run npm run build'
    );
  });

  test('styles are a real stylesheet', () => {
    assert.ok(fs.existsSync(path.join(root, 'live', 'styles.css')));
  });

  test('markup is a real html file', () => {
    assert.ok(fs.existsSync(path.join(root, 'live', 'index.html')));
  });

  test('the build script builds the live bundle', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const scripts = JSON.stringify(pkg.scripts);
    assert.match(scripts, /live\/main\.ts/, 'package.json must build live/main.ts');
  });

  test('typecheck covers the live directory', () => {
    const tsconfig = JSON.parse(
      fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8').replace(/\/\/.*$/gm, '')
    );
    assert.ok(
      tsconfig.include.some((p) => p.startsWith('live/')),
      'tsconfig must include live/**/* or the client program stays unchecked'
    );
  });
});

describe('the served page carries no unchecked program', () => {
  test('markup holds no inline client logic', () => {
    const html = fs.readFileSync(path.join(root, 'live', 'index.html'), 'utf8');
    // A config blob is data, not logic, and is allowed. Executable inline
    // script is not: that is the exact hole this split closes.
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)];
    const executable = inline.filter(([, attrs]) => !/type=["']application\/json["']/.test(attrs));
    assert.deepEqual(
      executable.map(([, , body]) => body.trim().slice(0, 60)),
      [],
      'client logic must live in live/main.ts where tsc and esbuild can see it'
    );
  });

  test('no stylesheet is embedded in the markup', () => {
    const html = fs.readFileSync(path.join(root, 'live', 'index.html'), 'utf8');
    assert.ok(!/<style[\s>]/i.test(html), 'styles belong in live/styles.css');
  });
});

describe('the live server serves the split assets', () => {
  let server;
  let port;
  let token;

  before(async () => {
    server = new ChamberVoiceLiveServer({
      port: 0,
      host: '127.0.0.1',
      onAudioChunk: () => {},
      verifyPassword: async () => true,
      listProjects: async () => [],
      listTasks: async () => ({ enabled: false, tasks: [] }),
      onStartCall: async () => ({ ok: true }),
    });
    port = await server.start();
    token = server.issueToken ? server.issueToken().token : null;
  });

  after(async () => {
    if (server) await server.stop();
  });

  const get = (p) => fetch(`http://127.0.0.1:${port}${p}`);

  test('the stylesheet is served as CSS', async () => {
    const res = await get('/live/styles.css');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/css/);
    const body = await res.text();
    assert.ok(body.length > 1000, 'stylesheet looks truncated');
    assert.match(body, /--bg:/, 'design tokens must survive the move');
  });

  test('the client bundle is served as JavaScript', async () => {
    const res = await get('/live/main.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /javascript/);
    assert.match(
      res.headers.get('x-content-type-options') || '',
      /nosniff/,
      'a script response must not be sniffable'
    );
    const body = await res.text();
    assert.ok(body.length > 5000, 'client bundle looks truncated');
  });

  test('static assets are not gated behind a one-time token', async () => {
    // The page redeems a single-use token. If the assets it then requests also
    // required one, every reload would fail - and on a phone a failed reload
    // means a dropped call.
    for (const asset of ['/live/styles.css', '/live/main.js', '/live/worklet.js']) {
      const res = await get(asset);
      assert.equal(res.status, 200, `${asset} must be fetchable by the page`);
    }
  });

  test('the page references the external assets', async () => {
    const res = await get(`/live?token=${token || 'invalid'}`);
    const html = await res.text();
    assert.match(html, /href="\/live\/styles\.css/, 'page must link the stylesheet');
    assert.match(html, /src="\/live\/main\.js/, 'page must load the client bundle');
  });

  test('config reaches the page as data rather than interpolated code', async () => {
    const fresh = server.issueToken ? server.issueToken().token : null;
    const res = await get(`/live?token=${fresh}`);
    const html = await res.text();

    const match = html.match(
      /<script[^>]*id="live-config"[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/i
    );
    assert.ok(match, 'page must carry a live-config JSON block');

    const config = JSON.parse(match[1]);
    assert.equal(typeof config.wsPath, 'string');
    assert.equal(typeof config.needsAuth, 'boolean');
    assert.ok('token' in config, 'the page needs its token to open the socket');
  });

  test('a token in config is JSON-escaped, closing the script-injection path', async () => {
    // Interpolating a token straight into JavaScript meant a crafted value could
    // break out of the string. JSON.stringify plus escaping `<` removes that.
    const fresh = server.issueToken ? server.issueToken().token : null;
    const res = await get(`/live?token=${fresh}`);
    const html = await res.text();
    const match = html.match(/id="live-config"[^>]*>([\s\S]*?)<\/script>/i);
    assert.ok(match);
    assert.ok(!match[1].includes('</script'), 'config must not be able to close its own tag');
  });

  test('the page keeps the properties the microphone depends on', async () => {
    const fresh = server.issueToken ? server.issueToken().token : null;
    const res = await get(`/live?token=${fresh}`);
    const html = await res.text();

    // Capture is refused on an opaque origin, so the page must never be
    // sandboxed, and its CSP must still permit the socket and the worklet.
    assert.ok(!/sandbox/i.test(html), 'the voice page must keep a real origin');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src[^;]*'self'/, 'external bundle must be allowed');
    assert.match(csp, /connect-src[^;]*ws:/, 'the live socket must be allowed');
    assert.match(csp, /worker-src[^;]*blob:/, 'the capture worklet must be allowed');
  });

  test('the CSP no longer needs unsafe-inline for scripts', async () => {
    // With the program external there is no inline script left to permit, so
    // this directive can go. Keeping it would leave the injection surface open
    // for no benefit.
    const fresh = server.issueToken ? server.issueToken().token : null;
    const res = await get(`/live?token=${fresh}`);
    const csp = res.headers.get('content-security-policy') || '';
    const scriptSrc = (csp.match(/script-src[^;]*/) || [''])[0];
    assert.ok(
      !scriptSrc.includes("'unsafe-inline'"),
      `script-src must drop 'unsafe-inline' once scripts are external, got: ${scriptSrc}`
    );
  });
});
