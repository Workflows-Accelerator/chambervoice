/**
 * Cached-panel compatibility: a panel that cannot state a confirmed scope is
 * refused before it can start a call, and a matched panel keeps its neighbour
 * untouched.
 *
 * The two old panels in `test/fixtures/cached-panels/` are exact committed
 * `panel/main.js` bytes. `f03cfa3` is 2.0.0 and sends no scope; `8075563` is
 * already 2.1.0 and sends a scope, which is exactly why version text and the
 * presence of `scope` are not capabilities. Both run in the inert frame
 * harness against the real in-process service and a fake provider, so a
 * refusal here means no context, no provider and no ownership change.
 *
 * The last case rebuilds the panel in a temporary copy and proves the asset URL
 * gets a new content identity while `package.json` stays 2.1.0. It never treats
 * that URL as access control.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeHost } from './helpers/frame.js';
import {
  bootHistoricalService,
  bootService,
  fakeProvider,
  sessionEvent,
  tick,
} from './helpers/inprocess.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'cached-panels');
const PROJECT_A = '/workspace/code/alpha';
const PROJECT_B = '/workspace/code/beta';
const CAPABILITY = 'scope-confirmation.v1';
const POSITION_REPAIR_V1 = 'position-repair.v1';
const POSITION_REPAIR_V2 = 'position-repair.v2';
const SAFE_SPEECH_STOP = 'safe-speech-stop.v6';

// Exact old panel bytes, including both variants of the v1 repair contract.
const V1_PANELS = {
  f7107aa: '1245ebec9bb30dfe6fff511db37747978b971a7ae58045ef1f81697d1693eb26',
  a13536d: '3228e8b590ef40d785ed0346d0845d95bcdf36226df498030e04cf04a98fa250',
};

const settle = (turns = 10) => tick(turns);

async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

function ownContext(service, panelId) {
  return service.server.byOwner.get(panelId) ?? null;
}

function scopeOf(service, panelId) {
  return ownContext(service, panelId)?.scope ?? null;
}

function sessionEventRequest(service, type, options) {
  return service.request({
    method: 'POST',
    path: '/session-events',
    body: sessionEvent(type, options),
  });
}

async function boot() {
  const providers = [];
  const service = await bootService({
    createProvider: () => {
      const provider = fakeProvider();
      providers.push(provider);
      return provider;
    },
  });
  return { service, providers };
}

/**
 * A service proxy that removes one handshake field before the real handler sees
 * it. It lets the current bundle, which always sends the capability, meet the
 * service's own update-required refusal without faking the response body.
 *
 * `stripped` records what the panel actually sent, so a test can prove the
 * refusal came from removing the capability rather than from a panel that had
 * already stopped sending it.
 */
function withoutCapability(service, action, field = 'scopeConfirmation') {
  const stripped = [];
  return {
    stripped,
    async request(call) {
      if (call.method === 'POST' && call.path === '/control' && typeof call.body === 'string') {
        try {
          const body = JSON.parse(call.body);
          if (body.action === action && body.payload) {
            stripped.push({ action: body.action, capability: body.payload[field] });
            delete body.payload[field];
            return service.request({ ...call, body: JSON.stringify(body) });
          }
        } catch {
          // Not a JSON control body: forward it unchanged.
        }
      }
      return service.request(call);
    },
  };
}

/** Start one exact cached bundle and return the attach exchange it sent. */
async function startCached(service, commit, options = {}) {
  const host = makeHost({
    service,
    bundle: path.join(FIXTURES, commit, 'main.js'),
    directory: options.directory ?? PROJECT_A,
    session: options.session ?? { id: 's-cached', title: 'cached-notes' },
  });
  const before = service.requests.length;
  host.start();
  await waitFor(`${commit} attach`, () =>
    service.requests.slice(before).some((request) => request.body?.action === 'attach'));
  await settle(12);
  const attach = service.requests.slice(before).find((request) => request.body?.action === 'attach');
  return { host, attach };
}

function predecessorPanel(commit) {
  const bundle = path.join(FIXTURES, commit, 'main.js');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(bundle)).digest('hex');
  assert.equal(digest, V1_PANELS[commit], `${commit} panel bytes are the committed bundle`);
  return bundle;
}

async function openWindow(service, directory, session) {
  const host = makeHost({ service, directory, session });
  const before = service.requests.length;
  host.start();
  await waitFor(`${directory} attach`, () =>
    service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
  const attach = service.requests
    .slice(before)
    .find((request) => request.body?.action === 'attach-confirmed');
  await settle(12);
  return { host, panelId: attach.body.payload.panelId, attach };
}

async function pressCall(frame) {
  const button = frame.host.dom.element('btnConnect');
  assert.equal(button.disabled, false, 'pressed a disabled Call button');
  assert.equal(frame.host.dom.element('connectLabel').textContent, 'Call');
  button.onclick();
  await waitFor('a live call', () =>
    frame.host.dom.element('connectLabel').textContent === 'Hang up');
  await settle(6);
}

async function chooseScope(frame, mode) {
  const select = frame.host.dom.element('scopeSelect');
  select.value = mode;
  select.onchange();
  await settle(12);
}

function control(service, action, payload, panel) {
  return service.request({
    method: 'POST',
    path: '/control',
    ...(panel === undefined ? {} : { query: { panel } }),
    body: { v: 2, action, payload },
  });
}

test('every compatibility asset matches its recorded SHA-256', () => {
  const root = path.dirname(FIXTURES);
  const { files } = JSON.parse(fs.readFileSync(path.join(root, 'provenance.json'), 'utf8'));
  for (const [name, expected] of Object.entries(files)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex'), expected, name);
  }
});

describe('a cached panel is refused before it can start a call', () => {
  test('the f03cfa3 panel (2.0.0, no scope) attaches and connects nowhere', async (t) => {
    const { service, providers } = await boot();

    const { host, attach } = await startCached(service, 'f03cfa3');
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    assert.equal(attach.body.payload.appVersion, '2.0.0');
    assert.equal(attach.body.payload.scope, undefined, 'this panel predates the scope field');
    assert.equal(attach.status, 400, 'the cached panel attach is refused');
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'scopeConfirmation');
    assert.match(attach.responseBody.message, /reload/i);
    assert.equal(ownContext(service, attach.body.payload.panelId), null, 'no context was created');
    assert.equal(providers.length, 0, 'no provider was created');
    assert.deepEqual(host.unknown, [], 'the cached frame made no undeclared host call');

    // The same panel after a service restart: connect is the handshake too.
    const direct = await control(service, 'connect', { directory: PROJECT_A }, 'cached-f03cfa3');
    assert.equal(direct.status, 400);
    assert.equal(direct.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(direct.body.field, 'scopeConfirmation');
    assert.match(direct.body.message, /reload/i);
    assert.equal(ownContext(service, 'cached-f03cfa3'), null);
    assert.equal(providers.length, 0);
  });

  test('the 8075563 panel (2.1.0, scope but no capability) cannot attach or directly connect broad', async (t) => {
    const { service, providers } = await boot();

    const { host, attach } = await startCached(service, '8075563');
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    assert.equal(attach.body.payload.appVersion, '2.1.0');
    assert.deepEqual(attach.body.payload.scope, {
      mode: 'session',
      sessionId: 's-cached',
      directory: PROJECT_A,
    }, 'this panel does send a scope');
    assert.equal(attach.body.payload.scopeConfirmation, undefined, 'but it has no capability');
    assert.equal(attach.status, 400);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'scopeConfirmation');
    assert.match(attach.responseBody.message, /reload/i);
    assert.equal(ownContext(service, attach.body.payload.panelId), null);
    assert.equal(providers.length, 0, 'no provider was created for the refused attach');
    assert.deepEqual(host.unknown, [], 'the cached frame made no undeclared host call');

    // The exact broad shape this panel sends when it skips attach after a
    // restart: Workspace, no capability. It must not reach context allocation.
    const direct = await control(service, 'connect', {
      directory: PROJECT_A,
      scope: { mode: 'workspace', sessionId: null, directory: null },
    }, 'cached-8075563');
    assert.equal(direct.status, 400, direct.text);
    assert.equal(direct.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(direct.body.field, 'scopeConfirmation');
    assert.match(direct.body.message, /reload/i);
    assert.equal(ownContext(service, 'cached-8075563'), null, 'a direct broad connect created no owner');
    assert.equal(providers.length, 0, 'a direct broad connect created no provider');
  });
});

describe('the installed f00e875 build is refused in either pairing', () => {
  /**
   * The exact live pin. Its panel states the scope revision because that build
   * had one, but neither half can state the tool-outcome revision. Each pairing
   * is refused by the newer half before a context, a provider, a lease or a
   * key exists; the matching current pair is accepted.
   */
  test('the f00e875 panel is refused by the current service before a context', async (t) => {
    const { service, providers } = await boot();
    const host = makeHost({
      service,
      bundle: path.join(FIXTURES, 'f00e875', 'main.js'),
      directory: PROJECT_A,
      session: { id: 's-old-panel', title: 'old-panel-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the old panel attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.body.payload.scopeConfirmation, 'scope-confirmation.v1');
    assert.equal(attach.body.payload.toolSettlement, undefined, 'this build predates the tool revision');
    assert.equal(attach.status, 400, attach.text);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'toolSettlement');
    assert.equal(ownContext(service, attach.body.payload.panelId), null, 'no context was created');
    assert.equal(providers.length, 0, 'no provider was created');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'no key sheet was opened');
    assert.equal(
      service.requests.slice(before).some((request) => request.body?.action === 'config'),
      false,
      'no config or key was uploaded',
    );
  });

  test('a current window refuses the f00e875 service before attach or a key', async (t) => {
    const service = await bootHistoricalService('f00e875');
    const host = makeHost({ service, directory: PROJECT_A, session: { id: 's-old-service', title: 'old-service-notes' } });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the capability preflight', () =>
      service.requests.slice(before).some((request) => request.path === '/health'));
    await settle(12);

    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.body.scopeConfirmation, 'scope-confirmation.v1', 'the old service states the scope revision');
    assert.equal(health.body.toolSettlement, undefined, 'but not the tool revision');
    const handshakes = service.requests
      .slice(before)
      .filter((request) =>
        ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action));
    assert.deepEqual(handshakes, [], 'no attach or connect of either shape reached the old service');
    assert.equal(
      service.requests.slice(before).some((request) => request.body?.action === 'config'),
      false,
      'the refused window sent no config or key',
    );
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not open provider setup');
    assert.match(host.dom.element('liveStatus').textContent, /service is out of date/i);
    assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');
    assert.equal(host.typesOf('microphone-open').length, 0, 'no microphone was opened');
  });

  test('the matching current pair is accepted and advertises both literals', async (t) => {
    const { service, providers } = await boot();
    const host = makeHost({ service, directory: PROJECT_A, session: { id: 's-matched', title: 'matched-notes' } });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the current attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);
    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.status, 200, attach.text);
    assert.equal(attach.body.payload.toolSettlement, 'tool-settlement.v1');
    assert.ok(ownContext(service, attach.body.payload.panelId), 'the matching pair created a context');

    await pressCall({ host });
    assert.equal(providers.length, 1, 'the matching pair started exactly one provider');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
  });
});

describe('the position-repair revision refuses both v1 predecessors in either pairing', () => {
  /**
   * `position-repair.v1` is not the same promise as this build's revision. The
   * `v1` literal also names a panel that cleared doubt when the reply's
   * position merely equalled its own, which lets a lost write outlive the
   * person's newer choice; a later panel fixed that without renaming the
   * literal. So the literal alone cannot prove the behaviour, and the exact
   * predecessor bytes must be refused before attach, key upload, provider
   * creation, microphone use, or call start, in both directions.
   */
  for (const commit of Object.keys(V1_PANELS)) {
    test(`the exact ${commit} panel is refused before attach, a key, a provider or a call`, async (t) => {
      const { service, providers } = await boot();
      const bundle = predecessorPanel(commit);
      const exact = makeHost({
        service,
        bundle,
        directory: PROJECT_A,
        session: { id: `s-${commit}`, title: `${commit}-notes` },
      });
      t.after(async () => {
        await exact.dispose();
        await service.server.stop();
      });

      const actionsFrom = (from) =>
        service.requests.slice(from).filter((request) => request.body?.action !== undefined);
      const handshakesFrom = (from) =>
        service.requests.slice(from).filter((request) =>
          ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action));

      // The exact predecessor against the real service. `/health` advertises
      // v2, so the old panel refuses the service itself before it sends any
      // handshake: nothing here reaches a context, a provider or the device.
      const beforeExact = service.requests.length;
      exact.start();
      await waitFor(`${commit} preflight refusal`, () =>
        /service is out of date/i.test(exact.dom.element('liveStatus').textContent));
      await settle(12);

      assert.deepEqual(handshakesFrom(beforeExact), [], 'the old panel sent no handshake to the v2 service');
      assert.equal(service.server.byOwner.size, 0, 'no context was created');
      assert.equal(providers.length, 0, 'no provider was created');
      assert.equal(exact.typesOf('microphone-open').length, 0, 'no microphone was opened');
      assert.equal(exact.dom.element('settingsDrawer').hidden, true, 'no key sheet was opened');
      assert.equal(exact.dom.element('btnConnect').disabled, true, 'Call stays blocked');

      exact.dom.element('btnSettings').onclick();
      await settle(4);
      exact.dom.element('settingKey').value = 'sk-should-not-travel';
      exact.dom.element('btnSaveSettings').onclick();
      await settle(20);
      assert.deepEqual(actionsFrom(beforeExact), [], 'the refused window sent no handshake, config or key');

      // Model the case the service boundary exists for: the window was told
      // its own revision (a cached `/health`, or a proxy that has not
      // switched), so it does send the confirmed handshake. The exact old
      // bytes and the real v2 service must refuse it before a context exists.
      const facade = {
        async request(call) {
          if (call.method === 'GET' && call.path === '/health') {
            const health = await service.request(call);
            const body = { ...health.body, positionRepair: POSITION_REPAIR_V1 };
            return { ...health, body, text: JSON.stringify(body) };
          }
          return service.request(call);
        },
      };
      const stale = makeHost({
        service: facade,
        bundle,
        directory: PROJECT_A,
        session: { id: `s-stale-${commit}`, title: `${commit}-stale` },
      });
      t.after(() => stale.dispose());

      const beforeStale = service.requests.length;
      stale.start();
      await waitFor(`${commit} handshake`, () =>
        handshakesFrom(beforeStale).some((request) => request.body?.action === 'attach-confirmed'));
      await settle(12);

      const attach = handshakesFrom(beforeStale)
        .find((request) => request.body?.action === 'attach-confirmed');
      assert.ok(attach, 'the predecessor sent the confirmed handshake');
      assert.equal(attach.body.payload.scopeConfirmation, CAPABILITY);
      assert.equal(attach.body.payload.toolSettlement, 'tool-settlement.v1');
      assert.equal(attach.body.payload.positionRepair, POSITION_REPAIR_V1, 'it states only the older repair revision');
      assert.equal(attach.status, 400, attach.text);
      assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
      assert.equal(attach.responseBody.field, 'positionRepair');
      assert.match(attach.responseBody.message, /reload/i);
      assert.equal(ownContext(service, attach.body.payload.panelId), null, 'the v2 service created no context');
      assert.equal(providers.length, 0, 'the v2 service created no provider');
      assert.equal(stale.dom.element('settingsDrawer').hidden, true, 'no key sheet was opened');
      assert.equal(stale.typesOf('microphone-open').length, 0, 'no microphone was opened');
      assert.equal(
        actionsFrom(beforeStale).some((request) => request.body?.action === 'config'),
        false,
        'the refused handshake carried no config or key',
      );

      // A direct connect after a service restart is the same handshake.
      const direct = await control(service, 'connect-confirmed', {
        directory: PROJECT_A,
        scope: { mode: 'session', sessionId: `s-${commit}`, directory: PROJECT_A },
        scopeConfirmation: CAPABILITY,
        toolSettlement: 'tool-settlement.v1',
        positionRepair: POSITION_REPAIR_V1,
        safeSpeechStop: SAFE_SPEECH_STOP,
      }, `direct-${commit}`);
      assert.equal(direct.status, 400, direct.text);
      assert.equal(direct.body.code, 'PANEL_UPDATE_REQUIRED');
      assert.equal(direct.body.field, 'positionRepair');
      assert.equal(ownContext(service, `direct-${commit}`), null, 'the direct connect created no owner');
      assert.equal(providers.length, 0, 'the direct connect created no provider');
    });
  }

  for (const commit of Object.keys(V1_PANELS)) {
    test(`the current v2 panel refuses the ${commit} service before attach or a key`, async (t) => {
      const service = await bootHistoricalService(commit);
      const health = await service.request({ method: 'GET', path: '/health' });
      assert.equal(health.status, 200, health.text);
      assert.equal(health.body.scopeConfirmation, CAPABILITY);
      assert.equal(health.body.toolSettlement, 'tool-settlement.v1');
      assert.equal(
        health.body.positionRepair,
        POSITION_REPAIR_V1,
        'the predecessor advertises the older repair revision',
      );

      const host = makeHost({
        service,
        directory: PROJECT_A,
        session: { id: `s-old-${commit}`, title: `${commit}-service` },
      });
      t.after(async () => {
        await host.dispose();
        await service.server.stop();
      });

      const before = service.requests.length;
      host.start();
      await waitFor(`the ${commit} refusal`, () =>
        /service is out of date/i.test(host.dom.element('liveStatus').textContent));
      await settle(12);

      assert.deepEqual(
        service.requests
          .slice(before)
          .filter((request) =>
            ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action)),
        [],
        'no handshake of either shape reached the predecessor',
      );
      assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not open provider setup');
      assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');
      assert.equal(host.typesOf('microphone-open').length, 0, 'no microphone was opened');

      const configBefore = service.requests.length;
      host.dom.element('btnSettings').onclick();
      await settle(4);
      host.dom.element('settingKey').value = 'sk-should-not-travel';
      host.dom.element('btnSaveSettings').onclick();
      await settle(20);
      assert.deepEqual(
        service.requests.slice(configBefore).filter((request) => request.body?.action !== undefined),
        [],
        'Save sent no config or key to the refused service',
      );
    });
  }

  test('the matched v2 pair advertises the revision and starts one call', async (t) => {
    const { service, providers } = await boot();
    const { host } = await openWindow(service, PROJECT_A, { id: 's-v2', title: 'v2-notes' });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.body.positionRepair, POSITION_REPAIR_V2);
    assert.equal(health.body.safeSpeechStop, SAFE_SPEECH_STOP);

    const attach = service.requests.find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.status, 200, attach.text);
    assert.equal(
      attach.body.payload.positionRepair,
      POSITION_REPAIR_V2,
      'the matched panel states the revision it implements',
    );
    assert.equal(
      attach.body.payload.safeSpeechStop,
      SAFE_SPEECH_STOP,
      'the matched panel states the safe automatic-Stop revision',
    );
    assert.ok(ownContext(service, attach.body.payload.panelId), 'the matched pair created a context');

    await pressCall({ host });
    assert.equal(providers.length, 1, 'the matched pair started exactly one provider');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
  });
});

describe('the safe-stop revision refuses both older halves', () => {
  /**
   * The panel and the service each require the other's proof before a call. An
   * older service resolves an unnamed Stop from whatever reply is current, and
   * an older panel cannot tell a refusal from a completed action. Neither half
   * can be adapted safely, so both are refused before the device or a provider.
   */
  test('the current service refuses an attach that cannot state the safe-stop revision', async (t) => {
    const { service, providers } = await boot();
    const proxy = withoutCapability(service, 'attach-confirmed', 'safeSpeechStop');
    const host = makeHost({
      service: proxy,
      directory: PROJECT_A,
      session: { id: 's-no-safe-stop', title: 'safe-stop-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the current attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.status, 400, attach.text);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'safeSpeechStop');
    assert.match(attach.responseBody.message, /reload/i);
    assert.deepEqual(
      proxy.stripped,
      [{ action: 'attach-confirmed', capability: SAFE_SPEECH_STOP }],
      'the current panel stated the revision; the refusal came from removing it',
    );
    assert.equal(ownContext(service, attach.body.payload.panelId), null, 'the refusal created no context');
    assert.equal(providers.length, 0, 'the refusal created no provider');
    assert.equal(host.typesOf('microphone-open').length, 0, 'the refusal opened no microphone');
    assert.match(host.dom.element('statusText').textContent, /out of date/i);
  });

  test('the exact pre-Stop panel cannot attach to the current service', async (t) => {
    const { service, providers } = await boot();
    const host = makeHost({ service, bundle: path.join(FIXTURES, '4baf5d0', 'main.js'), directory: PROJECT_A });
    t.after(async () => { await host.dispose(); await service.server.stop(); });
    host.start();
    await waitFor('pre-Stop attach', () => service.requests.some(r => r.body?.action === 'attach-confirmed'));
    await settle(12);
    const attach = service.requests.find(r => r.body?.action === 'attach-confirmed');
    assert.equal(attach.body.payload.safeSpeechStop, undefined);
    assert.equal(attach.status, 400);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'safeSpeechStop');
    assert.equal(service.server.byOwner.size, 0);
    assert.equal(providers.length, 0);
    assert.equal(host.typesOf('microphone-open').length, 0);
    assert.equal(service.requests.some(r => r.body?.action === 'connect-confirmed'), false);
  });

  test('the current panel refuses a 4baf5d0 service before attach or a key', async (t) => {
    const service = await bootHistoricalService('4baf5d0');
    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.status, 200, health.text);
    assert.equal(
      health.body.safeSpeechStop,
      undefined,
      'the predecessor advertises no safe automatic-Stop revision',
    );

    const host = makeHost({
      service,
      directory: PROJECT_A,
      session: { id: 's-old-safe-stop', title: 'old-safe-stop-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the refusal', () =>
      /service is out of date/i.test(host.dom.element('liveStatus').textContent));
    await settle(12);

    assert.deepEqual(
      service.requests
        .slice(before)
        .filter((request) =>
          ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action)),
      [],
      'no handshake of either shape reached the predecessor',
    );
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not open provider setup');
    assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');
    assert.equal(host.typesOf('microphone-open').length, 0, 'no microphone was opened');

    const configBefore = service.requests.length;
    host.dom.element('btnSettings').onclick();
    await settle(4);
    host.dom.element('settingKey').value = 'sk-should-not-travel';
    host.dom.element('btnSaveSettings').onclick();
    await settle(20);
    assert.deepEqual(
      service.requests.slice(configBefore).filter((request) => request.body?.action !== undefined),
      [],
      'Save sent no config or key to the refused service',
    );
  });
});

describe('the current panel explains an update-required refusal', () => {
  test('a refused attach names the update instead of substituting provider setup', async (t) => {
    const { service, providers } = await boot();
    const proxy = withoutCapability(service, 'attach-confirmed');
    const host = makeHost({
      service: proxy,
      directory: PROJECT_A,
      session: { id: 's-update', title: 'update-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the current attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.status, 400);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'scopeConfirmation');
    assert.deepEqual(
      proxy.stripped,
      [{ action: 'attach-confirmed', capability: CAPABILITY }],
      'the current panel stated the capability; the refusal came from removing it',
    );
    assert.match(host.dom.element('statusText').textContent, /out of date/i);
    assert.match(host.dom.element('statusText').textContent, /reload/i);
    assert.match(
      host.dom.element('liveStatus').textContent,
      /out of date.*reload/i,
      'the one live region announces the reload, not only the hidden status line',
    );
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the provider sheet was not opened');
    assert.equal(
      host.dom.element('btnConnect').title,
      host.dom.element('statusText').textContent,
      'Call carries the reload sentence, not a provider prompt',
    );
    assert.equal(
      host.dom.element('btnConnect').getAttribute('aria-label'),
      'Call. This ChamberVoice window is out of date. Reload it before making a call.',
      'the disabled control names the visible label and the reason',
    );
    assert.equal(providers.length, 0, 'the refused attach created no provider');
    assert.deepEqual(host.unknown, [], 'the current frame made no undeclared host call');
  });

  test('a window without the tool revision is refused before a context exists', async (t) => {
    // The exact f00e875 panel: it states the scope revision, because that
    // build had it, but it cannot state the tool-outcome revision. Accepting
    // it would let it hold one call's panel action into its replacement and
    // report a moved screen as one that did not move.
    const { service, providers } = await boot();
    const proxy = withoutCapability(service, 'attach-confirmed', 'toolSettlement');
    const host = makeHost({
      service: proxy,
      directory: PROJECT_A,
      session: { id: 's-tool-revision', title: 'tool-revision-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the current attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.ok(attach, 'the panel sent the handshake');
    assert.equal(attach.status, 400, attach.text);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'toolSettlement');
    assert.deepEqual(
      proxy.stripped,
      [{ action: 'attach-confirmed', capability: 'tool-settlement.v1' }],
      'the current panel stated the tool revision; the refusal came from removing it',
    );
    assert.equal(ownContext(service, attach.body.payload.panelId), null, 'no context was created');
    assert.equal(providers.length, 0, 'no provider was created');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'no key sheet was opened');
    assert.match(host.dom.element('statusText').textContent, /out of date.*reload/i);
    assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');
  });

  test('the exact f00e875 panel is refused by the current service, either handshake', async (t) => {
    // The installed pin, byte for byte. It states the scope revision but not
    // the tool-outcome revision, so the newer service refuses it. Accepting it
    // would let one call's panel action open a session in its replacement.
    const { service, providers } = await boot();
    const host = makeHost({
      service,
      bundle: path.join(FIXTURES, 'f00e875', 'main.js'),
      directory: PROJECT_A,
      session: { id: 's-pinned', title: 'pinned-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the pinned attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.ok(attach, 'the pinned panel sent its handshake');
    assert.equal(attach.body.payload.scopeConfirmation, 'scope-confirmation.v1', 'it states the older revision');
    assert.equal(attach.body.payload.toolSettlement, undefined, 'it cannot state the tool revision');
    assert.equal(attach.status, 400, attach.text);
    assert.equal(attach.responseBody.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(attach.responseBody.field, 'toolSettlement');
    assert.equal(ownContext(service, attach.body.payload.panelId), null, 'no context was created');
    assert.equal(providers.length, 0, 'no provider was created');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'no key sheet was opened');
    assert.equal(
      service.requests.slice(before).some((request) => request.body?.action === 'config'),
      false,
      'no config or key was uploaded',
    );

    // A direct connect after a service restart is the same handshake.
    const direct = await control(service, 'connect-confirmed', {
      directory: PROJECT_A,
      scope: { mode: 'session', sessionId: 's-pinned', directory: PROJECT_A },
      scopeConfirmation: CAPABILITY,
    }, 'pinned-f00e875');
    assert.equal(direct.status, 400, direct.text);
    assert.equal(direct.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(direct.body.field, 'toolSettlement');
    assert.equal(ownContext(service, 'pinned-f00e875'), null, 'the direct connect created no owner');
  });

  test('the current panel refuses the exact f00e875 service before attach or a key', async (t) => {
    // The other direction. The old service states the scope revision, so the
    // old proof would pass; without the tool revision the current window must
    // refuse before attach and before Save can carry a typed key.
    const service = await bootHistoricalService('f00e875');
    const host = makeHost({
      service,
      directory: PROJECT_A,
      session: { id: 's-old-service', title: 'old-service-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.status, 200, health.text);
    assert.equal(health.body.scopeConfirmation, 'scope-confirmation.v1');
    assert.equal(health.body.toolSettlement, undefined, 'the old service has no tool revision');

    const before = service.requests.length;
    host.start();
    await waitFor('the refusal', () =>
      /service is out of date/i.test(host.dom.element('liveStatus').textContent));
    await settle(12);

    assert.deepEqual(
      service.requests
        .slice(before)
        .filter((request) =>
          ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action)),
      [],
      'no handshake of either shape reached the old service',
    );
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not open provider setup');
    assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');

    const configBefore = service.requests.length;
    host.dom.element('btnSettings').onclick();
    await settle(4);
    host.dom.element('settingKey').value = 'sk-should-not-travel';
    host.dom.element('btnSaveSettings').onclick();
    await settle(20);
    assert.deepEqual(
      service.requests.slice(configBefore).filter((request) => request.body?.action !== undefined),
      [],
      'Save sent no config or key to the refused service',
    );
  });

  test('the matching current pair attaches and starts one call', async (t) => {
    const { service, providers } = await boot();
    const { host } = await openWindow(service, PROJECT_A, { id: 's-matched', title: 'matched-notes' });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.body.scopeConfirmation, CAPABILITY);
    assert.equal(health.body.toolSettlement, 'tool-settlement.v1');

    await pressCall({ host });
    assert.equal(providers.length, 1, 'the matching pair created one provider');
    assert.equal(host.dom.element('connectLabel').textContent, 'Hang up');
  });

  test('after a refused connect, Call stays disabled with the reload sentence and starts nothing', async (t) => {
    const { service, providers } = await boot();
    const proxy = withoutCapability(service, 'connect-confirmed');
    const host = makeHost({
      service: proxy,
      directory: PROJECT_A,
      session: { id: 's-update', title: 'update-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the current attach', () =>
      service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const attach = service.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    assert.equal(attach.status, 200, attach.text);
    assert.equal(attach.body.payload.scopeConfirmation, CAPABILITY, 'the current panel states the capability');

    const connects = () =>
      service.requests.filter((request) => request.body?.action === 'connect-confirmed').length;
    const button = host.dom.element('btnConnect');
    assert.equal(button.disabled, false, 'a matched attach leaves Call available');
    button.onclick();
    await waitFor('the refused connect', () => connects() === 1);
    await settle(12);

    assert.match(host.dom.element('statusText').textContent, /out of date.*reload/i);
    assert.match(
      host.dom.element('liveStatus').textContent,
      /out of date.*reload/i,
      'the one live region announces the reload',
    );
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the refusal did not open Settings');
    assert.equal(providers.length, 0, 'the refused connect created no provider');
    assert.equal(ownContext(service, attach.body.payload.panelId).call.callId, null);
    assert.deepEqual(
      proxy.stripped,
      [{ action: 'connect-confirmed', capability: CAPABILITY }],
      'the current panel stated the capability on connect; the refusal came from removing it',
    );
    assert.equal(button.disabled, true, 'Call is not offered once the window is refused');
    assert.match(button.title, /out of date.*reload/i, 'Call does not blame provider setup');
    assert.equal(
      button.getAttribute('aria-label'),
      'Call. This ChamberVoice window is out of date. Reload it before making a call.',
      'the stale “Start a voice call” name is replaced by the label and the reason',
    );

    const refusedConnects = connects();
    const openedMicrophones = host.typesOf('microphone-open').length;
    // A host or an automation can still dispatch the handler on a disabled
    // button, so the guard has to hold without the DOM in the way.
    button.onclick();
    await settle(12);

    assert.equal(connects(), refusedConnects, 'a definitively refused connect was not resent');
    assert.equal(
      host.typesOf('microphone-open').length,
      openedMicrophones,
      'the update guard runs before the microphone is opened',
    );
    assert.match(host.dom.element('noticeLine').textContent, /out of date.*reload/i);
    assert.match(host.dom.element('statusText').textContent, /out of date.*reload/i);
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'Call still did not blame provider setup');
    assert.equal(providers.length, 0);
    assert.deepEqual(host.unknown, [], 'the current frame made no undeclared host call');
  });

  test('a genuinely missing key still opens Settings for setup', async (t) => {
    const service = await bootService({ provider: fakeProvider(), apiKey: null });
    const host = makeHost({
      service,
      directory: PROJECT_A,
      session: { id: 's-key', title: 'key-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    host.start();
    await waitFor('the current attach', () =>
      service.requests.some((request) => request.body?.action === 'attach-confirmed'));
    await settle(12);

    const button = host.dom.element('btnConnect');
    assert.equal(button.disabled, false);
    assert.doesNotMatch(button.title, /out of date|reload/i, 'a real setup prompt is not hijacked');
    assert.equal(
      button.getAttribute('aria-label'),
      null,
      'the genuine setup path is not labelled with the reload reason',
    );
    button.onclick();
    await settle(12);

    assert.equal(host.dom.element('settingsDrawer').hidden, false, 'genuine setup still opens Settings');
    assert.match(host.dom.element('noticeLine').textContent, /No Gemini key is set\./);
    assert.doesNotMatch(host.dom.element('noticeLine').textContent, /out of date|reload/i);
    assert.doesNotMatch(host.dom.element('statusText').textContent, /out of date|reload/i);
    assert.doesNotMatch(
      host.dom.element('liveStatus').textContent,
      /out of date|reload/i,
      'genuine setup never announces a reload through the live region',
    );
    assert.deepEqual(host.unknown, [], 'the current frame made no undeclared host call');
  });
});

describe('the current panel refuses a service that cannot enforce a scope', () => {
  /**
   * The reverse direction this fix closes. The f03cfa3 service has no scope
   * concept at all: it answers `/health` without the capability, and its
   * `attach` accepts any payload shape and transfers its single-call lease.
   * A current panel must therefore prove the service before it sends the
   * handshake; a payload field alone cannot stop this exchange.
   */
  test('the historical service takes a claimed capability as a legacy attach', async (t) => {
    const service = await bootHistoricalService();
    t.after(() => service.server.stop());

    const health = await service.request({ method: 'GET', path: '/health' });
    assert.equal(health.status, 200, health.text);
    assert.equal(
      health.body.scopeConfirmation,
      undefined,
      'the historical service advertises no scope-enforcement capability',
    );

    const claimed = await control(service, 'attach', {
      panelId: 'claimed-scope',
      appVersion: '2.1.0',
      directory: PROJECT_A,
      scope: { mode: 'session', sessionId: null, directory: PROJECT_A },
      scopeConfirmation: CAPABILITY,
    });
    assert.equal(claimed.status, 200, claimed.text);
    assert.equal(
      service.server.lease.panelId,
      'claimed-scope',
      'the old service moved its lease on the claimed capability alone',
    );
  });

  test('the gated action is refused before a lease exists, and creates none', async (t) => {
    const service = await bootHistoricalService();
    t.after(() => service.server.stop());

    const gated = await control(service, 'attach-confirmed', {
      panelId: 'current-window',
      appVersion: '2.1.0',
      directory: PROJECT_A,
      scope: { mode: 'session', sessionId: null, directory: PROJECT_A },
      scopeConfirmation: CAPABILITY,
    });
    assert.equal(gated.status, 400, gated.text);
    assert.equal(gated.body.code, 'BAD_REQUEST');
    assert.match(gated.body.message, /Unknown control action: attach-confirmed/);
    assert.equal(service.server.lease, null, 'the unknown action created no lease');
  });

  test('a current window with no open session attaches nowhere and claims no boundary', async (t) => {
    const service = await bootHistoricalService();
    const host = makeHost({ service, directory: PROJECT_A, session: null });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    const before = service.requests.length;
    host.start();
    await waitFor('the capability preflight', () =>
      service.requests.slice(before).some((request) => request.path === '/health'));
    await settle(12);

    const handshakes = () =>
      service.requests
        .slice(before)
        .filter((request) =>
          ['attach', 'attach-confirmed', 'connect', 'connect-confirmed'].includes(request.body?.action));
    assert.deepEqual(handshakes(), [], 'no attach or connect of either shape reached the old service');
    assert.equal(service.server.lease, null, 'the refusal took no lease');
    assert.equal(host.typesOf('microphone-open').length, 0, 'the refusal opened no microphone');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not open provider setup');
    assert.equal(
      service.requests.slice(before).some((request) => request.body?.action === 'config'),
      false,
      'the refusal uploaded no config or key',
    );
    assert.equal(
      service.requests.slice(before).some((request) => request.path === '/status'),
      false,
      'no context snapshot was adopted',
    );

    const button = host.dom.element('btnConnect');
    assert.equal(button.disabled, true, 'Call is not offered');
    assert.equal(
      button.getAttribute('aria-label'),
      'Call. This ChamberVoice service is out of date. Update it before making a call.',
      'the disabled control names the service mismatch, not a missing key',
    );
    assert.match(button.title, /service is out of date/i);
    assert.match(host.dom.element('liveStatus').textContent, /service is out of date/i);
    assert.doesNotMatch(host.dom.element('liveStatus').textContent, /key|provider/i);
    assert.equal(host.dom.element('scopeSelect').disabled, true, 'no scope can be chosen');
    assert.equal(
      host.dom.element('scopeTarget').textContent,
      'scope unavailable',
      'the bar names no boundary as confirmed',
    );

    // A host or an automation can dispatch the handler on a disabled button.
    button.onclick();
    await settle(12);
    assert.deepEqual(handshakes(), [], 'the guard held without the DOM in the way');
    assert.equal(service.server.lease, null);
    assert.equal(host.typesOf('microphone-open').length, 0, 'a dispatched Call opened no microphone');
    assert.deepEqual(host.unknown, [], 'the current frame made no undeclared host call');
  });

  test('a refused window cannot send its key from Settings', async (t) => {
    const service = await bootHistoricalService();
    const host = makeHost({ service, directory: PROJECT_A, session: null });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    host.start();
    await waitFor('the refusal', () =>
      /service is out of date/i.test(host.dom.element('liveStatus').textContent));
    await settle(12);

    // Settings stays reachable on a refused window. Save is not a call, but it
    // carries the typed key and the config; neither may reach a service the
    // panel just refused.
    const before = service.requests.length;
    host.dom.element('btnSettings').onclick();
    await settle(4);
    assert.equal(host.dom.element('settingsDrawer').hidden, false, 'Settings still opens');
    host.dom.element('settingKey').value = 'sk-should-not-travel';
    host.dom.element('settingModel').value = 'some-model';
    assert.equal(host.dom.element('btnSaveSettings').disabled, false, 'Save is reachable');
    host.dom.element('btnSaveSettings').onclick();
    await settle(20);

    assert.deepEqual(
      service.requests.slice(before).filter((request) => request.body?.action !== undefined),
      [],
      'Save sent no config or key to the refused service',
    );
    assert.match(host.dom.element('liveStatus').textContent, /service is out of date/i);
    assert.equal(host.dom.element('btnConnect').disabled, true, 'Call stays blocked');
  });

  test('a 200 that does not prove the capability is refused like an absent one', async (t) => {
    const historical = await bootHistoricalService();
    t.after(() => historical.server.stop());

    // Not every 200 is proof: a different revision is a different promise, and
    // an unreadable body is not a reply at all. Neither may reach a handshake.
    const answers = {
      'a different revision': {
        ok: true,
        v: 2,
        service: 'chambervoice',
        version: '9.9.9',
        phase: 'idle',
        provider: null,
        uptimeMs: 1,
        scopeConfirmation: 'scope-confirmation.v2',
      },
      // An f00e875 service states the scope revision but not this one. It can
      // move a screen and then claim it did not, so the window must refuse it
      // before attach and before any key.
      'the older tool revision': {
        ok: true,
        v: 2,
        service: 'chambervoice',
        version: '2.1.0',
        phase: 'idle',
        provider: null,
        uptimeMs: 1,
        scopeConfirmation: 'scope-confirmation.v1',
      },
      'a negative body': {
        ok: false,
        v: 2,
        service: 'chambervoice',
        scopeConfirmation: 'scope-confirmation.v1',
      },
      'a wrong protocol version': {
        ok: true,
        v: 1,
        service: 'chambervoice',
        scopeConfirmation: 'scope-confirmation.v1',
      },
      'a JSON null': 'null',
      'an unreadable body': 'not json',
    };

    for (const [label, healthBody] of Object.entries(answers)) {
      const seen = [];
      const facade = {
        async request(call) {
          seen.push(call);
          if (call.path === '/health') {
            return {
              status: 200,
              text: typeof healthBody === 'string' ? healthBody : JSON.stringify(healthBody),
            };
          }
          return historical.request(call);
        },
      };
      const host = makeHost({ service: facade, directory: PROJECT_A, session: null });
      try {
        host.start();
        await waitFor(`${label} preflight`, () => seen.some((call) => call.path === '/health'));
        await settle(12);

        const handshakes = () =>
          historical.requests.filter((request) => request.body?.action !== undefined);
        assert.deepEqual(handshakes(), [], `${label}: no control request reached a service`);
        assert.equal(historical.server.lease, null, `${label}: no lease was taken`);
        assert.equal(host.typesOf('microphone-open').length, 0, `${label}: no microphone`);
        assert.equal(host.dom.element('settingsDrawer').hidden, true, `${label}: no setup`);

        const button = host.dom.element('btnConnect');
        assert.equal(button.disabled, true, `${label}: Call is not offered`);
        button.onclick();
        await settle(12);
        assert.equal(host.typesOf('microphone-open').length, 0, `${label}: a dispatched Call opened nothing`);
        assert.deepEqual(handshakes(), [], `${label}: the guard held without the DOM in the way`);
        assert.deepEqual(host.unknown, [], `${label}: the current frame made no undeclared host call`);
      } finally {
        await host.dispose();
      }
    }
  });

  test('a service replaced after attach is refused at the Call click, before the microphone', async (t) => {
    // The proof was true at attach. Then the service changes while the window
    // stays open. Its `/status` now comes from a build with no scope and no
    // keys, and a panel that trusted that snapshot would open setup with "No
    // key is set" — a credential prompt for a service mismatch, on a call the
    // old service could not confine. Clicking Call must re-read the proof
    // before it touches the device or the old service.
    const current = await bootService({ provider: fakeProvider(), apiKey: 'probe-key' });
    const historical = await bootHistoricalService();
    const actionOf = (call) => {
      if (typeof call.body !== 'string') return call.body?.action;
      try {
        return JSON.parse(call.body).action;
      } catch {
        return undefined;
      }
    };
    let swapped = false;
    const facade = {
      async request(call) {
        const isAttach = actionOf(call) === 'attach-confirmed';
        const result = await (swapped ? historical : current).request(call);
        if (isAttach) swapped = true;
        return result;
      },
    };
    const host = makeHost({
      service: facade,
      directory: PROJECT_A,
      session: { id: 's-swap', title: 'swap-notes' },
    });
    t.after(async () => {
      await host.dispose();
      await historical.server.stop();
      await current.server.stop();
    });

    host.start();
    await waitFor('the attach against the current service', () => swapped);
    await settle(12);

    const button = host.dom.element('btnConnect');
    assert.equal(button.disabled, false, 'Call was offered by the service that attached');
    const before = historical.requests.length;
    button.onclick();
    await waitFor('the service mismatch at the click', () =>
      /service is out of date/i.test(host.dom.element('liveStatus').textContent));
    await settle(12);

    assert.deepEqual(
      historical.requests.slice(before).filter((request) => request.body?.action !== undefined),
      [],
      'no attach, connect, config or key upload reached the old service',
    );
    assert.equal(historical.server.call.phase, 'idle', 'no call was allocated');
    assert.equal(historical.server.lease, null, 'no lease was taken');
    assert.equal(host.typesOf('microphone-open').length, 0, 'the refusal opened no microphone');
    assert.equal(host.dom.element('settingsDrawer').hidden, true, 'the mismatch did not blame a missing key');
    assert.equal(button.disabled, true, 'Call is blocked');
    assert.equal(
      button.getAttribute('aria-label'),
      'Call. This ChamberVoice service is out of date. Update it before making a call.',
    );
    assert.equal(host.dom.element('scopeTarget').textContent, 'scope unavailable');

    // The poll loop was reading the service that attached. It must stop with
    // the refusal: that service's downlink carries records this window can no
    // longer trust enough to render, adopt or act on.
    const quietFrom = historical.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    await settle(20);
    assert.deepEqual(
      historical.requests.slice(quietFrom).filter((request) => request.path === '/audio/events'),
      [],
      'the refused window stopped reading the downlink',
    );
  });

  test('an existing owner keeps its lease while the current window is refused', async (t) => {
    const service = await bootHistoricalService();
    const seeded = await control(service, 'attach', {
      panelId: 'legacy-owner',
      appVersion: '2.0.0',
      directory: PROJECT_A,
    });
    assert.equal(seeded.status, 200, seeded.text);
    const owned = service.server.lease;
    assert.equal(owned.panelId, 'legacy-owner');

    const host = makeHost({ service, directory: PROJECT_A, session: { id: 's-owned', title: 'owned' } });
    t.after(async () => {
      await host.dispose();
      await service.server.stop();
    });

    host.start();
    await waitFor('the capability preflight', () =>
      service.requests.some((request) => request.path === '/health'));
    await settle(12);

    assert.equal(service.server.lease, owned, 'the existing lease is the same object');
    assert.equal(service.server.lease.panelId, 'legacy-owner', 'ownership did not move');
    assert.equal(host.typesOf('microphone-open').length, 0);
    assert.equal(host.dom.element('btnConnect').disabled, true);
  });

  test('a service that changes after the proof is refused by its own unknown action', async (t) => {
    const historical = await bootHistoricalService();
    const seeded = await control(historical, 'attach', {
      panelId: 'legacy-owner',
      appVersion: '2.0.0',
      directory: PROJECT_A,
    });
    assert.equal(seeded.status, 200, seeded.text);

    // The proof comes from the current service, then the host resolves the old
    // one for every later request. This is the window a precheck alone cannot
    // close; the gated action is what makes the refusal atomic.
    const current = await bootService({ config: null });
    let proofServed = false;
    const facade = {
      async request(call) {
        if (!proofServed && call.method === 'GET' && call.path === '/health') {
          proofServed = true;
          return current.request(call);
        }
        return historical.request(call);
      },
    };
    const host = makeHost({ service: facade, directory: PROJECT_A, session: null });
    t.after(async () => {
      await host.dispose();
      await historical.server.stop();
      await current.server.stop();
    });

    host.start();
    await waitFor('the swapped service to be refused', () =>
      /service is out of date/i.test(host.dom.element('liveStatus').textContent));
    await settle(12);

    const gated = historical.requests.filter(
      (request) => request.body?.action === 'attach-confirmed',
    );
    assert.equal(gated.length, 1, 'the panel used the compatibility-gated action');
    // The historical service dispatches by action, but it renews/supersedes its
    // lease before the switch. With another window holding it, the gated action
    // is refused `409 SUPERSEDED`; with no lease it falls through to
    // `400 BAD_REQUEST`. Either way the owner is untouched: what the panel must
    // never do is fall back to the legacy action that the old handler accepts.
    assert.ok(
      ['BAD_REQUEST', 'SUPERSEDED'].includes(gated[0].responseBody.code),
      `the old service refused the action it does not know (${gated[0].status})`,
    );
    assert.equal(gated[0].status === 400 || gated[0].status === 409, true, gated[0].text);
    assert.equal(
      historical.server.lease.panelId,
      'legacy-owner',
      'the old service changed no owner on the action it does not know',
    );
    assert.equal(
      historical.requests.filter((request) => request.body?.action === 'attach').length,
      1,
      'only the seeded legacy attach reached the old service',
    );
    assert.equal(
      current.requests.filter((request) => request.body?.action === 'attach-confirmed').length,
      0,
      'the panel did not fall back to the historical action',
    );
    assert.equal(host.dom.element('btnConnect').disabled, true);
    assert.equal(host.typesOf('microphone-open').length, 0);
    assert.equal(host.dom.element('settingsDrawer').hidden, true);
  });
});

describe('a matched panel widens and narrows without touching its neighbour', () => {
  test('A reaches Workspace and returns to its session while B keeps its own project and call', async (t) => {
    const { service, providers } = await boot();
    for (const [sessionId, directory, title] of [
      ['s-a', PROJECT_A, 'a-notes'],
      ['s-b', PROJECT_B, 'b-notes'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId,
        projectDirectory: directory,
        content: { type: 'session-created', sessionTitle: title },
      });
    }

    const A = await openWindow(service, PROJECT_A, { id: 's-a', title: 'a-notes' });
    const B = await openWindow(service, PROJECT_B, { id: 's-b', title: 'b-notes' });
    t.after(async () => {
      await A.host.dispose();
      await B.host.dispose();
      await service.server.stop();
    });

    // Both windows present the current handshake.
    assert.equal(A.attach.body.payload.scopeConfirmation, CAPABILITY);
    assert.equal(B.attach.body.payload.scopeConfirmation, CAPABILITY);
    assert.equal(A.attach.body.payload.directory, PROJECT_A);
    assert.equal(B.attach.body.payload.directory, PROJECT_B);

    await pressCall(A);
    await pressCall(B);
    assert.equal(providers.length, 2, 'one provider per call');

    const bContext = ownContext(service, B.panelId);
    const bCallId = bContext.call.callId;
    const bProvider = bContext.provider;
    const bScope = scopeOf(service, B.panelId);
    assert.deepEqual(bScope, {
      mode: 'session',
      sessionId: 's-b',
      directory: PROJECT_B,
    }, 'B starts on its own configured session, not A’s');

    await chooseScope(A, 'workspace');
    assert.equal(scopeOf(service, A.panelId).mode, 'workspace');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'every project');
    assert.equal(ownContext(service, B.panelId), bContext, 'B still owns its context');
    assert.equal(bContext.call.callId, bCallId, 'B’s call id did not change');
    assert.equal(bContext.provider, bProvider, 'B’s provider did not change');
    assert.deepEqual(scopeOf(service, B.panelId), bScope, 'B’s boundary did not move with A’s');

    // B still works after A widened: its own session is reachable.
    bProvider.emit('toolCall', {
      callId: 'b-read-after-widen',
      name: 'read_reply',
      args: { session: 'b-notes' },
    });
    await waitFor('B’s read after A widened', () => bProvider.toolResults.length === 1);
    assert.equal(bProvider.toolResults[0].output.ok, true, JSON.stringify(bProvider.toolResults[0].output));
    assert.match(JSON.stringify(bProvider.toolResults[0].output), /All nine tools ran/);

    await chooseScope(A, 'session');
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-a',
      directory: PROJECT_A,
    });
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'a-notes');
    assert.equal(ownContext(service, B.panelId), bContext);
    assert.equal(bContext.call.callId, bCallId);
    assert.equal(bContext.provider, bProvider);
    assert.deepEqual(scopeOf(service, B.panelId), bScope);

    // And B still works after A narrowed. Its provider is the same adapter; a
    // second read proves the neighbour's call was not replaced by A's changes.
    bProvider.emit('toolCall', {
      callId: 'b-read-after-narrow',
      name: 'read_reply',
      args: { session: 'b-notes' },
    });
    await waitFor('B’s read after A narrowed', () => bProvider.toolResults.length === 2);
    assert.equal(bProvider.toolResults[1].output.ok, true, JSON.stringify(bProvider.toolResults[1].output));
    assert.equal(providers.length, 2, 'scope changes created no provider');
  });

  test('a refused direct connect leaves an existing owner and its live call untouched', async (t) => {
    const { service, providers } = await boot();
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-own',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'own-notes' },
    });
    const A = await openWindow(service, PROJECT_A, { id: 's-own', title: 'own-notes' });
    t.after(async () => {
      await A.host.dispose();
      await service.server.stop();
    });
    await pressCall(A);

    const before = ownContext(service, A.panelId);
    const callId = before.call.callId;
    const provider = before.provider;

    const refused = await control(service, 'connect', {
      directory: PROJECT_A,
      scope: { mode: 'workspace', sessionId: null, directory: null },
    }, A.panelId);
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(ownContext(service, A.panelId), before, 'the owner kept its context');
    assert.equal(before.call.callId, callId, 'the live call id survived the refused connect');
    assert.equal(before.provider, provider, 'the live provider survived the refused connect');
    assert.equal(providers.length, 1, 'the refused connect created no second provider');
    assert.equal(scopeOf(service, A.panelId).mode, 'session', 'the refused widening changed no boundary');

    // A missing ordering number on a live scope write is refused too, before
    // the boundary moves. The current panel always sends `intent`.
    const unordered = await control(service, 'scope', {
      callId,
      scope: { mode: 'workspace', sessionId: null, directory: null },
    }, A.panelId);
    assert.equal(unordered.status, 400, unordered.text);
    assert.equal(unordered.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.equal(ownContext(service, A.panelId), before);
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-own',
      directory: PROJECT_A,
    }, 'an unordered write cannot widen a live call');
  });
});

describe('the asset URL gets a new cache identity without a version change', () => {
  test('both cached panels were served the same bare-version asset URL', () => {
    // This is the problem the hash solves: a host that caches by URL keeps the
    // old `main.js?v=2.1.0` for a repaired 2.1.0 panel. The two fixtures are the
    // real committed HTML, so the claim is about bytes that were served.
    for (const commit of ['f03cfa3', '8075563']) {
      const html = fs.readFileSync(path.join(FIXTURES, commit, 'index.html'), 'utf8');
      const id = /src="\.\/main\.js\?v=([^"]+)"/.exec(html)?.[1];
      assert.equal(id, '2.1.0', `${commit} was served at the bare version URL`);
    }
  });

  test('two builds of 2.1.0 with different bytes get different content ids', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-cache-identity-'));
    try {
      for (const dir of ['panel', 'shared']) {
        fs.cpSync(path.join(ROOT, dir), path.join(tmp, dir), { recursive: true });
      }
      fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(tmp, 'package.json'));
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), 'dir');

      const build = () => {
        execFileSync(process.execPath, [path.join(tmp, 'panel', 'build.mjs')], {
          cwd: tmp,
          stdio: 'pipe',
        });
        const html = fs.readFileSync(path.join(tmp, 'panel', 'index.html'), 'utf8');
        const main = fs.readFileSync(path.join(tmp, 'panel', 'main.js'));
        const id = /src="\.\/main\.js\?v=([^"]+)"/.exec(html)?.[1];
        return { html, main, id };
      };

      const first = build();
      const firstVersion = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version;
      assert.equal(firstVersion, '2.1.0');
      assert.match(first.id, /^2\.1\.0-[0-9a-f]{12}$/);
      assert.equal(
        first.id,
        `2.1.0-${crypto.createHash('sha256').update(first.main).digest('hex').slice(0, 12)}`,
        'the URL names the bundle bytes it serves',
      );

      // Change one shipped string, so the next build is a different panel with
      // the same package version.
      const copyPath = path.join(tmp, 'panel', 'copy.ts');
      const copy = fs.readFileSync(copyPath, 'utf8');
      const changed = copy.replace("idle: 'Microphone is off.'", "idle: 'Microphone is off!'");
      assert.notEqual(changed, copy, 'the cache probe changed a shipped string');
      fs.writeFileSync(copyPath, changed);

      const second = build();
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version, '2.1.0');
      assert.match(second.id, /^2\.1\.0-[0-9a-f]{12}$/);
      assert.notEqual(second.id, first.id, 'different panel bytes have different cache identities');
      assert.equal(
        second.id,
        `2.1.0-${crypto.createHash('sha256').update(second.main).digest('hex').slice(0, 12)}`,
      );
      assert.notDeepEqual(second.main, first.main, 'the bundle bytes really changed');
      assert.equal(
        first.html.replace(first.id, second.id),
        second.html,
        'only the asset query changed in the HTML',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
