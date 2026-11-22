import test from 'node:test';
import assert from 'node:assert/strict';
import { clampStartSessionRequest } from '@openchamber/sdk';
import { loadSource } from './helpers/load.js';

const { buildStartSessionRequest } = await loadSource('shared/session-request.ts');

test('buildStartSessionRequest generates compliant StartSessionRequest', async (t) => {
  await t.test('creates valid StartSessionRequest without throwing trim() error', () => {
    const req = buildStartSessionRequest({
      branch_name: 'feat-session-metadata',
      prompt: 'Implement metadata features',
    });

    assert.ok(req.id, 'id must be non-empty');
    assert.ok(req.providerId, 'providerId must be non-empty');
    assert.ok(req.title, 'title must be non-empty');
    assert.equal(typeof req.url, 'string');
    assert.equal(req.text, 'Implement metadata features');
    assert.equal(req.worktree?.name, 'feat-session-metadata');

    // Must not throw when passed to @openchamber/sdk clampStartSessionRequest
    const clamped = clampStartSessionRequest(req);
    assert.equal(clamped.id, req.id);
    assert.equal(clamped.providerId, 'gemini-live');
  });

  await t.test('sanitizes branch names with special characters and clamps length', () => {
    const req = buildStartSessionRequest({
      branch_name: 'feat/my-branch with spaces & symbols!@#$',
      prompt: 'Test prompt',
    });

    assert.doesNotMatch(req.worktree.name, /[^a-zA-Z0-9._-]/);
    assert.ok(req.worktree.name.length <= 80);
    assert.doesNotThrow(() => clampStartSessionRequest(req));
  });

  await t.test('handles empty or missing branch name safely', () => {
    const req = buildStartSessionRequest({
      prompt: 'Test prompt',
    });

    assert.ok(req.worktree.name.length > 0);
    assert.doesNotThrow(() => clampStartSessionRequest(req));
  });

  await t.test('preserves optional base_branch and projectId when provided', () => {
    const req = buildStartSessionRequest(
      {
        branch_name: 'feature-x',
        prompt: 'Do something',
        base_branch: 'develop',
      },
      {
        projectId: 'proj-123',
      }
    );

    assert.equal(req.projectId, 'proj-123');
    assert.equal(req.worktree.baseBranch, 'develop');
    const clamped = clampStartSessionRequest(req);
    assert.equal(clamped.projectId, 'proj-123');
  });
});
