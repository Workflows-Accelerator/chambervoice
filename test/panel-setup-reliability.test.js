/**
 * Three setup interleavings that were reproduced before this wave.
 *
 * 1. A `/status` reply computed before Save but delivered after it used to put
 *    the old provider back into the form when the sheet closed.
 * 2. A surviving panel after a service restart used the panel's stored key as
 *    proof the service had one, opened the microphone, and was then refused
 *    with `MISSING_KEY`.
 * 3. A host failure while clearing the setup badge turned a successful Save
 *    into a 500 after the config and key were already applied.
 *
 * The tests use synthetic keys and local fakes only.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeHost } from './helpers/frame.js';
import { loadPanelBundle } from './helpers/load-panel.js';
import {
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  tick,
} from './helpers/inprocess.js';

const { CallSession, PanelApi, PANEL_COPY } = await loadPanelBundle();

const DIRECTORY = '/workspace/code/demo';
const GEMINI_KEY = 'synthetic-gemini-key-A';
const OPENAI_KEY = 'synthetic-openai-key-B';

const settle = () => tick(6);

function startPanel(service, { stored = new Map(), microphone = makeMicHandle(), storageGet } = {}) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const playback = makePlayback();
  const opened = [];
  let micOpens = 0;

  const api = new PanelApi(service.transport({}));
  const session = new CallSession({
    api,
    view,
    openMicrophone: async () => {
      micOpens += 1;
      return microphone.handle;
    },
    storage: {
      get: async (key) => (storageGet ? storageGet(key, stored) : stored.get(key)),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    openSession: async (sessionId) => {
      opened.push(sessionId);
    },
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    panelId: 'panel-a',
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
    onDispose: () => {},
  });

  return {
    session,
    view,
    opened,
    get micOpens() {
      return micOpens;
    },
  };
}

function storedSetup(provider, model, voice = null) {
  const stored = new Map();
  stored.set('chambervoice.config', { provider, model, voice });
  return stored;
}

describe('a late status reply cannot regress saved setup', () => {
  test('closing the sheet keeps the provider the user saved', async (t) => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const host = makeHost({ service, directory: DIRECTORY, reducedMotion: true, theme: 'dark' });
    t.after(() => host.dispose());
    host.start();
    await settle();

    // Park exactly one status reply: the snapshot is taken now, the delivery
    // happens after Save.
    const original = service.request.bind(service);
    let holdNextStatus = false;
    const held = [];
    service.request = (call) => {
      if (holdNextStatus && call.method === 'GET' && call.path === '/status') {
        holdNextStatus = false;
        const pending = original(call);
        return new Promise((resolve, reject) => {
          held.push(() => pending.then(resolve, reject));
        });
      }
      return original(call);
    };

    host.dom.element('btnSettings').onclick();
    const select = host.dom.element('settingProvider');
    select.value = 'openai-realtime';
    select.dispatchEvent({ type: 'change' });
    host.dom.element('settingKey').value = OPENAI_KEY;
    host.dom.element('settingModel').value = 'gpt-realtime';

    holdNextStatus = true;
    const statusPoll = host.intervals.find((entry) => entry.ms === 15_000);
    assert.ok(statusPoll, 'the 15 s status timer is registered');
    statusPoll.fn();
    await settle();
    assert.equal(held.length, 1, 'the poll reply is parked mid-flight');

    host.dom.element('btnSaveSettings').onclick();
    await settle();
    await settle();

    const saved = service.requests.filter((entry) => entry.body?.action === 'config').at(-1);
    assert.equal(saved.body.payload.provider, 'openai-realtime');
    assert.equal(service.server.panelConfig.provider, 'openai-realtime', 'the service saved OpenAI');

    // The stale reply lands now, still describing the pre-Save Gemini config.
    held[0]();
    await settle();
    await settle();

    host.dom.element('btnCloseSettings').onclick();
    await settle();

    assert.equal(select.value, 'openai-realtime', 'closing the sheet keeps the provider the user saved');
    assert.equal(
      host.dom.element('settingModel').value,
      'gpt-realtime',
      'the model field keeps the saved value too',
    );
  });
});

describe('a surviving panel restores its key before the microphone', () => {
  test('a restarted service receives the stored key and the call starts', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    stored.set('key:gemini-live', GEMINI_KEY);

    const provider = fakeProvider();
    const service = await bootService({ provider, apiKey: GEMINI_KEY });
    const panel = startPanel(service, { stored });
    await panel.session.start(DIRECTORY);
    await settle();

    // The service process restarts: its in-memory keys are gone, this frame
    // survives, and its next status read says no key is present.
    service.server.panelKeys['gemini-live'] = null;
    service.server.refreshKeyState();
    await panel.session.refreshStatus();
    await settle();
    assert.equal(panel.session.keys?.['gemini-live'], false, 'the panel sees an empty service');

    const before = panel.micOpens;
    const configsBefore = service.requests.filter((entry) => entry.body?.action === 'config').length;
    await panel.session.connect();
    await settle();

    assert.equal(panel.micOpens - before, 1, 'the microphone is opened once, after restoration');
    assert.equal(service.server.panelKeys['gemini-live'], GEMINI_KEY, 'the service holds the stored key again');
    assert.equal(panel.session.isConnected, true);
    assert.equal(service.server.call.phase, 'ready');

    const restored = service.requests.filter((entry) => entry.body?.action === 'config').at(-1);
    assert.equal(restored.body.payload.apiKey, GEMINI_KEY, 'the durable key was what the panel sent');
    assert.equal(
      service.requests.filter((entry) => entry.body?.action === 'config').length,
      configsBefore + 1,
      'one restore write, no repeat on every connect',
    );

    panel.session.dispose();
  });

  test('with no stored key setup opens and the microphone is untouched', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');

    const service = await bootService({ provider: fakeProvider(), apiKey: GEMINI_KEY });
    const panel = startPanel(service, { stored });
    await panel.session.start(DIRECTORY);
    await settle();

    service.server.panelKeys['gemini-live'] = null;
    service.server.refreshKeyState();
    await panel.session.refreshStatus();
    await settle();

    const before = panel.micOpens;
    const connectsBefore = service.requests.filter(
      (entry) => entry.body?.action === 'connect-confirmed',
    ).length;
    await panel.session.connect();
    await settle();

    assert.equal(panel.micOpens - before, 0, 'no microphone prompt without a restorable key');
    assert.equal(
      service.requests.filter((entry) => entry.body?.action === 'connect-confirmed').length,
      connectsBefore,
      'no keyless connect reached the service',
    );
    assert.equal(panel.view.calls.some((call) => call.name === 'showProviderPicker'), true);

    panel.session.dispose();
  });
});

describe('a failed setup-badge clear does not fail a saved config', () => {
  test('the config and key stay applied, and the log carries no secret', async () => {
    const warnings = [];
    const log = {
      info() {},
      debug() {},
      warn(message, detail) {
        warnings.push({ message, detail });
      },
      error() {},
      tail: () => [],
      listFiles: () => [],
      getFilePath: () => '/tmp/chambervoice-setup-reliability.log',
      isEnabled: () => false,
    };
    const service = await bootService({ provider: null, log });
    service.host.needsConfiguration = async () => {
      throw new Error(`HOST_CLOSED while holding ${GEMINI_KEY}`);
    };

    const answer = await service.request({
      method: 'POST',
      path: '/control',
      body: {
        v: 2,
        action: 'config',
        payload: {
          provider: 'gemini-live',
          model: 'models/gemini-3.8-live',
          voice: null,
          apiKey: GEMINI_KEY,
        },
      },
    });

    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.body.ok, true);
    assert.equal(service.server.panelConfig.provider, 'gemini-live');
    assert.equal(service.server.panelKeys['gemini-live'], GEMINI_KEY);

    const badgeWarnings = warnings.filter((entry) => entry.message === 'config.badge_clear_failed');
    assert.equal(badgeWarnings.length, 1, 'the failure is logged, once');
    assert.equal(badgeWarnings[0].detail, undefined, 'no exception payload is attached');
    assert.equal(
      JSON.stringify(warnings).includes(GEMINI_KEY),
      false,
      'the synthetic key never reaches the log',
    );
    assert.equal(answer.text.includes(GEMINI_KEY), false, 'the reply echoes no key');
  });
});

function withDeadline(promise, label, ms = 1_000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The action of a control call, whether the body arrives as an object or JSON text. */
function controlAction(call) {
  if (call.method !== 'POST' || call.path !== '/control') return null;
  if (typeof call.body === 'string') {
    try {
      return JSON.parse(call.body).action ?? null;
    } catch {
      return null;
    }
  }
  return call.body?.action ?? null;
}

/** Holds the next control request matching `action` before it reaches the service. */
function holdNextControl(service, action) {
  const original = service.request.bind(service);
  let release;
  let seenResolve;
  const seen = new Promise((resolve) => {
    seenResolve = resolve;
  });
  let armed = true;
  service.request = (call) => {
    if (armed && controlAction(call) === action) {
      armed = false;
      seenResolve();
      return new Promise((resolve, reject) => {
        release = () => original(call).then(resolve, reject);
      });
    }
    return original(call);
  };
  return { seen, release: () => release?.() };
}

describe('a restore and a Save cannot commit in reverse order', () => {
  test('a Save dispatched while the stored setup is restoring lands last', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    stored.set('key:gemini-live', GEMINI_KEY);
    const service = await bootService({ provider: fakeProvider(), apiKey: null });
    const panel = startPanel(service, { stored });

    // The service starts empty, so `start()` restores the durable setup. Park
    // that write at the transport, where it is already dispatched.
    const held = holdNextControl(service, 'config');
    const starting = panel.session.start(DIRECTORY);
    await held.seen;

    const saving = panel.session.saveConfig(
      { provider: 'openai-realtime', model: 'gpt-realtime', voice: null },
      OPENAI_KEY,
    );
    await tick(2);
    held.release();
    await starting;
    const saved = await saving;
    await settle();

    assert.equal(saved, true, 'the Save completed');
    assert.equal(service.server.panelConfig.provider, 'openai-realtime', 'the service keeps the saved provider');
    assert.equal(service.server.panelKeys['openai-realtime'], OPENAI_KEY, 'the saved provider has its key');
    assert.equal(panel.session.currentConfig?.provider, 'openai-realtime', 'the panel shows the saved provider');
    assert.deepEqual(
      stored.get('chambervoice.config'),
      { provider: 'openai-realtime', model: 'gpt-realtime', voice: null },
      'the restore did not rewrite the durable setup',
    );
    panel.session.dispose();
  });

  test('Connect waits for a Save already in flight and dials the saved provider', async () => {
    const built = [];
    const service = await bootService({
      createProvider: (providerId) => {
        built.push(providerId);
        return fakeProvider({ id: providerId });
      },
    });
    const panel = startPanel(service);
    await panel.session.start(DIRECTORY);
    await settle();

    const held = holdNextControl(service, 'config');
    const saving = panel.session.saveConfig(
      { provider: 'openai-realtime', model: 'gpt-realtime', voice: null },
      OPENAI_KEY,
    );
    await held.seen;
    const connecting = panel.session.connect();
    await tick(2);
    held.release();

    assert.equal(await saving, true, 'the Save completed before the dial');
    await connecting;
    await settle();

    assert.deepEqual(built, ['openai-realtime'], 'the call dialled the provider that was saved');
    assert.equal(service.server.call.provider, 'openai-realtime');
    assert.equal(panel.session.isConnected, true);
    assert.equal(panel.micOpens, 1, 'the microphone opened once, for the saved provider');
    panel.session.dispose();
  });

  test('a dispose releases the boundary, and a Save that starts afterwards is refused', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    stored.set('key:gemini-live', GEMINI_KEY);
    const service = await bootService({ provider: fakeProvider(), apiKey: null });
    const panel = startPanel(service, { stored });

    const held = holdNextControl(service, 'config');
    const starting = panel.session.start(DIRECTORY);
    await held.seen;
    panel.session.dispose();
    held.release();
    await starting;

    const saved = await withDeadline(
      panel.session.saveConfig({ provider: 'openai-realtime', model: 'gpt-realtime', voice: null }, OPENAI_KEY),
      'Save after dispose',
    );
    // This covers a Save that begins after the stop is already in effect. A
    // Save already in flight at the service is the parked ownership window.
    assert.equal(saved, false, 'a Save that starts after dispose is refused');

    const before = panel.micOpens;
    await withDeadline(panel.session.connect(), 'Connect after dispose');
    assert.equal(panel.micOpens, before, 'a Connect after dispose does not open the microphone');
  });
});

describe('a failed restore is not reported as an absent key', () => {
  test('the setup sheet says the restore failed and keeps the microphone closed', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    stored.set('key:gemini-live', GEMINI_KEY);
    const service = await bootService({ provider: fakeProvider(), apiKey: GEMINI_KEY });
    const panel = startPanel(service, { stored });
    await panel.session.start(DIRECTORY);
    await settle();

    // A restarted service has no key; the next Connect tries to restore it.
    service.server.panelKeys['gemini-live'] = null;
    service.server.refreshKeyState();
    await panel.session.refreshStatus();
    await settle();

    const original = service.request.bind(service);
    service.request = (call) => {
      if (controlAction(call) === 'config') {
        service.request = original;
        return Promise.reject(new Error('synthetic restore failure'));
      }
      return original(call);
    };

    const before = panel.micOpens;
    const connectsBefore = service.requests.filter(
      (entry) => entry.body?.action === 'connect-confirmed',
    ).length;
    await panel.session.connect();
    await settle();

    assert.equal(panel.micOpens, before, 'the microphone stayed closed');
    assert.equal(
      service.requests.filter((entry) => entry.body?.action === 'connect-confirmed').length,
      connectsBefore,
      'no keyless connect reached the service',
    );
    assert.equal(
      panel.view.calls.some((call) => call.name === 'showProviderPicker'),
      true,
      'the setup sheet opened',
    );
    assert.equal(panel.view.statusLine, PANEL_COPY.restoreFailed, 'the failure is named, not called an absent key');
    panel.session.dispose();
  });

  test('a successful Save retires the restore-failure sentence', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    stored.set('key:gemini-live', GEMINI_KEY);
    const service = await bootService({ provider: fakeProvider(), apiKey: GEMINI_KEY });
    const panel = startPanel(service, { stored });
    await panel.session.start(DIRECTORY);
    await settle();

    service.server.panelKeys['gemini-live'] = null;
    service.server.refreshKeyState();
    await panel.session.refreshStatus();
    await settle();

    // The restore write fails once; Connect reports it and stops.
    const original = service.request.bind(service);
    service.request = (call) => {
      if (controlAction(call) === 'config') {
        service.request = original;
        return Promise.reject(new Error('synthetic restore failure'));
      }
      return original(call);
    };
    await panel.session.connect();
    await settle();
    assert.equal(panel.view.statusLine, PANEL_COPY.restoreFailed);

    // The Save is exactly the repair that sentence asked for. Once it lands the
    // announced line must stop asking for it.
    const saved = await withDeadline(
      panel.session.saveConfig({ provider: 'gemini-live', model: 'models/gemini-3.8-live', voice: null }, GEMINI_KEY),
      'Save after a failed restore',
    );
    await settle();
    assert.equal(saved, true, 'the Save applied the key');
    assert.equal(panel.view.statusLine === PANEL_COPY.restoreFailed, false, 'the retired failure is gone');
    assert.equal(panel.view.statusLine, PANEL_COPY.idle, 'the announced line is the idle state');
    panel.session.dispose();
  });

  test('a keyless Save keeps the restore-failure sentence', async () => {
    const stored = storedSetup('gemini-live', 'models/gemini-3.8-live');
    const service = await bootService({ provider: null, apiKey: null });
    const panel = startPanel(service, {
      stored,
      storageGet: (key, map) => {
        // The durable copy is unreadable, so neither start nor Connect can push
        // the stored key; only a key typed into Settings can repair the setup.
        if (key === 'chambervoice.config') throw new Error('synthetic storage read failure');
        return map.get(key);
      },
    });
    await panel.session.start(DIRECTORY);
    await settle();
    await withDeadline(panel.session.connect(), 'Connect with an unreadable stored setup');
    await settle();
    assert.equal(panel.view.statusLine, PANEL_COPY.restoreFailed);

    const saved = await withDeadline(
      panel.session.saveConfig({ provider: 'gemini-live', model: 'models/gemini-3.8-live', voice: null }),
      'keyless Save after a failed restore',
    );
    await settle();
    assert.equal(saved, true, 'the config was accepted');
    assert.equal(service.server.panelKeys['gemini-live'], null, 'the Save carried no key');
    assert.equal(
      panel.view.statusLine,
      PANEL_COPY.restoreFailed,
      'a Save that cannot start a call does not retire the actionable sentence',
    );

    // The same values with a key are the repair the sentence asked for.
    const repaired = await withDeadline(
      panel.session.saveConfig({ provider: 'gemini-live', model: 'models/gemini-3.8-live', voice: null }, GEMINI_KEY),
      'keyed Save after a failed restore',
    );
    await settle();
    assert.equal(repaired, true, 'the key was accepted');
    assert.equal(service.server.panelKeys['gemini-live'], GEMINI_KEY);
    assert.equal(panel.view.statusLine, PANEL_COPY.idle, 'the keyed Save retires the sentence');
    panel.session.dispose();
  });
});

describe('a parked idle status reply cannot clear the adopted call', () => {
  test('a reply delivered after Connect leaves the live call intact', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const panel = startPanel(service);
    await panel.session.start(DIRECTORY);
    await settle();

    const original = service.request.bind(service);
    let release;
    let seenResolve;
    const seen = new Promise((resolve) => {
      seenResolve = resolve;
    });
    let armed = true;
    service.request = (call) => {
      if (armed && call.method === 'GET' && call.path === '/status') {
        armed = false;
        const pending = original(call);
        seenResolve();
        return new Promise((resolve, reject) => {
          release = () => pending.then(resolve, reject);
        });
      }
      return original(call);
    };

    const staleRead = panel.session.refreshStatus();
    await seen;
    await panel.session.connect();
    await settle();
    const liveId = panel.session.call?.callId;
    assert.equal(panel.session.isConnected, true);
    assert.equal(typeof liveId, 'string');

    release();
    await staleRead;
    await settle();

    assert.equal(panel.session.isConnected, true);
    assert.equal(panel.session.call?.callId, liveId, 'the stale idle snapshot did not clear the live call id');
    assert.equal(panel.session.state?.phase, 'ready');
    panel.session.dispose();
  });

  test('a status that reports the current call closed is still adopted', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const panel = startPanel(service);
    await panel.session.start(DIRECTORY);
    await settle();
    await panel.session.connect();
    await settle();
    assert.equal(panel.session.isConnected, true);

    await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'disconnect', payload: {} },
    });
    await panel.session.refreshStatus();
    await settle();

    assert.equal(panel.session.call?.callId, null, 'the current terminal snapshot was adopted');
    assert.equal(panel.session.call?.phase, 'closed');
    assert.equal(panel.session.isConnected, false, 'the terminal close finished the local call');
    panel.session.dispose();
  });
});

describe('a setup-badge operation that never answers cannot hold a control reply', () => {
  test('Save applies the config and key and answers', async () => {
    const service = await bootService({ provider: null });
    service.host.needsConfiguration = () => new Promise(() => {});

    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
          v: 2,
          action: 'config',
          payload: {
            provider: 'gemini-live',
            model: 'models/gemini-3.8-live',
            voice: null,
            apiKey: GEMINI_KEY,
          },
        },
      }),
      'Save with a parked badge clear',
    );

    assert.equal(answer.status, 200, answer.text);
    assert.equal(service.server.panelConfig.provider, 'gemini-live');
    assert.equal(service.server.panelKeys['gemini-live'], GEMINI_KEY);
  });

  test('a slow clear cannot land after a newer missing-key message', async () => {
    const service = await bootService({ provider: null });
    const applied = [];
    let bothResolve;
    const both = new Promise((resolve) => {
      bothResolve = resolve;
    });
    // Local double: the clear takes long, the message is quick. Without ordered
    // application the quick message lands first and the slow clear wipes it.
    service.host.needsConfiguration = (message) =>
      new Promise((resolve) => {
        setTimeout(
          () => {
            applied.push(message);
            if (applied.length === 2) bothResolve();
            resolve({ saved: true });
          },
          message === null ? 80 : 5,
        );
      });

    const saved = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
          v: 2,
          action: 'config',
          payload: {
            provider: 'gemini-live',
            model: 'models/gemini-3.8-live',
            voice: null,
            apiKey: GEMINI_KEY,
          },
        },
      }),
      'Save with a slow badge clear',
    );
    assert.equal(saved.status, 200, saved.text);

    // A restarted service has no key: the next Connect asks the host for the
    // missing-key card while the clear is still in flight.
    service.server.panelKeys['gemini-live'] = null;
    service.server.refreshKeyState();
    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
      }),
      'keyless Connect with a clear in flight',
    );
    assert.equal(answer.status, 400, answer.text);
    assert.equal(answer.body.code, 'MISSING_KEY');

    await withDeadline(both, 'both badge calls settled', 2_000);
    assert.equal(applied.length, 2);
    assert.equal(applied[0], null, 'the clear is applied first');
    assert.equal(applied[1], answer.body.message, 'the missing-key message is applied last');
  });

  test('Save seeds the next call without waiting for a parked badge clear', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    await service.request({
      method: 'POST',
      path: '/control',
      body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
    });
    service.host.needsConfiguration = () => new Promise(() => {});

    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
          v: 2,
          action: 'config',
          // The key is part of what this test proves: a live model change must
          // not wait for the setup-card clear the Save also triggers.
          payload: {
            provider: 'gemini-live',
            model: 'models/gemini-3.9-live',
            voice: null,
            apiKey: GEMINI_KEY,
          },
        },
      }),
      'live Save with a parked badge clear',
    );

    assert.equal(answer.status, 200, answer.text);
    // The save describes the *next* call. A running call keeps the provider,
    // model and voice it started with, so the live adapter is never rewritten.
    assert.equal(answer.body.appliedToLive, false, 'no live call took the change');
    assert.equal(provider.updates.length, 0, 'the live adapter was not rewritten');
    assert.equal(service.server.call.model, 'models/gemini-3.8-live', 'the live call kept its snapshot');
    assert.equal(service.server.panelConfig.model, 'models/gemini-3.9-live', 'the next call is seeded');
  });

  test('a successful Connect answers and stays ready when the clear never answers', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    service.host.needsConfiguration = () => new Promise(() => {});

    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
      }),
      'Connect with a parked badge clear',
    );

    assert.equal(answer.status, 200, answer.text);
    assert.equal(service.server.call.phase, 'ready');
    assert.equal(service.server.provider, provider);
    assert.equal(provider.getState(), 'ready');
  });

  test('a successful Connect answers when the clear rejects', async () => {
    const service = await bootService({ provider: fakeProvider() });
    service.host.needsConfiguration = async () => {
      throw new Error(`HOST_CLOSED holding ${GEMINI_KEY}`);
    };

    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
      }),
      'Connect with a rejected badge clear',
    );

    assert.equal(answer.status, 200, answer.text);
    assert.equal(service.server.call.phase, 'ready');
    assert.equal(answer.text.includes(GEMINI_KEY), false, 'the reply echoes no key');
  });

  test('a missing-key Connect still answers MISSING_KEY when the badge update throws', async () => {
    const warnings = [];
    const log = {
      info() {},
      debug() {},
      warn(message, detail) {
        warnings.push({ message, detail });
      },
      error() {},
      tail: () => [],
      listFiles: () => [],
      getFilePath: () => '/tmp/chambervoice-badge-update.log',
      isEnabled: () => false,
    };
    const service = await bootService({ provider: fakeProvider(), apiKey: null, log });
    service.host.needsConfiguration = async () => {
      throw new Error(`HOST_CLOSED holding ${GEMINI_KEY}`);
    };

    const answer = await withDeadline(
      service.request({
        method: 'POST',
        path: '/control',
        body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
      }),
      'keyless Connect with a rejected badge update',
    );
    await settle();

    assert.equal(answer.status, 400, answer.text);
    assert.equal(answer.body.code, 'MISSING_KEY');
    assert.equal(service.server.call.phase, 'idle');

    const badgeWarnings = warnings.filter((entry) => entry.message === 'config.badge_update_failed');
    assert.equal(badgeWarnings.length, 1, 'the update failure is logged once');
    assert.equal(badgeWarnings[0].detail, undefined, 'no exception payload is attached');
    assert.equal(
      JSON.stringify(warnings).includes(GEMINI_KEY),
      false,
      'the synthetic key never reaches the log',
    );
  });
});

describe('a stopped service applies no setup-card work', () => {
  test('stop() discards the queued state and does not await the in-flight call', async () => {
    const service = await bootService({ provider: null });
    await settle();

    const calls = [];
    let release;
    service.host.needsConfiguration = (message) => {
      calls.push(message);
      return new Promise((resolve) => {
        release = () => resolve({ saved: true });
      });
    };

    service.server.updateSetupCard(null);
    service.server.updateSetupCard('a card queued behind the call');
    assert.deepEqual(calls, [null], 'only the in-flight call reached the host');

    await withDeadline(service.server.stop(), 'stop with a parked badge call');
    release();
    await settle();
    assert.deepEqual(calls, [null], 'the queued card was discarded by the stop');

    // A late update is ignored too: the service is not serving badges anymore.
    service.server.updateSetupCard('after stop');
    await settle();
    assert.deepEqual(calls, [null], 'no card is applied after stop');
  });
});
