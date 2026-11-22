/**
 * Fixtures for serving the v2 service in a test.
 *
 * A `Host` and a provider are both interfaces, not classes: the service takes
 * them in its constructor or on the instance, so a test can hand it exactly
 * what the case needs and nothing that reaches the network.
 */

import { readFileSync } from 'node:fs';

export const TOKEN = 'test-token';

/**
 * `package.json`'s version, read from the file the shipped service reads.
 * A literal here (`1.1.0`) was a fixture the product never produced, so
 * `/health.version` was asserted against a number that could not rot with the
 * package. The helper and the assertion now move with a bump.
 */
export const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
).version;

/**
 * The boot config. `live-port`/`live-origin` are gone with the phone surface
 * (§13.2 G5); the server reads neither, so no test literal carries them.
 */
export const CONFIG = {
  port: 0,
  token: TOKEN,
  version: PACKAGE_VERSION,
};

/**
 * A `Host` wrapper with every method accounted for. The service must not call
 * `readSettings`: the integration rows are gone and setup lives in the panel.
 */
export function makeHost() {
  const calls = [];
  const unused = async (name) => {
    calls.push(name);
    throw new Error(`the fake host does not implement ${name}`);
  };
  return {
    calls,
    sessions: {
      start: () => unused('sessions.start'),
      send: () => unused('sessions.send'),
      retry: () => unused('sessions.retry'),
      status: () => unused('sessions.status'),
      lastReply: () => unused('sessions.lastReply'),
      stop: () => unused('sessions.stop'),
      answerPermission: () => unused('sessions.answerPermission'),
      answerForm: () => unused('sessions.answerForm'),
    },
    setInstructions: async () => ({ saved: true }),
    emit: async () => ({ delivered: true }),
    /** The integration rows are gone; touching Settings is a test failure. */
    readSettings: async () => {
      calls.push('readSettings');
      throw new Error('the service must not read host settings');
    },
    needsConfiguration: async () => ({ saved: true }),
    close: () => undefined,
    closed: false,
  };
}

/**
 * Puts the server in the state a completed `connect` leaves behind, without a
 * socket: an open call, an uplink cursor, and an adapter whose only real
 * behaviour is remembering what reached it. The ring starts empty so a case
 * cannot inherit a notice from the case before it.
 */
export function installFakeCall(server, overrides = {}) {
  const sent = [];
  const interrupts = [];
  const sampleRate = overrides.sampleRate ?? 16_000;
  // One call now, not the server's fields. The fixture takes the compatibility
  // context a caller that names no window reaches, because every control
  // request in these files is sent without `?panel=`. A previous case may have
  // left that context behind (the usage setter creates one), so it starts fresh
  // and with the call id this fixture's uplink bodies name.
  server.resetAnonymousContext();
  const ctx = server.anonymousContext('call-1');
  ctx.provider = {
    capabilities: {
      inputAudio: { sampleRate, channels: 1, encoding: 'pcm16' },
      outputAudio: { sampleRate: 24_000, channels: 1, encoding: 'pcm16' },
      turnDetection: 'server',
      tools: true,
      interruption: true,
    },
    sendAudio: (pcmBase64) => {
      sent.push(pcmBase64);
      return true;
    },
    interrupt: (reason) => interrupts.push(reason),
    getState: () => 'ready',
    getUsage: () => null,
    updateConfig: () => undefined,
    close: async () => undefined,
  };
  ctx.call = {
    phase: 'ready',
    callId: 'call-1',
    provider: 'gemini-live',
    model: 'models/gemini-3.8-live',
    voice: 'Puck',
    generation: 1,
    startedAt: 1,
    micGate: 'open',
    standbyDeadline: null,
    ...(overrides.call ?? {}),
  };
  ctx.uplink = {
    callId: 'call-1',
    lastAccepted: -1,
    seen: new Set(),
    finalSeen: false,
    audioForwarded: false,
  };
  ctx.events.length = 0;
  ctx.cursor = 0;
  ctx.droppedSinceBatch = 0;
  // The watermark is monotonic for a process's lifetime, and this helper
  // simulates a fresh one (it resets `cursor` too). Without this reset a case
  // that ran after any `disconnect` would inherit a watermark above the cursors
  // it builds from zero, and `truncated` would answer true for a cursor the case
  // just made.
  ctx.highestDroppedCursor = 0;
  return { sent, interrupts, ctx };
}

/** PCM16 mono, `samples` samples of silence, base64 for the wire. */
export const pcm = (samples) => Buffer.alloc(samples * 2).toString('base64');
