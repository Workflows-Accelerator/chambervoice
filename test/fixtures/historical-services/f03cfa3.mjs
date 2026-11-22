var systemClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    if (typeof handle === "object" && handle !== null && "unref" in handle) {
      handle.unref?.();
    }
    return handle;
  },
  clearTimer: (handle) => {
    clearTimeout(handle);
  }
};
var Announcer = class {
  clock;
  sink = null;
  queue = [];
  /** Nothing is spoken before this instant: the previous utterance is still running. */
  quietUntil = 0;
  timer = null;
  lastFailureAt = /* @__PURE__ */ new Map();
  lastSaid = /* @__PURE__ */ new Map();
  constructor(clock = systemClock) {
    this.clock = clock;
  }

  bind(sink) {
    this.sink = sink;
    if (sink) this.pump();
  }
  clear() {
    this.queue = [];
    this.lastFailureAt.clear();
    this.lastSaid.clear();
    this.quietUntil = 0;
    if (this.timer !== null) {
      this.clock.clearTimer(this.timer);
      this.timer = null;
    }
  }
};
var announcements = new Announcer();

var DEFAULT_GEMINI_MODEL = "models/gemini-3.8-live";

function normalizeGeminiModel(raw) {
  if (typeof raw !== "string") return DEFAULT_GEMINI_MODEL;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return DEFAULT_GEMINI_MODEL;
  return trimmed.startsWith("models/") ? trimmed : `models/${trimmed}`;
}

var SETTING_PROVIDER_ALIASES = {
  "gemini-live": "gemini-live",
  "openai-realtime": "openai-realtime",
  composed: "composed",
  "fish-audio": "composed",
  "openai-compatible": "composed"
};

var DEFAULT_PROVIDER_ID = "gemini-live";

function resolveProviderId(value) {
  if (!value) return null;
  const key = value.trim().toLowerCase();
  const alias = SETTING_PROVIDER_ALIASES[key];
  return alias ?? null;
}

var REALTIME_CAPABILITIES = {
  shape: "realtime",
  nativeInterruption: true,
  interruptionSignal: "server-event",
  interruptionLatencyMs: 0,
  turnDetection: "server",
  backchannelDetection: false,
  ducking: true,
  outputAudio: { encoding: "pcm16", sampleRate: 24e3 },
  inputTranscription: "native",
  outputTranscription: "native",
  toolCalling: true,
  proactivePrompt: true,
  /** UNVERIFIED: the provider's own session ceiling, not measured here. */
  maxSessionMs: 9e5,
  /** Report-only: the service holds one call at a time. */
  maxConcurrentSessions: 1
};

var PROVIDER_CAPABILITIES = {
  "gemini-live": {
    ...REALTIME_CAPABILITIES,
    inputAudio: { encoding: "pcm16", sampleRate: 16e3, channels: 1 }
  },
  "openai-realtime": {
    ...REALTIME_CAPABILITIES,
    /** UNVERIFIED: R3 records 24 kHz as LIKELY; confirm with one live call. */
    inputAudio: { encoding: "pcm16", sampleRate: 24e3, channels: 1 },
    /** UNVERIFIED: same as the input rate until a live call says otherwise. */
    maxSessionMs: 18e5
  },
  composed: {
    shape: "composed",
    nativeInterruption: false,
    interruptionSignal: "asr-turn-taken",
    /** R3 estimates 200–1 000 ms; unmeasured, so no number is claimed. */
    interruptionLatencyMs: null,
    turnDetection: "server-asr",
    backchannelDetection: true,
    ducking: true,
    inputAudio: { encoding: "pcm16", sampleRate: 16e3, channels: 1 },
    outputAudio: { encoding: "pcm16", sampleRate: 24e3 },
    inputTranscription: "from-asr",
    outputTranscription: "from-text",
    toolCalling: true,
    proactivePrompt: true,
    /** VERIFIED: Fish realtime ASR caps a session at 3 600 s; the TTS socket is reused. */
    maxSessionMs: 36e5,
    /** VERIFIED: a composed call holds two of a Starter account's five slots. */
    maxConcurrentSessions: 2
  }
};

function capabilitiesFor(id) {
  return PROVIDER_CAPABILITIES[id];
}

var ACTIVE_PROVIDER_SETTING = "active-provider";

var MODEL_SETTING = "model";

var VOICE_SETTING = "voice";

function configFromSettings(settings) {
  const provider = resolveProviderId(settings[ACTIVE_PROVIDER_SETTING]) ?? DEFAULT_PROVIDER_ID;
  const model = defaultModelFor(provider, settings);
  const voice = (settings[VOICE_SETTING] ?? "").trim();
  return { provider, model, voice: voice.length > 0 ? voice : null };
}

function defaultModelFor(provider, settings) {
  switch (provider) {
    case "gemini-live":
      return normalizeGeminiModel(settings[MODEL_SETTING] || DEFAULT_GEMINI_MODEL);
    case "openai-realtime":
      return (settings[OPENAI_MODEL_SETTING] ?? "").trim() || DEFAULT_OPENAI_REALTIME_MODEL;
    case "composed":
      return (settings[COMPOSED_MODEL_SETTING] ?? "").trim() || DEFAULT_COMPOSED_MODEL;
  }
}

var PROTOCOL_VERSION = 2;

var LIMITS = {
  uplinkChunkMs: 200,
  downlinkQueueBytes: 96e3,
  panelToolTimeoutMs: 4e3,
  pollWaitMaxMs: 5e3,
  eventRingSize: 200,
  panelLeaseTtlMs: 1e4,
  controlBodyMaxBytes: 65536
};

var CONTROL_BODY_MAX_BYTES = 65536;

var PANEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

var PANEL_HEADER = "x-chambervoice-panel";

export class ChamberVoiceServiceServer {
  config;
  host;
  board;
  log;
  now;
  executor;
  buildProvider;
  httpServer = null;
  startedAt;
  panelConfig;
  configPushed = false;
  keys = { "gemini-live": false, "openai-realtime": false, composed: false };
  settings = {};
  secretValues = [];
  call = {
    phase: "idle",
    callId: null,
    provider: null,
    model: null,
    voice: null,
    generation: 0,
    startedAt: null,
    micGate: "open",
    standbyDeadline: null
  };
  provider = null;
  usage = null;
  lastError = null;
  activeDirectory = null;
  events = [];
  cursor = 0;
  droppedSinceBatch = 0;
  highestDroppedCursor = 0;
  parkedPolls = [];
  lease = null;
  lastLeasePanelId = null;
  assistantSpeaking = false;
  panelToolCalls = /* @__PURE__ */ new Map();
  standbyTimer = null;
  unknownSessionEvents = /* @__PURE__ */ new Set();
  toolTransport = {
    panelAvailable: () => this.panelAvailable(),
    emitToolCall: (rec) => {
      this.panelToolCalls.set(rec.callId, { name: rec.name, startedAt: this.now() });
      this.enqueue(rec);
    },
    sendToolResult: (callId, output) => this.completeToolCall(callId, output),
    emitToolTranscript: (text, callId) => {
      this.pushToolTranscript(text, callId);
    },
    emitToolError: (record) => {
      this.enqueue(record);
      if (record.code === "TOOL_TIMEOUT" || record.code === "TOOL_FAILED") {
        this.log.warn("tool.error", { code: record.code, message: record.message });
      }
    }
  };
  constructor(options) {
    this.config = options.config;
    this.host = options.host;
    this.board = options.board;
    this.log = options.log ?? getLogger();
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.panelConfig = {
      provider: "gemini-live",
      model: configFromSettings({}).model,
      voice: null
    };
    this.buildProvider = options.createProvider ?? createProvider;
    this.executor = options.createToolExecutor ? options.createToolExecutor({
      host: this.host,
      transport: this.toolTransport,
      provider: () => this.provider,
      board: this.board,
      directory: () => this.activeDirectory,
      gate: () => ({ on: this.call.micGate, deadline: this.call.standbyDeadline }),
      log: this.log
    }) : null;
  }
  async stop() {
    this.clearStandbyTimer();
    this.rejectParkedPolls();
    const provider = this.provider;
    this.provider = null;
    this.unbindAnnouncements();
    this.assistantSpeaking = false;
    this.unknownSessionEvents.clear();
    if (provider) {
      await provider.close("service-shutdown").catch(() => void 0);
    }
    this.panelToolCalls.clear();
    await new Promise((resolve) => {
      if (!this.httpServer) {
        resolve();
        return;
      }
      this.httpServer.close(() => resolve());
      this.httpServer = null;
    });
  }
  async handle(req, res) {
    let url;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      this.fail(res, 400, "BAD_REQUEST", "The request URL could not be parsed.");
      return;
    }
    if (!this.authenticate(req)) {
      this.fail(res, 401, "UNAUTHENTICATED", "ChamberVoice could not confirm this request. Reload the window and try again.");
      return;
    }
    try {
      if (url.pathname === "/health" && req.method === "GET") {
        this.sendJson(res, 200, this.health());
        return;
      }
      if (url.pathname === "/status" && req.method === "GET") {
        this.sendJson(res, 200, this.status());
        return;
      }
      if (url.pathname === "/audio/input" && req.method === "POST") {
        await this.handleAudioInput(req, res, url);
        return;
      }
      if (url.pathname === "/audio/events" && req.method === "GET") {
        await this.handleAudioEvents(req, res, url);
        return;
      }
      if (url.pathname === "/control" && req.method === "POST") {
        await this.handleControl(req, res, url);
        return;
      }
      if (url.pathname === "/logs" && req.method === "GET") {
        const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "200", 10) || 200, 1), 2e3);
        this.sendJson(res, 200, {
          status: "ok",
          file: this.log.getFilePath(),
          enabled: this.log.isEnabled(),
          files: this.log.listFiles(),
          lines: this.log.tail(limit)
        });
        return;
      }
      if (url.pathname === "/session-events" && req.method === "POST") {
        await this.handleSessionEvent(req, res);
        return;
      }
      this.fail(res, 404, "NOT_FOUND", "ChamberVoice does not handle that request.");
    } catch (error) {
      this.log.error("http.unhandled", { path: url.pathname, message: messageOf(error) });
      if (!res.headersSent) this.fail(res, 500, "INTERNAL", "ChamberVoice could not answer that request. Try again.");
    }
  }
  authenticate(req) {
    if (!this.config.token) return false;
    return req.headers["authorization"] === `Bearer ${this.config.token}`;
  }
  sendJson(res, status, body) {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(text),
      "Cache-Control": "no-store"
    });
    res.end(text);
  }
  fail(res, status, code, message, extra = {}) {
    const body = {
      ok: false,
      v: PROTOCOL_VERSION,
      code,
      message: this.redactSecrets(message),
      retryable: extra.retryable ?? false,
      ...extra.field === void 0 ? {} : { field: extra.field }
    };
    this.sendJson(res, status, body);
  }
  redactSecrets(text) {
    let out = text;
    for (const secret of this.secretValues) {
      if (secret.length === 0) continue;
      out = out.split(secret).join("[redacted]");
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) out = out.split(encoded).join("[redacted]");
    }
    return out;
  }
  readBody(req, maxBytes) {
    return new Promise((resolve) => {
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        resolve({ ok: false, tooLarge: true });
        return;
      }
      const chunks = [];
      let size = 0;
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          finish({ ok: false, tooLarge: true });
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => finish({ ok: true, text: Buffer.concat(chunks).toString("utf8") }));
      req.on("error", () => finish({ ok: false, tooLarge: false }));
      req.on("aborted", () => finish({ ok: false, tooLarge: false }));
    });
  }
  health() {
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      service: "chambervoice",
      version: this.config.version,
      phase: this.call.phase,
      provider: this.panelConfig.provider,
      uptimeMs: Math.max(0, this.now() - this.startedAt)
    };
  }
  status() {
    this.expireLeaseIfIdle();
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      now: this.now(),
      service: { version: this.config.version, startedAt: this.startedAt },
      call: this.call,
      // §13 R5: non-null whenever a provider is configured, which is always:
      // `PanelConfig.provider` is a `ProviderId`, never null.
      capabilities: capabilitiesFor(this.panelConfig.provider),
      config: this.panelConfig,
      keys: this.keys,
      cursor: this.cursor,
      usage: this.usage ?? this.provider?.getUsage() ?? null,
      lastError: this.lastError,
      panel: {
        lease: this.lease !== null,
        leaseHeldBy: this.lease?.panelId ?? null
      },
      limits: this.limits()
    };
  }
  limits() {
    return { ...LIMITS };
  }
  async handleAudioEvents(req, res, url) {
    const since = this.parseSince(url.searchParams.get("since"));
    if (since === null) {
      this.fail(res, 400, "BAD_REQUEST", "`since` must be a non-negative integer.");
      return;
    }
    const wait = this.parseWait(url.searchParams.get("wait"));
    if (wait === null) {
      this.fail(res, 400, "BAD_REQUEST", "`wait` must be `true` or `false`.");
      return;
    }
    const timeout = this.parseTimeout(url.searchParams.get("timeout"));
    if (timeout === null) {
      this.fail(res, 400, "BAD_REQUEST", "`timeout` must be an integer.");
      return;
    }
    this.expireLeaseIfIdle();
    const caller = this.callerOf(req, url);
    if (this.supersededBy(caller)) {
      this.fail(res, 409, "SUPERSEDED", "Another ChamberVoice window took over this call.");
      return;
    }
    this.renewLease(caller);
    if (!wait || this.hasNewer(since)) {
      this.sendJson(res, 200, this.buildBatch(since));
      return;
    }
    const answer = await this.parkPoll(since, timeout);
    if (answer === "superseded") {
      this.fail(res, 409, "SUPERSEDED", "Another ChamberVoice window took over this call.");
      return;
    }
    this.sendJson(res, 200, answer);
  }
  parseSince(raw) {
    if (raw === null || raw === "") return 0;
    if (!/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  }
  parseWait(raw) {
    if (raw === null || raw === "") return true;
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    return null;
  }
  parseTimeout(raw) {
    if (raw === null || raw === "") return 1500;
    if (!/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) return null;
    return Math.min(Math.max(value, 1), LIMITS.pollWaitMaxMs);
  }
  hasNewer(since) {
    return this.cursor > since;
  }
  buildBatch(since) {
    const truncated = since > this.cursor || this.highestDroppedCursor > 0 && since < this.highestDroppedCursor;
    const events = this.events.filter((entry) => entry.cursor > since).map((entry) => entry.event);
    const dropped = this.droppedSinceBatch;
    this.droppedSinceBatch = 0;
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      now: this.now(),
      cursor: this.cursor,
      events,
      truncated,
      dropped,
      call: this.call
    };
  }
  parkPoll(since, timeoutMs) {
    return new Promise((resolve) => {
      const entry = {
        since,
        timer: setTimeout(() => {
          this.parkedPolls = this.parkedPolls.filter((candidate) => candidate !== entry);
          resolve(this.buildBatch(since));
        }, timeoutMs),
        resolve
      };
      entry.timer.unref?.();
      this.parkedPolls.push(entry);
    });
  }
  rejectParkedPolls() {
    if (this.parkedPolls.length === 0) return;
    const parked = this.parkedPolls;
    this.parkedPolls = [];
    for (const entry of parked) {
      clearTimeout(entry.timer);
      entry.resolve("superseded");
    }
  }
  async handleControl(req, res, url) {
    const read = await this.readBody(req, CONTROL_BODY_MAX_BYTES);
    if (!read.ok) {
      if (read.tooLarge) {
        this.fail(res, 400, "BAD_REQUEST", "The control body is larger than 64 KiB.");
        return;
      }
      this.fail(res, 400, "BAD_REQUEST", "The control body could not be read.");
      return;
    }
    let body;
    try {
      body = JSON.parse(read.text);
    } catch {
      this.fail(res, 400, "BAD_REQUEST", "The control body is not JSON.");
      return;
    }
    if (!isRecord5(body) || body.v !== PROTOCOL_VERSION || typeof body.action !== "string") {
      this.fail(res, 400, "BAD_REQUEST", "A control body needs `v: 2` and an `action`.");
      return;
    }
    const action = body.action;
    const payload = isRecord5(body.payload) ? body.payload : {};
    this.expireLeaseIfIdle();
    if (action !== "attach") {
      const caller = this.callerOf(req, url, payload.panelId);
      if (this.supersededBy(caller)) {
        this.fail(res, 409, "SUPERSEDED", "Another ChamberVoice window took over this call.");
        return;
      }
      this.renewLease(caller);
    }
    switch (action) {
      case "attach":
        await this.handleAttach(res, payload);
        return;
      case "config":
        this.handleConfig(res, payload);
        return;
      case "connect":
        await this.handleConnect(res, payload);
        return;
      case "disconnect":
        await this.handleDisconnect(res);
        return;
      case "interrupt":
        this.handleInterrupt(res, payload);
        return;
      case "mute":
        this.handleMute(res, payload);
        return;
      case "standby":
        this.handleStandby(res, payload);
        return;
      case "tool_result":
        await this.handleToolResult(res, payload);
        return;
      case "text":
        this.handleText(res, payload);
        return;
      default:
        this.fail(res, 400, "BAD_REQUEST", `Unknown control action: ${action}`);
    }
  }
  async handleAttach(res, payload) {
    const panelId = payload.panelId;
    if (typeof panelId !== "string" || !PANEL_ID_PATTERN.test(panelId)) {
      this.fail(res, 400, "BAD_REQUEST", "`panelId` must be 1\u201364 of A-Z, a-z, 0-9, `_` or `-`.", { field: "panelId" });
      return;
    }
    if (payload.appVersion !== void 0 && typeof payload.appVersion !== "string") {
      this.fail(res, 400, "BAD_REQUEST", "`appVersion` must be a string.", { field: "appVersion" });
      return;
    }
    const directory = payload.directory;
    if (directory !== null && typeof directory !== "string") {
      this.fail(res, 400, "BAD_REQUEST", "`directory` must be a string or null.", { field: "directory" });
      return;
    }
    const previous = this.lease?.panelId ?? null;
    if (previous !== null && previous !== panelId) {
      this.log.info("panel.superseded", { previous, next: panelId });
      this.rejectParkedPolls();
    }
    this.lease = { panelId, lastSeenAt: this.now() };
    this.lastLeasePanelId = panelId;
    if (typeof directory === "string" && directory.trim().length > 0) {
      this.activeDirectory = directory.trim();
    }
    await this.refreshSettings(!this.configPushed);
    const response = {
      ok: true,
      v: 2,
      action: "attach",
      panelId,
      call: this.call,
      capabilities: capabilitiesFor(this.panelConfig.provider),
      config: this.panelConfig,
      keys: this.keys,
      cursor: this.cursor,
      limits: this.limits()
    };
    this.sendJson(res, 200, response);
  }
  unbindAnnouncements() {
    announcements.clear();
    announcements.bind(null);
  }
  clearStandbyTimer() {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
  }
  callerOf(req, url, bodyPanelId) {
    const raw = req.headers[PANEL_HEADER];
    const header = Array.isArray(raw) ? raw[0] : raw;
    const candidates = [url.searchParams.get("panel"), header, bodyPanelId];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && PANEL_ID_PATTERN.test(candidate)) return candidate;
    }
    return null;
  }
  supersededBy(caller) {
    return caller !== null && this.lease !== null && caller !== this.lease.panelId;
  }
  renewLease(caller) {
    this.expireLeaseIfIdle();
    if (this.lease) {
      if (caller === null || caller === this.lease.panelId) this.lease.lastSeenAt = this.now();
      return;
    }
    if (caller !== null && caller === this.lastLeasePanelId) {
      this.lease = { panelId: caller, lastSeenAt: this.now() };
      this.log.info("panel.lease_readopted", { panelId: caller });
    }
  }
  expireLeaseIfIdle() {
    if (!this.lease) return;
    if (this.now() - this.lease.lastSeenAt > LIMITS.panelLeaseTtlMs) {
      this.log.info("panel.lease_expired", { panelId: this.lease.panelId });
      this.lastLeasePanelId = this.lease.panelId;
      this.lease = null;
    }
  }
  async refreshSettings(applyPanelDefaults) {
    let settings;
    try {
      settings = await this.host.readSettings();
    } catch (error) {
      this.log.warn("settings.read_failed", { message: messageOf(error) });
      return this.settings;
    }
    this.settings = settings;
    this.keys = keyPresenceOf(settings);
    this.secretValues = secretValuesOf(settings);
    if (applyPanelDefaults && !this.configPushed) {
      this.panelConfig = configFromSettings(settings);
    }
    return settings;
  }
}

function isRecord5(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (isRecord5(error) && typeof error.message === "string") return error.message;
  return String(error);
}
