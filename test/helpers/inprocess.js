/**
 * The in-process service harness: the real `service/server.ts` behind a
 * request double, driven the way the host drives it.
 *
 * Why in-process rather than a socket? The seam under test is the *envelope*
 * the host builds, not TCP: `@openchamber/sdk`'s `serviceRequest` forwards
 * `{method, path, query?, body?}` and nothing else (`sdk/dist/protocol.js:387`),
 * injecting the bearer itself. A socket would let a test send a header the host
 * can never send, and a green test on that would be a lie (§13.2 G13). So
 * `request()` here discards any header the caller tries to add, exactly as the
 * host does, and the only headers on the wire are the bearer this harness
 * injects plus the `content-length` a body needs.
 *
 * Everything the extension does not own is fake: the host (`sessions`,
 * `sessionEvents` folding, a `readSettings` that throws), the provider adapter,
 * and — in the test files — the microphone, the audio contexts and the view.
 */

import { EventEmitter } from 'node:events';

import { loadServerModule } from './build-service-server.js';

export const TOKEN = 'wave-d-harness-token';
export const PANEL_HEADER = 'x-chambervoice-panel';

/** A key-shaped literal the secret-boundary cases hunt for in every payload. */
export const SECRET_SENTINELS = {
  'api-key': 'gemini-SENTINEL-1a2b3c',
  'openai-api-key': 'openai-SENTINEL-4d5e6f',
  'fish-audio-api-key': 'fish-SENTINEL-7g8h9i',
  'openai-compatible-api-key': 'compat-SENTINEL-0j1k2l',
};

/** The setup the harness pushes over `config` before a test starts. */
export const HARNESS_CONFIG = {
  provider: 'gemini-live',
  model: 'models/gemini-3.8-live',
  voice: 'Puck',
};

/** A non-secret key good enough for a fake adapter. */
export const HARNESS_KEY = 'harness-test-key-value';

export const CAPABILITIES = {
  shape: 'realtime',
  nativeInterruption: true,
  interruptionSignal: 'server-event',
  interruptionLatencyMs: 0,
  turnDetection: 'server',
  backchannelDetection: true,
  ducking: true,
  inputAudio: { encoding: 'pcm16', sampleRate: 16_000, channels: 1 },
  outputAudio: { encoding: 'pcm16', sampleRate: 24_000 },
  inputTranscription: 'native',
  outputTranscription: 'native',
  toolCalling: true,
  proactivePrompt: true,
  maxSessionMs: 900_000,
  maxConcurrentSessions: 1,
};

const quietLog = {
  info() {},
  debug() {},
  warn() {},
  error() {},
  tail: () => [],
  listFiles: () => [],
  getFilePath: () => '/tmp/chambervoice-wave-d.log',
  isEnabled: () => false,
};

/** A request double: an EventEmitter the server's `readBody` can subscribe to. */
class FakeRequest extends EventEmitter {
  constructor(method, url, headers) {
    super();
    this.method = method;
    this.url = url;
    this.headers = headers;
  }

  resume() {}

  /** Emit the body once the handler has registered its listeners. */
  flush(text) {
    if (text !== '') this.emit('data', Buffer.from(text, 'utf8'));
    this.emit('end');
  }
}

/** A response double: captures the status and the whole body. */
class FakeResponse {
  constructor() {
    this.status = 0;
    this.headers = {};
    this.body = '';
    this.headersSent = false;
  }

  writeHead(status, headers) {
    if (this.headersSent) return;
    this.status = status;
    this.headers = headers ?? {};
    this.headersSent = true;
  }

  end(text) {
    if (text !== undefined) this.body += String(text);
  }
}

/**
 * One service instance, plus a `request()` that speaks the host's envelope.
 *
 * `server.handle` is private in TypeScript and a plain method at runtime; the
 * alternative — `start()` on a loopback port — is the thing this harness exists
 * to avoid.
 */
export class InProcessService {
  constructor({ server, host, provider, hostCalls }) {
    this.server = server;
    this.host = host;
    this.provider = provider;
    this.hostCalls = hostCalls ?? [];
    /** Every header set the caller tried to add, in order (always discarded). */
    this.discardedHeaders = [];
    this.requests = [];
  }

  /**
   * One exchange. `headers` is accepted for negative tests and never reaches
   * the service; `bearer` is the only header the host's proxy adds.
   */
  async request({ method, path, query, body, headers, contentLength, bearer }) {
    if (headers !== undefined) this.discardedHeaders.push(headers);
    const search = query === undefined ? '' : new URLSearchParams(query).toString();
    const url = `${path}${search === '' ? '' : `?${search}`}`;
    // `bearer` exists for the one negative case the host can produce: the
    // frame's own token is wrong. Every other request uses the host's token.
    const wireHeaders = { authorization: `Bearer ${bearer ?? TOKEN}` };
    if (contentLength !== undefined) wireHeaders['content-length'] = String(contentLength);
    const req = new FakeRequest(method, url, wireHeaders);
    const res = new FakeResponse();
    const entry = { method, path, query: query ?? null, body: null };
    this.requests.push(entry);
    const handled = this.server.handle(req, res);
    // `readBody` registers its listeners synchronously inside the promise
    // executor, so the body can be flushed as soon as `handle` returns.
    req.flush(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
    await handled;
    let parsed = null;
    try {
      parsed = res.body === '' ? null : JSON.parse(res.body);
    } catch {
      parsed = null;
    }
    // Keep the *structured* request body: a test that inspects what the panel
    // sent wants the fields, not the JSON text. The response is recorded too,
    // so a frame's own attach/connect refusal can be read without a replay.
    try {
      entry.body = body === undefined ? null : typeof body === 'string' ? JSON.parse(body) : body;
    } catch {
      entry.body = body;
    }
    entry.status = res.status;
    entry.responseBody = parsed;
    return { status: res.status, body: parsed, text: res.body, headers: res.headers };
  }

  /** The `GET`/`POST` pair the panel's `Transport` needs: status plus raw text. */
  transport(options) {
    return async (call) => {
      const answer = await this.request({ ...options, ...call });
      return { status: answer.status, body: answer.text };
    };
  }
}

/**
 * Boots the real server over the real host-shaped request path.
 *
 * The service reads no host Settings. A test that needs a configured provider
 * gets one the way the panel does: `bootService` pushes `config` (provider,
 * model, voice and key) through the same `/control` route before returning.
 * `apiKey: null` leaves the provider keyless, for the MISSING_KEY cases.
 *
 * `provider` is a single fake adapter (see `fakeProvider`); a second connect
 * after `disconnect` reuses it only if the factory says so, which is why the
 * factory form is accepted too.
 */
export async function bootService(options = {}) {
  const {
    config = HARNESS_CONFIG,
    apiKey = HARNESS_KEY,
    provider = null,
    createProvider,
    now,
    sessions = {},
    token = TOKEN,
    log = quietLog,
  } = options;

  const { ChamberVoiceServiceServer, createToolExecutor } = await loadServerModule();

  const hostCalls = [];
  const record = (name, payload) => {
    hostCalls.push({ name, payload });
  };

  const host = {
    sessions: {
      start: async (input) => {
        record('sessions.start', input);
        const id = sessions.startId ?? 'session-voice-1';
        return {
          sessionId: id,
          directory: sessions.startDirectory ?? input.directory,
          title: input.title,
        };
      },
      send: async (sessionId, prompt) => {
        record('sessions.send', { sessionId, prompt });
        return { sent: true };
      },
      retry: async (sessionId) => {
        record('sessions.retry', { sessionId });
        return { sent: true };
      },
      status: async (sessionId) => {
        record('sessions.status', { sessionId });
        // The SDK's `ServiceSessionStatus` shape: a bare activity word, with
        // no task title and no meaning attached to it.
        return { status: 'idle' };
      },
      lastReply: async (sessionId) => {
        record('sessions.lastReply', { sessionId });
        // A scripted reply may depend on the session; anything else is the one
        // canned answer the older tests expect.
        const reply =
          typeof sessions.reply === 'function' ? sessions.reply(sessionId) : (sessions.reply ?? 'All nine tools ran.');
        return { reply };
      },
      stop: async (sessionId) => {
        record('sessions.stop', { sessionId });
        return { stopped: true };
      },
      answerPermission: async (sessionId, requestId, answer) => {
        record('sessions.answerPermission', { sessionId, requestId, answer });
        return { answered: true };
      },
      answerForm: async (sessionId, formId, values, message) => {
        record('sessions.answerForm', { sessionId, formId, values, message });
        return { answered: true };
      },
    },
    setInstructions: async () => ({ saved: true }),
    emit: async () => ({ delivered: true }),
    /** A trap: the integration rows are gone, so no service path may read Settings. */
    readSettings: async () => {
      record('readSettings', null);
      throw new Error('the service must not read host settings');
    },
    needsConfiguration: async (message) => {
      record('needsConfiguration', message);
      return { saved: true };
    },
    close: () => {},
    closed: false,
  };

  const factory =
    createProvider ??
    (() => {
      if (!provider) throw new Error('the harness was given no provider');
      return provider;
    });

  const server = new ChamberVoiceServiceServer({
    config: { port: 0, token, version: '2.0.0' },
    host,
    log,
    createToolExecutor,
    createProvider: (providerId, config, deps) => factory(providerId, config, deps),
    ...(now === undefined ? {} : { now }),
  });

  const service = new InProcessService({ server, host, provider, hostCalls });

  if (config) {
    const payload = apiKey === null ? config : { ...config, apiKey };
    const reply = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'config', payload },
      bearer: token,
    });
    if (reply.status !== 200) {
      throw new Error(`the harness could not push its config: ${reply.text}`);
    }
  }

  return service;
}

/**
 * Boot the service from an earlier commit, for the reverse pair.
 *
 * Its `/health` predates the scope capability, its `attach` ignores unknown
 * payload fields and moves its single-call lease, and any action it does not
 * know is refused before that lease is touched. No call is made here: the point
 * is the absence of a call, so no provider factory or key is needed. A host
 * Settings read throws, exactly as it does for the current service; the old
 * handler catches that and keeps its empty key presence.
 */
export async function bootHistoricalService(commit = 'f03cfa3', options = {}) {
  // Only the health path is reachable for these pairs. Reuse the identical
  // historical handler where two builds differ only after preflight.
  const files = { f03cfa3: 'f03cfa3', f00e875: 'f00e875', f7107aa: 'f7107aa', a13536d: 'f7107aa', '334d9e3': '334d9e3', '4baf5d0': '334d9e3' };
  if (!Object.hasOwn(files, commit)) throw new Error(`Unknown historical service ${commit}`);
  const { ChamberVoiceServiceServer } = await import(`../fixtures/historical-services/${files[commit]}.mjs`);
  const host = {
    readSettings: async () => {
      throw new Error('the historical service probe reads no host settings');
    },
    needsConfiguration: async () => ({ saved: true }),
    close() {},
    closed: false,
    ...(options.host ?? {}),
  };
  const factory =
    options.createProvider ??
    (options.provider ? () => options.provider : undefined);
  const server = new ChamberVoiceServiceServer({
    config: { port: 0, token: options.token ?? TOKEN, version: commit === 'f03cfa3' ? '2.0.0' : '2.1.0' },
    host,
    // An omitted fixture path is a test error, never a synthetic refusal.
    log: { ...quietLog, error(event) { throw new Error(`Unexpected historical service error: ${event}`); } },
    createProvider: factory ?? (() => { throw new Error('A refused historical pair must never dial'); }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const service = new InProcessService({ server, host, provider: options.provider ?? null });
  if (options.config) {
    const payload = options.apiKey === null ? options.config : { ...options.config, apiKey: options.apiKey ?? HARNESS_KEY };
    const reply = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'config', payload },
      bearer: options.token ?? TOKEN,
    });
    if (reply.status !== 200) {
      throw new Error(`the historical harness could not push its config: ${reply.text}`);
    }
  }
  return service;
}

/** The fake adapter: the whole `CallEvents` surface, scripted by the test. */
export function fakeProvider({ id = 'gemini-live', capabilities = CAPABILITIES, usage = null } = {}) {
  const listeners = new Map();
  let activeTurn = null;
  const provider = {
    id,
    capabilities,
    sentAudio: [],
    sentText: [],
    toolResults: [],
    interrupts: [],
    closes: [],
    updates: [],
    state: 'connecting',
    connect: async () => {
      provider.state = 'ready';
      provider.emit('ready', { provider: id, model: 'harness-model', voice: null });
    },
    close: async (reason) => {
      provider.state = 'closed';
      provider.closes.push(reason);
    },
    updateConfig: (next) => provider.updates.push(next),
    sendAudio: (pcmBase64) => {
      provider.sentAudio.push(pcmBase64);
      return true;
    },
    sendText: (text, opts) => {
      provider.sentText.push({ text, opts });
      return true;
    },
    sendToolResult: (callId, output) => {
      provider.toolResults.push({ callId, output });
      return true;
    },
    // §4.5: a control-initiated interrupt is echoed by the service's own
    // `handleInterrupt`. A real adapter stays silent here (that is what makes
    // one Stop one bump), so the fake does too. The real-adapter proof lives in
    // `test/interrupt-echo.test.js`; a fake that emitted would be testing a
    // shape no adapter produces.
    ownsTurn: turnId => activeTurn === turnId,
    interrupt: (reason) => provider.interrupts.push(reason),
    getState: () => provider.state,
    getUsage: () => provider.usage,
    on: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return () => {};
    },
    emit: (event, payload) => {
      if (event === 'audio') activeTurn = payload.turnId;
      if (event === 'transcript' && payload.role === 'assistant') activeTurn = payload.final && !payload.text ? null : payload.turnId;
      if ((event === 'turnComplete' && payload.role === 'assistant') || event === 'interrupted') activeTurn = null;
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
  };
  provider.usage = usage;
  return provider;
}

/** A `SessionView` that records every call, merging streaming bubbles by turn. */
export function makeView() {
  const calls = [];
  const bubbles = new Map();
  const lines = [];
  const push = (name, payload) => {
    calls.push({ name, ...payload });
    lines.push(`${name} ${JSON.stringify(payload)}`);
  };
  const view = {
    calls,
    bubbles,
    lines,
    phase: { tone: 'idle', text: 'Disconnected' },
    activity: null,
    statusLine: null,
    micGate: 'open',
    usage: null,
    displayedDurationMs: 0,
    connect: { label: 'Connect', enabled: true, danger: false, connected: false },
    settingsLocked: false,
    errors: [],
    notices: [],
    noticeVisible: false,
    micErrors: [],
    supersededCount: 0,
    levels: [],
    playing: [],

    setPhase(tone, text) {
      view.phase = { tone, text };
      push('setPhase', { tone, text });
    },
    setActivity(text) {
      view.activity = text;
      push('setActivity', { text });
    },
    setStatusLine(text) {
      view.statusLine = text;
      push('setStatusLine', { text });
    },
    transcript(entry) {
      push('transcript', entry);
      if (entry.turnId) {
        const existing = bubbles.get(entry.turnId);
        if (existing) {
          existing.text += entry.text;
          existing.final = entry.final;
        } else {
          bubbles.set(entry.turnId, { role: entry.role, text: entry.text, final: entry.final });
        }
        if (entry.final) bubbles.get(entry.turnId).final = true;
        return;
      }
      bubbles.set(`solo:${bubbles.size}`, { role: entry.role, text: entry.text, final: true });
    },
    closeTurn(turnId) {
      push('closeTurn', { turnId });
    },
    setMicGate(gate) {
      view.micGate = gate;
      push('setMicGate', { gate });
    },
    setUsage(usage, displayedDurationMs) {
      view.usage = usage;
      view.displayedDurationMs = displayedDurationMs;
      push('setUsage', { usage, displayedDurationMs });
    },
    setConfig(config) {
      view.config = config;
      push('setConfig', { config });
    },
    setScope(scope, target, pendingMode, unconfirmed) {
      view.scope = scope;
      view.scopeTarget = target;
      view.pendingMode = pendingMode;
      view.pendingUnconfirmed = unconfirmed === true;
      push('setScope', { scope, target, pendingMode, unconfirmed: unconfirmed === true });
    },
    setScopeUnenforceable(reason) {
      view.scopeUnenforceable = reason;
      view.scope = null;
      view.scopeTarget = null;
      push('setScopeUnenforceable', { reason });
    },
    setCapabilities(capabilities) {
      view.capabilities = capabilities;
      push('setCapabilities', { capabilities });
    },
    setConnect(label, enabled, danger, connected) {
      view.connect = { label, enabled, danger, connected };
      push('setConnect', { label, enabled, danger, connected });
    },
    setSettingsLocked(locked) {
      view.settingsLocked = locked;
      push('setSettingsLocked', { locked });
    },
    showError(error, headline, retry) {
      view.errors.push({ error, headline, retry });
      push('showError', { error, headline, retry: retry !== null });
    },
    showMicError(sentence, retry, onRetry) {
      view.micErrors.push({ sentence, retry, hasRetry: onRetry !== null });
      push('showMicError', { sentence, retry });
    },
    notice(text, level) {
      view.notices.push({ text, level });
      view.noticeVisible = true;
      push('notice', { text, level });
    },
    clearNotice() {
      view.noticeVisible = false;
      push('clearNotice', {});
    },
    superseded() {
      view.supersededCount += 1;
      push('superseded', {});
    },
    showProviderPicker() {
      push('showProviderPicker', {});
    },
    setLevel(level) {
      view.levels.push(level);
    },
    setPlaybackLevel(level) {
      view.playbackLevels = view.playbackLevels ?? [];
      view.playbackLevels.push(level);
    },
    setPlayback(playing) {
      view.playing.push(playing);
    },
  };
  return view;
}

/**
 * A synthetic capture graph at `deviceRate`. The test pushes frames; nothing
 * is scheduled and no audio is captured.
 */
export function makeCapture(deviceRate) {
  const state = { processors: [], sources: [], gains: [], closed: 0, resumed: 0 };
  const context = {
    sampleRate: deviceRate,
    state: 'running',
    destination: { kind: 'capture-destination' },
    createMediaStreamSource: (stream) => {
      const node = { stream, connect() {}, disconnect() {} };
      state.sources.push(node);
      return node;
    },
    createGain: () => {
      const gain = { gain: { value: 1 }, connect() {}, disconnect() {} };
      state.gains.push(gain);
      return gain;
    },
    createScriptProcessor: (bufferSize, inputChannels, outputChannels) => {
      const processor = {
        bufferSize,
        inputChannels,
        outputChannels,
        onaudioprocess: null,
        connect() {},
        disconnect() {},
      };
      state.processors.push(processor);
      return processor;
    },
    resume: async () => {
      state.resumed += 1;
    },
    close: () => {
      state.closed += 1;
    },
  };
  return {
    context,
    state,
    /** Push one capture frame of `samples` (already at the device rate). */
    frame(samples) {
      for (const processor of state.processors) {
        processor.onaudioprocess?.({
          inputBuffer: { getChannelData: () => samples },
          outputBuffer: { getChannelData: () => new Float32Array(samples.length) },
        });
      }
    },
  };
}

/** A playback sink that records every buffer and source the player schedules. */
export function makePlayback() {
  const state = { buffers: [], sources: [], gains: [], resumed: 0, closed: 0, currentTime: 0 };
  const context = {
    get state() {
      return state.closed > 0 ? 'closed' : 'running';
    },
    get currentTime() {
      return state.currentTime;
    },
    destination: { kind: 'output-destination' },
    createBuffer: (channels, length, sampleRate) => {
      const buffer = {
        channels,
        length,
        sampleRate,
        data: null,
        duration: length / sampleRate,
        copyToChannel(data) {
          this.data = data;
        },
      };
      state.buffers.push(buffer);
      return buffer;
    },
    createBufferSource: () => {
      const source = {
        buffer: null,
        onended: null,
        startedAt: null,
        stopped: false,
        connect() {},
        disconnect() {},
        start(when) {
          this.startedAt = when;
        },
        stop() {
          this.stopped = true;
        },
      };
      state.sources.push(source);
      return source;
    },
    createGain: () => {
      const gain = { gain: { value: 1 }, connect() {} };
      state.gains.push(gain);
      return gain;
    },
    resume: async () => {
      state.resumed += 1;
    },
    close: () => {
      state.closed += 1;
    },
  };
  return { context, state };
}

/** A host microphone handle that counts closes: the `microphone-close` proof. */
export function makeMicHandle() {
  const state = { closes: 0, endListeners: [] };
  const handle = {
    stream: { kind: 'synthetic-microphone-stream' },
    close: () => {
      state.closes += 1;
    },
    onEnded: (fn) => {
      state.endListeners.push(fn);
      return () => {
        state.endListeners = state.endListeners.filter((candidate) => candidate !== fn);
      };
    },
  };
  return { handle, state };
}

/** PCM16 mono, `samples` samples of a quiet tone, base64 for the wire. */
export function pcm(samples, amplitude = 0.2) {
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((i / 32) * Math.PI) * amplitude * 32767), i * 2);
  }
  return buffer.toString('base64');
}

/** A `sessionEvents` body in the SDK's wire shape (v1). */
export function sessionEvent(type, {
  sessionId = 'session-voice-1',
  content,
  question,
  permission,
  projectDirectory = '/workspace/code/demo',
} = {}) {
  return {
    v: 1,
    requestId: `req-${type}-${Math.random().toString(36).slice(2, 8)}`,
    event: {
      id: `evt-${type}`,
      type,
      at: Date.now(),
      session: { id: sessionId, parentId: null },
      project: { directory: projectDirectory },
      linked: [],
      ...(question === undefined ? {} : { question }),
      ...(permission === undefined ? {} : { permission }),
    },
    ...(content === undefined ? {} : { content }),
  };
}

/** Yield the event loop a bounded number of turns. */
export async function tick(turns = 3) {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Swap the global `setTimeout` for one that records delays and never fires, so
 * a retry schedule can be read without waiting it out. Restores in `finally`.
 */
export async function withFakeTimers(run) {
  const real = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    delays.push(ms);
    return { fake: true, fn, args };
  };
  try {
    await run(delays);
  } finally {
    globalThis.setTimeout = real;
  }
  return delays;
}
