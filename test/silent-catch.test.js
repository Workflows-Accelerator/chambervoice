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
 *
 * What this file can see is narrow and it says so: a catch with an empty body,
 * and a catch whose body only names or discards the caught error. A body that
 * quietly does nothing with the failure (`busy = false;`) passes — that is a
 * cleanup, not a swallow this scan can call wrong. It does not prove every
 * catch logs.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serviceDir = path.join(root, 'service');

/** Files where a transport or parsing failure must not be swallowed without trace. */
const TRANSPORT_FILES = new Set([
  path.join('service', 'server.ts'),
  path.join('service', 'host.ts'),
  path.join('service', 'providers', 'gemini.ts'),
  path.join('service', 'providers', 'openai.ts'),
  path.join('service', 'providers', 'composed', 'index.ts'),
]);

/** Every `.ts` under `dir`, recursively. */
function typescriptFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return typescriptFiles(abs);
    return entry.name.endsWith('.ts') ? [abs] : [];
  });
}

/**
 * Catches that swallow without trace, each as `{ line, body }`.
 *
 * Two shapes qualify, and the second is the one a "no bare `catch {}`" regex
 * cannot see:
 *
 *   - an empty body with no comment saying why silence is right;
 *   - a body whose only statement is the caught binding (`error;`) or a discard
 *     of it (`void error;`).
 *
 * A comment inside an empty body is the documented exemption, and a body that
 * does anything else — logs, throws, returns a fallback, updates state — is not
 * this scan's business.
 */
function swallowingCatches(src) {
  const found = [];
  const opener = /\bcatch\s*(?:\([^)]*\))?\s*\{/g;
  let match;
  while ((match = opener.exec(src)) !== null) {
    // Brace-match the body rather than trusting a single-line regex: the
    // swallow that mattered sat on three lines.
    let i = opener.lastIndex;
    let depth = 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      i += 1;
    }
    const raw = src.slice(opener.lastIndex, i - 1);
    const stripped = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const parameter = /^catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(match[0])?.[1] ?? null;
    const discardsOnly =
      parameter !== null && (stripped === `${parameter};` || stripped === `void ${parameter};`);
    const emptySilently = stripped === '' && !/\/\*|\/\//.test(raw);
    if (discardsOnly || emptySilently) {
      found.push({
        line: src.slice(0, match.index).split('\n').length,
        body: raw.replace(/\s+/g, ' ').trim().slice(0, 60),
      });
    }
  }
  return found;
}

describe('silent catch blocks are discoverable', () => {
  test('service files carry no catch that swallows its error without trace', () => {
    const offenders = [];

    // `service/providers/**` included: the hole this scan was written for sat
    // in `providers/openai.ts`, one directory below the old `readdirSync`.
    for (const abs of typescriptFiles(serviceDir)) {
      const src = fs.readFileSync(abs, 'utf8');
      for (const hit of swallowingCatches(src)) {
        offenders.push(`${path.relative(root, abs)}:${hit.line}  ${hit.body}`);
      }
    }

    assert.deepEqual(
      offenders,
      [],
      'these catch blocks swallow everything. Either log the failure (logger.debug for ' +
        `transport, logger.warn for optional config) or cite why silence is correct:\n${offenders.join('\n')}`
    );
  });

  test('transport files carry no bare catch and no catch that only discards its error', () => {
    for (const rel of TRANSPORT_FILES) {
      const abs = path.join(root, rel);
      // A list that silently skips missing files is how this case became
      // vacuous: four names pointed at files the v2 rewrite deleted, so the loop
      // asserted over an empty set. The transports are named explicitly; a
      // rename must fail here rather than shrink the coverage.
      assert.ok(fs.existsSync(abs), `${rel} is a live transport; the list has rotted`);
      const offenders = swallowingCatches(fs.readFileSync(abs, 'utf8')).map(
        (hit) => `${rel}:${hit.line}  ${hit.body}`
      );
      assert.deepEqual(
        offenders,
        [],
        `${rel} still has a catch that swallows a transport failure without a trace`
      );
    }
  });
});
