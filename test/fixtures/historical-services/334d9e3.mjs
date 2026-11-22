var PROVIDER_IDS = ["gemini-live", "openai-realtime", "composed"];

function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (isRecord4(error) && typeof error.message === "string") return error.message;
  return String(error);
}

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
  /**
   * Nothing is spoken into this destination before this instant: the previous
   * utterance to it is still running. Per call, because one call's speech must
   * not hold another call's line.
   */
  quietUntil = /* @__PURE__ */ new Map();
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
    this.quietUntil.clear();
    if (this.timer !== null) {
      this.clock.clearTimer(this.timer);
      this.timer = null;
    }
  }
};
var announcements = new Announcer();

var PROTOCOL_VERSION = 2;

var SCOPE_CONFIRMATION_CAPABILITY = "scope-confirmation.v1";

var TOOL_SETTLEMENT_CAPABILITY = "tool-settlement.v1";

var POSITION_REPAIR_CAPABILITY = "position-repair.v2";

var DEFAULT_GEMINI_MODEL = "models/gemini-3.8-live";

var LISTED_PROVIDER_IDS = ["gemini-live", "openai-realtime"];

function isListedProviderId(value) {
  return typeof value === "string" && LISTED_PROVIDER_IDS.includes(value);
}

var CONTROL_BODY_MAX_BYTES = 65536;

var MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/;

var VOICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;

var PANEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

var CALL_PHASES_ACTIVE = /* @__PURE__ */ new Set(["connecting", "ready", "degraded"]);

var ANONYMOUS_OWNER = "";

var PANEL_HEADER = "x-chambervoice-panel";

var NAMED_CALL_ACTIONS = /* @__PURE__ */ new Set([
  "disconnect",
  "interrupt",
  "mute",
  "standby",
  "text",
  // A scope write names the call it moves: a late one from a replaced call
  // must not reshape the boundary of whatever this window runs now.
  "scope",
  // A position repair belongs to one call's revision counter; a late one from a
  // replaced call must not restamp the replacement.
  "position"
]);

export class ChamberVoiceServiceServer {
  config;
  host;
  log;
  now;
  createExecutor;
  buildProvider;
  httpServer = null;
  orphanTimer = null;
  startedAt;
  panelConfig;
  keys = { "gemini-live": false, "openai-realtime": false, composed: false };
  panelKeys = {
    "gemini-live": null,
    "openai-realtime": null,
    composed: null
  };
  secretValues = [];
  calls = /* @__PURE__ */ new Map();
  byOwner = /* @__PURE__ */ new Map();
  panelDirectories = /* @__PURE__ */ new Map();
  presence = /* @__PURE__ */ new Map();
  lastPresenceOwner = null;
  setupCardDesired = void 0;
  setupCardInFlight = false;
  setupCardStopped = false;
  unknownSessionEvents = /* @__PURE__ */ new Set();
  constructor(options) {
    this.config = options.config;
    this.host = options.host;
    this.log = options.log ?? getLogger();
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.panelConfig = {
      provider: "gemini-live",
      model: DEFAULT_GEMINI_MODEL,
      voice: null
    };
    this.buildProvider = options.createProvider ?? createProvider;
    this.createExecutor = options.createToolExecutor ?? null;
  }
  async stop() {
    if (this.orphanTimer !== null) {
      clearInterval(this.orphanTimer);
      this.orphanTimer = null;
    }
    this.setupCardStopped = true;
    this.setupCardDesired = void 0;
    for (const ctx of this.calls.values()) {
      this.clearStandbyTimer(ctx);
      this.rejectParkedPolls(ctx);
    }
    const providers = [...this.calls.values()].map((ctx) => ctx.provider).filter((provider) => provider !== null);
    for (const ctx of this.calls.values()) ctx.provider = null;
    announcements.clear();
    announcements.bind(null);
    this.unknownSessionEvents.clear();
    for (const ctx of this.calls.values()) ctx.assistantSpeaking = false;
    await Promise.all(providers.map((provider) => provider.close("service-shutdown").catch(() => void 0)));
    this.calls.clear();
    this.byOwner.clear();
    this.panelDirectories.clear();
    this.presence.clear();
    this.lastPresenceOwner = null;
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
        this.sendJson(res, 200, this.status(req, url));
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
    const phases = [...this.calls.values()].map((ctx) => ctx.call.phase);
    const phase = phases.includes("ready") || phases.includes("degraded") ? "ready" : phases.includes("connecting") ? "connecting" : "idle";
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      service: "chambervoice",
      version: this.config.version,
      phase,
      provider: this.panelConfig.provider,
      uptimeMs: Math.max(0, this.now() - this.startedAt),
      // The panel's read-only proof before attach. A service without these
      // literals is too old to enforce the scope the panel would state or to
      // settle a dispatched panel tool truthfully.
      scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
      toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
      // A service without this one would repair a refused position by applying
      // a whole boundary, which may be wider than what it enforces now.
      positionRepair: POSITION_REPAIR_CAPABILITY
    };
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
    if (!isRecord4(body) || body.v !== PROTOCOL_VERSION || typeof body.action !== "string") {
      this.fail(res, 400, "BAD_REQUEST", "A control body needs `v: 2` and an `action`.");
      return;
    }
    const action = body.action;
    const payload = isRecord4(body.payload) ? body.payload : {};
    const caller = this.callerOf(req, url, payload.panelId);
    this.touch(caller);
    const ctx = this.contextFor(caller);
    if (NAMED_CALL_ACTIONS.has(action)) {
      const named = payload.callId;
      if (typeof named === "string" && named.length > 0 && ctx?.id !== named) {
        this.fail(res, 409, "NO_CALL", "This window has no call by that id.");
        return;
      }
    }
    switch (action) {
      case "attach":
        await this.handleAttach(res, payload, caller, "attach");
        return;
      // A panel that proved this service enforces scope sends this action. A
      // historical service has no such case and refuses it before any state
      // change; here it is the same handshake, still gated on the capability.
      case "attach-confirmed":
        await this.handleAttach(res, payload, caller, "attach-confirmed");
        return;
      case "config":
        await this.handleConfig(res, payload, caller);
        return;
      case "connect":
        await this.handleConnect(res, payload, caller, "connect");
        return;
      case "connect-confirmed":
        await this.handleConnect(res, payload, caller, "connect-confirmed");
        return;
      case "scope":
        this.handleScope(res, payload, ctx);
        return;
      case "position":
        this.handlePosition(res, payload, ctx);
        return;
      case "disconnect":
        await this.handleDisconnect(res, ctx);
        return;
      case "interrupt":
        this.handleInterrupt(res, payload, ctx);
        return;
      case "mute":
        this.handleMute(res, payload, ctx);
        return;
      case "standby":
        this.handleStandby(res, payload, ctx);
        return;
      case "tool_result":
        await this.handleToolResult(res, payload, ctx);
        return;
      case "text":
        this.handleText(res, payload, ctx);
        return;
      default:
        this.fail(res, 400, "BAD_REQUEST", `Unknown control action: ${action}`);
    }
  }
  updateSetupCard(message) {
    if (this.setupCardStopped) return;
    this.setupCardDesired = message;
    void this.flushSetupCard();
  }
  async flushSetupCard() {
    if (this.setupCardStopped || this.setupCardInFlight) return;
    this.setupCardInFlight = true;
    try {
      for (; ; ) {
        if (this.setupCardStopped) {
          this.setupCardDesired = void 0;
          break;
        }
        const message = this.setupCardDesired;
        if (message === void 0) break;
        this.setupCardDesired = void 0;
        try {
          await this.host.needsConfiguration(message);
        } catch {
          if (!this.setupCardStopped) {
            this.log.warn(message === null ? "config.badge_clear_failed" : "config.badge_update_failed");
          }
        }
      }
    } finally {
      this.setupCardInFlight = false;
    }
  }
  async handleConfig(res, payload, caller) {
    for (const key of Object.keys(payload)) {
      if (key !== "provider" && key !== "model" && key !== "voice" && key !== "apiKey") {
        this.fail(res, 400, "CONFIG_FIELD_REFUSED", `\`${key}\` is not a setting ChamberVoice accepts here.`, { field: key });
        return;
      }
    }
    const provider = payload.provider;
    if (!isListedProviderId(provider)) {
      this.fail(res, 400, "CONFIG_FIELD_REFUSED", "`provider` must be gemini-live or openai-realtime.", { field: "provider" });
      return;
    }
    const apiKey = payload.apiKey;
    if (apiKey !== void 0 && (typeof apiKey !== "string" || apiKey.length > 512 || /\s/.test(apiKey))) {
      this.fail(res, 400, "CONFIG_FIELD_REFUSED", "`apiKey` must be a single line of at most 512 characters.", { field: "apiKey" });
      return;
    }
    const model = payload.model;
    if (typeof model !== "string" || !MODEL_PATTERN.test(model)) {
      this.fail(res, 400, "CONFIG_FIELD_REFUSED", "`model` is not a valid model id.", { field: "model" });
      return;
    }
    const voice = payload.voice;
    if (voice !== null && (typeof voice !== "string" || !VOICE_PATTERN.test(voice))) {
      this.fail(res, 400, "CONFIG_FIELD_REFUSED", "`voice` must be a short name or null.", { field: "voice" });
      return;
    }
    const ctx = this.contextFor(caller);
    const liveCtx = ctx !== null && ctx.provider !== null && CALL_PHASES_ACTIVE.has(ctx.call.phase) ? ctx : null;
    const next = { provider, model, voice: voice ?? null };
    this.panelConfig = next;
    if (ctx && !liveCtx) ctx.config = next;
    if (typeof apiKey === "string") {
      const trimmed = apiKey.trim();
      this.panelKeys[provider] = trimmed.length > 0 ? trimmed : null;
      this.refreshKeyState();
      if (trimmed.length > 0) {
        this.updateSetupCard(null);
      }
    }
    const response = { ok: true, v: 2, action: "config", config: next, appliedToLive: false };
    this.sendJson(res, 200, response);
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
  contextFor(caller) {
    if (caller !== null) return this.byOwner.get(caller) ?? null;
    return this.legacyContext();
  }
  legacyContext() {
    const anonymous = this.byOwner.get(ANONYMOUS_OWNER);
    if (anonymous) return anonymous;
    if (this.calls.size === 1) return [...this.calls.values()][0] ?? null;
    return null;
  }
  touch(caller) {
    if (caller !== null) {
      this.notePresence(caller);
      return;
    }
    const owner = this.legacyContext()?.owner;
    if (owner) this.notePresence(owner);
    else if (this.lastPresenceOwner) this.notePresence(this.lastPresenceOwner);
  }
  refreshKeyState() {
    this.keys = {
      "gemini-live": this.panelKeys["gemini-live"] !== null,
      "openai-realtime": this.panelKeys["openai-realtime"] !== null,
      composed: this.panelKeys.composed !== null
    };
    this.secretValues = PROVIDER_IDS.map((id) => this.panelKeys[id] ?? "").filter((value) => value.length >= 8);
  }
}

function isRecord4(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
