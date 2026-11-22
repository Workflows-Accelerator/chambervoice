import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSource } from './helpers/load.js';

const {
  ChamberVoiceLogger,
  sanitizeLogValue,
  getLogger,
  setLogger,
  resolveDataDir,
  REDACTED,
  LOG_MAX_FILES,
} = await loadSource('service/logger.ts');

describe('ChamberVoice logger', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-log-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const readLines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

  test('writes one JSON record per event', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.info('call.start', { model: 'models/gemini-3.8-live' });
    logger.error('call.failed', { reason: 'socket closed' });

    const lines = readLines(logger.getFilePath());
    assert.equal(lines.length, 2);
    assert.equal(lines[0].event, 'call.start');
    assert.equal(lines[0].level, 'info');
    assert.equal(lines[0].data.model, 'models/gemini-3.8-live');
    assert.equal(lines[1].level, 'error');
  });

  test('drops records below the configured level', () => {
    const logger = new ChamberVoiceLogger({ dir, level: 'warn' });
    logger.debug('noise');
    logger.info('also noise');
    logger.warn('kept');

    const lines = readLines(logger.getFilePath());
    assert.equal(lines.length, 1);
    assert.equal(lines[0].event, 'kept');
  });

  /**
   * The log is meant to be readable by an agent or pasted into a chat while
   * debugging a call, so a leaked Gemini key would travel far.
   */
  test('redacts secrets by key name at any depth', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.info('config', {
      model: 'gemini',
      apiKey: 'AIzaSyREAL',
      nested: { authorization: 'Bearer abc', token: 't', safe: 'keep' },
    });

    const [record] = readLines(logger.getFilePath());
    assert.equal(record.data.apiKey, REDACTED);
    assert.equal(record.data.nested.authorization, REDACTED);
    assert.equal(record.data.nested.token, REDACTED);
    assert.equal(record.data.nested.safe, 'keep');
    assert.equal(record.data.model, 'gemini');
    assert.ok(!fs.readFileSync(logger.getFilePath(), 'utf8').includes('AIzaSyREAL'));
  });

  test('does not redact token metrics such as promptTokens or tokenCount', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.info('usage.report', {
      promptTokens: 4500,
      candidatesTokens: 250,
      totalTokens: 4750,
      savedTokens: 1200,
      promptTokenCount: 4500,
      candidatesTokenCount: 250,
    });

    const [record] = readLines(logger.getFilePath());
    assert.equal(record.data.promptTokens, 4500);
    assert.equal(record.data.candidatesTokens, 250);
    assert.equal(record.data.totalTokens, 4750);
    assert.equal(record.data.savedTokens, 1200);
    assert.equal(record.data.promptTokenCount, 4500);
    assert.equal(record.data.candidatesTokenCount, 250);
  });

  /**
   * Raw PCM would exhaust the retention budget within one call while telling
   * us nothing a byte count does not.
   */
  test('replaces audio payloads with a size summary', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.info('audio.in', { pcmBase64: 'A'.repeat(5000), audioChunks: ['a', 'b', 'c'] });

    const [record] = readLines(logger.getFilePath());
    assert.equal(record.data.pcmBase64, '[5000 b64 chars]');
    assert.equal(record.data.audioChunks, '[3 chunks]');
    assert.ok(fs.statSync(logger.getFilePath()).size < 1000);
  });

  test('truncates long strings instead of writing them whole', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.info('transcript', { text: 'x'.repeat(2000) });

    const [record] = readLines(logger.getFilePath());
    assert.ok(record.data.text.length < 700);
    assert.ok(record.data.text.includes('+1400 chars'));
  });

  test('rotates when the size cap is passed and keeps total bytes bounded', () => {
    const logger = new ChamberVoiceLogger({ dir, maxBytes: 512, maxFiles: 3 });
    for (let i = 0; i < 200; i++) {
      logger.info('tick', { index: i, filler: 'y'.repeat(100) });
    }

    const files = fs.readdirSync(dir).filter((f) => f.startsWith('chambervoice.log'));
    assert.ok(files.length <= 3, `expected at most 3 files, saw ${files.length}`);

    const total = files.reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0);
    // Cap is a soft ceiling: one record may complete past the boundary.
    assert.ok(total <= 512 * 3 + 1024, `total ${total} exceeded the bounded budget`);
  });

  test('keeps the newest records after rotation', () => {
    const logger = new ChamberVoiceLogger({ dir, maxBytes: 400, maxFiles: 3 });
    for (let i = 0; i < 100; i++) logger.info('tick', { index: i });

    const current = readLines(logger.getFilePath());
    const last = current[current.length - 1];
    assert.equal(last.data.index, 99);
  });

  test('tail returns the most recent lines oldest first', () => {
    const logger = new ChamberVoiceLogger({ dir });
    for (let i = 0; i < 10; i++) logger.info('tick', { index: i });

    const tail = logger.tail(3).map((line) => JSON.parse(line));
    assert.equal(tail.length, 3);
    assert.equal(tail[0].data.index, 7);
    assert.equal(tail[2].data.index, 9);
  });

  test('survives an unserializable payload without throwing', () => {
    const logger = new ChamberVoiceLogger({ dir });
    const cyclic = { name: 'loop' };
    cyclic.self = cyclic;

    assert.doesNotThrow(() => logger.info('cycle', cyclic));
    const lines = readLines(logger.getFilePath());
    assert.equal(lines.length, 1);
    assert.equal(lines[0].event, 'cycle');
  });

  /**
   * A read-only or full disk must degrade to silence: the call matters more
   * than the record of it.
   */
  test('disables itself instead of throwing when the directory is unusable', () => {
    // A plain file where the log directory should be: mkdir fails with ENOTDIR
    // on every platform and privilege level, unlike a permission-based path
    // which root would simply be allowed to create.
    const blocker = path.join(dir, 'blocked');
    fs.writeFileSync(blocker, 'not a directory');

    const logger = new ChamberVoiceLogger({ dir: path.join(blocker, 'chambervoice') });
    assert.equal(logger.isEnabled(), false);
    assert.doesNotThrow(() => logger.info('ignored'));
    assert.deepEqual(logger.tail(10), []);
    assert.deepEqual(logger.listFiles(), []);
  });

  test('listFiles reports every retained file with its size', () => {
    const logger = new ChamberVoiceLogger({ dir, maxBytes: 300, maxFiles: 3 });
    for (let i = 0; i < 60; i++) logger.info('tick', { index: i });

    const files = logger.listFiles();
    assert.ok(files.length >= 2);
    for (const file of files) {
      assert.ok(file.name.startsWith('chambervoice.log'));
      assert.equal(typeof file.bytes, 'number');
    }
  });

  test('default retention is bounded to five files', () => {
    assert.equal(LOG_MAX_FILES, 5);
  });

  /**
   * A test that builds a server without redirecting the logger must not append
   * synthetic events to the real call log. That file is the one someone reads
   * to find out what went wrong during an actual call, and a rule enforced only
   * by remembering it in each new test file will eventually be missed.
   */
  test('the shared logger writes to a temp directory during a test run', () => {
    setLogger(null);
    const shared = getLogger();
    const dataDirLog = path.join(resolveDataDir(), 'logs', 'chambervoice');

    assert.ok(
      shared.getFilePath().startsWith(os.tmpdir()),
      `test-run logger must stay in the temp directory, got ${shared.getFilePath()}`,
    );
    assert.ok(
      !shared.getFilePath().startsWith(dataDirLog),
      'test-run logger must never target the production log directory',
    );
    setLogger(null);
  });

  test('sanitize does not mutate the caller payload', () => {
    const original = { apiKey: 'secret-value', nested: { token: 'abc' } };
    const cleaned = sanitizeLogValue(original);

    assert.equal(original.apiKey, 'secret-value');
    assert.equal(original.nested.token, 'abc');
    assert.equal(cleaned.apiKey, REDACTED);
  });

  test('serializes Error objects with a trimmed stack', () => {
    const logger = new ChamberVoiceLogger({ dir });
    logger.error('boom', { err: new Error('gemini socket closed') });

    const [record] = readLines(logger.getFilePath());
    assert.equal(record.data.err.message, 'gemini socket closed');
    assert.ok(record.data.err.stack.split('\n').length <= 4);
  });
});
