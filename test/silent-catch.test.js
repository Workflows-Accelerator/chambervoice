/**
 * Swallowed errors must not be silent.
 *
 * ~26 catch blocks used to end in nothing (`catch {}`). Two distinct reasons
 * hide under that:
 *
 * 1. Legit fallback - "optional file is unreadable, use the default". Fine,
 *    and it stays, but a corrupt-but-present file is worth knowing about.
 * 2. Transport/send failures - a heartbeat that never reaches a closing socket,
 *    a session row that fails to parse. Silence here is how a dropped call
 *    becomes "it just went quiet, no logs".
 *
 * Anything in the second class now logs at debug, which the logger redacts.
 * Class 1 logs only when something actually threw, never for a missing file.
 * The helper makes the distinction mechanical so it holds as the codebase
 * grows.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serviceDir = path.join(root, 'service');

/** Files where transport or parsing failures must be logged. */
const TRANSPORT_FILES = new Set([
  path.join('service', 'live-server.ts'),
  path.join('service', 'gemini-live.ts'),
  path.join('service', 'session-reader.ts'),
  serviceLogger(),
]);

function serviceLogger() {
  return path.join('service', 'host-client.ts');
}

describe('silent catch blocks are discoverable', () => {
  test('service files carry no empty catch that also has no logging', () => {
    const offenders = [];

    for (const file of fs.readdirSync(path.join(root, 'service'))) {
      if (!file.endsWith('.ts')) continue;
      const src = fs.readFileSync(path.join(root, 'service', file), 'utf8');
      const lines = src.split('\n');

      lines.forEach((line, i) => {
        if (!/catch\s*\{\s*\}/.test(line)) return;
        // An inline catch {} on a best-effort send is acceptable ONLY when it
        // sits inside an expression, where logging is impossible anyway.
        const inline = /try\s*\{.*\}\s*catch\s*\{\}/.test(line);
        if (inline) return;

        offenders.push(`${file}:${i + 1}`);
      });
    }

    assert.deepEqual(
      offenders,
      [],
      'these catch blocks swallow everything. Either log the failure (logger.debug for ' +
        `transport, logger.warn for optional config) or cite why silence is correct:\n${offenders.join('\n')}`
    );
  });

  test('transport catches log the failure they swallow', () => {
    for (const rel of TRANSPORT_FILES) {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) continue;
      const src = fs.readFileSync(abs, 'utf8');
      // Every remaining bare catch in these files must be inline best-effort.
      const bare = [...src.matchAll(/^[^}]*\bcatch\s*\{\s*\}/gm)].filter(
        (m) => !/try\s*\{.*catch\s*\{/.test(m[0])
      );
      assert.deepEqual(
        bare.map((m) => m[0].trim().slice(0, 60)),
        [],
        `${rel} still has a bare swallowing catch on a transport path`
      );
    }
  });
});
