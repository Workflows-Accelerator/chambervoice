import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  SessionReader,
  formatDurationHuman,
  formatRelativeTime,
  formatRunningSince,
  formatLastActive,
} from '../service/session-reader.js';

test('formatDurationHuman and relative time formatters', () => {
  assert.equal(formatDurationHuman(0), 'just now');
  assert.equal(formatDurationHuman(30_000), '30s');
  assert.equal(formatDurationHuman(120_000), '2m');
  assert.equal(formatDurationHuman(3_600_000), '1h');
  assert.equal(formatDurationHuman(3_660_000), '1h 1m');
  assert.equal(formatDurationHuman(86_400_000), '1d');
  assert.equal(formatDurationHuman(null), 'unknown');
  assert.equal(formatDurationHuman(undefined), 'unknown');

  // Relative time: formatRelativeTime
  assert.equal(formatRelativeTime(0), 'just now');
  assert.equal(formatRelativeTime(3_000), 'just now');
  assert.equal(formatRelativeTime(45_000), '45 seconds ago');
  assert.equal(formatRelativeTime(60_000), '1 minute ago');
  assert.equal(formatRelativeTime(300_000), '5 minutes ago');
  assert.equal(formatRelativeTime(3_600_000), '1 hour ago');
  assert.equal(formatRelativeTime(7_200_000), '2 hours ago');
  assert.equal(formatRelativeTime(86_400_000), '1 day ago');
  assert.equal(formatRelativeTime(172_800_000), '2 days ago');
  assert.equal(formatRelativeTime(null), 'unknown');

  // formatRunningSince
  assert.equal(formatRunningSince(0), 'running since just now');
  assert.equal(formatRunningSince(120_000), 'running since 2 minutes ago');
  assert.equal(formatRunningSince(3_600_000), 'running since 1 hour ago');
  assert.equal(formatRunningSince(7_200_000), 'running since 2 hours ago');
  assert.equal(formatRunningSince(86_400_000), 'running since 1 day ago');
  assert.equal(formatRunningSince(null), 'unknown');

  // formatLastActive
  assert.equal(formatLastActive(0), 'last active just now');
  assert.equal(formatLastActive(120_000), 'last active 2 minutes ago');
  assert.equal(formatLastActive(3_600_000), 'last active 1 hour ago');
  assert.equal(formatLastActive(86_400_000), 'last active 1 day ago');
  assert.equal(formatLastActive(null), 'unknown');
});

test('SessionReader retrieves metadata and last message from SQLite database', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-test-db-'));
  const dbPath = path.join(tmpDir, 'test-opencode.db');

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      directory TEXT
    );
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE part (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      data TEXT NOT NULL
    );
  `);

  const now = Date.now();
  const created = now - 600_000; // 10 minutes ago
  const updated = now - 120_000; // 2 minutes ago

  db.prepare(`
    INSERT INTO session (id, title, time_created, time_updated, directory)
    VALUES (?, ?, ?, ?, ?)
  `).run('ses_test_1', 'Fix login bug', created, updated, '/workspace/my-app');

  // Insert messages
  db.prepare(`
    INSERT INTO message (id, session_id, time_created, data)
    VALUES (?, ?, ?, ?)
  `).run('msg_1', 'ses_test_1', created, JSON.stringify({ role: 'user' }));

  db.prepare(`
    INSERT INTO part (id, message_id, session_id, data)
    VALUES (?, ?, ?, ?)
  `).run('part_1', 'msg_1', 'ses_test_1', JSON.stringify({ type: 'text', text: 'Please fix the auth flow.' }));

  db.prepare(`
    INSERT INTO message (id, session_id, time_created, data)
    VALUES (?, ?, ?, ?)
  `).run('msg_2', 'ses_test_1', updated, JSON.stringify({ role: 'assistant' }));

  db.prepare(`
    INSERT INTO part (id, message_id, session_id, data)
    VALUES (?, ?, ?, ?)
  `).run('part_2', 'msg_2', 'ses_test_1', JSON.stringify({ type: 'text', text: 'I fixed the auth token refresh handler.' }));

  db.close();

  const reader = new SessionReader({ dbPath });

  const details = reader.getSessionDetails('ses_test_1');
  assert.ok(details, 'Details should be returned');
  assert.equal(details.id, 'ses_test_1');
  assert.equal(details.title, 'Fix login bug');
  assert.equal(details.messageCount, 2);
  assert.ok(details.runningDurationMs >= 590_000);
  assert.ok(details.idleDurationMs >= 110_000);
  assert.equal(details.runningDuration, '10m');
  assert.equal(details.idleDuration, '2m');
  assert.equal(details.runningSince, 'running since 10 minutes ago');
  assert.equal(details.lastActive, 'last active 2 minutes ago');
  assert.ok(details.lastMessage, 'Last message must exist');
  assert.equal(details.lastMessage.role, 'assistant');
  assert.equal(details.lastMessage.text, 'I fixed the auth token refresh handler.');
  assert.equal(details.lastMessage.relativeTime, '2 minutes ago');

  const missing = reader.getSessionDetails('ses_non_existent');
  assert.equal(missing, null);

  // Clean up
  reader.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
