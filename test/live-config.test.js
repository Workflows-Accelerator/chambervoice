import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveLivePublicOrigin, resolveLivePort, DEFAULT_LIVE_PORT } from '../service/main.js';

/**
 * The host spawns guest services with a small environment allowlist, so
 * deployment configuration cannot arrive through the environment. These tests
 * pin the storage file as the source of truth for the voice window settings.
 */
describe('Live voice configuration', () => {
  let dataDir;
  let previousDataDir;
  let previousOrigin;
  let previousPort;

  const writeStorage = (contents) => {
    const dir = path.join(dataDir, 'guest-storage');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gemini-live.json'), JSON.stringify(contents));
  };

  beforeEach(() => {
    previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
    previousOrigin = process.env.CHAMBERVOICE_LIVE_ORIGIN;
    previousPort = process.env.CHAMBERVOICE_LIVE_PORT;

    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-cfg-'));
    process.env.OPENCHAMBER_DATA_DIR = dataDir;
    delete process.env.CHAMBERVOICE_LIVE_ORIGIN;
    delete process.env.CHAMBERVOICE_LIVE_PORT;
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;

    if (previousOrigin === undefined) delete process.env.CHAMBERVOICE_LIVE_ORIGIN;
    else process.env.CHAMBERVOICE_LIVE_ORIGIN = previousOrigin;

    if (previousPort === undefined) delete process.env.CHAMBERVOICE_LIVE_PORT;
    else process.env.CHAMBERVOICE_LIVE_PORT = previousPort;

    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test('reads the origin from extension storage', () => {
    writeStorage({ live_origin: 'https://voice.example.com' });
    assert.equal(resolveLivePublicOrigin(), 'https://voice.example.com');
  });

  test('strips a trailing slash from the configured origin', () => {
    writeStorage({ live_origin: 'https://voice.example.com/' });
    assert.equal(resolveLivePublicOrigin(), 'https://voice.example.com');
  });

  test('storage wins over the environment, which the host strips anyway', () => {
    writeStorage({ live_origin: 'https://from-storage.example.com' });
    process.env.CHAMBERVOICE_LIVE_ORIGIN = 'https://from-env.example.com';
    assert.equal(resolveLivePublicOrigin(), 'https://from-storage.example.com');
  });

  test('returns null when no origin is configured', () => {
    writeStorage({ gemini_voice: 'Puck' });
    assert.equal(resolveLivePublicOrigin(), null);
  });

  test('ignores a blank origin', () => {
    writeStorage({ live_origin: '   ' });
    assert.equal(resolveLivePublicOrigin(), null);
  });

  test('survives malformed storage', () => {
    const dir = path.join(dataDir, 'guest-storage');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gemini-live.json'), '{ not json');
    assert.equal(resolveLivePublicOrigin(), null);
    assert.equal(resolveLivePort(), DEFAULT_LIVE_PORT);
  });

  test('reads the port from storage', () => {
    writeStorage({ live_port: '3007' });
    assert.equal(resolveLivePort(), 3007);
  });

  test('falls back to the default port when unset', () => {
    writeStorage({});
    assert.equal(resolveLivePort(), DEFAULT_LIVE_PORT);
  });

  test('rejects an out-of-range port', () => {
    writeStorage({ live_port: '99999' });
    assert.equal(resolveLivePort(), DEFAULT_LIVE_PORT);
  });

  test('rejects a non-numeric port', () => {
    writeStorage({ live_port: 'not-a-port' });
    assert.equal(resolveLivePort(), DEFAULT_LIVE_PORT);
  });
});
