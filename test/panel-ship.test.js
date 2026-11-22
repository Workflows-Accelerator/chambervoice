/**
 * What ships.
 *
 * The other two layers prove behaviour; this one proves the *artefacts*: the
 * bytes of the panel bundle, the manifest the host parses, the settings the
 * code reads, and the route surface a running listener actually answers.
 *
 * Everything here is a fact about committed files or a real socket, because
 * every claim in this area has rotted at least once already: a bundle that kept
 * a Node import, a setting read but never declared (a silent empty string at
 * runtime), a phone route the rewrite deleted but left wired.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOKEN, bootService, fakeProvider, sessionEvent } from './helpers/inprocess.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const pkg = JSON.parse(read('package.json'));
const manifest = pkg.openchamber;

/** Count non-overlapping occurrences, so a count in a report is reproducible. */
function count(haystack, needle) {
  let total = 0;
  let at = 0;
  for (;;) {
    const found = haystack.indexOf(needle, at);
    if (found === -1) return total;
    total += 1;
    at = found + needle.length;
  }
}

/**
 * Every file the extension ships, in source and in bundle, minus the ones that
 * are history rather than code (`.agents/run/**` is an archive of previous
 * waves, and `.git`/`node_modules` are not the extension).
 */
function shippedFiles() {
  const out = [];
  const walk = (relative) => {
    const absolute = path.join(root, relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (['node_modules', '.git', '.worktrees', '.agents', 'test', 'docs'].includes(entry.name)) continue;
        walk(next);
        continue;
      }
      if (/\.(ts|mjs|js|html|css|json)$/.test(entry.name)) out.push(next);
    }
  };
  for (const dir of ['panel', 'service', 'shared']) walk(dir);
  return out;
}

describe('the shipped bundles', () => {
  const panel = read('panel/main.js');
  const service = read('service/main.js');

  test('the panel bundle is a browser IIFE with no Node and no adapter', () => {
    const assertions = [
      ['node:', 0],
      ['require("ws")', 0],
      ["require('ws')", 0],
      ['openUrl(', 0],
      ['GeminiProvider', 0],
      ['OpenAIRealtimeProvider', 0],
      ['ComposedProvider', 0],
      ['createComposedProvider', 0],
      ['gemini_api_key', 0],
      ['api-key', 0],
      ['readSettings', 0],
      ['sk-', 0],
      ['secret', 0],
    ];
    const table = [];
    for (const [needle, expected] of assertions) {
      const actual = count(panel, needle);
      table.push(`${actual}  ${JSON.stringify(needle)}`);
      assert.equal(actual, expected, `panel/main.js contains ${JSON.stringify(needle)} ${actual} times`);
    }
    // The SDK is bundled (it is a guest-side library), so its presence is the
    // proof the frame's only host door is the SDK's own protocol.
    assert.match(panel, /\bconnectHost\b/, 'the bundle carries the SDK host client');
    assert.doesNotMatch(panel, /__PANEL_APP_VERSION__/, 'the version was substituted by build.mjs');
    assert.ok(
      panel.includes(`"${pkg.version}"`),
      `the bundle carries the version from package.json (${pkg.version})`,
    );
    console.log('\nPANEL BUNDLE — occurrences (expected 0)\n' + table.join('\n'));
  });

  test('the service bundle leaves the SDK external and imports it by specifier', () => {
    assert.match(service, /import \{ createServiceHost \} from "@openchamber\/sdk";/);
    assert.match(service, /import \{ readSessionEventRequest \} from "@openchamber\/sdk";/);
    assert.doesNotMatch(service, /from "@openchamber\/sdk\/dist\//, 'no deep import into the package');
    // `--packages=external` leaves Node built-ins as specifiers too; the count is
    // reported rather than asserted so a new built-in is visible in review.
    const builtins = (service.match(/from "node:[a-z]+"/g) ?? []).length;
    console.log(`\nSERVICE BUNDLE — node: imports ${builtins}, @openchamber/sdk imports 2`);
  });
});

describe('the manifest', () => {
  test('declares the engine floor, the capabilities and the microphone', () => {
    assert.equal(manifest.apiVersion, 1);
    assert.equal(manifest.engines.openchamber, '>=2.7.2');
    assert.deepEqual(manifest.contributes.capabilities, ['sessions', 'prompt', 'files', 'microphone']);
    assert.equal(manifest.contributes.panel.entry, 'panel/index.html');
    assert.equal(manifest.contributes.service.entry, 'service/main.js');
    assert.equal(manifest.contributes.service.runtime, 'host');
  });

  test('the phone page and its settings are gone, not hidden', () => {
    const text = read('package.json');
    assert.equal(text.includes('live-origin'), false, 'live-origin must not be declared');
    assert.equal(text.includes('live-port'), false, 'live-port must not be declared');
    assert.equal(fs.existsSync(path.join(root, 'live')), false, 'no live/ module survives');
  });

  test('contract guard: no integration block and the panel setup strings', () => {
    // Setup used to be 13 host Settings ids. The service read them, and a
    // missing declaration became a silent empty string. Both are gone: the
    // manifest declares no integration and the panel pushes its own config.
    assert.equal(
      manifest.contributes.integration,
      undefined,
      'the manifest must not declare an integration block',
    );
    const text = read('package.json');
    for (const id of ['api-key', 'board-token', 'active-provider', 'fish-audio-api-key']) {
      assert.equal(text.includes(`"${id}"`), false, `package.json still names the setting ${id}`);
    }
    // The panel's own setup is real, not a comment: the drawer carries one
    // masked key field and the session stores it per provider.
    const html = read('panel/index.html');
    assert.match(html, /id="settingKey"[^>]*type="password"|type="password"[^>]*id="settingKey"/s, 'the setup sheet has one masked key field');
    const session = read('panel/session.ts');
    assert.match(session, /keyPrefix:\s*'key:'/, 'keys are stored under `key:<provider>`');
  });

  test('the setup hint states the real storage scope', () => {
    const hint =
      "The key is stored for this OpenChamber instance and sent only to ChamberVoice's local service, which the host proxies.";
    assert.ok(read('panel/index.html').includes(hint), 'the markup carries the instance-scoped hint');
    assert.ok(read('panel/main.ts').includes(hint), 'the unlocked hint matches the markup');
    assert.equal(read('panel/index.html').includes('never to the host'), false, 'the false promise is gone');
  });
});

describe('the route surface on a real listener', () => {
  test('exactly the contract routes answer, and /live is a plain 404', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const port = await service.server.start();
    const base = `http://127.0.0.1:${port}`;
    const auth = { authorization: `Bearer ${TOKEN}` };

    const call = async (method, route, init = {}) => {
      const response = await fetch(base + route, {
        method,
        headers: { ...auth, ...(init.headers ?? {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      const text = await response.text();
      let body = null;
      try {
        body = text === '' ? null : JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: response.status, body };
    };

    const rows = [];
    const record = (label, result, note = '') => {
      rows.push(`${label.padEnd(28)} ${String(result.status).padEnd(4)} ${result.body?.code ?? result.body?.ok ?? ''} ${note}`.trimEnd());
      return result;
    };

    try {
      record('GET /health', await call('GET', '/health'), 'ok');
      record('GET /status', await call('GET', '/status'), 'ok');
      record('GET /audio/events', await call('GET', '/audio/events?since=0&wait=false'), 'ok');
      record('POST /control', await call('POST', '/control', { body: '{}' }), 'BAD_REQUEST');
      record('POST /audio/input', await call('POST', '/audio/input', { body: '{}' }), 'BAD_REQUEST');
      const events = record(
        'POST /session-events',
        await call('POST', '/session-events', {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sessionEvent('turn-finished')),
        }),
        'always 200',
      );
      assert.equal(events.status, 200, 'G14: a well-formed session event is always 200');
      assert.deepEqual(events.body, { ok: true });

      // The JSON body path and the bearer over a real socket, not in-process.
      // `POST /control` had only ever been driven with `{}` (a 400) on a socket.
      const attach = record(
        'POST /control attach',
        await call('POST', '/control?panel=panel-socket', {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            v: 2,
            action: 'attach',
            payload: {
              panelId: 'panel-socket',
              appVersion: '2.0.0',
              directory: null,
              scope: { mode: 'session', sessionId: null, directory: null },
              scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
            },
          }),
        }),
        'authenticated, parsed body',
      );
      assert.equal(attach.status, 200);
      assert.equal(attach.body.action, 'attach');
      assert.equal(attach.body.panelId, 'panel-socket');

      // §13.2 G13: the query outranks a header the host cannot send.
      await call('POST', '/control?panel=panel-second', {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          v: 2,
          action: 'attach',
          payload: {
              panelId: 'panel-second',
              appVersion: '2.0.0',
              directory: null,
              scope: { mode: 'session', sessionId: null, directory: null },
              scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
            },
        }),
      });
      const holderByQuery = record(
        'POST /control (query = holder)',
        await call('POST', '/control?panel=panel-second', {
          headers: { 'content-type': 'application/json', 'x-chambervoice-panel': 'panel-socket' },
          body: JSON.stringify({ v: 2, action: 'mute', payload: { muted: true } }),
        }),
        'header names the loser, query wins',
      );
      assert.equal(holderByQuery.body.code, 'NO_CALL', 'the query id is the caller, so no supersede');
      const loserByQuery = record(
        'POST /control (query = loser)',
        await call('POST', '/control?panel=panel-socket', {
          headers: { 'content-type': 'application/json', 'x-chambervoice-panel': 'panel-second' },
          body: JSON.stringify({ v: 2, action: 'mute', payload: { muted: true } }),
        }),
        'header names the other window, query still wins',
      );
      assert.equal(loserByQuery.status, 409);
      assert.equal(loserByQuery.body.code, 'NO_CALL', 'the query id owns no call, and the header loses');

      record('GET /logs', await call('GET', '/logs?limit=1'), 'ok');

      // The deleted phone path, on the real socket: not a page, not a redirect,
      // not a 403 that a page could hook.
      const live = record('GET /live', await call('GET', '/live'), 'the phone page is gone');
      assert.equal(live.status, 404);
      assert.equal(live.body.code, 'NOT_FOUND');
      const root = record('GET /', await call('GET', '/'));
      assert.equal(root.status, 404);

      // Only the seven routes above exist: every other path is the same 404.
      for (const route of ['/live/session', '/api', '/audio', '/session-event']) {
        const answer = await call('GET', route);
        record(`GET ${route}`, answer);
        assert.equal(answer.status, 404, `${route} must be a 404`);
        assert.equal(answer.body.code, 'NOT_FOUND');
      }

      // Auth is on every route, including the one the host calls.
      const noToken = await fetch(base + '/health');
      record('GET /health (no bearer)', { status: noToken.status, body: null });
      assert.equal(noToken.status, 401);
      await noToken.text();

      console.log('\nROUTE SURFACE (real listener, ephemeral port)\n' + rows.join('\n'));
    } finally {
      await service.server.stop();
    }
  });
});

describe('stale symbols the rewrite deleted', () => {
  const symbols = [
    'TASKBOARD_TOOL_DECLARATION',
    'HostClient',
    'SessionReader',
    'createStubProvider',
    'resolveGeminiApiKey',
    'readLiveSetting',
    'migrateLegacyGuestStorage',
    'openVoiceWindow',
    'liveLinked',
    'gemini_api_key',
  ];

  test('no shipped source or bundle still names a removed 1.x symbol', () => {
    const files = shippedFiles();
    const hits = [];
    for (const file of files) {
      const lines = read(file).split('\n');
      lines.forEach((line, index) => {
        for (const symbol of symbols) {
          if (!line.includes(symbol)) continue;
          hits.push({ file, line: index + 1, symbol, text: line.trim() });
        }
      });
    }

    // Two categories are legitimate, and both are named rather than waved away:
    //   - a comment that records *what* was replaced and why, and
    //   - `createStubProvider`, which is the v2 registry's own stub for a
    //     provider that is declared but not implemented.
    const isComment = (text) => /^(\*|\/\/|\/\*)/.test(text) || text.includes('`') === false && /^\*/.test(text);
    const remaining = hits.filter((hit) => {
      if (hit.symbol === 'createStubProvider') {
        return !(hit.file === path.join('service', 'providers', 'registry.ts') || hit.file === path.join('service', 'main.js'));
      }
      return !isComment(hit.text);
    });

    console.log(
      '\nSTALE SYMBOLS — ' +
        (hits.length === 0
          ? 'no hits'
          : `${hits.length} hits, ${remaining.length} not a comment or the allowed stub:\n` +
            hits.map((hit) => `  ${remaining.includes(hit) ? 'LIVE' : 'ok  '} ${hit.file}:${hit.line} ${hit.symbol}`).join('\n')),
    );
    assert.deepEqual(remaining, [], 'a deleted 1.x symbol survives in shipped code');
  });
});
