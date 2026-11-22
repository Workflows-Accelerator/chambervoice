/**
 * The time formatters the panel and the roster use.
 *
 * `SessionReader` is gone: v2 reads a session's state through the host API
 * (`service/host.ts`) instead of opening OpenCode's SQLite file behind its
 * back. The formatters it lived beside survive in `shared/duration.ts`, so the
 * assertions about the words the user reads are kept.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './helpers/load.js';

const { formatDurationHuman, formatRelativeTime, formatRunningSince, formatLastActive } =
  await loadSource('shared/duration.ts');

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
