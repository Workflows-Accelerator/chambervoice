import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveLivePublicOrigin,
  resolveLivePort,
  resolveGeminiApiKey,
  migrateLegacyGuestStorage,
  DEFAULT_LIVE_PORT,
} from '../service/main.js';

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

  test('falls back to gemini-live.json when chambervoice.json exists but misses key', () => {
    const dir = path.join(dataDir, 'guest-storage');
    fs.mkdirSync(dir, { recursive: true });
    // Primary exists with some settings, but misses live_origin, live_port, gemini_api_key
    fs.writeFileSync(path.join(dir, 'chambervoice.json'), JSON.stringify({ gemini_model: 'models/gemini-3.8-live' }));
    // Fallback has live_origin, live_port, and gemini_api_key
    fs.writeFileSync(path.join(dir, 'gemini-live.json'), JSON.stringify({
      live_origin: 'https://fallback.example.com',
      live_port: '8477',
      gemini_api_key: 'test-fallback-key',
    }));

    assert.equal(resolveLivePublicOrigin(), 'https://fallback.example.com');
    assert.equal(resolveLivePort(), 8477);
    assert.equal(resolveGeminiApiKey(), 'test-fallback-key');
  });

  test('chambervoice.json overrides gemini-live.json when key is present in both', () => {
    const dir = path.join(dataDir, 'guest-storage');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chambervoice.json'), JSON.stringify({
      live_origin: 'https://primary.example.com',
      gemini_api_key: 'primary-key',
    }));
    fs.writeFileSync(path.join(dir, 'gemini-live.json'), JSON.stringify({
      live_origin: 'https://fallback.example.com',
      gemini_api_key: 'fallback-key',
    }));

    assert.equal(resolveLivePublicOrigin(), 'https://primary.example.com');
    assert.equal(resolveGeminiApiKey(), 'primary-key');
  });

  test('migrateLegacyGuestStorage backfills missing keys into chambervoice.json', () => {
    const dir = path.join(dataDir, 'guest-storage');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chambervoice.json'), JSON.stringify({
      gemini_model: 'models/gemini-3.8-live',
    }));
    fs.writeFileSync(path.join(dir, 'gemini-live.json'), JSON.stringify({
      gemini_api_key: 'test-migrated-key',
      host_password: 'test-password',
      live_origin: 'https://test.example.com',
    }));

    migrateLegacyGuestStorage();

    const merged = JSON.parse(fs.readFileSync(path.join(dir, 'chambervoice.json'), 'utf8'));
    assert.equal(merged.gemini_model, 'models/gemini-3.8-live');
    assert.equal(merged.gemini_api_key, 'test-migrated-key');
    assert.equal(merged.host_password, 'test-password');
    assert.equal(merged.live_origin, 'https://test.example.com');
  });
});
