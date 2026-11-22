/**
 * The shipped frame: the committed `panel/main.js`, in a `node:vm` context, with
 * a fake host on the other side of the SDK's own postMessage protocol and the
 * real service handler behind `service-request`.
 *
 * What this layer adds over `panel-service.test.js`: the real page. The other
 * file loads `panel/session.ts` into this process, which proves the controller
 * but says nothing about the bundle that ships, the markup binding, or what the
 * frame does when its tab is hidden and when it is destroyed. Here the artefact
 * under `panel/main.js` runs, so a `0.0.0` version define, a stale bundle or a
 * view that writes the wrong element is a failure.
 *
 * The fake host is deliberately strict: any message type it does not implement
 * throws, and `unknown` must stay empty. That is the SDK 2.7.2 form of "the
 * frame must not touch an undeclared host member" — the host surface is the
 * wire, not a global.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeHost } from './helpers/frame.js';
import { HOST_THEMES } from './helpers/host-theme.js';
import { bootService, fakeProvider, pcm, tick } from './helpers/inprocess.js';
import { loadPanelBundle } from './helpers/load-panel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The shipped markup, for assertions about reading order and live regions. */
const markup = fs.readFileSync(path.join(HERE, '..', 'panel', 'index.html'), 'utf8');

const { formatUsageCost } = await loadPanelBundle();

const settle = () => tick(6);

/** Boot a frame with the real service behind it and wait for its first attach. */
async function bootFrame(options = {}) {
  const provider = options.provider ?? fakeProvider();
  const service = await bootService({
    provider,
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
  });
  const host = makeHost({
    service,
    directory: options.directory ?? '/workspace/code/demo',
    reducedMotion: options.reducedMotion === true,
    theme: options.theme ?? 'dark',
  });
  host.start();
  await settle();
  return { provider, service, host };
}

describe('the shipped panel bundle in a frame', () => {
  test('initialises against the declared host surface and the real service', async (t) => {
    const { service, host } = await bootFrame();
    t.after(() => host.dispose());

    assert.deepEqual(host.unknown, [], 'no undeclared host call');
    const initTypes = [...new Set(host.posts.map((message) => message.type))].sort();
    for (const type of initTypes) {
      assert.ok(
        ['hello', 'workspace-read', 'workspace-subscribe', 'service-request', 'storage'].includes(type),
        `init touched only declared host members, saw ${type}`,
      );
    }

    // attach landed, with the version the build injected — not 0.0.0.
    const attach = service.requests.find(
      (request) => request.body?.action === 'attach-confirmed',
    );
    assert.ok(attach, 'the frame attached');
    assert.equal(attach.body.payload.appVersion, '2.1.0');
    assert.equal(attach.body.payload.scopeConfirmation, 'scope-confirmation.v1');
    assert.equal(attach.body.payload.toolSettlement, 'tool-settlement.v1');
    assert.match(attach.body.payload.panelId, /^panel-/);
    assert.equal(service.server.presence.has(attach.body.payload.panelId), true);

    // …and one `/status`, exactly as §11 C2 item 2 orders it.
    assert.equal(service.requests.filter((request) => request.path === '/status').length, 1);
    assert.equal(host.dom.element('statusText').textContent, 'Disconnected');
    assert.equal(host.dom.element('connectLabel').textContent, 'Call');
    assert.equal(host.dom.element('btnConnect').disabled, false, 'a configured provider is offered');
  });

  test('paints the host theme it is given, in both modes', async (t) => {
    for (const mode of ['light', 'dark']) {
      const { host } = await bootFrame({ theme: mode });
      t.after(() => host.dispose());

      const root = host.dom.document.documentElement;
      assert.equal(root.dataset.ocTheme, mode, `data-oc-theme is ${mode}`);
      assert.equal(root.dataset.ocSurface, 'panel');
      assert.equal(root.style.colorScheme, mode, 'the root declares the host colour scheme');
      assert.equal(
        root.style['--primary'],
        HOST_THEMES[mode].tokens.primary,
        `--primary is the host accent in ${mode}`,
      );
      assert.equal(
        root.style['--interactive-focus-ring'],
        HOST_THEMES[mode].tokens.focus,
        `--interactive-focus-ring is the host ring in ${mode}`,
      );
      assert.equal(root.style.color, HOST_THEMES[mode].tokens.foreground);
      assert.equal(root.style['--surface-background'], HOST_THEMES[mode].tokens.background);
    }
  });

  test('a second ready repaints the theme without booting a second window', async (t) => {
    const { host, service } = await bootFrame({ theme: 'dark' });
    t.after(() => host.dispose());

    const attaches = () =>
      service.requests.filter((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attaches().length, 1, 'the first ready attached once');
    const panelId = attaches()[0].body.payload.panelId;
    const statusReads = () => service.requests.filter((request) => request.path === '/status').length;
    assert.equal(statusReads(), 1, 'the first boot did one /status');
    const subscriptions = () => host.typesOf('workspace-subscribe').length;
    assert.equal(subscriptions(), 1, 'one roster subscription');

    // A repaint during a call must not rewrite either status line.
    host.dom.element('voiceStatusText').textContent = 'Listening.';
    host.dom.element('liveStatus').textContent = 'Listening.';

    // The host republishes `ready` on a theme change; this one switches mode.
    host.sendReady({ theme: HOST_THEMES.light });
    await settle();
    await settle();

    assert.equal(attaches().length, 1, 'the second ready did not attach again');
    assert.equal(
      attaches()[0].body.payload.panelId,
      panelId,
      'the window kept the panel id it was given',
    );
    assert.equal(service.server.presence.has(panelId), true, 'the service still has this window present');
    assert.equal(statusReads(), 1, 'no second attach means no second status read');
    assert.equal(subscriptions(), 1, 'the roster subscription was not duplicated');
    assert.equal(
      host.dom.document.documentElement.dataset.ocTheme,
      'light',
      'the second ready still repainted the host theme',
    );
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Listening.', 'the repaint left the visible status alone');
    assert.equal(host.dom.element('liveStatus').textContent, 'Listening.', 'the repaint left the live region alone');
  });

  test('the first view is the orb, with secondary surfaces closed', async (t) => {
    const { host } = await bootFrame();
    t.after(() => host.dispose());

    assert.ok(host.dom.element('orbCanvas').context, 'the orb canvas received a 2D context');
    assert.equal(host.dom.element('transcriptSheet').hidden, true, 'the transcript is closed');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'settings are closed');
    assert.equal(host.dom.element('usageStrip').hidden, true, 'usage is not a first-view dashboard');
    assert.equal(host.dom.element('btnMute').hidden, true, 'no mute control before a call');
    assert.equal(host.dom.element('btnStopAudio').hidden, true, 'no stop control before a call');

    host.dom.element('btnTranscript').onclick();
    assert.equal(host.dom.element('transcriptSheet').hidden, false, 'the transcript opens on demand');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'only one sheet is open');
    assert.equal(
      host.dom.element('btnTranscript').getAttribute('aria-expanded'),
      'true',
      'the trigger reports its expanded state',
    );

    host.dom.element('btnCloseTranscript').onclick();
    assert.equal(host.dom.element('transcriptSheet').hidden, true, 'the transcript closes');
    assert.equal(host.dom.element('btnTranscript').getAttribute('aria-expanded'), 'false');

    host.dom.element('btnSettings').onclick();
    assert.equal(host.dom.element('settingsDrawer').hidden, false, 'settings open on demand');
    assert.equal(host.dom.element('btnSettings').getAttribute('aria-expanded'), 'true');
    host.dom.element('btnCloseSettings').onclick();
    assert.equal(host.dom.element('settingsDrawer').hidden, true);
  });

  test('the orb palette derives from the host accent at boot and after a theme repaint', async (t) => {
    const { host } = await bootFrame({ theme: 'dark', reducedMotion: true });
    t.after(() => host.dispose());

    const canvas = host.dom.element('orbCanvas');
    const expectedShadow = (mode) => {
      const value = HOST_THEMES[mode].tokens.primary.replace('#', '');
      const n = Number.parseInt(value, 16);
      // `accentPalettes`' idle `c2` is the accent mixed 40 % toward black.
      const c2 = [
        Math.round(((n >> 16) & 255) * 0.6),
        Math.round(((n >> 8) & 255) * 0.6),
        Math.round((n & 255) * 0.6),
      ];
      return `rgba(${c2[0]},${c2[1]},${c2[2]},0.25)`;
    };

    assert.equal(canvas.context.shadowColor, expectedShadow('dark'), 'boot uses the dark host accent');

    host.sendReady({ theme: HOST_THEMES.light });
    await settle();
    await settle();

    assert.equal(canvas.context.shadowColor, expectedShadow('light'), 'the repaint rebuilt the palette from the light accent');
  });

  test('a status poll cannot rewrite the provider or the key in an open setup sheet', async (t) => {
    const { host, service } = await bootFrame({ theme: 'dark' });
    t.after(() => host.dispose());

    host.dom.element('btnSettings').onclick();
    const select = host.dom.element('settingProvider');
    select.value = 'openai-realtime';
    select.dispatchEvent({ type: 'change' });
    host.dom.element('settingKey').value = 'openai-key-typed-by-user';
    assert.equal(host.dom.element('settingKeyLabel').textContent, 'OpenAI API key');

    // The service is still configured for Gemini, so this is exactly the poll
    // that used to reset the select and relabel the field mid-paste.
    const statusPoll = host.intervals.find((entry) => entry.ms === 15_000);
    assert.ok(statusPoll, 'the 15 s status timer is registered');
    statusPoll.fn();
    await settle();
    await settle();

    assert.equal(select.value, 'openai-realtime', 'the poll did not overwrite the user’s provider');
    assert.equal(host.dom.element('settingKeyLabel').textContent, 'OpenAI API key', 'the label still names OpenAI');
    assert.equal(
      host.dom.element('settingKey').value,
      'openai-key-typed-by-user',
      'the key typed for OpenAI is still in its field',
    );

    host.dom.element('btnSaveSettings').onclick();
    await settle();
    await settle();
    const saved = service.requests.filter((entry) => entry.body?.action === 'config').at(-1);
    assert.equal(saved.body.payload.provider, 'openai-realtime', 'Save posts the provider the user saw');
  });

  test('first run with no key opens setup and never asks for the microphone', async (t) => {
    const { host } = await bootFrame({ apiKey: null });
    t.after(() => host.dispose());

    const microphoneOpens = host.typesOf('microphone-open').length;
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'setup starts closed');
    host.dom.element('btnConnect').onclick();
    await settle();
    await settle();

    assert.equal(host.dom.element('settingsDrawer').hidden, false, 'Connect opens the setup sheet');
    assert.equal(host.typesOf('microphone-open').length, microphoneOpens, 'no microphone prompt without a key');
  });

  test('hiding the tab keeps the call; pagehide releases the microphone exactly once', async (t) => {
    const { service, host } = await bootFrame();
    t.after(() => host.dispose());

    // The attach reply carries a provider, so Connect becomes available.
    const connect = host.dom.element('btnConnect');
    assert.equal(connect.disabled, false, 'a provider is configured');
    connect.onclick();
    await settle();

    assert.equal(host.typesOf('microphone-open').length, 1, 'the click opened the host microphone');
    assert.ok(service.provider, 'the service dialled the fake adapter');
    assert.equal(service.server.call.phase, 'ready');
    assert.equal(connect.onclick !== null, true);
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
    assert.equal(host.dom.element('btnMute').hidden, false, 'Mute is available during a call');
    assert.equal(host.dom.element('btnConnect').className, 'pill-btn danger', 'hang-up is the danger action');
    assert.equal(host.dom.document.body.classList.contains('in-call'), true, 'the call state is on the body');

    // A hidden tab is not a hang-up (§R2 B4 / §13.2 amendment 4): the only
    // terminal dispose is `pagehide`.
    host.dom.document.hidden = true;
    host.dom.document.visibilityState = 'hidden';
    host.dispatch('visibilitychange');
    await settle();

    assert.equal(host.typesOf('microphone-close').length, 0, 'a hidden tab keeps the microphone');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up', 'the call survives');
    assert.equal(service.server.call.phase, 'ready', 'the service still holds the call');
    assert.equal(
      service.requests.some((request) => request.body?.action === 'disconnect'),
      false,
      'nothing was hung up',
    );

    host.dispatch('pagehide');
    await settle();

    assert.equal(host.typesOf('microphone-close').length, 1, 'exactly one microphone-close');
    assert.equal(host.dom.element('btnConnect').disabled, true, 'a dead frame offers nothing');

    // A second pagehide must not close the microphone a second time.
    host.dispatch('pagehide');
    await settle();
    assert.equal(host.typesOf('microphone-close').length, 1);
  });

  test('the price the frame paints is the one the panel formats', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    const cases = [
      {
        usage: {
          inputTextTokens: 0,
          inputAudioTokens: 0,
          outputTextTokens: 0,
          outputAudioTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          durationMs: 0,
        },
        expected: '—',
      },
      {
        usage: {
          inputTextTokens: 100,
          inputAudioTokens: 0,
          outputTextTokens: 0,
          outputAudioTokens: 0,
          totalTokens: 100,
          costUsd: 0,
          durationMs: 1_000,
        },
        expected: 'Not priced',
      },
      {
        usage: {
          inputTextTokens: 100,
          inputAudioTokens: 900,
          outputTextTokens: 0,
          outputAudioTokens: 0,
          totalTokens: 1_000,
          costUsd: 0.0456,
          durationMs: 2_000,
        },
        expected: '$0.0456',
      },
      {
        usage: {
          inputTextTokens: 100,
          inputAudioTokens: 900,
          outputTextTokens: 0,
          outputAudioTokens: 0,
          totalTokens: 1_000,
          costUsd: 0.0456,
          durationMs: 2_000,
          breakdown: { asrSeconds: 3 },
        },
        expected: '$0.0456 voice only',
      },
    ];

    for (const { usage, expected } of cases) {
      provider.emit('usage', usage);
      await settle();
      assert.equal(formatUsageCost(usage), expected);
      // The HUD carries the sentence, the badge carries the same figure with the
      // `$` split into its own glyph next to it (`panel/main.ts:280-302`).
      assert.equal(host.dom.element('hudCostTotal').textContent, expected);
      assert.equal(host.dom.element('costBadgeValue').textContent, expected.replace(/^\$/, ''));
    }
  });

  test('an assistant audio record reaches the frame’s own player at its own rate', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    const before = host.audio.buffers.length;
    provider.emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 'turn-a' });
    await settle();

    const buffers = host.audio.buffers.slice(before);
    assert.equal(buffers.length, 1, 'one audio record, one buffer');
    assert.equal(buffers[0].sampleRate, 24_000, 'played at the provider’s own rate');
    assert.equal(buffers[0].length, 240);
    assert.equal(host.unknown.length, 0);
  });

  test('a terminal provider close ends the call once and offers Call again', async (t) => {
    const provider = fakeProvider();
    const { service, host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');

    const disconnectsBefore = service.requests.filter(
      (request) => request.body?.action === 'disconnect',
    ).length;

    provider.emit('closed', { code: 1000, reason: 'provider ended the call', willReconnect: false });
    await settle();
    await settle();

    // The frame's own context, not the single-call view: with per-window calls
    // the compatibility accessor would read null even while this frame's call
    // was still live, so it cannot prove anything here.
    const panelId = service.requests.find((request) => request.body?.action === 'attach-confirmed')
      .body.payload.panelId;
    const own = service.server.byOwner.get(panelId);
    assert.ok(own, 'the frame still owns a context');
    assert.equal(own.call.callId, null, 'the frame’s own call is gone');
    assert.equal(own.call.phase, 'closed');
    assert.equal(own.provider, null, 'the frame’s adapter was released');
    assert.equal(host.dom.element('connectLabel').textContent, 'Call', 'Call is offered again');
    assert.equal(host.dom.element('btnConnect').className, 'pill-btn primary');
    assert.equal(host.dom.element('btnMute').hidden, true, 'mic controls are gone');
    assert.equal(host.dom.element('settingProvider').disabled, false, 'settings are unlocked');
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Microphone is off.');
    assert.equal(host.dom.document.body.classList.contains('in-call'), false);
    assert.equal(host.typesOf('microphone-close').length, 1, 'the microphone was released');
    assert.equal(
      service.requests.filter((request) => request.body?.action === 'disconnect').length,
      disconnectsBefore,
      'a terminal close is not followed by a redundant disconnect',
    );
    assert.equal(host.dom.element('noticeLine').hidden, false, 'the end of the call is visible');
    assert.match(host.dom.element('noticeLine').textContent, /call ended/i);
    assert.equal(host.unknown.length, 0);
  });

  test('a provider close that reconnects keeps the call and never tears it down', async (t) => {
    const provider = fakeProvider();
    const { service, host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();
    const callId = service.server.call.callId;

    provider.emit('closed', { code: 1006, reason: 'socket lost', willReconnect: true });
    await settle();
    await settle();

    assert.equal(service.server.call.callId, callId, 'the service still owns the call');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
    assert.equal(host.typesOf('microphone-close').length, 0, 'the microphone stayed open');
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection lost.');
    assert.equal(host.dom.element('noticeLine').hidden, false);
    assert.match(host.dom.element('noticeLine').textContent, /Reconnecting/);

    provider.emit('ready', { provider: 'gemini-live', model: 'harness-model', voice: null });
    await settle();

    assert.equal(host.dom.element('voiceStatusText').textContent, 'Listening.');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
    assert.equal(host.dom.element('noticeLine').hidden, true, 'the recovery clears the notice');
  });

  test('Settings is a keyboard-contained modal that returns focus to its trigger', async (t) => {
    const { host } = await bootFrame();
    t.after(() => host.dispose());
    const trigger = host.dom.element('btnSettings');
    const sheet = host.dom.element('settingsDrawer');
    const close = host.dom.element('btnCloseSettings');

    trigger.focus();
    trigger.onclick();

    assert.equal(sheet.hidden, false);
    assert.equal(host.dom.document.activeElement, host.dom.element('settingProvider'), 'focus moved inside');
    assert.equal(host.dom.element('pageTopbar').getAttribute('inert'), '');
    assert.equal(host.dom.element('pageStage').getAttribute('inert'), '');
    assert.equal(host.dom.element('pageTopbar').getAttribute('aria-hidden'), 'true');
    assert.equal(sheet.getAttribute('aria-hidden'), null, 'the open sheet stays available');

    // Tab from the last control wraps to the first, Shift+Tab the other way.
    host.dom.element('btnSaveSettings').focus();
    host.dispatchDocument('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(host.dom.document.activeElement, close);
    host.dispatchDocument('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(host.dom.document.activeElement, host.dom.element('btnSaveSettings'));

    host.dispatchDocument('keydown', { key: 'Escape' });
    assert.equal(sheet.hidden, true);
    assert.equal(host.dom.document.activeElement, trigger, 'focus returned to the trigger');
    assert.equal(host.dom.element('pageStage').getAttribute('inert'), null);

    // The microphone is reachable again once the modal is gone.
    host.dom.element('btnConnect').focus();
    assert.equal(host.dom.document.activeElement, host.dom.element('btnConnect'));
    assert.equal(host.dom.element('btnConnect').disabled, false);
  });

  test('locked Settings keeps focus inside and still restores it on Escape', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    const trigger = host.dom.element('btnSettings');
    const sheet = host.dom.element('settingsDrawer');
    const close = host.dom.element('btnCloseSettings');
    trigger.focus();
    trigger.onclick();

    assert.equal(sheet.hidden, false);
    assert.equal(host.dom.element('settingProvider').disabled, true);
    assert.equal(host.dom.document.activeElement, close, 'a disabled field is never the focus target');
    assert.ok(sheet.contains(host.dom.document.activeElement), 'focus is inside the dialog');

    host.dispatchDocument('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(host.dom.document.activeElement, close, 'the only enabled control holds the loop');

    host.dispatchDocument('keydown', { key: 'Escape' });
    assert.equal(sheet.hidden, true);
    assert.equal(host.dom.document.activeElement, trigger);

    const mute = host.dom.element('btnMute');
    mute.focus();
    assert.equal(host.dom.document.activeElement, mute, 'the in-call controls are reachable again');
    assert.equal(mute.disabled, false);
    assert.equal(host.dom.element('pageStage').getAttribute('inert'), null);
  });

  test('reduced motion draws one static frame per state change and ignores levels', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider, reducedMotion: true });
    t.after(() => host.dispose());
    const canvas = host.dom.element('orbCanvas');

    assert.equal(host.pendingFrames(), 0, 'no animation loop is scheduled');
    assert.ok(canvas.drawCount >= 1, 'the initial state was painted');
    const bootDraws = canvas.drawCount;
    host.flushFrames(4);
    assert.equal(canvas.drawCount, bootDraws, 'nothing redraws on its own');

    host.dom.element('btnConnect').onclick();
    await settle();
    const afterConnect = canvas.drawCount;
    assert.ok(afterConnect > bootDraws, 'connecting and ready still paint');

    provider.emit('audio', { pcmBase64: pcm(240, 0.6), sampleRate: 24_000, turnId: 'turn-rm' });
    await settle();
    const afterFirstAudio = canvas.drawCount;
    assert.equal(afterFirstAudio, afterConnect + 1, 'the speaking state painted once');

    for (let i = 0; i < 4; i += 1) {
      provider.emit('audio', { pcmBase64: pcm(240, 0.9), sampleRate: 24_000, turnId: 'turn-rm' });
    }
    await settle();
    assert.equal(canvas.drawCount, afterFirstAudio, 'audio levels do not drive redraws');
  });

  test('a runtime reduced-motion change starts and stops the loop', async (t) => {
    const { host } = await bootFrame({ reducedMotion: true });
    t.after(() => host.dispose());
    const canvas = host.dom.element('orbCanvas');
    const before = canvas.drawCount;

    host.setReducedMotion(false);
    assert.equal(host.pendingFrames(), 1, 'the loop resumes');
    host.flushFrames(3);
    assert.equal(canvas.drawCount, before + 3);

    host.setReducedMotion(true);
    assert.equal(host.pendingFrames(), 0, 'the loop stops');
    const atReduce = canvas.drawCount;
    host.flushFrames(3);
    assert.equal(canvas.drawCount, atReduce, 'no frame survives the switch');

    host.setReducedMotion(false);
    host.flushFrames(2);
    assert.equal(canvas.drawCount, atReduce + 2, 'turning motion back on resumes it');
  });

  test('one announced status, an accurate mute action, and Stop reply before Hang up', async (t) => {
    const { host } = await bootFrame();
    t.after(() => host.dispose());

    const badgeTag = markup.match(/<div id="statusBadge"[^>]*>/)?.[0] ?? '';
    assert.doesNotMatch(badgeTag, /role=|aria-live=/, 'the badge is visual only');
    assert.match(badgeTag, /aria-hidden="true"/);

    // Exactly one live region, and it is outside the stage the sheets make
    // inert. The visible sentence is decoration for sighted users.
    const liveTags = markup.match(/role="status"/g) ?? [];
    assert.equal(liveTags.length, 1, 'one role=status in the shipped markup');
    const liveTag = markup.match(/<p id="liveStatus"[^>]*>/)?.[0] ?? '';
    assert.match(liveTag, /aria-live="polite"/);
    const stageClose = markup.indexOf('</main>');
    assert.ok(markup.indexOf('id="liveStatus"') > stageClose, 'the live region is outside #pageStage');
    const visibleTag = markup.match(/<p id="voiceStatusText"[^>]*>/)?.[0] ?? '';
    assert.match(visibleTag, /aria-hidden="true"/, 'the visible line is not a second announcement');
    assert.doesNotMatch(visibleTag, /role=|aria-live=/);
    const noticeTag = markup.match(/<p id="noticeLine"[^>]*>/)?.[0] ?? '';
    assert.ok(noticeTag, 'the notice line is in the shipped markup');
    assert.doesNotMatch(noticeTag, /role=|aria-live=/, 'the notice is not a second live region');

    host.dom.element('btnConnect').onclick();
    await settle();

    assert.equal(host.dom.element('voiceStatusText').textContent, 'Listening.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Listening.');
    assert.doesNotMatch(host.dom.element('voiceStatusText').textContent, /Speak, or type below/);

    const mute = host.dom.element('btnMute');
    const label = host.dom.element('muteLabel');
    assert.equal(label.textContent, 'Mute');
    assert.equal(mute.getAttribute('aria-label'), 'Mute microphone');
    assert.equal(mute.getAttribute('aria-pressed'), null, 'the action name carries the state');
    mute.onclick();
    await settle();
    assert.equal(label.textContent, 'Unmute');
    assert.equal(mute.getAttribute('aria-label'), 'Unmute microphone');
    assert.equal(mute.title, 'Unmute microphone');
    assert.equal(mute.getAttribute('aria-pressed'), null);
    mute.onclick();
    await settle();
    assert.equal(label.textContent, 'Mute');
    assert.equal(mute.getAttribute('aria-label'), 'Mute microphone');

    // DOM order is the 360 px reading order: the non-destructive Stop reply
    // sits above the call-ending action.
    const stopIndex = markup.indexOf('id="btnStopAudio"');
    const connectIndex = markup.indexOf('id="btnConnect"');
    assert.ok(stopIndex > 0 && connectIndex > stopIndex, 'Stop reply precedes Hang up');
    assert.doesNotMatch(
      markup.slice(stopIndex, connectIndex),
      /danger/,
      'Stop reply is not styled as the destructive action',
    );
  });

  test('a reply ending during a degraded call keeps the connection sentence and notice', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();
    const callId = host.dom.element('connectLabel').textContent;
    assert.equal(callId, 'Hang up');

    // The assistant is speaking when the provider reports a retryable failure.
    provider.emit('audio', { pcmBase64: pcm(240, 0.6), sampleRate: 24_000, turnId: 'turn-degraded' });
    await settle();
    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'synthetic degradation',
      retryable: true,
    });
    await settle();

    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('noticeLine').hidden, false);
    assert.match(host.dom.element('noticeLine').textContent, /Audio may be interrupted/);

    // The reply's audio ends while the call is still degraded. That is not a
    // recovery, so neither the sentence nor the notice may move.
    provider.emit('interrupted', { source: 'provider', atMs: 1 });
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('noticeLine').hidden, false, 'the actionable notice survives');
  });

  test('a reply ending during a reconnect keeps Connection lost', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    provider.emit('audio', { pcmBase64: pcm(240, 0.6), sampleRate: 24_000, turnId: 'turn-reconnect' });
    await settle();
    provider.emit('closed', { code: 1006, reason: 'synthetic socket loss', willReconnect: true });
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection lost.');

    provider.emit('interrupted', { source: 'provider', atMs: 1 });
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection lost.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection lost.');
    assert.equal(host.dom.element('noticeLine').hidden, false);
    assert.match(host.dom.element('noticeLine').textContent, /Reconnecting/);
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');

    // A mute during the reconnect is refused by a service that has no open
    // call to change. That refusal is not a new condition and must not replace
    // the reconnecting sentence or clear its notice.
    host.dom.element('btnMute').onclick();
    await settle();
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection lost.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection lost.');
    assert.equal(host.dom.element('muteLabel').textContent, 'Mute');
    assert.equal(host.dom.element('btnMute').getAttribute('aria-pressed'), null);
    assert.match(host.dom.element('noticeLine').textContent, /Reconnecting/);
  });

  test('unmuting during a degraded call does not claim the call is listening', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'synthetic degradation',
      retryable: true,
    });
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');

    host.dom.element('btnMute').onclick();
    await settle();
    assert.equal(host.dom.element('muteLabel').textContent, 'Unmute');
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');

    host.dom.element('btnMute').onclick();
    await settle();
    assert.equal(host.dom.element('muteLabel').textContent, 'Mute');
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection degraded.');
  });

  test('a log-only degradation still announces the degraded state', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();
    assert.equal(host.dom.element('liveStatus').textContent, 'Listening.');

    // TOOL_TIMEOUT is a log-only failure: it gets a notice, not a status
    // headline. The call is degraded all the same, and the one live region has
    // to say so.
    provider.emit('error', { code: 'TOOL_TIMEOUT', message: 'synthetic timeout', retryable: false });
    await settle();
    assert.equal(host.dom.element('liveStatus').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Connection degraded.');
    assert.equal(host.dom.element('noticeLine').hidden, false, 'the condition is visible');
  });

  test('an authoritative recovery clears the notice and restores Listening', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'synthetic degradation',
      retryable: true,
    });
    await settle();
    assert.equal(host.dom.element('noticeLine').hidden, false);

    provider.emit('ready', { provider: 'gemini-live', model: 'harness-model', voice: null });
    await settle();
    assert.equal(host.dom.element('voiceStatusText').textContent, 'Listening.');
    assert.equal(host.dom.element('liveStatus').textContent, 'Listening.');
    assert.equal(host.dom.element('noticeLine').hidden, true, 'recovery clears the condition');
    assert.equal(host.dom.element('noticeLine').textContent, '');
  });

  test('the live region keeps announcing while a sheet makes the page inert', async (t) => {
    const provider = fakeProvider();
    const { host } = await bootFrame({ provider });
    t.after(() => host.dispose());
    host.dom.element('btnConnect').onclick();
    await settle();

    host.dom.element('btnTranscript').onclick();
    assert.equal(host.dom.element('transcriptSheet').hidden, false);
    assert.equal(host.dom.element('pageStage').getAttribute('inert'), '');
    assert.equal(host.dom.element('liveStatus').getAttribute('inert'), null);
    assert.equal(host.dom.element('liveStatus').getAttribute('aria-hidden'), null);

    provider.emit('closed', { code: 1000, reason: 'synthetic terminal close', willReconnect: false });
    await settle();
    await settle();
    assert.equal(host.dom.element('liveStatus').textContent, 'Microphone is off.');
    assert.equal(host.dom.element('connectLabel').textContent, 'Call');
    assert.equal(host.dom.element('transcriptSheet').hidden, false, 'the sheet is not torn down');
  });

  test('the first ready paints the host tokens for both themes', async (t) => {
    for (const theme of ['dark', 'light']) {
      const { host } = await bootFrame({ theme });
      const root = host.dom.document.documentElement;
      assert.equal(root.dataset.ocTheme, theme, `the ${theme} theme is on the root`);
      assert.equal(root.style.colorScheme, theme);
      for (const [token, key] of [
        ['--surface-background', 'background'],
        ['--surface-foreground', 'foreground'],
        ['--primary', 'primary'],
        ['--primary-foreground', 'primaryForeground'],
        ['--interactive-focus-ring', 'focus'],
      ]) {
        assert.equal(
          root.style[token],
          HOST_THEMES[theme].tokens[key],
          `${token} carries the host's ${theme} value`,
        );
      }
      await host.dispose();
    }
    t.diagnostic('both themes mount and paint without an undeclared host call');
  });
});
