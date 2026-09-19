// service/config.ts
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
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
    systemPromptContext: ""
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
  constructor(config) {
    this.config = config;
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
              this.notifyPollers();
              this.sendJson(res, 200, { status: "disconnected" });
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
            servicePort: this.config.port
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
  try {
    const boundPort = await server.start();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);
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
  ChamberVoiceServer,
  GeminiLiveSession,
  loadInitialConfig
};
