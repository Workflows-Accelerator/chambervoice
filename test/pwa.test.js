import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChamberVoiceLiveServer, renderLivePage, renderWebManifest } from '../service/main.js';

describe('PWA & Live Voice Enhancements', () => {
  let server;
  let port;

  before(async () => {
    server = new ChamberVoiceLiveServer({
      port: 0,
      host: '127.0.0.1',
      onAudioChunk: () => {},
      verifyPassword: async (pwd) => pwd === 'secret-host-pass',
      listProjects: async () => [
        { id: 'proj-1', label: 'opencode-config', path: '/workspace/opencode-config' },
        { id: 'proj-2', label: 'cmp', path: '/workspace/clients/PARRIS/cmp' },
      ],
      onStartCall: async () => ({ ok: true }),
    });
    port = await server.start();
  });

  after(async () => {
    if (server) await server.stop();
  });

  test('renderWebManifest includes start_url and scope for standalone PWA', () => {
    const manifest = JSON.parse(renderWebManifest());
    assert.equal(manifest.start_url, '/live');
    assert.equal(manifest.scope, '/live');
    assert.equal(manifest.display, 'standalone');
  });

  test('renderLivePage includes project selector, reconnect button, taskboard link, and close button', () => {
    const html = renderLivePage({ token: 'test-token' });
    assert.ok(html.includes('projectSelect'), 'HTML should contain project selector');
    assert.ok(html.includes('btnReconnect'), 'HTML should contain reconnect button');
    assert.ok(html.includes('linkTaskboard'), 'HTML should contain taskboard link');
    assert.ok(html.includes('btnCloseWindow'), 'HTML should contain close window button');
  });

  test('POST /live/auth rejects invalid password', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-pass' }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.ok, false);
  });

  test('POST /live/auth accepts valid password and returns token & projects', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(typeof body.token === 'string' && body.token.length > 0);
    assert.equal(body.projects?.length, 2);
  });

  test('POST /live/session/start generates fresh token for authenticated session', async () => {
    const authRes = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    const authData = await authRes.json();

    const res = await fetch(`http://127.0.0.1:${port}/live/session/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authData.token}`,
      },
      body: JSON.stringify({ projectId: 'proj-1' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.token);
  });
});
