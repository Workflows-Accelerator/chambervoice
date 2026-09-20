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
      listTasks: async () => ({
        enabled: true,
        repo: 'test/repo',
        tasks: [{ number: 1, title: 'Fix auth', state: 'open', labels: ['bug'] }],
      }),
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

  test('GET /live/tasks returns taskboard items for authenticated client', async () => {
    const authRes = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    const authData = await authRes.json();

    const res = await fetch(`http://127.0.0.1:${port}/live/tasks`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${authData.token}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.enabled, true);
    assert.equal(body.tasks?.length, 1);
    assert.equal(body.tasks[0].title, 'Fix auth');
  });

  test('renderLivePage defines full-height responsive sheet and taskSheet', () => {
    const html = renderLivePage({ token: 'test-token' });
    assert.ok(html.includes('taskSheet'), 'HTML should contain taskSheet');
    assert.ok(html.includes('height: 75vh') || html.includes('height: 75dvh'), 'Sheet must have explicit height for full opening');
  });

  test('renderLivePage includes enhanced visual mute state with mic-slash', () => {
    const html = renderLivePage({ token: 'test-token' });
    assert.ok(html.includes('mic-slash') || html.includes('line-strike'), 'Mute icon must include visual slash/strike element');
    assert.ok(html.includes('muted-active') || html.includes('cbtn.muted'), 'Mute button must have dedicated muted style state');
  });

  test('renderLivePage includes responsive error card with copy button and dismiss action', () => {
    const html = renderLivePage({ token: 'test-token' });
    assert.ok(html.includes('id="errorCard"'), 'HTML must contain errorCard element');
    assert.ok(html.includes('id="btnCopyError"'), 'HTML must contain copy error button');
    assert.ok(html.includes('id="btnDismissError"'), 'HTML must contain dismiss error button');
    assert.ok(html.includes('.error-card {'), 'CSS must define error-card layout');
    assert.ok(html.includes('.error-card.visible'), 'CSS must define visible state for error-card');
  });
});
