/**
 * The frame: the committed `panel/main.js` bundle running in a `node:vm`
 * context, with the host on the other end of the SDK's own postMessage
 * protocol.
 *
 * Why the built bundle and not `panel/main.ts`? `build-hygiene` already proves
 * the committed bundle matches its sources byte for byte; loading the shipped
 * artefact is the only way a test can catch a `0.0.0` version define, a
 * missing rewrite of a source file, or a bundle built without the panel's
 * single module graph.
 *
 * Why a hand-written host rather than a stubbed `openchamber` global? OpenChamber
 * SDK 2.7.2 has no such global: `connectHost()` talks to `window.parent` over
 * the documented guest protocol (`sdk/dist/host.js:39-60`). This harness plays
 * that parent, validates nothing it is not asked to, and **throws on any
 * message type it does not know** — which is what "no undeclared host call"
 * means for this SDK.
 *
 * The `service-request` messages are answered by the real in-process service,
 * so the frame is driven against the real handler exactly as the other layer is.
 */

/* eslint-disable no-undef -- this file runs inside a vm context on purpose. */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { hostTheme } from './host-theme.js';

const HOST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The SDK wire constants (`sdk/dist/api-version.js`), not re-invented here. */
export const CHANNEL = 'openchamber.sdk';
export const API_VERSION = 1;

const IDS = [
  'statusBadge',
  'statusText',
  'costBadge',
  'costBadgeValue',
  'hudCostTotal',
  'hudAudioTokens',
  'hudTextTokens',
  'hudTotalTokens',
  'hudDuration',
  'voiceStatusText',
  'liveStatus',
  'voiceActivityLabel',
  'noticeLine',
  'pageTopbar',
  'pageStage',
  'btnStopAudio',
  'btnMute',
  'muteLabel',
  'btnConnect',
  'connectLabel',
  'btnRetry',
  'btnSettings',
  'btnTranscript',
  'inputCommand',
  'btnSendCommand',
  'transcriptSheet',
  'btnCloseTranscript',
  'settingsDrawer',
  'btnCloseSettings',
  'settingProvider',
  'settingKey',
  'settingKeyLabel',
  'settingModel',
  'settingModelToggle',
  'settingVoice',
  'settingVoiceToggle',
  'settingsHint',
  'btnSaveSettings',
  'sessionList',
  'sessionCountBadge',
  'transcriptBox',
  'btnCopyTranscript',
  'btnClearTranscript',
  'usageStrip',
  'orbCanvas',
  'scopeBar',
  'scopeSelect',
  'scopeTarget',
];

/** Every descendant of `node`, depth first, in document order. */
function descendantsOf(node) {
  const out = [];
  for (const child of node.children ?? []) {
    out.push(child);
    out.push(...descendantsOf(child));
  }
  return out;
}

/** Resolve a token value the host theme writes (`#rrggbb`) to the CSS colour a
 * computed style would report. The orb's probe reads `var(--primary)` through
 * `getComputedStyle`, so the fake has to answer in the same shape. */
function resolveHostColor(value) {
  if (typeof value !== 'string' || value === '') return 'rgb(237, 237, 234)';
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (!hex) return value;
  const n = Number.parseInt(hex[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** One fake element: every property the panel's view writes, and nothing else. */
function makeElement(tag = 'div', id = null) {
  const listeners = new Map();
  const element = {
    tagName: tag.toUpperCase(),
    id,
    children: [],
    parentElement: null,
    ownerDocument: null,
    style: {
      setProperty(name, value) {
        this[name] = value;
      },
    },
    dataset: {},
    classList: {
      _set: new Set(),
      add(...names) {
        for (const name of names) this._set.add(name);
      },
      remove(...names) {
        for (const name of names) this._set.delete(name);
      },
      toggle(name, force) {
        if (force === true) this._set.add(name);
        else if (force === false) this._set.delete(name);
        else if (this._set.has(name)) this._set.delete(name);
        else this._set.add(name);
      },
      contains(name) {
        return this._set.has(name);
      },
    },
    textContent: '',
    innerHTML: '',
    className: '',
    value: '',
    placeholder: '',
    title: '',
    disabled: false,
    checked: false,
    hidden: false,
    inert: false,
    attributes: {},
    onclick: null,
    oninput: null,
    width: 0,
    height: 0,
    /** Number of full draws; `clearRect` starts every orb frame. */
    drawCount: 0,
    appendChild(child) {
      child.parentElement = this;
      if (child.ownerDocument === null && this.ownerDocument) child.ownerDocument = this.ownerDocument;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((entry) => entry !== child);
      child.parentElement = null;
      return child;
    },
    append(...nodes) {
      for (const node of nodes) this.appendChild(node);
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((entry) => entry !== this);
        this.parentElement = null;
      }
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name);
    },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    },
    contains(node) {
      if (node === this) return true;
      return descendantsOf(this).includes(node);
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      const init = typeof event === 'string' ? { type: event } : event;
      const dispatched = {
        type: init.type,
        target: this,
        currentTarget: this,
        defaultPrevented: init.defaultPrevented === true,
        preventDefault() {
          dispatched.defaultPrevented = true;
        },
        ...init,
      };
      // `...init` after the defaults would overwrite `target`; keep ours.
      dispatched.target = this;
      dispatched.currentTarget = this;
      for (const listener of listeners.get(dispatched.type) ?? []) {
        if (typeof listener === 'function') listener(dispatched);
        else if (typeof listener.handleEvent === 'function') listener.handleEvent(dispatched);
      }
      return !dispatched.defaultPrevented;
    },
    querySelector(selector) {
      const all = descendantsOf(this);
      if (selector.startsWith('.')) {
        const name = selector.slice(1);
        return all.find((entry) => String(entry.className ?? '').split(/\s+/).includes(name)) ?? null;
      }
      if (selector.startsWith('#')) {
        return all.find((entry) => entry.id === selector.slice(1)) ?? null;
      }
      return all.find((entry) => entry.tagName === selector.toUpperCase()) ?? null;
    },
    querySelectorAll(selector) {
      const all = descendantsOf(this);
      // The panel uses one compound selector of tag groups; tag names and the
      // `:not([disabled])` part are all this fake has to understand.
      const tags = new Set(
        selector
          .split(',')
          .map((part) => part.trim().split(':')[0].trim().toLowerCase())
          .filter((part) => /^[a-z]+$/.test(part)),
      );
      if (tags.size === 0) return all;
      return all.filter((entry) => tags.has(entry.tagName.toLowerCase()) && entry.disabled !== true);
    },
    getBoundingClientRect() {
      if (id === 'orbCanvas') {
        return { width: 240, height: 240, top: 0, left: 0, right: 240, bottom: 240 };
      }
      return { width: 500, height: 48, top: 0, left: 0, right: 500, bottom: 48 };
    },
    getContext(kind) {
      if (kind !== '2d') return null;
      const gradient = { addColorStop() {} };
      const context = {
        setTransform() {},
        scale() {},
        translate() {},
        rotate() {},
        clearRect() {
          element.drawCount += 1;
        },
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc() {},
        rect() {},
        fill() {},
        stroke() {},
        fillRect() {},
        setLineDash() {},
        createLinearGradient() {
          return gradient;
        },
        createRadialGradient() {
          return gradient;
        },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        shadowBlur: 0,
        shadowColor: '',
      };
      this.context = context;
      return context;
    },
  };
  return element;
}

/** A fake DOM with every element id the panel's markup contract names. */
export function makeDom() {
  const registry = new Map();
  const tagFor = (id) => {
    if (id === 'orbCanvas') return 'canvas';
    if (id === 'settingProvider' || id === 'scopeSelect') return 'select';
    if (id === 'settingModelToggle' || id === 'settingVoiceToggle') return 'button';
    if (id === 'settingModel' || id === 'settingVoice' || id === 'settingKey' || id === 'inputCommand') return 'input';
    if (id === 'settingKeyLabel') return 'label';
    if (id === 'scopeTarget') return 'span';
    if (id === 'transcriptSheet' || id === 'settingsDrawer') return 'section';
    if (id === 'pageTopbar') return 'header';
    if (id === 'pageStage') return 'main';
    if (id === 'voiceStatusText' || id === 'liveStatus' || id === 'voiceActivityLabel' || id === 'noticeLine') return 'p';
    if (id.startsWith('btn')) return 'button';
    return 'div';
  };
  for (const id of IDS) registry.set(id, makeElement(tagFor(id), id));

  const documentRef = {};
  for (const element of registry.values()) element.ownerDocument = documentRef;

  const documentElement = makeElement('html');
  const body = makeElement('body');
  documentElement.ownerDocument = documentRef;
  body.ownerDocument = documentRef;

  // The two sheets own their focusable controls. The panel's Tab containment
  // walks `sheet.querySelectorAll(...)`, so the fake tree has to reflect the
  // markup rather than the flat id registry.
  const sheetChildren = {
    transcriptSheet: [
      'btnCopyTranscript',
      'btnClearTranscript',
      'btnCloseTranscript',
      'inputCommand',
      'btnSendCommand',
    ],
    settingsDrawer: [
      'btnCloseSettings',
      'settingProvider',
      'settingKey',
      'settingModel',
      'settingModelToggle',
      'settingVoice',
      'settingVoiceToggle',
      'btnSaveSettings',
    ],
  };
  for (const [sheetId, childIds] of Object.entries(sheetChildren)) {
    const sheet = registry.get(sheetId);
    for (const childId of childIds) sheet.appendChild(registry.get(childId));
  }

  const documentListeners = new Map();
  Object.assign(documentRef, {
    documentElement,
    body,
    activeElement: body,
    hidden: false,
    visibilityState: 'visible',
    getElementById(id) {
      return registry.get(id) ?? null;
    },
    createElement: (tag) => {
      const created = makeElement(tag);
      created.ownerDocument = documentRef;
      return created;
    },
    createTextNode: (text) => ({ nodeType: 3, textContent: text, ownerDocument: documentRef }),
    createDocumentFragment: () => {
      const fragment = makeElement('fragment');
      fragment.ownerDocument = documentRef;
      return fragment;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Set());
      documentListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      documentListeners.get(type)?.delete(listener);
    },
    execCommand() {
      return true;
    },
  });

  return {
    document: documentRef,
    element: (id) => registry.get(id),
    /** Dispatch a document-level event, as the browser would for `keydown`. */
    dispatchDocument(type, init = {}) {
      const event = { type, ...init, target: documentRef, defaultPrevented: false };
      event.preventDefault = () => {
        event.defaultPrevented = true;
      };
      for (const listener of documentListeners.get(type) ?? []) {
        if (typeof listener === 'function') listener(event);
        else if (typeof listener.handleEvent === 'function') listener.handleEvent(event);
      }
      return event;
    },
  };
}

/**
 * A `MessageEvent` the vm realm can `instanceof` against. Node's own refuses a
 * non-`MessagePort` `source`, and the SDK's `acceptSource` needs the frame's own
 * window there, so the class is this file's own — the bundle only ever asks
 * `instanceof MessageEvent`, `source` and `data`.
 */
class FrameMessageEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.data = init.data;
    this.source = init.source ?? null;
    this.origin = 'file://';
  }
}

/**
 * One frame and the host on the other side.
 *
 * `posts` is every message the frame sent, in order — the wire the brief asks
 * about when it says a test must prove which host members were touched.
 * `unknown` collects message types the host does not implement; the test fails
 * if it is not empty.
 */
export function makeHost({
  service,
  directory = '/workspace/code/demo',
  session = null,
  reducedMotion = false,
  theme = 'dark',
  bundle = path.join(HOST_DIR, 'panel', 'main.js'),
}) {
  const posts = [];
  const sent = [];
  const unknown = [];
  const messageListeners = new Set();
  const windowListeners = new Map();

  // Animation frames are recorded, not driven by a real clock. A test flushes
  // them explicitly, which is what lets it count draws without a browser.
  let frameSeq = 0;
  const animationFrames = new Map();
  const requestFrame = (callback) => {
    frameSeq += 1;
    animationFrames.set(frameSeq, callback);
    return frameSeq;
  };
  const cancelFrame = (id) => {
    animationFrames.delete(id);
  };

  let motionMatches = reducedMotion === true;
  const motionListeners = new Set();
  const mediaQuery = {
    media: '(prefers-reduced-motion: reduce)',
    get matches() {
      return motionMatches;
    },
    addEventListener(type, listener) {
      if (type === 'change') motionListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'change') motionListeners.delete(listener);
    },
    addListener(listener) {
      motionListeners.add(listener);
    },
    removeListener(listener) {
      motionListeners.delete(listener);
    },
  };

  const frameWindow = {
    parent: null,
    devicePixelRatio: 1,
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
    matchMedia(query) {
      if (query === '(prefers-reduced-motion: reduce)') return mediaQuery;
      return {
        media: query,
        matches: false,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      };
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      windowListeners.get(type)?.delete(listener);
    },
    postMessage(message) {
      posts.push(message);
    },
  };

  const deliver = (data) => {
    sent.push(data);
    // `source` is the *parent* window: the SDK's `acceptSource` is
    // `source === target.parent` (`sdk/dist/host.js:44,110-113`), so a message
    // attributed to the frame itself is dropped without a word.
    const event = new FrameMessageEvent('message', { data, source: frameWindow.parent });
    for (const listener of messageListeners) listener(event);
    for (const listener of windowListeners.get('message') ?? []) listener(event);
  };

  /** Dispatch a DOM event on the frame's window, as the browser would. */
  function dispatch(type, init = {}) {
    const event = { type, ...init, target: frameWindow, preventDefault() {} };
    for (const listener of windowListeners.get(type) ?? []) {
      if (typeof listener === 'function') listener(event);
      else if (typeof listener.handleEvent === 'function') listener.handleEvent(event);
    }
  }

  const readyPayload = {
    theme: hostTheme(theme),
    locale: 'en',
    directory,
    session,
    surface: 'panel',
    connection: { connected: true, account: 'harness' },
    settings: {},
    item: null,
    features: { microphone: true },
  };

  /** Instance storage, as the host keeps it: one map per panel. */
  const storage = new Map();

  async function answer(type, payload) {
    // `service-request` is the only type whose payload comes from elsewhere; the
    // rest are protocol facts this harness owns.
    if (type === 'service-request') {
      // The panel's downlink read is a long poll: the shipped bundle asks for
      // `POLL_TIMEOUT_MS` (25 s) and re-polls the instant a batch comes back,
      // so in a test the first park would hold the process for 25 s and every
      // later one would too. The harness therefore clamps *only* that wait to
      // 1 ms — the same 1 ms `pollTimeoutMs` layer A injects — and proxies
      // everything else untouched. Method, path, query apart from the wait and
      // the body are the panel's own.
      const call =
        payload.path === '/audio/events' && payload.query?.wait === 'true'
          ? { ...payload, query: { ...payload.query, timeout: '1' } }
          : payload;
      const result = await service.request(call);
      return { status: result.status, body: result.text };
    }
    if (type === 'workspace-read') {
      return { kind: 'projects', state: 'ready', projects: [{ id: 'proj-1', name: 'demo', directory }] };
    }
    if (type === 'workspace-subscribe') {
      return { kind: 'sessions', projectId: payload.projectId, state: 'ready' };
    }
    if (type === 'storage') {
      if (payload.op === 'get') {
        return storage.has(payload.key)
          ? { storage: true, op: 'get', found: true, value: storage.get(payload.key) }
          : { storage: true, op: 'get', found: false };
      }
      if (payload.op === 'set') {
        storage.set(payload.key, payload.value);
        return { storage: true, op: 'set' };
      }
      if (payload.op === 'delete') {
        storage.delete(payload.key);
        return { storage: true, op: 'delete' };
      }
      return { storage: true, op: 'keys', keys: [...storage.keys()] };
    }
    if (type === 'microphone-open') {
      return { opened: true };
    }
    return {};
  }

  const KNOWN = new Set([
    'hello',
    'service-request',
    'workspace-read',
    'workspace-subscribe',
    'workspace-unsubscribe',
    'storage',
    'microphone-open',
    'microphone-close',
    'open-session',
    'toast',
    'close',
    'action-result',
    'status-controls',
    'session-link',
    'file-save',
    'generate-late-listen',
  ]);

  function handle(message) {
    if (!message || typeof message.type !== 'string') return;
    if (!KNOWN.has(message.type)) {
      unknown.push(message.type);
      throw new Error(`panel used an undeclared host call: ${message.type}`);
    }
    if (message.type === 'hello') {
      // The real host answers on a later task; answering synchronously would
      // land `ready` before `main.ts` reaches `host.onReady(...)` at the bottom
      // of the module — a race the browser cannot have.
      queueMicrotask(() => {
        deliver({ channel: CHANNEL, v: API_VERSION, type: 'ready', payload: readyPayload });
      });
      return;
    }
    if (message.type === 'microphone-close' || message.type === 'file-save' || message.type === 'generate-late-listen') {
      return; // fire-and-forget
    }
    void answer(message.type, message.payload ?? {})
      .then((payload) => {
        deliver({ channel: CHANNEL, v: API_VERSION, type: 'result', id: message.id, ok: true, payload });
      })
      .catch((error) => {
        deliver({
          channel: CHANNEL,
          v: API_VERSION,
          type: 'result',
          id: message.id,
          ok: false,
          error: String(error?.message ?? error).slice(0, 200) || 'failed',
          code: 'INTERNAL',
        });
      });
  }

  frameWindow.parent = {
    postMessage(message) {
      posts.push(message);
      handle(message);
    },
  };

  const dom = makeDom();
  const audio = makeAudioContext();
  const intervals = [];

  const context = vm.createContext({
    window: frameWindow,
    document: dom.document,
    console,
    MessageEvent: FrameMessageEvent,
    AudioContext: audio.AudioContext,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      // Recorded, never scheduled: a test must not wait 15 s for a status read.
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
    performance: { now: () => Date.now() },
    navigator: { userAgent: 'wave-d-frame' },
    queueMicrotask,
    // The frame decodes downlink PCM with `atob` (`panel/audio-player.ts:253`),
    // a browser global a bare vm context does not carry.
    atob,
    btoa,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
    getComputedStyle(element) {
      const declared = element?.style?.color;
      if (declared === 'var(--primary)') {
        return { color: resolveHostColor(dom.document.documentElement.style['--primary']) };
      }
      return { color: typeof declared === 'string' && declared !== '' ? declared : 'rgb(0, 0, 0)' };
    },
  });
  context.globalThis = context;

  return {
    context,
    dom,
    audio,
    frameWindow,
    posts,
    sent,
    unknown,
    storage,
    dispatch,
    dispatchDocument: dom.dispatchDocument,
    intervals,
    messageListeners,
    windowListeners,
    /** Drive queued animation frames, `count` rounds, as a browser would. */
    flushFrames(count = 1) {
      for (let round = 0; round < count; round += 1) {
        const callbacks = [...animationFrames.values()];
        animationFrames.clear();
        if (callbacks.length === 0) break;
        for (const callback of callbacks) callback(Date.now());
      }
    },
    pendingFrames() {
      return animationFrames.size;
    },
    /** Flip `prefers-reduced-motion` at runtime and notify the frame. */
    setReducedMotion(matches) {
      motionMatches = matches === true;
      for (const listener of motionListeners) {
        listener({ matches: motionMatches, media: mediaQuery.media });
      }
    },
    /** Register with the frame's own `message` listener set (the SDK adds one). */
    onMessage(listener) {
      messageListeners.add(listener);
    },
    start() {
      const source = fs.readFileSync(bundle, 'utf8');
      vm.runInContext(source, context, { filename: path.basename(bundle) });
    },
    /**
     * Republish `ready`, as the host does when the theme, locale or workspace
     * changes. The payload is the first one unless overridden; the panel must
     * repaint from it without attaching a second time.
     */
    sendReady(overrides = {}) {
      deliver({
        channel: CHANNEL,
        v: API_VERSION,
        type: 'ready',
        payload: { ...readyPayload, ...overrides },
      });
    },
    /**
     * The host's navigation message: this window now shows another session (or
     * none). The SDK re-emits it to `onSession` and folds it into `ready`.
     */
    sendSession(snapshot) {
      deliver({ channel: CHANNEL, v: API_VERSION, type: 'session', payload: { session: snapshot } });
    },
    /** The host's workspace message: the directory this window shows changed. */
    sendDirectory(nextDirectory) {
      deliver({
        channel: CHANNEL,
        v: API_VERSION,
        type: 'directory',
        payload: { directory: nextDirectory },
      });
    },
    /**
     * End the frame the way the browser does and let the loop settle.
     *
     * The shipped panel polls without pause, so a test that never disposes
     * leaves a timer alive forever. `pagehide` is the panel's own teardown
     * (§R2 B4): it disposes the session, the SDK and the buttons.
     */
    async dispose() {
      dispatch('pagehide');
      for (let i = 0; i < 4; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    /** Attach the SDK's listener: `window.addEventListener('message', …)`. */
    attachMessagePort() {
      for (const listener of windowListeners.get('message') ?? []) messageListeners.add(listener);
    },
    typesOf(type) {
      return posts.filter((message) => message.type === type);
    },
  };
}

/**
 * A Web Audio double good enough for the SDK's microphone open and the panel's
 * own capture graph: 48 kHz, a script processor nobody drives, and a media
 * stream destination whose tracks stop on release.
 */
export function makeAudioContext() {
  const created = [];
  const buffers = [];
  const sources = [];
  class FakeAudioContext {
    constructor() {
      this.sampleRate = 48_000;
      this.state = 'running';
      this.destination = { kind: 'destination' };
      this.currentTime = 0;
      this.listeners = new Map();
      created.push(this);
    }

    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }

    removeEventListener(type, listener) {
      this.listeners.get(type)?.delete(listener);
    }

    /** Move the context's state and notify, as the browser does. */
    setState(state) {
      this.state = state;
      for (const listener of this.listeners.get('statechange') ?? []) listener({ type: 'statechange' });
    }

    createScriptProcessor() {
      return { onaudioprocess: null, connect() {}, disconnect() {} };
    }

    createMediaStreamDestination() {
      const track = { stopped: false, stop() { this.stopped = true; } };
      return { stream: { getTracks: () => [track] }, track };
    }

    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }

    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }

    createBufferSource() {
      const source = {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() {},
        start(when) {
          this.startedAt = when;
        },
        stop() {
          this.stopped = true;
        },
      };
      sources.push(source);
      return source;
    }

    createBuffer(channels, length, sampleRate) {
      const buffer = { channels, length, sampleRate, duration: length / sampleRate, data: null, copyToChannel(data) { this.data = data; } };
      buffers.push(buffer);
      return buffer;
    }

    resume() {
      return Promise.resolve();
    }

    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }
  return { AudioContext: FakeAudioContext, created, buffers, sources };
}
