import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import { LiveSessionTokens, LIVE_TOKEN_TTL_MS } from '../service/main.js';
import { renderLivePage } from '../service/main.js';
import { ChamberVoiceLiveServer } from '../service/main.js';

describe('LiveSessionTokens', () => {
  test('mints a high-entropy token', () => {
    const tokens = new LiveSessionTokens();
    const entry = tokens.mint();
    assert.match(entry.token, /^[0-9a-f]{64}$/);
  });

  test('redeems a valid token exactly once', () => {
    const tokens = new LiveSessionTokens();
    const { token } = tokens.mint();
    assert.equal(tokens.redeem(token).ok, true);

    const second = tokens.redeem(token);
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'already-redeemed');
  });

  test('rejects an unknown token', () => {
    const tokens = new LiveSessionTokens();
    tokens.mint();
    const result = tokens.redeem('f'.repeat(64));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'unknown');
  });

  test('rejects an empty token', () => {
    const tokens = new LiveSessionTokens();
    tokens.mint();
    assert.equal(tokens.redeem('').ok, false);
  });

  test('stays valid for two hours, so a long call can reconnect', () => {
    assert.equal(LIVE_TOKEN_TTL_MS, 2 * 60 * 60 * 1000);

    let now = 1_000_000;
    const tokens = new LiveSessionTokens({ now: () => now });
    const { token } = tokens.mint();
    assert.equal(tokens.redeem(token).ok, true);

    // Ninety minutes into a call, a dropped socket must be able to reconnect.
    now += 90 * 60 * 1000;
    assert.equal(tokens.verify(token).ok, true);

    // Past two hours the unused link stops working.
    now += 31 * 60 * 1000;
    assert.equal(tokens.verify(token).ok, false);
  });

  test('rejects a token past its expiry', () => {
    let now = 1_000_000;
    const tokens = new LiveSessionTokens({ ttlMs: 1000, now: () => now });
    const { token } = tokens.mint();
    now += 1001;
    const result = tokens.redeem(token);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'expired');
  });

  test('verify does not consume the token', () => {
    const tokens = new LiveSessionTokens();
    const { token } = tokens.mint();
    assert.equal(tokens.verify(token).ok, true);
    assert.equal(tokens.verify(token).ok, true);
    assert.equal(tokens.redeem(token).ok, true);
  });

  test('minting a new token invalidates the previous one', () => {
    const tokens = new LiveSessionTokens();
    const first = tokens.mint();
    tokens.mint();
    assert.equal(tokens.redeem(first.token).ok, false);
    assert.equal(tokens.activeCount(), 1);
  });

  test('revokeAll clears outstanding tokens', () => {
    const tokens = new LiveSessionTokens();
    const { token } = tokens.mint();
    tokens.revokeAll();
    assert.equal(tokens.redeem(token).ok, false);
    assert.equal(tokens.activeCount(), 0);
  });
});

describe('renderLivePage', () => {
  test('embeds the token and streams at 16kHz', () => {
    const html = renderLivePage({ token: 'abc123' });
    assert.match(html, /var TOKEN = 'abc123'/);
    assert.match(html, /TARGET_RATE = 16000/);
    assert.match(html, /getUserMedia/);
  });

  test('carries no sandbox directive that would reopen the origin bug', () => {
    const html = renderLivePage({ token: 'abc123' });
    assert.ok(!/sandbox/i.test(html), 'voice page must keep a real origin');
  });

  test('escapes a hostile token rather than breaking out of the script', () => {
    const html = renderLivePage({ token: "'; alert(1); var x='" });
    assert.ok(!html.includes("'; alert(1); var x='"));
    assert.ok(!/<\/script>/i.test(html.split('var TOKEN')[1].split('\n')[0]));
  });

  test('contains no emoji', () => {
    const html = renderLivePage({ token: 'abc123' });
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html));
  });
});

describe('ChamberVoiceLiveServer', () => {
  let server;
  let port;
  let received;
  let linkChanges;

  before(async () => {
    received = [];
    linkChanges = [];
    server = new ChamberVoiceLiveServer({
      port: 0,
      host: '127.0.0.1',
      onAudioChunk: (chunk) => received.push(chunk),
      onLinkChange: (linked) => linkChanges.push(linked),
    });
    port = await server.start();
  });

  after(async () => {
    if (server) await server.stop();
  });

  test('serves the voice page for a freshly minted token', async () => {
    const { path } = server.mintSessionPath();
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    const body = await res.text();
    assert.match(body, /ChamberVoice Live/);
  });

  test('refuses a token that was already opened', async () => {
    const { path } = server.mintSessionPath();
    const first = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(first.status, 200);
    const second = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(second.status, 403);
  });

  test('refuses the page without a token', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live`);
    assert.equal(res.status, 403);
  });

  test('refuses a forged token', async () => {
    server.mintSessionPath();
    const res = await fetch(`http://127.0.0.1:${port}/live?token=${'a'.repeat(64)}`);
    assert.equal(res.status, 403);
  });

  test('returns 404 for unknown paths', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/secrets`);
    assert.equal(res.status, 404);
  });

  test('rejects a WebSocket upgrade with a bad token', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/live/ws?token=${'b'.repeat(64)}`);
    const error = await new Promise((resolve) => {
      socket.on('error', resolve);
      socket.on('open', () => resolve(null));
    });
    assert.ok(error, 'upgrade should fail');
  });

  test('accepts audio over the WebSocket and forwards PCM chunks', async () => {
    const { token } = server.mintSessionPath();
    await fetch(`http://127.0.0.1:${port}/live?token=${token}`);

    const socket = new WebSocket(`ws://127.0.0.1:${port}/live/ws?token=${token}`);
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });

    assert.equal(server.isLinked(), true);

    const before = received.length;
    socket.send(JSON.stringify({ type: 'audioInput', pcmBase64: 'AAECAwQF' }));

    await new Promise((resolve) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (received.length > before || Date.now() - started > 2000) {
          clearInterval(poll);
          resolve();
        }
      }, 10);
    });

    assert.equal(received[received.length - 1], 'AAECAwQF');

    socket.close();
    await new Promise((resolve) => socket.on('close', resolve));
  });

  test('ignores malformed frames without dropping the socket', async () => {
    const { token } = server.mintSessionPath();
    await fetch(`http://127.0.0.1:${port}/live?token=${token}`);

    const socket = new WebSocket(`ws://127.0.0.1:${port}/live/ws?token=${token}`);
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });

    const before = received.length;
    socket.send('not json at all');
    socket.send(JSON.stringify({ type: 'audioInput' }));
    socket.send(JSON.stringify({ type: 'other', pcmBase64: 'AAAA' }));

    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(received.length, before);
    assert.equal(socket.readyState, WebSocket.OPEN);

    socket.close();
    await new Promise((resolve) => socket.on('close', resolve));
  });

  test('health endpoint reports the live surface', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.surface, 'live');
  });

  test('serves /live/worklet.js with application/javascript', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/worklet.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/javascript/);
    const body = await res.text();
    assert.match(body, /chambervoice-capture/);
  });

  test('serves /live/silence.wav with audio/wav for iOS background audio', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/silence.wav`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /audio\/wav/);
    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(buffer.toString('utf8', 0, 4), 'RIFF');
    assert.equal(buffer.toString('utf8', 8, 12), 'WAVE');
  });

  test('CSP allows self scripts, workers, and media sources', async () => {
    const { path } = server.mintSessionPath();
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src[^;]*'self'/);
    assert.match(csp, /worker-src[^;]*'self'/);
    assert.match(csp, /media-src[^;]*'self'/);
  });
});
