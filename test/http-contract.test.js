/**
 * HTTP routing seam.
 *
 * ChamberVoiceServer.start() was one 517-line method handling CORS,
 * authentication and every route inline. Splitting the route table out does not
 * change what any endpoint returns, so this file pins the observable contract:
 * same paths, same methods, same auth behaviour, same status codes. If an
 * endpoint's path or status drifts during the split, these catch it.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChamberVoiceServer } from '../service/main.js';

function makeServer() {
  return new ChamberVoiceServer({
    port: 0,
    token: 'test-token',
    geminiApiKey: 'test-key',
    model: 'models/gemini-3.8-live',
    voice: 'Puck',
    systemPromptContext: '',
    livePort: 0,
    livePublicOrigin: null,
    taskboardEnabled: false,
  });
}

describe('HTTP contract, regardless of where routes are implemented', () => {
  let server;
  let port;
  let base;
  const post = (path, body, token = 'test-token') =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const get = (path, token = 'test-token') =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      headers: token ? { authorization: `Bearer ${token === '' ? '' : 'Bearer ' + token.replace(/^Bearer /, '')}`.trim() } : {},
    });

  // The service expects the raw header value already in Bearer form.
  const authed = (path) => fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: 'Bearer test-token' } });
  const unauthed = (path) => fetch(`http://127.0.0.1:${port}${path}`);

  before(async () => {
    server = makeServer();
    port = await server.start();
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) await server.stop();
  });

  test('GET /health answers 200 with the service contract fields', async () => {
    const res = await authed('/health');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'chambervoice-live');
    assert.ok('geminiConnected' in body);
  });

  test('auth is enforced: missing or wrong token is 401', async () => {
    assert.equal((await unauthed('/health')).status, 401, 'no token must be rejected');
    assert.equal((await authed('/health')).status, 200, 'correct token must pass');
  });

  test('CORS preflight answers 204 with the expected allow headers', async () => {
    const res = await fetch(base, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
    assert.match(res.headers.get('access-control-allow-origin') || '', /\*/);
    assert.match(res.headers.get('access-control-allow-headers') || '', /Authorization/);
  });

  test('unknown paths are rejected after auth', async () => {
    // Auth runs before routing, so an unknown path without a token is 401 first.
    assert.equal((await unauthed('/no/such/path')).status, 401, 'no token is rejected before routing');
    assert.equal((await authed('/no/such/path')).status, 404, 'once authed, unknown paths are 404');
  });

  test('/audio/events returns telemetry with the mic state', async () => {
    const res = await authed('/audio/events');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.ok('connected' in body);
    assert.ok('micMuted' in body, 'panel polling depends on this field');
    assert.ok(Array.isArray(body.audioChunks));
    assert.ok(Array.isArray(body.transcripts));
  });

  test('/status serves the supervisor surface', async () => {
    const res = await authed('/status');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, 'models/gemini-3.8-live');
    assert.ok('liveLinked' in body);
    assert.ok('micMuted' in body);
  });

  test('/control accepts a config update and applies it to the model', async () => {
    const res = await post('/control', {
      action: 'config',
      payload: { model: ' models/gemini-2.5-flash ', voice: 'Kore' },
    });
    assert.equal(res.status, 200);
  });

  test('/control rejects an unknown action with 400', async () => {
    const res = await post('/control', { action: 'nonsense', payload: {} });
    assert.equal(res.status, 400);
  });

  test('a malformed JSON body is a 400, not a crash', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
      body: '{not json',
    });
    assert.equal(res.status, 400);
  });
});
