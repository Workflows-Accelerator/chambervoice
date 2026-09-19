import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { SessionReader, formatDurationHuman } from '../service/session-reader.js';

test('formatDurationHuman formats milliseconds correctly', () => {
  assert.equal(formatDurationHuman(0), 'just now');
  assert.equal(formatDurationHuman(30_000), '30s');
  assert.equal(formatDurationHuman(120_000), '2m');
  assert.equal(formatDurationHuman(3_600_000), '1h');
  assert.equal(formatDurationHuman(3_660_000), '1h 1m');
  assert.equal(formatDurationHuman(86_400_000), '1d');
  assert.equal(formatDurationHuman(null), 'unknown');
  assert.equal(formatDurationHuman(undefined), 'unknown');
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
  assert.ok(details.lastMessage, 'Last message must exist');
  assert.equal(details.lastMessage.role, 'assistant');
  assert.equal(details.lastMessage.text, 'I fixed the auth token refresh handler.');

  const missing = reader.getSessionDetails('ses_non_existent');
  assert.equal(missing, null);

  // Clean up
  reader.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
