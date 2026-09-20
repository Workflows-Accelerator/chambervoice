import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRoster,
  renderRosterForPrompt,
  rosterEntryForTool,
  searchRoster,
  worktreeLabel,
  ROSTER_LIMIT,
} from '../service/main.js';

const NOW = 1_800_000_000_000;

const session = (id, overrides = {}) => ({
  id,
  title: overrides.title ?? `session ${id}`,
  directory: overrides.directory ?? '/workspace/opencode-config',
  projectId: 'proj',
  parentId: null,
  createdAt: overrides.createdAt ?? NOW - 3_600_000,
  updatedAt: overrides.updatedAt ?? NOW - 60_000,
  agent: 'solo',
});

describe('Voice roster', () => {
  test('marks a working session as active with zero idle time', () => {
    const roster = buildRoster({
      sessions: [session('a')],
      activity: { a: 'busy' },
      now: NOW,
    });

    assert.equal(roster[0].working, true);
    assert.equal(roster[0].blocked, false);
    // A session doing work is not idle, whatever its last write says.
    assert.equal(roster[0].idleMs, 0);
  });

  test('marks waiting states as blocked', () => {
    const roster = buildRoster({
      sessions: [session('a'), session('b')],
      activity: { a: 'waiting-permission', b: 'waiting-question' },
      now: NOW,
    });

    assert.equal(roster.every((entry) => entry.blocked), true);
  });

  test('orders blocked first, then working, then idle by recency', () => {
    const roster = buildRoster({
      sessions: [
        session('idle-old', { updatedAt: NOW - 900_000 }),
        session('working', { updatedAt: NOW - 30_000 }),
        session('idle-new', { updatedAt: NOW - 10_000 }),
        session('blocked', { updatedAt: NOW - 800_000 }),
      ],
      activity: { working: 'busy', blocked: 'waiting-permission' },
      now: NOW,
    });

    assert.deepEqual(
      roster.map((entry) => entry.id),
      ['blocked', 'working', 'idle-new', 'idle-old'],
    );
  });

  /**
   * A blocked session goes stale precisely because it is blocked, so trimming
   * by recency would hide the one thing the user most needs to hear.
   */
  test('never trims a blocked session out of the roster', () => {
    const sessions = [];
    const activity = {};
    for (let i = 0; i < 40; i++) {
      sessions.push(session(`recent-${i}`, { updatedAt: NOW - i * 1000 }));
    }
    sessions.push(session('forgotten', { updatedAt: NOW - 99_000_000 }));
    activity.forgotten = 'waiting-question';

    const roster = buildRoster({ sessions, activity, now: NOW, limit: 20 });

    assert.ok(roster.some((entry) => entry.id === 'forgotten'), 'blocked session must survive trimming');
    assert.equal(roster[0].id, 'forgotten');
  });

  test('respects the roster limit for unblocked sessions', () => {
    const sessions = [];
    for (let i = 0; i < 50; i++) sessions.push(session(`s-${i}`, { updatedAt: NOW - i * 1000 }));

    const roster = buildRoster({ sessions, activity: {}, now: NOW, limit: 20 });
    assert.equal(roster.length, 20);
    assert.equal(roster[0].id, 's-0');
  });

  test('default roster limit is twenty', () => {
    assert.equal(ROSTER_LIMIT, 20);
  });

  test('treats an unknown activity as neither working nor blocked', () => {
    const roster = buildRoster({ sessions: [session('a')], activity: {}, now: NOW });
    assert.equal(roster[0].activity, 'unknown');
    assert.equal(roster[0].working, false);
    assert.equal(roster[0].blocked, false);
  });

  describe('worktree labelling', () => {
    test('returns null for a session in the project root', () => {
      assert.equal(worktreeLabel('/workspace/opencode-config', '/workspace/opencode-config'), null);
    });

    test('names the leaf directory of a worktree checkout', () => {
      assert.equal(
        worktreeLabel('/workspace/.local/share/opencode/worktree/abc/ravi-dev-feature', '/workspace/opencode-config'),
        'ravi-dev-feature',
      );
    });

    test('returns null when there is no directory', () => {
      assert.equal(worktreeLabel(null, '/workspace'), null);
    });
  });

  describe('prompt rendering', () => {
    test('renders one compact line per session with a counted header', () => {
      const roster = buildRoster({
        sessions: [session('a', { title: 'Fix auth' }), session('b', { title: 'Docs pass' })],
        activity: { a: 'busy', b: 'idle' },
        now: NOW,
      });
      const text = renderRosterForPrompt(roster);

      assert.ok(text.includes('2 session(s) in view: 1 working, 0 needing you.'));
      assert.ok(text.includes('"Fix auth"'));
      assert.ok(text.includes('working'));
      assert.equal(text.split('\n').length, 3);
    });

    test('leads a blocked session with NEEDS YOU', () => {
      const roster = buildRoster({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'waiting-permission' },
        now: NOW,
      });

      assert.ok(renderRosterForPrompt(roster).includes('NEEDS YOU (waiting-permission)'));
    });

    test('states plainly when there is nothing open', () => {
      assert.equal(renderRosterForPrompt([]), 'No sessions are currently open in this project.');
    });

    /**
     * The roster rides on every turn of a live call, so its size is a running
     * cost rather than a one-off.
     */
    test('stays compact with a full roster', () => {
      const sessions = [];
      for (let i = 0; i < 20; i++) sessions.push(session(`ses_abcdefghij${i}`, { title: `Task number ${i}` }));
      const text = renderRosterForPrompt(buildRoster({ sessions, activity: {}, now: NOW }));

      assert.ok(text.length < 2000, `roster block was ${text.length} chars`);
    });
  });

  describe('tool shaping', () => {
    test('pre-formats durations into speakable phrases', () => {
      const [entry] = buildRoster({
        sessions: [session('a', { updatedAt: NOW - 300_000 })],
        activity: {},
        now: NOW,
      });
      const shaped = rosterEntryForTool(entry);

      assert.equal(typeof shaped.lastActive, 'string');
      assert.equal(typeof shaped.runningSince, 'string');
      assert.equal(shaped.needsYou, false);
    });

    test('reports a working session as active now', () => {
      const [entry] = buildRoster({ sessions: [session('a')], activity: { a: 'busy' }, now: NOW });
      assert.equal(rosterEntryForTool(entry).lastActive, 'active now');
    });
  });

  describe('search', () => {
    const roster = () =>
      buildRoster({
        sessions: [
          session('a', { title: 'Fix auth flow' }),
          session('b', { title: 'Mobile voice redesign' }),
          session('c', { title: 'Docs', directory: '/workspace/.local/share/opencode/worktree/x/feat-docs' }),
        ],
        activity: { a: 'busy', b: 'waiting-question' },
        now: NOW,
      });

    test('matches on title text, case insensitively', () => {
      const found = searchRoster(roster(), { query: 'VOICE' });
      assert.equal(found.length, 1);
      assert.equal(found[0].id, 'b');
    });

    test('matches on session id', () => {
      assert.equal(searchRoster(roster(), { query: 'c' }).length >= 1, true);
    });

    test('filters by working state', () => {
      const found = searchRoster(roster(), { state: 'working' });
      assert.deepEqual(found.map((e) => e.id), ['a']);
    });

    test('filters by blocked state', () => {
      const found = searchRoster(roster(), { state: 'blocked' });
      assert.deepEqual(found.map((e) => e.id), ['b']);
    });

    test('filters by idle state', () => {
      const found = searchRoster(roster(), { state: 'idle' });
      assert.deepEqual(found.map((e) => e.id), ['c']);
    });

    test('filters by worktree name', () => {
      const found = searchRoster(roster(), { worktree: 'feat-docs' });
      assert.deepEqual(found.map((e) => e.id), ['c']);
    });

    test('returns everything when unfiltered', () => {
      assert.equal(searchRoster(roster(), {}).length, 3);
    });

    test('caps the result count', () => {
      assert.equal(searchRoster(roster(), { limit: 2 }).length, 2);
    });
  });
});
