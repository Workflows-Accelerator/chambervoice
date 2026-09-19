// service/config.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
var DEFAULT_LIVE_PORT = 3009;
function readLiveSetting(key) {
  try {
    const guestStoragePath = path.join(resolveDataDir(), "guest-storage", "gemini-live.json");
    if (!fs.existsSync(guestStoragePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(guestStoragePath, "utf8"));
    const value = parsed?.[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}
function resolveLivePublicOrigin() {
  const fromStorage = readLiveSetting("live_origin");
  if (fromStorage) {
    return fromStorage.replace(/\/+$/, "");
  }
  const fromEnv = process.env.CHAMBERVOICE_LIVE_ORIGIN || process.env.OPENCHAMBER_LIVE_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim().replace(/\/+$/, "");
  }
  return null;
}
function resolveLivePort() {
  const candidates = [readLiveSetting("live_port"), process.env.CHAMBERVOICE_LIVE_PORT];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseInt(candidate, 10);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      return parsed;
    }
  }
  return DEFAULT_LIVE_PORT;
}
function resolveDataDir() {
  if (process.env.OPENCHAMBER_DATA_DIR) {
    return process.env.OPENCHAMBER_DATA_DIR;
  }
  const workspaceData = path.join(process.cwd(), ".openchamber-data");
  if (fs.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = "/workspace/.openchamber-data";
  if (fs.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path.join(os.homedir(), ".openchamber");
}
function resolveGeminiApiKey(inMemoryOverride) {
  if (inMemoryOverride && inMemoryOverride.trim().length > 0) {
    return inMemoryOverride.trim();
  }
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0) {
    return process.env.GEMINI_API_KEY.trim();
  }
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs.existsSync(guestStoragePath)) {
      const raw = fs.readFileSync(guestStoragePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.gemini_api_key && typeof parsed.gemini_api_key === "string") {
        return parsed.gemini_api_key.trim();
      }
    }
  } catch {
  }
  try {
    const dataDir = resolveDataDir();
    const guestAuthPath = path.join(dataDir, "guest-auth.json");
    if (fs.existsSync(guestAuthPath)) {
      const raw = fs.readFileSync(guestAuthPath, "utf8");
      const parsed = JSON.parse(raw);
      const guestEntry = parsed.guests?.["gemini-live"];
      if (guestEntry?.accessToken) {
        return guestEntry.accessToken.trim();
      }
      if (guestEntry?.settings?.["api-key"]) {
        return guestEntry.settings["api-key"].trim();
      }
    }
  } catch {
  }
  try {
    const geminiHomePath = path.join(os.homedir(), ".gemini", "api_key");
    if (fs.existsSync(geminiHomePath)) {
      return fs.readFileSync(geminiHomePath, "utf8").trim();
    }
    const geminiConfigPath = path.join(os.homedir(), ".config", "gemini", "api_key");
    if (fs.existsSync(geminiConfigPath)) {
      return fs.readFileSync(geminiConfigPath, "utf8").trim();
    }
  } catch {
  }
  return null;
}
function normalizeGeminiModel(raw) {
  if (!raw || typeof raw !== "string") {
    return "models/gemini-3.8-live";
  }
  const trimmed = raw.trim();
  if (trimmed.includes("3.8")) {
    return "models/gemini-3.8-live";
  }
  if (!trimmed.startsWith("models/")) {
    return `models/${trimmed}`;
  }
  return trimmed;
}
function loadInitialConfig() {
  const port = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "3333", 10);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
  let model = normalizeGeminiModel(process.env.GEMINI_MODEL || "models/gemini-3.8-live");
  let voice = process.env.GEMINI_VOICE || "Puck";
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs.existsSync(guestStoragePath)) {
      const parsed = JSON.parse(fs.readFileSync(guestStoragePath, "utf8"));
      if (parsed.gemini_model && typeof parsed.gemini_model === "string" && parsed.gemini_model.trim()) {
        model = normalizeGeminiModel(parsed.gemini_model);
      }
      if (parsed.gemini_voice && typeof parsed.gemini_voice === "string" && parsed.gemini_voice.trim()) {
        voice = parsed.gemini_voice.trim();
      }
    }
  } catch {
  }
  return {
    port,
    token,
    geminiApiKey: resolveGeminiApiKey(),
    model,
    voice,
    systemPromptContext: "",
    livePort: resolveLivePort(),
    livePublicOrigin: resolveLivePublicOrigin()
  };
}

// service/gemini-live.ts
import { WebSocket } from "ws";
import { EventEmitter } from "node:events";

// service/tools.ts
var TOOL_DECLARATIONS = [
  {
    name: "start_task_worktree",
    description: "Provisions an isolated git worktree and starts an autonomous coding agent session for a task",
    parameters: {
      type: "object",
      properties: {
        branch_name: {
          type: "string",
          description: "The branch and worktree name to create, e.g. fix-auth-flow or feat-dark-mode"
        },
        prompt: {
          type: "string",
          description: "The full prompt and instructions for the coding agent to execute"
        },
        base_branch: {
          type: "string",
          description: "Optional base git branch to branch off, defaults to main/master"
        }
      },
      required: ["branch_name", "prompt"]
    }
  },
  {
    name: "list_active_sessions",
    description: "Returns all current OpenChamber agent sessions, git worktree branches, and live statuses (idle, running, waiting-permission, waiting-question)",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "teleport_to_session",
    description: "Jumps directly to a specific agent session in the OpenChamber user interface",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The unique ID of the target session to switch to"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "send_session_message",
    description: "Follows up or sends additional instructions or answers to an agent in an existing session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Target session ID"
        },
        text: {
          type: "string",
          description: "Instruction, answer, or message for the agent"
        }
      },
      required: ["session_id", "text"]
    }
  },
  {
    name: "approve_permission",
    description: "Approve a pending permission or question request for an agent session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID that is waiting for permission or question input"
        }
      },
      required: ["session_id"]
    }
  }
];

// service/gemini-live.ts
var GeminiLiveSession = class extends EventEmitter {
  ws = null;
  isConnected = false;
  isConnecting = false;
  pingTimer = null;
  options;
  reconnectTimer = null;
  shouldReconnect = true;
  constructor(options) {
    super();
    this.options = options;
  }
  updateOptions(newOptions) {
    this.options = { ...this.options, ...newOptions };
  }
  connect() {
    if (this.isConnected || this.isConnecting) return;
    if (!this.options.apiKey) {
      this.emit("error", new Error("Gemini API key is required to connect."));
      return;
    }
    this.isConnecting = true;
    this.shouldReconnect = true;
    const host = this.options.apiHost || "generativelanguage.googleapis.com";
    const protocol = this.options.apiProtocol || (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "ws" : "wss");
    const url = `${protocol}://${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(this.options.apiKey)}`;
    try {
      this.ws = new WebSocket(url);
    } catch (err) {
      this.isConnecting = false;
      this.emit("error", err);
      this.scheduleReconnect();
      return;
    }
    this.ws.on("open", () => {
      this.isConnecting = false;
      this.isConnected = true;
      this.emit("connected");
      this.sendSetupMessage();
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.ping();
        }
      }, 3e4);
    });
    this.ws.on("message", (data, isBinary) => {
      try {
        const text = isBinary ? data.toString("utf8") : typeof data === "string" ? data : data.toString();
        const msg = JSON.parse(text);
        this.handleServerMessage(msg);
      } catch (err) {
        this.emit("error", new Error(`Failed to parse Gemini message: ${err}`));
      }
    });
    this.ws.on("close", (code, reason) => {
      const reasonStr = reason ? reason.toString("utf8") : "Unknown";
      this.cleanup();
      this.emit("disconnected", { code, reason: reasonStr });
      if (this.shouldReconnect && code !== 1008 && code !== 1007 && code !== 1e3) {
        this.scheduleReconnect();
      }
    });
    this.ws.on("error", (err) => {
      this.emit("error", err);
    });
  }
  disconnect() {
    this.shouldReconnect = false;
    this.cleanup();
    if (this.ws) {
      try {
        this.ws.close(1e3, "Client disconnected");
      } catch {
      }
      this.ws = null;
    }
    this.emit("disconnected", { code: 1e3, reason: "Client requested disconnect" });
  }
  cleanup() {
    this.isConnected = false;
    this.isConnecting = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
  scheduleReconnect() {
    if (this.reconnectTimer || !this.shouldReconnect) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect && !this.isConnected) {
        this.connect();
      }
    }, 5e3);
  }
  sendSetupMessage() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const modelName = normalizeGeminiModel(this.options.model || "models/gemini-3.8-live");
    const voiceName = this.options.voice || "Puck";
    const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice supervisor for OpenChamber powered by Gemini 3.8 Live.
You sit beside the developer, supervising multiple OpenChamber coding agents running in isolated git worktrees.
You talk naturally, concisely, and directly over audio. Keep your spoken sentences brief, crisp, and conversational.
You have tool access to:
- list_active_sessions(): to inspect running agents, branches, and statuses.
- start_task_worktree(branch_name, prompt, base_branch): to launch an agent in an isolated worktree.
- teleport_to_session(session_id): to jump the user's UI directly to that session.
- send_session_message(session_id, text): to give instructions or answers to an agent.
- approve_permission(session_id): to approve pending permission/question requests hands-free.

When an agent needs permission or asks a question, notify the developer promptly and ask how they want to proceed.
Always execute actions immediately when requested by voice.`;
    const systemPrompt = this.options.systemPrompt ? `${defaultSystemPrompt}

[Project & Environment Context]:
${this.options.systemPrompt}` : defaultSystemPrompt;
    const setupPayload = {
      setup: {
        model: modelName,
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName
              }
            }
          }
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [
            {
              text: systemPrompt
            }
          ]
        },
        tools: [
          {
            functionDeclarations: TOOL_DECLARATIONS
          }
        ]
      }
    };
    this.ws.send(JSON.stringify(setupPayload));
  }
  sendRealtimeAudio(base64Pcm16k) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const payload = {
      realtimeInput: {
        audio: {
          mimeType: "audio/pcm;rate=16000",
          data: base64Pcm16k
        }
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  sendToolResponse(callId, output) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const payload = {
      toolResponse: {
        functionResponses: [
          {
            id: callId,
            response: {
              output
            }
          }
        ]
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  sendProactivePrompt(alertText) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const payload = {
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [
              {
                text: alertText
              }
            ]
          }
        ],
        turnComplete: true
      }
    };
    this.ws.send(JSON.stringify(payload));
    return true;
  }
  handleServerMessage(msg) {
    if (msg.serverContent) {
      const { modelTurn, outputTranscription, inputTranscription, interrupted, turnComplete } = msg.serverContent;
      if (interrupted) {
        this.emit("interrupted");
      }
      if (modelTurn?.parts) {
        for (const part of modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) {
            this.emit("audioChunk", part.inlineData.data);
          }
          if (part.text) {
            this.emit("transcript", {
              role: "model",
              text: part.text,
              timestamp: Date.now()
            });
          }
        }
      }
      if (outputTranscription?.text) {
        this.emit("transcript", {
          role: "model",
          text: outputTranscription.text,
          timestamp: Date.now()
        });
      }
      if (inputTranscription?.text) {
        this.emit("transcript", {
          role: "user",
          text: inputTranscription.text,
          timestamp: Date.now()
        });
      }
      if (turnComplete) {
        this.emit("turnComplete");
      }
    }
    if (msg.serverContent?.userTurn?.parts) {
      for (const part of msg.serverContent.userTurn.parts) {
        if (part.text) {
          this.emit("transcript", {
            role: "user",
            text: part.text,
            timestamp: Date.now()
          });
        }
      }
    }
    if (msg.toolCall?.functionCalls) {
      for (const call of msg.toolCall.functionCalls) {
        this.emit("toolCall", {
          callId: call.id,
          name: call.name,
          args: call.args || {}
        });
      }
    }
  }
  getConnected() {
    return this.isConnected;
  }
};

// service/server.ts
import http from "node:http";
import { WebSocketServer, WebSocket as WebSocket2 } from "ws";
var ChamberVoiceServer = class {
  config;
  geminiSession = null;
  httpServer = null;
  wss = null;
  pendingAudioChunks = [];
  pendingTranscripts = [];
  pendingToolCalls = [];
  latestSessions = [];
  pollResolvers = [];
  liveServer = null;
  constructor(config) {
    this.config = config;
  }
  /**
   * Attach the public-origin voice listener. Audio captured by the voice window
   * is fed into the same Gemini realtime path the panel would have used, so
   * everything downstream (tool calls, playback, transcripts) is unchanged.
   */
  setLiveServer(liveServer) {
    this.liveServer = liveServer;
  }
  handleLiveAudioChunk(pcmBase64) {
    this.geminiSession?.sendRealtimeAudio(pcmBase64);
  }
  handleLiveLinkChange(linked) {
    this.pendingTranscripts.push({
      role: "model",
      text: linked ? "[Notice] Voice window connected. Microphone is live." : "[Notice] Voice window disconnected. Microphone stopped.",
      timestamp: Date.now()
    });
    this.broadcastWs({ type: "liveLink", linked });
    this.notifyPollers();
  }
  setGeminiSession(session) {
    this.geminiSession = session;
    this.geminiSession.on("audioChunk", (chunk) => {
      this.pendingAudioChunks.push(chunk);
      this.broadcastWs({ type: "audioChunk", data: chunk });
      this.notifyPollers();
    });
    this.geminiSession.on("transcript", (evt) => {
      this.pendingTranscripts.push(evt);
      this.broadcastWs({ type: "transcript", data: evt });
      this.notifyPollers();
    });
    this.geminiSession.on("interrupted", () => {
      this.pendingAudioChunks = [];
      this.broadcastWs({ type: "interrupted" });
      this.notifyPollers();
    });
    this.geminiSession.on("toolCall", (call) => {
      if (call.name === "list_active_sessions") {
        const result = {
          sessions: this.latestSessions.map((s) => ({
            id: s.id,
            title: s.title || s.id,
            activity: s.activity || "unknown",
            worktree: s.worktree || null,
            directory: s.directory || null
          }))
        };
        this.geminiSession?.sendToolResponse(call.callId, result);
        return;
      }
      this.pendingToolCalls.push({
        callId: call.callId,
        name: call.name,
        args: call.args,
        timestamp: Date.now()
      });
      this.broadcastWs({ type: "toolCall", data: call });
      this.notifyPollers();
    });
    this.geminiSession.on("connected", () => {
      this.pendingTranscripts.push({
        role: "model",
        text: `[Connected] Gemini Live session active (${this.config.model})`,
        timestamp: Date.now()
      });
      this.broadcastWs({ type: "status", connected: true });
      this.notifyPollers();
    });
    this.geminiSession.on("error", (err) => {
      this.pendingTranscripts.push({
        role: "model",
        text: `[Error] ${err.message || "Gemini Live error"}`,
        timestamp: Date.now()
      });
      this.broadcastWs({ type: "error", error: err.message });
      this.notifyPollers();
    });
    this.geminiSession.on("disconnected", (info) => {
      if (info.code !== 1e3) {
        this.pendingTranscripts.push({
          role: "model",
          text: `[Error] Disconnected from Gemini (${info.code}): ${info.reason || "Connection closed"}`,
          timestamp: Date.now()
        });
      }
      this.broadcastWs({ type: "status", connected: false, reason: info.reason });
      this.notifyPollers();
    });
  }
  notifyPollers() {
    while (this.pollResolvers.length > 0) {
      const resolve = this.pollResolvers.shift();
      if (resolve) resolve();
    }
  }
  authenticate(req) {
    if (!this.config.token) {
      return true;
    }
    const authHeader = req.headers["authorization"];
    if (!authHeader) return false;
    const expected = `Bearer ${this.config.token}`;
    return authHeader === expected;
  }
  parseBody(req) {
    return new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (chunk) => {
        data += chunk;
        if (data.length > 256 * 1024) {
          req.destroy(new Error("Body too large"));
          reject(new Error("Body too large"));
        }
      });
      req.on("end", () => resolve(data));
      req.on("error", reject);
    });
  }
  sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(text),
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
    });
    res.end(text);
  }
  start() {
    return new Promise((resolve, reject) => {
      this.httpServer = http.createServer(async (req, res) => {
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
          });
          res.end();
          return;
        }
        const url = new URL(req.url || "/", `http://127.0.0.1:${this.config.port}`);
        const pathname = url.pathname;
        if (pathname === "/health" && req.method === "GET") {
          if (!this.authenticate(req)) {
            this.sendJson(res, 401, { error: "Unauthorized" });
            return;
          }
          this.sendJson(res, 200, {
            status: "ok",
            service: "chambervoice-live",
            version: "1.0.0",
            geminiConnected: this.geminiSession?.getConnected() || false,
            apiKeyConfigured: Boolean(this.config.geminiApiKey)
          });
          return;
        }
        if (!this.authenticate(req)) {
          this.sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        if (pathname === "/audio/input" && req.method === "POST") {
          try {
            const bodyStr = await this.parseBody(req);
            const payload = JSON.parse(bodyStr);
            if (payload.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(payload.pcmBase64);
            }
            const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
            const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
            const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);
            this.sendJson(res, 200, {
              status: "ok",
              audioChunks,
              transcripts,
              toolCalls,
              connected: this.geminiSession?.getConnected() || false
            });
          } catch (err) {
            this.sendJson(res, 400, { error: err.message || "Invalid audio payload" });
          }
          return;
        }
        if (pathname === "/audio/events" && req.method === "GET") {
          const waitParam = url.searchParams.get("wait");
          const timeout = parseInt(url.searchParams.get("timeout") || "1500", 10);
          const hasPending = this.pendingAudioChunks.length > 0 || this.pendingTranscripts.length > 0 || this.pendingToolCalls.length > 0;
          if (!hasPending && waitParam === "true") {
            await new Promise((resolveWait) => {
              const timer = setTimeout(() => {
                const idx = this.pollResolvers.indexOf(onEvent);
                if (idx !== -1) this.pollResolvers.splice(idx, 1);
                resolveWait();
              }, Math.min(timeout, 5e3));
              const onEvent = () => {
                clearTimeout(timer);
                resolveWait();
              };
              this.pollResolvers.push(onEvent);
            });
          }
          const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
          const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
          const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);
          this.sendJson(res, 200, {
            status: "ok",
            audioChunks,
            transcripts,
            toolCalls,
            connected: this.geminiSession?.getConnected() || false
          });
          return;
        }
        if (pathname === "/control" && req.method === "POST") {
          try {
            const bodyStr = await this.parseBody(req);
            const body = JSON.parse(bodyStr);
            const { action, payload } = body;
            if (action === "config") {
              if (payload.apiKey) {
                this.config.geminiApiKey = payload.apiKey.trim();
              }
              if (payload.model) {
                this.config.model = normalizeGeminiModel(payload.model);
              }
              if (payload.voice) {
                this.config.voice = payload.voice.trim();
              }
              if (payload.systemPromptContext) {
                this.config.systemPromptContext = payload.systemPromptContext;
              }
              this.geminiSession?.updateOptions({
                apiKey: this.config.geminiApiKey || void 0,
                model: this.config.model,
                voice: this.config.voice,
                systemPrompt: this.config.systemPromptContext
              });
              this.sendJson(res, 200, { status: "ok", config: { model: this.config.model, voice: this.config.voice, hasKey: Boolean(this.config.geminiApiKey) } });
              return;
            }
            if (action === "interrupt") {
              this.pendingAudioChunks = [];
              this.sendJson(res, 200, { status: "interrupted" });
              return;
            }
            if (action === "connect") {
              const apiKey = payload?.apiKey || this.config.geminiApiKey || resolveGeminiApiKey();
              if (!apiKey) {
                this.sendJson(res, 400, { error: "No Gemini API key available." });
                return;
              }
              this.config.geminiApiKey = apiKey;
              this.geminiSession?.updateOptions({
                apiKey,
                model: payload?.model || this.config.model,
                voice: payload?.voice || this.config.voice,
                systemPrompt: payload?.systemPrompt || this.config.systemPromptContext
              });
              this.geminiSession?.connect();
              this.sendJson(res, 200, { status: "connecting" });
              return;
            }
            if (action === "disconnect") {
              this.geminiSession?.disconnect();
              this.liveServer?.revokeSessions();
              this.notifyPollers();
              this.sendJson(res, 200, { status: "disconnected" });
              return;
            }
            if (action === "live_session") {
              if (!this.liveServer) {
                this.sendJson(res, 503, { error: "Live voice listener is not running." });
                return;
              }
              if (!this.config.livePublicOrigin) {
                this.sendJson(res, 409, {
                  error: "No public voice origin is configured.",
                  reason: "no-origin",
                  livePort: this.config.livePort
                });
                return;
              }
              const minted = this.liveServer.mintSessionPath();
              this.sendJson(res, 200, {
                status: "ok",
                url: `${this.config.livePublicOrigin}${minted.path}`,
                expiresAt: minted.expiresAt
              });
              return;
            }
            if (action === "live_end") {
              this.liveServer?.revokeSessions();
              this.sendJson(res, 200, { status: "ok" });
              return;
            }
            if (action === "tool_result") {
              const { callId, output } = payload;
              if (callId && this.geminiSession) {
                this.geminiSession.sendToolResponse(callId, output || {});
              }
              this.sendJson(res, 200, { status: "ok" });
              return;
            }
            if (action === "session_snapshot") {
              if (Array.isArray(payload?.sessions)) {
                this.latestSessions = payload.sessions;
              }
              this.sendJson(res, 200, { status: "ok", sessionCount: this.latestSessions.length });
              return;
            }
            if (action === "prompt" || action === "proactive_alert") {
              const alertText = payload?.text;
              if (alertText && this.geminiSession) {
                this.geminiSession.sendProactivePrompt(alertText);
              }
              this.sendJson(res, 200, { status: "ok", sent: Boolean(alertText) });
              return;
            }
            this.sendJson(res, 400, { error: `Unknown control action: ${action}` });
          } catch (err) {
            this.sendJson(res, 400, { error: err.message || "Invalid control payload" });
          }
          return;
        }
        if (pathname === "/status" && req.method === "GET") {
          this.sendJson(res, 200, {
            connected: this.geminiSession?.getConnected() || false,
            model: this.config.model,
            voice: this.config.voice,
            hasApiKey: Boolean(this.config.geminiApiKey || resolveGeminiApiKey()),
            activeSessions: this.latestSessions.length,
            servicePort: this.config.port,
            liveLinked: this.liveServer?.isLinked() || false,
            livePort: this.config.livePort,
            liveOriginConfigured: Boolean(this.config.livePublicOrigin)
          });
          return;
        }
        this.sendJson(res, 404, { error: "Not found" });
      });
      this.wss = new WebSocketServer({ noServer: true });
      this.httpServer.on("upgrade", (request, socket, head) => {
        const url = new URL(request.url || "/", `http://127.0.0.1:${this.config.port}`);
        const tokenQuery = url.searchParams.get("token");
        const authHeader = request.headers["authorization"];
        const isAuthed = !this.config.token || tokenQuery === this.config.token || authHeader === `Bearer ${this.config.token}`;
        if (!isAuthed) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(request, socket, head, (ws) => {
          this.wss?.emit("connection", ws, request);
        });
      });
      this.wss.on("connection", (ws) => {
        ws.send(JSON.stringify({
          type: "init",
          connected: this.geminiSession?.getConnected() || false,
          model: this.config.model,
          voice: this.config.voice
        }));
        ws.on("message", (message) => {
          try {
            const data = JSON.parse(message.toString());
            if (data.type === "audioInput" && data.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(data.pcmBase64);
            } else if (data.type === "toolResult" && data.callId) {
              this.geminiSession?.sendToolResponse(data.callId, data.output || {});
            } else if (data.type === "proactiveAlert" && data.text) {
              this.geminiSession?.sendProactivePrompt(data.text);
            }
          } catch {
          }
        });
      });
      this.httpServer.listen(this.config.port, "127.0.0.1", () => {
        const address = this.httpServer?.address();
        const actualPort = typeof address === "object" && address ? address.port : this.config.port;
        this.config.port = actualPort;
        resolve(actualPort);
      });
      this.httpServer.on("error", reject);
    });
  }
  broadcastWs(msg) {
    if (!this.wss) return;
    const text = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket2.OPEN) {
        client.send(text);
      }
    }
  }
  stop() {
    return new Promise((resolve) => {
      this.geminiSession?.disconnect();
      if (this.wss) {
        for (const client of this.wss.clients) {
          client.terminate();
        }
        this.wss.close();
        this.wss = null;
      }
      if (this.httpServer) {
        this.httpServer.close(() => resolve());
        this.httpServer = null;
      } else {
        resolve();
      }
    });
  }
};

// service/live-server.js
import http2 from "node:http";
import { WebSocketServer as WebSocketServer2, WebSocket as WebSocket3 } from "ws";
import crypto from "node:crypto";
var LIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1e3;
var safeEqual = (a, b) => {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
};
var LiveSessionTokens = class {
  tokens = /* @__PURE__ */ new Map();
  ttlMs;
  now;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS;
    this.now = options.now ?? Date.now;
  }
  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  mint() {
    this.tokens.clear();
    const createdAt = this.now();
    const entry = {
      token: crypto.randomBytes(32).toString("hex"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }
  find(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual(entry.token, candidate)) return entry;
    }
    return null;
  }
  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  verify(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    return { ok: true };
  }
  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  redeem(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: "already-redeemed" };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }
  revokeAll() {
    this.tokens.clear();
  }
  activeCount() {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
};
var escapeJs = (value) => value.replace(/[\\'"<>&\u2028\u2029]/g, (ch) => {
  const map = {
    "\\": "\\\\",
    "'": "\\'",
    '"': '\\"',
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029"
  };
  return map[ch] ?? ch;
});
function renderLivePage(options) {
  const token = escapeJs(options.token);
  const wsPath = escapeJs(options.wsPath ?? "/live/ws");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>ChamberVoice Live</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b0d10;
    color: #e6e8ec;
    font-family: ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
  }
  main { width: 100%; max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.05rem; font-weight: 600; letter-spacing: 0.01em; margin: 0 0 0.35rem; }
  .sub { font-size: 0.82rem; color: #8b94a3; margin: 0 0 2rem; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 96px; margin-bottom: 1.75rem;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: #3d7dff; opacity: 0.85;
    transition: height 70ms linear;
  }
  #state {
    font-size: 0.86rem; font-weight: 500; margin-bottom: 0.4rem;
  }
  #detail { font-size: 0.78rem; color: #8b94a3; min-height: 1.2rem; }
  button {
    margin-top: 1.9rem; padding: 0.62rem 1.4rem; font-size: 0.85rem;
    font-family: inherit; font-weight: 500; color: #e6e8ec;
    background: #1a1f27; border: 1px solid #2c333e; border-radius: 7px;
    cursor: pointer;
  }
  button:hover { background: #222831; }
  button:disabled { opacity: 0.45; cursor: default; }
  .ok { color: #4ade80; }
  .warn { color: #fbbf24; }
  .err { color: #f87171; }
  .hint {
    margin-top: 1.5rem; font-size: 0.74rem; color: #6b7280; line-height: 1.6;
  }
</style>
</head>
<body>
<main>
  <h1>ChamberVoice Live</h1>
  <p class="sub">Microphone window. Keep this open while you talk.</p>
  <div id="bars"></div>
  <div id="state">Requesting microphone</div>
  <div id="detail">Allow access when the browser asks.</div>
  <button id="stop" disabled>End voice session</button>
  <p class="hint">Audio is captured here and streamed to your ChamberVoice service. Closing this window stops the microphone.</p>
</main>
<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;

  var barsEl = document.getElementById('bars');
  var stateEl = document.getElementById('state');
  var detailEl = document.getElementById('detail');
  var stopEl = document.getElementById('stop');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;

  function setState(text, cls) {
    stateEl.textContent = text;
    stateEl.className = cls || '';
  }

  function setDetail(text) {
    detailEl.textContent = text || '';
  }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 88 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(92, h)) + 'px';
    }
  }

  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

  function downsample(buffer, inputRate) {
    if (inputRate === TARGET_RATE) return buffer;
    var ratio = inputRate / TARGET_RATE;
    var length = Math.round(buffer.length / ratio);
    var result = new Float32Array(length);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < length) {
      var nextOffset = Math.round((offsetResult + 1) * ratio);
      var accum = 0;
      var count = 0;
      for (var i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
      offsetResult++;
      offsetBuffer = nextOffset;
    }
    return result;
  }

  function toBase64Pcm16(floats) {
    var pcm = new Int16Array(floats.length);
    for (var i = 0; i < floats.length; i++) {
      var s = Math.max(-1, Math.min(1, floats[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    var bytes = new Uint8Array(pcm.buffer);
    var binary = '';
    var CHUNK = 0x8000;
    for (var j = 0; j < bytes.length; j += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(j, j + CHUNK));
    }
    return btoa(binary);
  }

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setState('Listening', 'ok');
      setDetail('Speak normally. Audio is streaming live.');
      stopEl.disabled = false;
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setState('Disconnected', 'warn');
      setDetail(event.reason || 'The voice connection closed. Reopen from the panel.');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setState('Connection error', 'err');
      setDetail('Could not reach the ChamberVoice service.');
    };
  }

  function startCapture() {
    var constraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setState('Microphone unavailable', 'err');
      setDetail('This browser exposes no microphone API on this page.');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route to a muted gain node so the graph runs without echoing the mic.
      var muted = audioCtx.createGain();
      muted.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);
        paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        var pcm = downsample(input, inputRate);
        ws.send(JSON.stringify({ type: 'audioInput', pcmBase64: toBase64Pcm16(pcm) }));
      };

      sourceNode.connect(processor);
      processor.connect(muted);
      muted.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setState('Microphone blocked', 'err');
      if (name === 'NotAllowedError') {
        setDetail('Permission was denied. Allow microphone access for this site, then reload.');
      } else if (name === 'NotFoundError') {
        setDetail('No microphone was found on this device.');
      } else {
        setDetail(name + ': ' + ((err && err.message) || 'Microphone could not be opened.'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
      stream = null;
    }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    stopEl.disabled = true;
  }

  stopEl.addEventListener('click', function () {
    teardown();
    setState('Voice session ended', '');
    setDetail('You can close this window.');
  });

  window.addEventListener('beforeunload', teardown);

  resetBars();
  startCapture();
})();
</script>
</body>
</html>`;
}
var PAGE_PATH = "/live";
var WS_PATH = "/live/ws";
var ChamberVoiceLiveServer = class {
  options;
  server = null;
  wss = null;
  tokens;
  linked = false;
  constructor(options) {
    this.options = options;
    this.tokens = options.tokens ?? new LiveSessionTokens();
  }
  /** Mint a one-time token and return the path the panel should open. */
  mintSessionPath() {
    const entry = this.tokens.mint();
    return {
      token: entry.token,
      path: `${PAGE_PATH}?token=${encodeURIComponent(entry.token)}`,
      expiresAt: entry.expiresAt
    };
  }
  isLinked() {
    return this.linked;
  }
  revokeSessions() {
    this.tokens.revokeAll();
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }
  }
  setLinked(next) {
    if (this.linked === next) return;
    this.linked = next;
    this.options.onLinkChange?.(next);
  }
  handleRequest(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/health" && req.method === "GET") {
      const body = JSON.stringify({ status: "ok", surface: "live", linked: this.linked });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (url.pathname !== PAGE_PATH || req.method !== "GET") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const result = this.tokens.redeem(url.searchParams.get("token") || "");
    if (!result.ok) {
      const message = result.reason === "already-redeemed" ? "This voice link was already opened. Start a new voice session from the panel." : result.reason === "expired" ? "This voice link expired. Start a new voice session from the panel." : "Invalid voice link.";
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(message);
      return;
    }
    const html = renderLivePage({
      token: url.searchParams.get("token") || "",
      wsPath: WS_PATH
    });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // This page must keep a real origin to hold the microphone permission,
      // so it carries no sandbox directive. It loads no third-party code.
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws: wss:"
    });
    res.end(html);
  }
  start() {
    return new Promise((resolve, reject) => {
      this.server = http2.createServer((req, res) => this.handleRequest(req, res));
      this.wss = new WebSocketServer2({ noServer: true });
      this.wss.on("connection", (socket) => {
        this.setLinked(true);
        try {
          socket.send(JSON.stringify({ type: "ready" }));
        } catch {
        }
        socket.on("message", (raw, isBinary) => {
          if (isBinary) return;
          let message;
          try {
            message = JSON.parse(raw.toString("utf8"));
          } catch {
            return;
          }
          if (!message || typeof message !== "object") return;
          if (message.type === "audioInput" && typeof message.pcmBase64 === "string") {
            this.options.onAudioChunk(message.pcmBase64);
          }
        });
        socket.on("close", () => {
          const stillOpen = this.wss ? Array.from(this.wss.clients).some((client) => client.readyState === WebSocket3.OPEN) : false;
          if (!stillOpen) this.setLinked(false);
        });
        socket.on("error", () => {
        });
      });
      this.server.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url || "/", "http://localhost");
        if (url.pathname !== WS_PATH) {
          socket.destroy();
          return;
        }
        const result = this.tokens.verify(url.searchParams.get("token") || "");
        if (!result.ok) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit("connection", ws, req);
        });
      });
      this.server.on("error", reject);
      this.server.listen(this.options.port, this.options.host ?? "0.0.0.0", () => {
        const address = this.server?.address();
        const actual = typeof address === "object" && address ? address.port : this.options.port;
        resolve(actual);
      });
    });
  }
  stop() {
    return new Promise((resolve) => {
      this.tokens.revokeAll();
      if (this.wss) {
        for (const client of this.wss.clients) client.terminate();
        this.wss.close();
        this.wss = null;
      }
      if (this.server) {
        this.server.close(() => resolve());
        this.server = null;
      } else {
        resolve();
      }
    });
  }
};

// service/live-session.js
import crypto2 from "node:crypto";
var LIVE_TOKEN_TTL_MS2 = 2 * 60 * 60 * 1e3;
var safeEqual2 = (a, b) => {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto2.timingSafeEqual(aBuf, bBuf);
};
var LiveSessionTokens2 = class {
  tokens = /* @__PURE__ */ new Map();
  ttlMs;
  now;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS2;
    this.now = options.now ?? Date.now;
  }
  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  mint() {
    this.tokens.clear();
    const createdAt = this.now();
    const entry = {
      token: crypto2.randomBytes(32).toString("hex"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }
  find(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual2(entry.token, candidate)) return entry;
    }
    return null;
  }
  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  verify(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    return { ok: true };
  }
  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  redeem(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: "already-redeemed" };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }
  revokeAll() {
    this.tokens.clear();
  }
  activeCount() {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
};

// service/live-page.js
var escapeJs2 = (value) => value.replace(/[\\'"<>&\u2028\u2029]/g, (ch) => {
  const map = {
    "\\": "\\\\",
    "'": "\\'",
    '"': '\\"',
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029"
  };
  return map[ch] ?? ch;
});
function renderLivePage2(options) {
  const token = escapeJs2(options.token);
  const wsPath = escapeJs2(options.wsPath ?? "/live/ws");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>ChamberVoice Live</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b0d10;
    color: #e6e8ec;
    font-family: ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
  }
  main { width: 100%; max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.05rem; font-weight: 600; letter-spacing: 0.01em; margin: 0 0 0.35rem; }
  .sub { font-size: 0.82rem; color: #8b94a3; margin: 0 0 2rem; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 96px; margin-bottom: 1.75rem;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: #3d7dff; opacity: 0.85;
    transition: height 70ms linear;
  }
  #state {
    font-size: 0.86rem; font-weight: 500; margin-bottom: 0.4rem;
  }
  #detail { font-size: 0.78rem; color: #8b94a3; min-height: 1.2rem; }
  button {
    margin-top: 1.9rem; padding: 0.62rem 1.4rem; font-size: 0.85rem;
    font-family: inherit; font-weight: 500; color: #e6e8ec;
    background: #1a1f27; border: 1px solid #2c333e; border-radius: 7px;
    cursor: pointer;
  }
  button:hover { background: #222831; }
  button:disabled { opacity: 0.45; cursor: default; }
  .ok { color: #4ade80; }
  .warn { color: #fbbf24; }
  .err { color: #f87171; }
  .hint {
    margin-top: 1.5rem; font-size: 0.74rem; color: #6b7280; line-height: 1.6;
  }
</style>
</head>
<body>
<main>
  <h1>ChamberVoice Live</h1>
  <p class="sub">Microphone window. Keep this open while you talk.</p>
  <div id="bars"></div>
  <div id="state">Requesting microphone</div>
  <div id="detail">Allow access when the browser asks.</div>
  <button id="stop" disabled>End voice session</button>
  <p class="hint">Audio is captured here and streamed to your ChamberVoice service. Closing this window stops the microphone.</p>
</main>
<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;

  var barsEl = document.getElementById('bars');
  var stateEl = document.getElementById('state');
  var detailEl = document.getElementById('detail');
  var stopEl = document.getElementById('stop');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;

  function setState(text, cls) {
    stateEl.textContent = text;
    stateEl.className = cls || '';
  }

  function setDetail(text) {
    detailEl.textContent = text || '';
  }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 88 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(92, h)) + 'px';
    }
  }

  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

  function downsample(buffer, inputRate) {
    if (inputRate === TARGET_RATE) return buffer;
    var ratio = inputRate / TARGET_RATE;
    var length = Math.round(buffer.length / ratio);
    var result = new Float32Array(length);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < length) {
      var nextOffset = Math.round((offsetResult + 1) * ratio);
      var accum = 0;
      var count = 0;
      for (var i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
      offsetResult++;
      offsetBuffer = nextOffset;
    }
    return result;
  }

  function toBase64Pcm16(floats) {
    var pcm = new Int16Array(floats.length);
    for (var i = 0; i < floats.length; i++) {
      var s = Math.max(-1, Math.min(1, floats[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    var bytes = new Uint8Array(pcm.buffer);
    var binary = '';
    var CHUNK = 0x8000;
    for (var j = 0; j < bytes.length; j += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(j, j + CHUNK));
    }
    return btoa(binary);
  }

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setState('Listening', 'ok');
      setDetail('Speak normally. Audio is streaming live.');
      stopEl.disabled = false;
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setState('Disconnected', 'warn');
      setDetail(event.reason || 'The voice connection closed. Reopen from the panel.');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setState('Connection error', 'err');
      setDetail('Could not reach the ChamberVoice service.');
    };
  }

  function startCapture() {
    var constraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setState('Microphone unavailable', 'err');
      setDetail('This browser exposes no microphone API on this page.');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route to a muted gain node so the graph runs without echoing the mic.
      var muted = audioCtx.createGain();
      muted.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);
        paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        var pcm = downsample(input, inputRate);
        ws.send(JSON.stringify({ type: 'audioInput', pcmBase64: toBase64Pcm16(pcm) }));
      };

      sourceNode.connect(processor);
      processor.connect(muted);
      muted.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setState('Microphone blocked', 'err');
      if (name === 'NotAllowedError') {
        setDetail('Permission was denied. Allow microphone access for this site, then reload.');
      } else if (name === 'NotFoundError') {
        setDetail('No microphone was found on this device.');
      } else {
        setDetail(name + ': ' + ((err && err.message) || 'Microphone could not be opened.'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
      stream = null;
    }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    stopEl.disabled = true;
  }

  stopEl.addEventListener('click', function () {
    teardown();
    setState('Voice session ended', '');
    setDetail('You can close this window.');
  });

  window.addEventListener('beforeunload', teardown);

  resetBars();
  startCapture();
})();
</script>
</body>
</html>`;
}

// service/main.ts
async function main() {
  const config = loadInitialConfig();
  console.log(`[ChamberVoice Service] Booting on port ${config.port}...`);
  const geminiSession = new GeminiLiveSession({
    apiKey: config.geminiApiKey || "",
    model: config.model,
    voice: config.voice,
    systemPrompt: config.systemPromptContext
  });
  const server = new ChamberVoiceServer(config);
  server.setGeminiSession(geminiSession);
  const liveServer = new ChamberVoiceLiveServer({
    port: config.livePort,
    onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
    onLinkChange: (linked) => server.handleLiveLinkChange(linked)
  });
  server.setLiveServer(liveServer);
  try {
    const boundPort = await server.start();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);
    try {
      const livePort = await liveServer.start();
      console.log(`[ChamberVoice Service] Voice window listener on 0.0.0.0:${livePort}`);
      if (config.livePublicOrigin) {
        console.log(`[ChamberVoice Service] Voice window origin: ${config.livePublicOrigin}/live`);
      } else {
        console.log("[ChamberVoice Service] No public voice origin configured. Set CHAMBERVOICE_LIVE_ORIGIN to enable the microphone window.");
      }
    } catch (liveErr) {
      console.error("[ChamberVoice Service] Voice listener failed to start:", liveErr);
    }
    if (config.geminiApiKey) {
      console.log(`[ChamberVoice Service] Discovered Gemini API key. Connecting to Gemini Multimodal Live API (${config.model})...`);
      geminiSession.connect();
    } else {
      console.log("[ChamberVoice Service] Waiting for Gemini API key configuration from panel...");
    }
  } catch (err) {
    console.error("[ChamberVoice Service] Fatal error starting server:", err);
    process.exit(1);
  }
  const shutdown = async (signal) => {
    console.log(`[ChamberVoice Service] Received ${signal}, shutting down gracefully...`);
    await liveServer.stop();
    await server.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("[ChamberVoice Service] Uncaught error in main:", err);
    process.exit(1);
  });
}
export {
  ChamberVoiceLiveServer,
  ChamberVoiceServer,
  DEFAULT_LIVE_PORT,
  GeminiLiveSession,
  LiveSessionTokens2 as LiveSessionTokens,
  loadInitialConfig,
  renderLivePage2 as renderLivePage,
  resolveLivePort,
  resolveLivePublicOrigin
};
