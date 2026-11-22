/**
 * The one selector across Scope, Provider, Model and Voice.
 *
 * These cases drive the committed bundle through the same fake host the other
 * panel tests use. They pin what a browser would do with a pointer and a
 * keyboard: the list opens without moving focus, a row press does not blur the
 * trigger, Escape closes the list before the sheet, and free text survives.
 *
 * They cannot prove layout, clipping, contrast or a real `:focus-visible`
 * match; jsdom and this harness have no layout engine. Those stay unverified.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeHost } from './helpers/frame.js';
import { loadSource } from './helpers/load.js';
import { bootService, fakeProvider, tick } from './helpers/inprocess.js';

const { PRICING_SCHEDULE } = await loadSource('service/cost.ts');
const { MODEL_SUGGESTIONS, VOICE_SUGGESTIONS } = await loadSource('shared/selector-options.ts');

const PROJECT = '/workspace/code/demo';
const settle = (turns = 10) => tick(turns);

async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function openFrame(t) {
  const service = await bootService({ provider: fakeProvider() });
  const host = makeHost({
    service,
    directory: PROJECT,
    session: { id: 's-select', title: 'select-notes' },
  });
  const before = service.requests.length;
  host.start();
  await waitFor('the attach', () =>
    service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
  const attach = service.requests
    .slice(before)
    .find((request) => request.body?.action === 'attach-confirmed');
  await settle(12);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  return { service, host, panelId: attach.body.payload.panelId };
}

async function pressCall(host) {
  const button = host.dom.element('btnConnect');
  assert.equal(button.disabled, false, 'pressed a disabled Call button');
  button.onclick();
  await waitFor('a live call', () => host.dom.element('connectLabel').textContent === 'Hang up');
  await settle(6);
}

function popupOf(host) {
  return host.dom.document.body.children.find((child) => child.className === 'cv-popup') ?? null;
}

function rowsOf(popup) {
  return popup.children.filter((child) => child.className === 'cv-option');
}

/** A keydown whose methods are callable from the bundle, with flags for the test. */
function key(element, value) {
  const state = { defaultPrevented: false, stopped: false };
  element.dispatchEvent({
    type: 'keydown',
    key: value,
    preventDefault() {
      state.defaultPrevented = true;
    },
    stopPropagation() {
      state.stopped = true;
    },
  });
  return state;
}

describe('Scope: one control, the same keyboard and pointer result', () => {
  test('ArrowDown opens without moving focus, moves one row, Enter picks', async (t) => {
    const { service, host, panelId } = await openFrame(t);
    await pressCall(host);

    const trigger = host.dom.element('scopeSelect');
    trigger.focus();
    key(trigger, 'ArrowDown');
    await settle(2);

    const popup = popupOf(host);
    assert.ok(popup, 'the listbox opened');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(trigger.getAttribute('aria-controls'), popup.id);
    assert.equal(host.dom.document.activeElement, trigger, 'focus stayed on the trigger');

    const active = trigger.getAttribute('aria-activedescendant');
    assert.ok(active, 'a row is described as active');
    const activeRow = popup.children.find((child) => child.id === active);
    assert.equal(activeRow.getAttribute('data-id'), 'project', 'the open moved one row');

    key(trigger, 'Enter');
    await waitFor('the project scope', () => service.server.byOwner.get(panelId)?.scope?.mode === 'project');
    await settle(8);

    assert.equal(trigger.value, 'project');
    assert.equal(popupOf(host), null, 'the list closed after the choice');
    assert.equal(host.dom.element('scopeTarget').textContent, 'demo');
  });

  test('a press on a row is not lost to the trigger blur', async (t) => {
    const { service, host, panelId } = await openFrame(t);
    await pressCall(host);

    const trigger = host.dom.element('scopeSelect');
    trigger.focus();
    key(trigger, 'ArrowDown');
    await settle(2);
    const popup = popupOf(host);
    assert.ok(popup);

    const row = rowsOf(popup).find((entry) => entry.getAttribute('data-id') === 'workspace');
    assert.ok(row, 'the workspace row is present');

    // A real browser would blur the trigger on mousedown. The row prevents that
    // default, so focusout cannot close the list before the click lands. The
    // popup itself must stay pressable so its scrollbar still works.
    assert.notEqual(
      popup.dispatchEvent({ type: 'mousedown', cancelable: true }),
      false,
      'a press on the list itself is not swallowed',
    );
    assert.equal(
      row.dispatchEvent({ type: 'mousedown', cancelable: true }),
      false,
      'the press default was prevented on the row',
    );
    row.dispatchEvent({ type: 'click' });

    await waitFor(
      'the workspace scope',
      () => service.server.byOwner.get(panelId)?.scope?.mode === 'workspace',
    );
    await settle(8);

    assert.equal(trigger.value, 'workspace');
    assert.equal(popupOf(host), null);
    assert.equal(host.dom.element('scopeTarget').textContent, 'every project');
  });
});

/**
 * Type-ahead on the collapsed scope is navigation, never a choice.
 *
 * A native select commits the first prefix match as soon as the key is pressed.
 * Scope cannot behave that way: a letter moves toward a wider boundary, and the
 * call's access may only change on an explicit Enter or press. These cases
 * count the panel's own `/control` scope writes and read the boundary the
 * service enforces, not the painted label.
 */
describe('Scope type-ahead highlights without changing what the call may reach', () => {
  const scopeWrites = (service) => service.requests.filter((entry) => entry.body?.action === 'scope');

  function activeRow(popup, trigger) {
    const id = trigger.getAttribute('aria-activedescendant');
    return popup.children.find((child) => child.id === id) ?? null;
  }

  test('letters, prefix, hover and dismissal leave access alone until Enter', async (t) => {
    const { service, host, panelId } = await openFrame(t);
    await pressCall(host);

    const start = scopeWrites(service).length;
    const enforced = () => service.server.byOwner.get(panelId)?.scope?.mode;
    assert.equal(enforced(), 'session', 'the synthetic call starts at its session');

    const trigger = host.dom.element('scopeSelect');
    const bar = host.dom.element('scopeBar');
    const hint = bar.title;
    trigger.focus();

    // One letter on the collapsed control opens the list and highlights the
    // match. Nothing is written, so nothing wider becomes reachable.
    key(trigger, 'w');
    await settle(2);
    assert.ok(popupOf(host), 'the collapsed control opened its list');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'workspace');
    assert.equal(
      activeRow(popupOf(host), trigger)?.getAttribute('aria-selected'),
      'false',
      'a highlight is not the chosen row',
    );
    assert.deepEqual(
      rowsOf(popupOf(host))
        .filter((row) => row.getAttribute('aria-selected') === 'true')
        .map((row) => row.getAttribute('data-id')),
      ['session'],
      'the chosen row is still the confirmed boundary',
    );
    assert.equal(scopeWrites(service).length, start, 'typing wrote no scope');
    assert.equal(enforced(), 'session', 'the service still enforces the session');
    assert.equal(trigger.value, 'session', 'the control still shows the confirmed boundary');
    assert.equal(
      host.dom.element('scopeTarget').textContent,
      'select-notes',
      'the confirmed target under the control did not move',
    );
    assert.equal(
      bar.classList.contains('pending'),
      false,
      'a highlight is not painted as a request in flight',
    );
    assert.equal(bar.title, hint, 'the bar keeps its own tooltip while a row is highlighted');

    // Escape closes what the letter opened and leaves the boundary alone.
    key(trigger, 'Escape');
    await settle(2);
    assert.equal(popupOf(host), null);
    assert.equal(trigger.getAttribute('aria-activedescendant'), null);
    assert.equal(scopeWrites(service).length, start);
    assert.equal(enforced(), 'session');

    // A second letter and a prefix continue the navigation in the same way.
    key(trigger, 'p');
    await settle(2);
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'project');
    key(trigger, 'r');
    await settle(2);
    assert.equal(
      activeRow(popupOf(host), trigger)?.getAttribute('data-id'),
      'project',
      'pr kept the prefix match',
    );
    assert.equal(scopeWrites(service).length, start);
    assert.equal(enforced(), 'session');

    // A hover moves the highlight the same way typing does: it is not a press.
    const workspaceRow = rowsOf(popupOf(host)).find(
      (row) => row.getAttribute('data-id') === 'workspace',
    );
    workspaceRow.dispatchEvent({ type: 'pointerenter' });
    await settle(2);
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'workspace');
    assert.equal(scopeWrites(service).length, start);
    assert.equal(enforced(), 'session');

    // Typing while the list is already open only moves the highlight too.
    key(trigger, 'p');
    await settle(2);
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'project');
    assert.equal(scopeWrites(service).length, start);

    // Tab dismisses without choosing.
    key(trigger, 'Tab');
    await settle(2);
    assert.equal(popupOf(host), null);
    assert.equal(scopeWrites(service).length, start);
    assert.equal(enforced(), 'session');

    // A press outside the control dismisses it the same way. The document
    // listener is the only path that closes a list the person clicks away from.
    key(trigger, 'p');
    await settle(2);
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'project');
    host.dispatchDocument('pointerdown', { target: host.dom.element('scopeTarget') });
    await settle(2);
    assert.equal(popupOf(host), null, 'the outside press closed the list');
    assert.equal(scopeWrites(service).length, start);
    assert.equal(enforced(), 'session');
    assert.equal(trigger.value, 'session');

    // Enter on the highlighted row is the one explicit choice: exactly one
    // request, and the service really enforces it afterwards.
    key(trigger, 'p');
    await settle(2);
    key(trigger, 'Enter');
    await waitFor('the project scope', () => enforced() === 'project');
    await settle(8);
    const writes = scopeWrites(service);
    assert.equal(writes.length, start + 1, 'one letter plus Enter wrote once');
    assert.equal(writes.at(-1).body.payload.scope.mode, 'project');
    assert.equal(trigger.value, 'project');
    assert.equal(popupOf(host), null);

    // A press on a row is the other explicit choice, and it is also one write.
    key(trigger, 'ArrowDown');
    await settle(2);
    const sessionRow = rowsOf(popupOf(host)).find(
      (row) => row.getAttribute('data-id') === 'session',
    );
    sessionRow.dispatchEvent({ type: 'click' });
    await waitFor('the session scope', () => enforced() === 'session');
    await settle(8);
    assert.equal(scopeWrites(service).length, start + 2, 'one press wrote once');
    assert.equal(trigger.value, 'session');

    // Choosing the boundary the call already has is a choice but not a change:
    // it closes the list and writes nothing. "Exactly once" must not turn into
    // "at least once" on the mode the call already runs in.
    key(trigger, 's');
    await settle(2);
    assert.equal(activeRow(popupOf(host), trigger)?.getAttribute('data-id'), 'session');
    key(trigger, 'Enter');
    await settle(8);
    assert.equal(popupOf(host), null);
    assert.equal(scopeWrites(service).length, start + 2, 'choosing the current boundary wrote nothing');
    assert.equal(enforced(), 'session');
  });

  test('a disabled scope ignores type-ahead entirely', async (t) => {
    const { service, host, panelId } = await openFrame(t);
    await pressCall(host);

    const start = scopeWrites(service).length;
    const trigger = host.dom.element('scopeSelect');
    // The state `setScopeUnenforceable` puts the control in: no boundary may be
    // offered, so a key cannot even open the list.
    trigger.disabled = true;
    trigger.focus();

    key(trigger, 'w');
    key(trigger, 'p');
    key(trigger, 'ArrowDown');
    await settle(4);

    assert.equal(popupOf(host), null);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(scopeWrites(service).length, start);
    assert.equal(service.server.byOwner.get(panelId)?.scope?.mode, 'session');
    assert.equal(trigger.value, 'session');
  });
});

describe('Provider keeps the native select type-ahead', () => {
  test('one letter on the collapsed control commits it and opens no list', async (t) => {
    const { host } = await openFrame(t);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const trigger = host.dom.element('settingProvider');
    trigger.focus();
    key(trigger, 'o');
    await settle(2);

    assert.equal(trigger.value, 'openai-realtime', 'the first prefix match is the choice');
    assert.equal(popupOf(host), null, 'a select writes without opening anything');
    assert.equal(host.dom.element('settingKeyLabel').textContent, 'OpenAI API key');
  });
});

describe('Escape dismisses the list before the sheet', () => {
  test('with a list open the key stops at the control and the sheet stays', async (t) => {
    const { host } = await openFrame(t);
    const settings = host.dom.element('settingsDrawer');
    host.dom.element('btnSettings').onclick();
    assert.equal(settings.hidden, false);

    const trigger = host.dom.element('settingProvider');
    trigger.focus();
    key(trigger, 'ArrowDown');
    await settle(2);
    assert.ok(popupOf(host), 'the provider list opened');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');

    const escape = key(trigger, 'Escape');
    await settle(2);
    assert.equal(escape.defaultPrevented, true);
    assert.equal(escape.stopped, true, 'the document handler never saw the key');
    assert.equal(popupOf(host), null, 'only the popup closed');
    assert.equal(settings.hidden, false, 'the sheet stayed open');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');

    // With no list open the key is not consumed: the sheet handler closes it.
    const second = key(trigger, 'Escape');
    assert.equal(second.stopped, false);
    host.dispatchDocument('keydown', { key: 'Escape' });
    assert.equal(settings.hidden, true);
  });
});

describe('Model and Voice stay editable', () => {
  test('an unmatched model and voice are saved exactly as typed', async (t) => {
    const { service, host } = await openFrame(t);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const model = host.dom.element('settingModel');
    const voice = host.dom.element('settingVoice');
    model.value = 'my-custom-model.v2';
    model.dispatchEvent({ type: 'input' });
    voice.value = 'My Custom Voice';
    voice.dispatchEvent({ type: 'input' });

    host.dom.element('btnSaveSettings').onclick();
    await waitFor(
      'the custom config',
      () => service.server.panelConfig?.model === 'my-custom-model.v2',
    );
    assert.equal(service.server.panelConfig.voice, 'My Custom Voice');
    assert.equal(model.value, 'my-custom-model.v2', 'the field kept the typed value');
    assert.equal(voice.value, 'My Custom Voice');
  });

  test('typing filters the suggestions and never rewrites the field', async (t) => {
    const { host } = await openFrame(t);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const model = host.dom.element('settingModel');
    model.focus();
    model.value = 'gemini';
    model.dispatchEvent({ type: 'input' });
    await settle(2);

    const popup = popupOf(host);
    assert.ok(popup, 'typing opened the list');
    const rows = rowsOf(popup);
    assert.ok(rows.length > 0);
    assert.ok(
      rows.every((row) => row.getAttribute('data-id').includes('gemini')),
      'only matching suggestions remain',
    );
    assert.equal(model.value, 'gemini', 'the typed text is the field value');

    model.value = 'private-model-9';
    model.dispatchEvent({ type: 'input' });
    await settle(2);
    assert.equal(rowsOf(popupOf(host)).length, 0, 'no suggestion matches');
    assert.match(popupOf(host).children[0].textContent, /kept/i);
    key(model, 'Escape');
    await settle(2);
    assert.equal(model.value, 'private-model-9', 'Escape kept the free text');
  });

  test('Enter keeps what was typed unless a suggestion was highlighted', async (t) => {
    const { host } = await openFrame(t);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const model = host.dom.element('settingModel');
    model.focus();
    model.value = 'gemini-3';
    model.dispatchEvent({ type: 'input' });
    await settle(2);
    assert.ok(rowsOf(popupOf(host)).length > 0, 'suggestions match the prefix');
    assert.equal(
      model.getAttribute('aria-activedescendant'),
      null,
      'opening a suggestion list highlights nothing by itself',
    );

    // Enter accepts what the person wrote. It must not substitute the first
    // suggestion for a partial id the service might accept.
    key(model, 'Enter');
    await settle(2);
    assert.equal(popupOf(host), null, 'Enter closed the list');
    assert.equal(model.value, 'gemini-3', 'the typed id survived Enter');

    // A highlighted row is a real choice, and Enter takes it.
    key(model, 'ArrowDown');
    await settle(2);
    assert.ok(model.getAttribute('aria-activedescendant'), 'ArrowDown highlighted a row');
    key(model, 'Enter');
    await settle(2);
    assert.equal(model.value, 'gemini-3.8-live', 'the highlighted suggestion was chosen');
  });
});

describe('the suggestion lists stay traceable to the repo', () => {
  test('the Gemini models offered are exactly the priced models', () => {
    assert.deepEqual(
      [...MODEL_SUGGESTIONS['gemini-live']].sort(),
      Object.keys(PRICING_SCHEDULE).sort(),
      'a suggested model and a priced model cannot drift apart',
    );
  });

  test('each provider offers at least one voice and no duplicate id', () => {
    for (const provider of Object.keys(VOICE_SUGGESTIONS)) {
      const voices = VOICE_SUGGESTIONS[provider];
      assert.ok(voices.length > 0, `${provider} offers a voice`);
      assert.equal(new Set(voices).size, voices.length, `${provider} has no repeated voice`);
    }
  });
});

describe('the provider choice stays local and scopes the suggestions', () => {
  test('picking OpenAI sends nothing, clears the key, and offers its model', async (t) => {
    const { service, host } = await openFrame(t);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const before = service.requests.filter((request) => request.path !== '/audio/events').length;
    const provider = host.dom.element('settingProvider');
    host.dom.element('settingKey').value = 'typed-for-gemini';
    provider.focus();
    key(provider, 'ArrowDown');
    await settle(2);
    const row = rowsOf(popupOf(host)).find(
      (entry) => entry.getAttribute('data-id') === 'openai-realtime',
    );
    assert.ok(row);
    row.dispatchEvent({ type: 'click' });
    await settle(4);

    assert.equal(
      service.requests.filter((request) => request.path !== '/audio/events').length,
      before,
      'a provider pick made no service request',
    );
    assert.equal(host.dom.element('settingKey').value, '', 'the previous key was cleared');
    assert.equal(
      host.dom.element('settingKeyLabel').textContent,
      'OpenAI API key',
      'the key is labelled for the visible provider',
    );

    const model = host.dom.element('settingModel');
    model.focus();
    key(model, 'ArrowDown');
    await settle(2);
    const ids = rowsOf(popupOf(host)).map((entry) => entry.getAttribute('data-id'));
    assert.deepEqual(ids, ['gpt-realtime'], 'the suggestions follow the provider');
  });
});

describe('a locked field cannot open a list', () => {
  test('during a call the provider trigger ignores a click', async (t) => {
    const { host } = await openFrame(t);
    await pressCall(host);
    host.dom.element('btnSettings').onclick();
    await settle(4);

    const provider = host.dom.element('settingProvider');
    assert.equal(provider.disabled, true);
    provider.focus();
    provider.dispatchEvent({ type: 'click' });
    await settle(2);
    assert.equal(popupOf(host), null, 'no list opened on a disabled control');
  });
});
