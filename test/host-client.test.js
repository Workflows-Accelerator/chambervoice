import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { HostClient } from '../service/main.js';

describe('HostClient project and session creation', () => {
  test('listProjects fetches /api/config/settings and maps projects cleanly', async () => {
    const mockProjects = [
      { id: 'proj-1', label: 'opencode-config', path: '/workspace/opencode-config' },
      { id: 'proj-2', label: 'cmp', path: '/workspace/clients/PARRIS/cmp' },
    ];

    const requestedUrls = [];
    const fetchImpl = async (url, opts) => {
      requestedUrls.push({ url: String(url), method: opts?.method });
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/config/settings')) {
        return new Response(JSON.stringify({ projects: mockProjects }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const projects = await client.listProjects();
    assert.equal(projects.length, 2);
    assert.equal(projects[0].id, 'proj-1');
    assert.equal(projects[0].label, 'opencode-config');
    assert.equal(projects[0].path, '/workspace/opencode-config');
  });

  test('createSession calls /api/openchamber/sessions with proper payload', async () => {
    let capturedBody = null;
    let capturedMethod = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/openchamber/sessions')) {
        capturedMethod = opts?.method;
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response(
          JSON.stringify({
            sessionId: 'ses_123',
            directory: '/workspace/worktrees/feat-voice',
            worktree: { name: 'feat-voice' },
            promptDispatched: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const result = await client.createSession({
      directory: '/workspace/repo',
      projectId: 'proj-1',
      prompt: 'Implement feature',
      worktree: { name: 'feat-voice' },
      title: 'Voice: feat-voice',
    });

    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedBody.directory, '/workspace/repo');
    assert.equal(capturedBody.projectId, 'proj-1');
    assert.equal(capturedBody.prompt, 'Implement feature');
    assert.deepEqual(capturedBody.worktree, { name: 'feat-voice' });
    assert.equal(result.sessionId, 'ses_123');
    assert.equal(result.promptDispatched, true);
  });
});
