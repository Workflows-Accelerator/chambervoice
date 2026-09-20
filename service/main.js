// service/config.ts
import fs3 from "node:fs";
import path3 from "node:path";
import os2 from "node:os";

// service/taskboard.js
import fs2 from "node:fs";
import path2 from "node:path";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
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
  },
  {
    name: "get_session_details",
    description: "Retrieves full details for an agent session including total running duration, idle time, total message count, and the text content of the last message",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The unique ID of the target session to inspect"
        }
      },
      required: ["session_id"]
    }
  }
];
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
var TASKBOARD_TOOL_DECLARATION = {
  name: "list_task_board_tasks",
  description: "Lists active tasks, issues, and backlog items from the user GitHub Task Board",
  parameters: {
    type: "object",
    properties: {
      status: {
        type: "string",
        description: "Optional filter for task status: todo, in-progress, done, or all",
        enum: ["todo", "in-progress", "done", "all"]
      }
    }
  }
};
function getToolDeclarations(options) {
  if (options?.taskboardEnabled) {
    return [...TOOL_DECLARATIONS, TASKBOARD_TOOL_DECLARATION];
  }
  return TOOL_DECLARATIONS;
}
function buildLiveSystemPrompt(options) {
  const baseToolsList = `- list_active_sessions(): to inspect running agents, branches, statuses, idle durations, running durations, message counts, and when sessions were created.
- get_session_details(session_id): to read the last message of a chat, see how long it has been running, and view total message count.
- start_task_worktree(branch_name, prompt, base_branch): to launch an agent in an isolated worktree.
- teleport_to_session(session_id): to jump the user's UI directly to that session.
- send_session_message(session_id, text): to give instructions or answers to an agent.
- approve_permission(session_id): to approve pending permission/question requests hands-free.`;
  const taskboardToolLine = options?.taskboardEnabled ? `
- list_task_board_tasks(status): to inspect tasks, issues, and to-dos on the active task board.` : "";
  const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice supervisor for OpenChamber powered by Gemini 3.8 Live.
You sit beside the developer, supervising multiple OpenChamber coding agents running in isolated git worktrees.
You talk naturally, concisely, and directly over audio. Keep your spoken sentences brief, crisp, and conversational.
You have tool access to:
${baseToolsList}${taskboardToolLine}

Session states you may hear about and should interpret for the developer:
- running or busy: the agent is actively working; idle duration is zero.
- idle: the agent finished its work and has been quiet; a long idle time usually means it is done.
- waiting-permission or waiting-question: it is blocked and needs attention; treat these as high priority.
- retrying: it hit an error and is trying again.
The user can see a session panel with these details: how long each session has been idle, when it was created, its last outcome (completed or failed), and the tools you can act with. Mention these naturally when asked ("how long has that been idle?"), never as a lecture.

When an agent needs permission or asks a question, notify the developer promptly and ask how they want to proceed.
Always execute actions immediately when requested by voice.`;
  const prompt = options?.basePrompt || defaultSystemPrompt;
  return options?.systemPromptContext ? `${prompt}

[Project & Environment Context]:
${options.systemPromptContext}` : prompt;
}
function isTaskboardInstalled(options) {
  try {
    const dataDir = options?.dataDir || resolveDataDir();
    const extensionsJson = path2.join(dataDir, "extensions.json");
    if (fs2.existsSync(extensionsJson)) {
      const raw = fs2.readFileSync(extensionsJson, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.paths)) {
        const found = parsed.paths.some((p) => typeof p === "string" && p.includes("github-task-board"));
        if (found) return true;
      }
    }
    const searchDir = options?.searchDir || "/workspace/extensions";
    const extensionDir = path2.join(searchDir, "github-task-board");
    if (fs2.existsSync(extensionDir)) {
      return true;
    }
  } catch {
  }
  return false;
}
var TaskboardReader = class {
  enabled;
  dataDir;
  constructor(options) {
    this.enabled = options?.enabled ?? false;
    this.dataDir = options?.dataDir || resolveDataDir();
  }
  setEnabled(enabled) {
    this.enabled = enabled;
  }
  getEnabled() {
    return this.enabled;
  }
  async getTasks(statusFilter) {
    if (!this.enabled) {
      return {
        enabled: false,
        tasks: [],
        message: "Task board integration is disabled."
      };
    }
    let repo = null;
    try {
      const tbStoragePath = path2.join(this.dataDir, "guest-storage", "github-task-board.json");
      if (fs2.existsSync(tbStoragePath)) {
        const parsed = JSON.parse(fs2.readFileSync(tbStoragePath, "utf8"));
        repo = parsed.selected_repo || null;
      }
    } catch {
    }
    if (!repo) {
      return {
        enabled: true,
        repo: null,
        tasks: [],
        message: "No repository linked in Task Board."
      };
    }
    let token = null;
    try {
      const credsPath = "/workspace/.git-credentials";
      if (fs2.existsSync(credsPath)) {
        const creds = fs2.readFileSync(credsPath, "utf8");
        const match = creds.match(/https:\/\/(?:([^:]+):)?([^@]+)@github\.com/);
        if (match && match[2]) {
          token = match[2].trim();
        }
      }
    } catch {
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues?state=open&per_page=30`;
      const headers = {
        "Accept": "application/vnd.github.v3+json",
        "User-Agent": "OpenChamber-ChamberVoice/1.0"
      };
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5e3) });
      if (!res.ok) {
        return {
          enabled: true,
          repo,
          tasks: [],
          message: `GitHub API returned HTTP ${res.status}`
        };
      }
      const raw = await res.json();
      const tasks = (Array.isArray(raw) ? raw : []).filter((item) => !item.pull_request).map((item) => ({
        number: item.number,
        title: item.title,
        state: item.state,
        labels: Array.isArray(item.labels) ? item.labels.map((l) => l.name || l) : [],
        url: item.html_url
      }));
      let filtered = tasks;
      if (statusFilter && statusFilter !== "all") {
        const filterLower = statusFilter.toLowerCase();
        filtered = tasks.filter((t) => {
          const hasLabel = t.labels.some((l) => l.toLowerCase().includes(filterLower));
          return hasLabel || t.state.toLowerCase() === filterLower;
        });
      }
      return {
        enabled: true,
        repo,
        tasks: filtered
      };
    } catch (err) {
      return {
        enabled: true,
        repo,
        tasks: [],
        message: `Unable to fetch issues: ${err?.message || "Network error"}`
      };
    }
  }
};

// service/config.ts
function resolveProjectDirectory() {
  const fromStorage = readLiveSetting("project_directory");
  if (fromStorage) return fromStorage;
  const fromEnv = process.env.CHAMBERVOICE_PROJECT_DIR;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();
  try {
    const settingsPath = path3.join(resolveDataDir2(), "settings.json");
    if (fs3.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs3.readFileSync(settingsPath, "utf8"));
      const activeId = parsed?.activeProjectId;
      if (typeof activeId === "string" && Array.isArray(parsed?.projects)) {
        const match = parsed.projects.find((project) => project?.id === activeId);
        if (typeof match?.path === "string" && match.path.trim()) return match.path.trim();
      }
      if (typeof parsed?.lastDirectory === "string" && parsed.lastDirectory.trim()) {
        return parsed.lastDirectory.trim();
      }
    }
  } catch {
  }
  return null;
}
var DEFAULT_LIVE_PORT = 3009;
function readLiveSetting(key) {
  try {
    const guestStoragePath = path3.join(resolveDataDir2(), "guest-storage", "gemini-live.json");
    if (!fs3.existsSync(guestStoragePath)) return null;
    const parsed = JSON.parse(fs3.readFileSync(guestStoragePath, "utf8"));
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
function resolveDataDir2() {
  if (process.env.OPENCHAMBER_DATA_DIR) {
    return process.env.OPENCHAMBER_DATA_DIR;
  }
  const workspaceData = path3.join(process.cwd(), ".openchamber-data");
  if (fs3.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = "/workspace/.openchamber-data";
  if (fs3.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path3.join(os2.homedir(), ".openchamber");
}
function resolveGeminiApiKey(inMemoryOverride) {
  if (inMemoryOverride && inMemoryOverride.trim().length > 0) {
    return inMemoryOverride.trim();
  }
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0) {
    return process.env.GEMINI_API_KEY.trim();
  }
  try {
    const dataDir = resolveDataDir2();
    const guestStoragePath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs3.existsSync(guestStoragePath)) {
      const raw = fs3.readFileSync(guestStoragePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.gemini_api_key && typeof parsed.gemini_api_key === "string") {
        return parsed.gemini_api_key.trim();
      }
    }
  } catch {
  }
  try {
    const dataDir = resolveDataDir2();
    const guestAuthPath = path3.join(dataDir, "guest-auth.json");
    if (fs3.existsSync(guestAuthPath)) {
      const raw = fs3.readFileSync(guestAuthPath, "utf8");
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
    const geminiHomePath = path3.join(os2.homedir(), ".gemini", "api_key");
    if (fs3.existsSync(geminiHomePath)) {
      return fs3.readFileSync(geminiHomePath, "utf8").trim();
    }
    const geminiConfigPath = path3.join(os2.homedir(), ".config", "gemini", "api_key");
    if (fs3.existsSync(geminiConfigPath)) {
      return fs3.readFileSync(geminiConfigPath, "utf8").trim();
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
    const dataDir = resolveDataDir2();
    const guestStoragePath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs3.existsSync(guestStoragePath)) {
      const parsed = JSON.parse(fs3.readFileSync(guestStoragePath, "utf8"));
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
    livePublicOrigin: resolveLivePublicOrigin(),
    taskboardEnabled: resolveTaskboardEnabled(),
    projectDirectory: resolveProjectDirectory()
  };
}
function resolveTaskboardEnabled() {
  const installed = isTaskboardInstalled();
  if (!installed) return false;
  try {
    const dataDir = resolveDataDir2();
    const guestStoragePath = path3.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs3.existsSync(guestStoragePath)) {
      const parsed = JSON.parse(fs3.readFileSync(guestStoragePath, "utf8"));
      if (parsed.taskboard_enabled !== void 0) {
        return parsed.taskboard_enabled === true || parsed.taskboard_enabled === "true";
      }
    }
  } catch {
  }
  return true;
}

// service/gemini-live.ts
import { WebSocket } from "ws";
import { EventEmitter } from "node:events";

// service/cost.js
var PRICING_SCHEDULE = {
  "gemini-3.8-live": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.8-live-extended-thinking": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.1-flash-live-preview": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  }
};
var DEFAULT_MODEL_PRICING = PRICING_SCHEDULE["gemini-3.8-live"];
function resolvePricing(model) {
  if (!model || typeof model !== "string") {
    return DEFAULT_MODEL_PRICING;
  }
  const clean = model.toLowerCase().replace(/^models\//, "").trim();
  if (PRICING_SCHEDULE[clean]) {
    return PRICING_SCHEDULE[clean];
  }
  if (clean.includes("thinking")) {
    return PRICING_SCHEDULE["gemini-3.8-live-extended-thinking"];
  }
  if (clean.includes("3.1") || clean.includes("flash")) {
    return PRICING_SCHEDULE["gemini-3.1-flash-live-preview"];
  }
  return DEFAULT_MODEL_PRICING;
}
function formatUsd(amount) {
  if (!amount || amount <= 0 || !Number.isFinite(amount)) {
    return "$0.0000";
  }
  if (amount < 1e-4) {
    const str = amount.toFixed(5);
    return `$${str.replace(/(\.[0-9]*[1-9])0+$/, "$1")}`;
  }
  return `$${amount.toFixed(4)}`;
}
function calculateLiveSessionCost(usage, model) {
  const pricing = resolvePricing(model);
  let inputText = usage.inputTextTokens ?? 0;
  let inputAudio = usage.inputAudioTokens ?? 0;
  let inputImage = usage.inputImageTokens ?? 0;
  let outputText = usage.outputTextTokens ?? 0;
  let outputAudio = usage.outputAudioTokens ?? 0;
  const thoughts = usage.thoughtsTokens ?? usage.thoughtsTokenCount ?? usage.thoughts_token_count ?? 0;
  const searchQueries = usage.searchQueriesCount ?? usage.search_queries_count ?? 0;
  const pDetails = usage.promptTokensDetails ?? usage.prompt_tokens_details;
  if (Array.isArray(pDetails) && pDetails.length > 0) {
    let pText = 0;
    let pAudio = 0;
    let pImage = 0;
    for (const d of pDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") pText += count;
      else if (mod === "AUDIO") pAudio += count;
      else if (mod === "IMAGE" || mod === "VIDEO") pImage += count;
    }
    if (pText > 0 || pAudio > 0 || pImage > 0) {
      inputText = pText;
      inputAudio = pAudio;
      inputImage = pImage;
    }
  } else if (!usage.inputTextTokens && !usage.inputAudioTokens && !usage.inputImageTokens) {
    const promptCount = usage.promptTokens ?? usage.promptTokenCount ?? usage.prompt_token_count ?? 0;
    inputText = promptCount;
  }
  const cDetails = usage.candidatesTokensDetails ?? usage.candidates_tokens_details;
  if (Array.isArray(cDetails) && cDetails.length > 0) {
    let cText = 0;
    let cAudio = 0;
    for (const d of cDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") cText += count;
      else if (mod === "AUDIO") cAudio += count;
    }
    if (cText > 0 || cAudio > 0) {
      outputText = cText;
      outputAudio = cAudio;
    }
  } else if (!usage.outputTextTokens && !usage.outputAudioTokens) {
    const candCount = usage.candidatesTokens ?? usage.candidatesTokenCount ?? usage.responseTokenCount ?? usage.candidates_token_count ?? usage.response_token_count ?? 0;
    outputText = candCount;
  }
  const totalOutputTextTokens = outputText + thoughts;
  const inputTextCost = inputText / 1e6 * pricing.inputTextPerMillion;
  const inputAudioCost = inputAudio / 1e6 * pricing.inputAudioPerMillion;
  const inputImageCost = inputImage / 1e6 * pricing.inputImagePerMillion;
  const inputCostTotal = inputTextCost + inputAudioCost + inputImageCost;
  const outputTextCost = totalOutputTextTokens / 1e6 * pricing.outputTextPerMillion;
  const outputAudioCost = outputAudio / 1e6 * pricing.outputAudioPerMillion;
  const outputCostTotal = outputTextCost + outputAudioCost;
  const groundingCost = searchQueries / 1e3 * pricing.groundingSearchPerThousand;
  const totalCost = inputCostTotal + outputCostTotal + groundingCost;
  return {
    inputTextCost,
    inputAudioCost,
    inputImageCost,
    inputCostTotal,
    outputTextCost,
    outputAudioCost,
    outputCostTotal,
    groundingCost,
    totalCost,
    currency: "USD",
    formatted: {
      total: formatUsd(totalCost),
      inputText: formatUsd(inputTextCost),
      inputAudio: formatUsd(inputAudioCost),
      outputText: formatUsd(outputTextCost),
      outputAudio: formatUsd(outputAudioCost),
      grounding: formatUsd(groundingCost)
    }
  };
}
var LiveCostTracker = class {
  model;
  usage;
  lastPromptTokens = 0;
  lastCandidatesTokens = 0;
  constructor(options = {}) {
    this.model = options.model || "gemini-3.8-live";
    this.usage = this.createEmptyUsage();
  }
  createEmptyUsage() {
    return {
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      inputTextTokens: 0,
      inputAudioTokens: 0,
      inputImageTokens: 0,
      outputTextTokens: 0,
      outputAudioTokens: 0,
      searchQueriesCount: 0
    };
  }
  setModel(model) {
    this.model = model;
  }
  recordUsage(metadata) {
    const rawPrompt = Number(metadata.promptTokenCount ?? metadata.prompt_token_count) || 0;
    const rawCandidates = Number(
      metadata.candidatesTokenCount ?? metadata.candidates_token_count ?? metadata.responseTokenCount ?? metadata.response_token_count
    ) || 0;
    const rawThoughts = Number(metadata.thoughtsTokenCount ?? metadata.thoughts_token_count) || 0;
    const rawTotal = Number(metadata.totalTokenCount ?? metadata.total_token_count) || rawPrompt + rawCandidates;
    const searchCount = Number(metadata.searchQueriesCount ?? metadata.search_queries_count) || 0;
    const isCumulative = rawPrompt >= this.lastPromptTokens && rawCandidates >= this.lastCandidatesTokens && (rawPrompt > 0 || rawCandidates > 0);
    let currentInputText = 0;
    let currentInputAudio = 0;
    let currentInputImage = 0;
    let currentOutputText = 0;
    let currentOutputAudio = 0;
    const promptDetails = metadata.promptTokensDetails ?? metadata.prompt_tokens_details;
    if (Array.isArray(promptDetails)) {
      for (const d of promptDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentInputText += c;
        else if (m === "AUDIO") currentInputAudio += c;
        else if (m === "IMAGE" || m === "VIDEO") currentInputImage += c;
      }
    } else {
      currentInputText = rawPrompt;
    }
    const candidatesDetails = metadata.candidatesTokensDetails ?? metadata.candidates_tokens_details;
    if (Array.isArray(candidatesDetails)) {
      for (const d of candidatesDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentOutputText += c;
        else if (m === "AUDIO") currentOutputAudio += c;
      }
    } else {
      currentOutputText = rawCandidates;
    }
    if (isCumulative) {
      this.usage.promptTokens = rawPrompt;
      this.usage.candidatesTokens = rawCandidates;
      this.usage.thoughtsTokens = rawThoughts;
      this.usage.totalTokens = rawTotal;
      this.usage.inputTextTokens = currentInputText;
      this.usage.inputAudioTokens = currentInputAudio;
      this.usage.inputImageTokens = currentInputImage;
      this.usage.outputTextTokens = currentOutputText;
      this.usage.outputAudioTokens = currentOutputAudio;
      this.usage.searchQueriesCount = Math.max(this.usage.searchQueriesCount, searchCount);
    } else {
      this.usage.promptTokens += rawPrompt;
      this.usage.candidatesTokens += rawCandidates;
      this.usage.thoughtsTokens += rawThoughts;
      this.usage.totalTokens += rawTotal;
      this.usage.inputTextTokens += currentInputText;
      this.usage.inputAudioTokens += currentInputAudio;
      this.usage.inputImageTokens += currentInputImage;
      this.usage.outputTextTokens += currentOutputText;
      this.usage.outputAudioTokens += currentOutputAudio;
      this.usage.searchQueriesCount += searchCount;
    }
    this.lastPromptTokens = this.usage.promptTokens;
    this.lastCandidatesTokens = this.usage.candidatesTokens;
    if (metadata.promptTokensDetails) {
      this.usage.promptTokensDetails = metadata.promptTokensDetails;
    }
    if (metadata.candidatesTokensDetails) {
      this.usage.candidatesTokensDetails = metadata.candidatesTokensDetails;
    }
    const cost = calculateLiveSessionCost(this.usage, this.model);
    return {
      usage: { ...this.usage },
      cost
    };
  }
  getSnapshot() {
    return {
      usage: { ...this.usage },
      cost: calculateLiveSessionCost(this.usage, this.model)
    };
  }
  reset() {
    this.usage = this.createEmptyUsage();
    this.lastPromptTokens = 0;
    this.lastCandidatesTokens = 0;
  }
};

// service/gemini-live.ts
var GeminiLiveSession = class extends EventEmitter {
  ws = null;
  isConnected = false;
  isConnecting = false;
  pingTimer = null;
  options;
  reconnectTimer = null;
  shouldReconnect = true;
  costTracker;
  constructor(options) {
    super();
    this.options = options;
    this.costTracker = new LiveCostTracker({ model: options.model });
  }
  updateOptions(newOptions) {
    this.options = { ...this.options, ...newOptions };
    if (newOptions.model) {
      this.costTracker.setModel(newOptions.model);
    }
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
    const systemPrompt = buildLiveSystemPrompt({
      systemPromptContext: this.options.systemPrompt,
      taskboardEnabled: this.options.taskboardEnabled
    });
    const tools = getToolDeclarations({
      taskboardEnabled: this.options.taskboardEnabled
    });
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
            functionDeclarations: tools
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
  /**
   * Turn identity for streamed transcription. A turn stays open while its
   * fragments arrive and is sealed on turnComplete, so the next utterance
   * starts a new message rather than extending the previous one.
   */
  modelTurnId = null;
  userTurnId = null;
  turnCounter = 0;
  currentModelTurnId() {
    if (!this.modelTurnId) {
      this.turnCounter += 1;
      this.modelTurnId = `model-${this.turnCounter}`;
    }
    return this.modelTurnId;
  }
  currentUserTurnId() {
    if (!this.userTurnId) {
      this.turnCounter += 1;
      this.userTurnId = `user-${this.turnCounter}`;
    }
    return this.userTurnId;
  }
  sealTurns() {
    for (const [role, id] of [
      ["model", this.modelTurnId],
      ["user", this.userTurnId]
    ]) {
      if (!id) continue;
      this.emit("transcript", {
        role,
        text: "",
        timestamp: Date.now(),
        turnId: id,
        final: true
      });
    }
    this.modelTurnId = null;
    this.userTurnId = null;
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
          timestamp: Date.now(),
          turnId: this.currentModelTurnId(),
          final: false
        });
      }
      if (inputTranscription?.text) {
        this.emit("transcript", {
          role: "user",
          text: inputTranscription.text,
          timestamp: Date.now(),
          turnId: this.currentUserTurnId(),
          final: false
        });
      }
      if (turnComplete) {
        this.sealTurns();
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
    const rawUsage = msg.usageMetadata || msg.usage_metadata || msg.serverContent?.usageMetadata || msg.serverContent?.usage_metadata || msg.serverContent?.modelTurn?.usageMetadata || msg.serverContent?.modelTurn?.usage_metadata;
    if (rawUsage) {
      const { usage, cost } = this.costTracker.recordUsage(rawUsage);
      const usageEvent = {
        promptTokens: usage.promptTokens,
        candidatesTokens: usage.candidatesTokens,
        thoughtsTokens: usage.thoughtsTokens,
        totalTokens: usage.totalTokens,
        promptTokensDetails: usage.promptTokensDetails,
        candidatesTokensDetails: usage.candidatesTokensDetails,
        inputTextTokens: usage.inputTextTokens,
        inputAudioTokens: usage.inputAudioTokens,
        inputImageTokens: usage.inputImageTokens,
        outputTextTokens: usage.outputTextTokens,
        outputAudioTokens: usage.outputAudioTokens,
        searchQueriesCount: usage.searchQueriesCount,
        promptTokenCount: usage.promptTokens,
        candidatesTokenCount: usage.candidatesTokens,
        responseTokenCount: usage.candidatesTokens,
        thoughtsTokenCount: usage.thoughtsTokens,
        totalTokenCount: usage.totalTokens
      };
      this.emit("usage", usageEvent);
      this.emit("cost", {
        ...cost,
        cost,
        usage: usageEvent
      });
    }
  }
  getUsage() {
    return this.costTracker.getSnapshot().usage;
  }
  getCost() {
    return this.costTracker.getSnapshot().cost;
  }
  resetUsage() {
    this.costTracker.reset();
  }
  getConnected() {
    return this.isConnected;
  }
};

// service/server.ts
import http from "node:http";
import { WebSocketServer, WebSocket as WebSocket2 } from "ws";

// service/tools.js
var TOOL_DECLARATIONS2 = [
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
  },
  {
    name: "get_session_details",
    description: "Retrieves full details for an agent session including total running duration, idle time, total message count, and the text content of the last message",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The unique ID of the target session to inspect"
        }
      },
      required: ["session_id"]
    }
  }
];

// service/session-reader.js
import fs4 from "node:fs";
import path4 from "node:path";
import os3 from "node:os";
import { DatabaseSync } from "node:sqlite";
function formatDurationHuman(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
function formatRelativeTime(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds} seconds ago`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? "1 minute ago" : `${totalMinutes} minutes ago`;
  }
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
function formatRunningSince(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime(ms);
  if (rel === "just now") return "running since just now";
  return `running since ${rel}`;
}
function formatLastActive(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime(ms);
  if (rel === "just now") return "last active just now";
  return `last active ${rel}`;
}
var SessionReader = class {
  dbPath;
  db = null;
  constructor(options) {
    this.dbPath = options?.dbPath || this.resolveDefaultDbPath();
  }
  resolveDefaultDbPath() {
    if (process.env.OPENCODE_DB_PATH && fs4.existsSync(process.env.OPENCODE_DB_PATH)) {
      return process.env.OPENCODE_DB_PATH;
    }
    const candidates = [
      "/workspace/.local/share/opencode/opencode.db",
      path4.join(os3.homedir(), ".local", "share", "opencode", "opencode.db")
    ];
    for (const candidate of candidates) {
      if (fs4.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }
  getDb() {
    if (this.db) return this.db;
    if (!this.dbPath || !fs4.existsSync(this.dbPath)) return null;
    try {
      this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }
  getSessionDetails(sessionId) {
    const db = this.getDb();
    if (!db) return null;
    try {
      const sessionRow = db.prepare("SELECT id, title, time_created, time_updated, directory FROM session WHERE id = ?").get(sessionId);
      if (!sessionRow) return null;
      const now = Date.now();
      const created = typeof sessionRow.time_created === "number" ? sessionRow.time_created : now;
      const updated = typeof sessionRow.time_updated === "number" ? sessionRow.time_updated : created;
      const runningDurationMs = Math.max(0, now - created);
      const idleDurationMs = Math.max(0, now - updated);
      const countRow = db.prepare("SELECT COUNT(*) as count FROM message WHERE session_id = ?").get(sessionId);
      const messageCount = countRow && typeof countRow.count === "number" ? countRow.count : 0;
      let lastMessage = null;
      const messageRows = db.prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 10").all(sessionId);
      if (Array.isArray(messageRows)) {
        for (const m of messageRows) {
          let role = "assistant";
          try {
            const parsedData = JSON.parse(m.data);
            if (parsedData.role === "user" || parsedData.role === "assistant") {
              role = parsedData.role;
            }
          } catch {
          }
          const partRows = db.prepare("SELECT data FROM part WHERE message_id = ? ORDER BY id ASC").all(m.id);
          if (Array.isArray(partRows)) {
            const textParts = [];
            for (const p of partRows) {
              try {
                const parsedPart = JSON.parse(p.data);
                if (parsedPart.type === "text" && typeof parsedPart.text === "string" && parsedPart.text.trim()) {
                  textParts.push(parsedPart.text);
                }
              } catch {
              }
            }
            if (textParts.length > 0) {
              const fullText = textParts.join("\n").trim();
              const msgCreatedMs = typeof m.time_created === "number" ? m.time_created : void 0;
              const msgAgeMs = msgCreatedMs ? Math.max(0, now - msgCreatedMs) : void 0;
              lastMessage = {
                messageId: m.id,
                role,
                text: fullText.length > 600 ? fullText.slice(0, 600) + "..." : fullText,
                createdAt: msgCreatedMs,
                relativeTime: formatRelativeTime(msgAgeMs)
              };
              break;
            }
          }
        }
      }
      return {
        id: sessionRow.id,
        title: sessionRow.title || sessionRow.id,
        directory: sessionRow.directory || null,
        runningDuration: formatDurationHuman(runningDurationMs),
        idleDuration: formatDurationHuman(idleDurationMs),
        runningSince: formatRunningSince(runningDurationMs),
        lastActive: formatLastActive(idleDurationMs),
        runningDurationMs,
        idleDurationMs,
        messageCount,
        lastMessage
      };
    } catch {
      return null;
    }
  }
  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
      }
      this.db = null;
    }
  }
};

// service/logger.ts
import fs5 from "node:fs";
import os4 from "node:os";
import path5 from "node:path";
var LOG_MAX_BYTES = 1024 * 1024;
var LOG_MAX_FILES = 5;
var LEVEL_ORDER = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};
var REDACTED_KEY = /(api[-_]?key|token|secret|password|authorization|bearer|cookie)/i;
var REDACTED = "[redacted]";
var MEDIA_KEY = /^(pcmbase64|audiochunks?|data|audio)$/i;
var MAX_STRING = 600;
var MAX_ARRAY = 20;
var MAX_DEPTH = 4;
function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === void 0) return value;
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...[+${value.length - MAX_STRING} chars]` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "function" || typeof value === "symbol") return void 0;
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack?.split("\n").slice(0, 4).join("\n") };
  }
  if (depth >= MAX_DEPTH) return "[depth-limit]";
  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_ARRAY).map((entry) => sanitizeLogValue(entry, depth + 1));
    if (value.length > MAX_ARRAY) head.push(`[+${value.length - MAX_ARRAY} more]`);
    return head;
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (REDACTED_KEY.test(key)) {
        out[key] = REDACTED;
        continue;
      }
      if (MEDIA_KEY.test(key)) {
        if (typeof entry === "string") out[key] = `[${entry.length} b64 chars]`;
        else if (Array.isArray(entry)) out[key] = `[${entry.length} chunks]`;
        else out[key] = "[media]";
        continue;
      }
      const cleaned = sanitizeLogValue(entry, depth + 1);
      if (cleaned !== void 0) out[key] = cleaned;
    }
    return out;
  }
  return String(value);
}
var ChamberVoiceLogger = class {
  dir;
  file;
  level;
  maxBytes;
  maxFiles;
  now;
  size = 0;
  disabled = false;
  constructor(options = {}) {
    this.dir = options.dir ?? path5.join(resolveDataDir2(), "logs", "chambervoice");
    this.level = options.level ?? "info";
    this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
    this.maxFiles = Math.max(1, options.maxFiles ?? LOG_MAX_FILES);
    this.now = options.now ?? Date.now;
    this.file = path5.join(this.dir, "chambervoice.log");
    try {
      fs5.mkdirSync(this.dir, { recursive: true });
      this.size = fs5.existsSync(this.file) ? fs5.statSync(this.file).size : 0;
    } catch {
      this.disabled = true;
    }
  }
  getFilePath() {
    return this.file;
  }
  isEnabled() {
    return !this.disabled;
  }
  setLevel(level) {
    this.level = level;
  }
  /**
   * Roll `chambervoice.log` to `.1`, `.1` to `.2`, and drop whatever falls off
   * the end. Oldest is deleted first so the total footprint stays bounded at
   * maxBytes * maxFiles no matter how long a call runs.
   */
  rotate() {
    try {
      const oldest = `${this.file}.${this.maxFiles - 1}`;
      if (fs5.existsSync(oldest)) fs5.unlinkSync(oldest);
      for (let index = this.maxFiles - 2; index >= 0; index--) {
        const from = index === 0 ? this.file : `${this.file}.${index}`;
        const to = `${this.file}.${index + 1}`;
        if (fs5.existsSync(from)) fs5.renameSync(from, to);
      }
      this.size = 0;
    } catch {
    }
  }
  write(level, event, payload) {
    if (this.disabled) return;
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    let line;
    try {
      const record = {
        ts: new Date(this.now()).toISOString(),
        level,
        event
      };
      if (payload && Object.keys(payload).length > 0) {
        record.data = sanitizeLogValue(payload);
      }
      line = `${JSON.stringify(record)}
`;
    } catch {
      line = `${JSON.stringify({ ts: new Date(this.now()).toISOString(), level, event, data: "[unserializable]" })}
`;
    }
    const bytes = Buffer.byteLength(line);
    if (this.size + bytes > this.maxBytes) this.rotate();
    try {
      fs5.appendFileSync(this.file, line);
      this.size += bytes;
    } catch {
      this.disabled = true;
    }
  }
  debug(event, payload) {
    this.write("debug", event, payload);
  }
  info(event, payload) {
    this.write("info", event, payload);
  }
  warn(event, payload) {
    this.write("warn", event, payload);
  }
  error(event, payload) {
    this.write("error", event, payload);
  }
  /** Files currently on disk, newest first. Used by the diagnostics endpoint. */
  listFiles() {
    if (this.disabled) return [];
    try {
      return fs5.readdirSync(this.dir).filter((name) => name.startsWith("chambervoice.log")).map((name) => {
        let bytes = 0;
        try {
          bytes = fs5.statSync(path5.join(this.dir, name)).size;
        } catch {
          bytes = 0;
        }
        return { name, bytes };
      }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }
  /**
   * Last `limit` lines across the rotation, oldest first.
   *
   * Reads the current file and walks back through older ones only while more
   * lines are still needed, so asking for a handful never loads the full cap
   * into memory.
   */
  tail(limit = 200) {
    if (this.disabled) return [];
    const lines = [];
    for (let index = 0; index < this.maxFiles && lines.length < limit; index++) {
      const target = index === 0 ? this.file : `${this.file}.${index}`;
      try {
        if (!fs5.existsSync(target)) continue;
        const contents = fs5.readFileSync(target, "utf8").split("\n").filter(Boolean);
        lines.unshift(...contents.slice(Math.max(0, contents.length - (limit - lines.length))));
      } catch {
      }
    }
    return lines.slice(-limit);
  }
};
var shared = null;
var isTestRun = () => (
  // Set by the node:test runner in every child it spawns. The --test flag
  // itself is not visible here: the runner executes each file as a plain
  // child process, so checking argv for it silently never matches.
  Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === "test" || process.env.CHAMBERVOICE_TEST === "1" || process.argv.some((arg) => arg === "--test") || (process.argv[1]?.endsWith(".test.js") ?? false)
);
function getLogger() {
  if (!shared) {
    shared = isTestRun() ? new ChamberVoiceLogger({ dir: path5.join(os4.tmpdir(), "chambervoice-test-logs") }) : new ChamberVoiceLogger();
  }
  return shared;
}
function setLogger(logger) {
  shared = logger;
}

// service/host-client.ts
import fs6 from "node:fs";
import path6 from "node:path";
var DEFAULT_HOST_ORIGIN = "http://127.0.0.1:3000";
var HostClientError = class extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.name = "HostClientError";
    this.code = code;
  }
};
function resolveHostPassword() {
  const fromEnv = process.env.OPENCHAMBER_UI_PASSWORD;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();
  try {
    const storagePath = path6.join(resolveDataDir2(), "guest-storage", "gemini-live.json");
    if (!fs6.existsSync(storagePath)) return null;
    const parsed = JSON.parse(fs6.readFileSync(storagePath, "utf8"));
    const value = parsed?.host_password;
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}
function resolveHostOrigin() {
  const fromEnv = process.env.OPENCHAMBER_HOST_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim().replace(/\/+$/, "");
  try {
    const storagePath = path6.join(resolveDataDir2(), "guest-storage", "gemini-live.json");
    if (fs6.existsSync(storagePath)) {
      const parsed = JSON.parse(fs6.readFileSync(storagePath, "utf8"));
      const value = parsed?.host_origin;
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim().replace(/\/+$/, "");
      }
    }
  } catch {
  }
  return DEFAULT_HOST_ORIGIN;
}
var HostClient = class {
  origin;
  password;
  fetchImpl;
  now;
  log = getLogger();
  /** Session cookie from the last successful login, with its expiry. */
  cookie = null;
  cookieIssuedAt = 0;
  /**
   * One login at a time.
   *
   * Several tool calls can land together at the start of a conversation; each
   * discovering an expired cookie would otherwise fire its own login and the
   * last one to finish would win, wasting round trips on the critical path of
   * a live call.
   */
  loginInFlight = null;
  constructor(options = {}) {
    this.origin = options.origin ?? resolveHostOrigin();
    this.password = options.password !== void 0 ? options.password : resolveHostPassword();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }
  isConfigured() {
    return typeof this.password === "string" && this.password.length > 0;
  }
  getOrigin() {
    return this.origin;
  }
  /** Drop the cached cookie so the next call authenticates again. */
  invalidateSession() {
    this.cookie = null;
    this.cookieIssuedAt = 0;
  }
  async login() {
    if (!this.password) {
      throw new HostClientError(
        "No host password configured. Set host_password in the extension storage file.",
        "NO_CREDENTIALS"
      );
    }
    const response = await this.fetchImpl(`${this.origin}/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ password: this.password })
    });
    if (!response.ok) {
      throw new HostClientError(`Host rejected the password (HTTP ${response.status}).`, "AUTH_FAILED");
    }
    const raw = response.headers.get("set-cookie");
    if (!raw) {
      throw new HostClientError("Host returned no session cookie.", "AUTH_FAILED");
    }
    const cookie = raw.split(";", 1)[0];
    this.cookie = cookie;
    this.cookieIssuedAt = this.now();
    this.log.debug("host.authenticated", { origin: this.origin });
    return cookie;
  }
  async getCookie() {
    if (this.cookie) return this.cookie;
    if (this.loginInFlight) return this.loginInFlight;
    this.loginInFlight = this.login().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }
  /**
   * Perform an authenticated request, logging in first and retrying once if
   * the cookie turned out to be stale. A 401 mid-call is expected eventually:
   * sessions expire, and a live conversation can outlast one.
   */
  async request(method, routePath, options = {}) {
    const send = async (cookie) => {
      const headers = { Cookie: cookie, Accept: "application/json" };
      if (options.body !== void 0) headers["Content-Type"] = "application/json";
      if (options.directory) headers["x-opencode-directory"] = options.directory;
      return this.fetchImpl(`${this.origin}${routePath}`, {
        method,
        headers,
        body: options.body === void 0 ? void 0 : JSON.stringify(options.body)
      });
    };
    let response = await send(await this.getCookie());
    if (response.status === 401) {
      this.invalidateSession();
      response = await send(await this.getCookie());
    }
    if (!response.ok) {
      throw new HostClientError(
        `Host request failed: ${method} ${routePath} returned ${response.status}.`,
        response.status === 404 ? "NOT_FOUND" : "REQUEST_FAILED"
      );
    }
    const text = await response.text();
    if (!text) return void 0;
    try {
      return JSON.parse(text);
    } catch {
      throw new HostClientError(`Host returned a non-JSON body for ${routePath}.`, "BAD_RESPONSE");
    }
  }
  /**
   * Live activity per session id.
   *
   * Returned as a plain map so a caller can join it onto a roster without a
   * second round trip per session.
   */
  async getSessionActivity() {
    const raw = await this.request("GET", "/api/session-activity");
    const out = {};
    for (const [id, value] of Object.entries(raw ?? {})) {
      const type = typeof value?.type === "string" ? value.type : "unknown";
      out[id] = type;
    }
    return out;
  }
  /** Sessions for one project directory, newest activity first. */
  async listSessions(directory) {
    const raw = await this.request(
      "GET",
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    if (!Array.isArray(raw)) return [];
    return raw.map((entry) => ({
      id: String(entry?.id ?? ""),
      title: typeof entry?.title === "string" && entry.title.trim() ? entry.title : String(entry?.id ?? "untitled"),
      directory: typeof entry?.directory === "string" ? entry.directory : null,
      projectId: typeof entry?.projectID === "string" ? entry.projectID : null,
      parentId: typeof entry?.parentID === "string" ? entry.parentID : null,
      createdAt: typeof entry?.time?.created === "number" ? entry.time.created : null,
      updatedAt: typeof entry?.time?.updated === "number" ? entry.time.updated : null,
      agent: typeof entry?.agent === "string" ? entry.agent : null
    }));
  }
  /**
   * Recent messages in a session, oldest first.
   *
   * Text parts only, and truncated: the supervisor speaks its answers aloud,
   * so a tool that returned a full transcript would spend the context budget
   * on material that can never be read out.
   */
  async readSessionMessages(sessionId, directory, limit = 10) {
    const raw = await this.request(
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/message?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    if (!Array.isArray(raw)) return [];
    const messages = raw.map((entry) => {
      const info = entry?.info ?? entry;
      const parts = Array.isArray(entry?.parts) ? entry.parts : [];
      const text = parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n").trim();
      return {
        role: typeof info?.role === "string" ? info.role : "unknown",
        text: text.length > 800 ? `${text.slice(0, 800)}...` : text,
        createdAt: typeof info?.time?.created === "number" ? info.time.created : null
      };
    }).filter((message) => message.text.length > 0);
    return messages.slice(-limit);
  }
  /**
   * Send a prompt into an existing session.
   *
   * `prompt_async` is the route the host's own message queue uses, verified
   * against a live session rather than assumed: `/message` is a read route and
   * would have failed silently at the worst possible moment.
   *
   * Never retried on failure. A duplicated instruction to an autonomous agent
   * is worse than a missing one, because the agent acts on both.
   */
  async sendSessionMessage(sessionId, text, directory, model) {
    const body = {
      parts: [{ type: "text", text }]
    };
    if (model) body.model = model;
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      directory,
      body
    });
    return { ok: true };
  }
  /** The model a session is running, used so a follow-up keeps its agent. */
  async getSessionModel(sessionId, directory) {
    try {
      const sessions = await this.listSessionsRaw(directory);
      const match = sessions.find((entry) => entry?.id === sessionId);
      const providerID = match?.model?.providerID;
      const modelID = match?.model?.id ?? match?.model?.modelID;
      if (typeof providerID === "string" && typeof modelID === "string") {
        return { providerID, modelID };
      }
    } catch {
    }
    return null;
  }
  async listSessionsRaw(directory) {
    const raw = await this.request(
      "GET",
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory }
    );
    return Array.isArray(raw) ? raw : [];
  }
};

// shared/duration.js
function formatRelativeTime2(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds} seconds ago`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? "1 minute ago" : `${totalMinutes} minutes ago`;
  }
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
function formatRunningSince2(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime2(ms);
  if (rel === "just now") return "running since just now";
  return `running since ${rel}`;
}
function formatLastActive2(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  const rel = formatRelativeTime2(ms);
  if (rel === "just now") return "last active just now";
  return `last active ${rel}`;
}

// service/roster.ts
var ROSTER_LIMIT = 20;
var BLOCKED = /* @__PURE__ */ new Set(["waiting-permission", "waiting-question"]);
var WORKING = /* @__PURE__ */ new Set(["busy", "running", "retrying"]);
function worktreeLabel(directory, projectDirectory) {
  if (!directory) return null;
  if (projectDirectory && directory === projectDirectory) return null;
  if (!directory.includes("/worktree/")) {
    return projectDirectory && directory.startsWith(projectDirectory) ? null : null;
  }
  const leaf = directory.split("/").filter(Boolean).pop();
  return leaf ?? null;
}
function buildRoster(options) {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? ROSTER_LIMIT;
  const entries = options.sessions.map((session) => {
    const activity = options.activity[session.id] ?? "unknown";
    const working2 = WORKING.has(activity);
    return {
      id: session.id,
      title: session.title,
      activity,
      directory: session.directory,
      worktree: worktreeLabel(session.directory, options.projectDirectory),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      // A working session is not idle by definition, whatever its last
      // write timestamp says.
      idleMs: working2 ? 0 : session.updatedAt ? Math.max(0, now - session.updatedAt) : null,
      runningMs: session.createdAt ? Math.max(0, now - session.createdAt) : null,
      blocked: BLOCKED.has(activity),
      working: working2
    };
  });
  const byRecency = (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  const blocked = entries.filter((entry) => entry.blocked).sort(byRecency);
  const working = entries.filter((entry) => entry.working && !entry.blocked).sort(byRecency);
  const rest = entries.filter((entry) => !entry.blocked && !entry.working).sort(byRecency);
  const remaining = Math.max(0, limit - blocked.length);
  return [...blocked, ...working.slice(0, remaining), ...rest.slice(0, Math.max(0, remaining - working.length))];
}
function renderRosterForPrompt(entries) {
  if (entries.length === 0) {
    return "No sessions are currently open in this project.";
  }
  const lines = entries.map((entry) => {
    const state = entry.blocked ? `NEEDS YOU (${entry.activity})` : entry.working ? "working" : `idle ${formatLastActive2(entry.idleMs).replace(/^last active /, "")}`;
    const where = entry.worktree ? ` [worktree ${entry.worktree}]` : "";
    return `- "${entry.title}"${where} - ${state} - id ${entry.id}`;
  });
  const blockedCount = entries.filter((entry) => entry.blocked).length;
  const workingCount = entries.filter((entry) => entry.working).length;
  const header = `${entries.length} session(s) in view: ${workingCount} working, ${blockedCount} needing you.`;
  return `${header}
${lines.join("\n")}`;
}
function rosterEntryForTool(entry) {
  return {
    id: entry.id,
    title: entry.title,
    activity: entry.activity,
    worktree: entry.worktree,
    needsYou: entry.blocked,
    working: entry.working,
    runningSince: formatRunningSince2(entry.runningMs),
    lastActive: entry.working ? "active now" : formatLastActive2(entry.idleMs)
  };
}
function searchRoster(entries, options) {
  const limit = options.limit ?? 25;
  const query = options.query?.trim().toLowerCase() ?? "";
  const state = options.state ?? "all";
  const worktree = options.worktree?.trim().toLowerCase() ?? "";
  return entries.filter((entry) => {
    if (query && !entry.title.toLowerCase().includes(query) && !entry.id.toLowerCase().includes(query)) {
      return false;
    }
    if (worktree && (entry.worktree ?? "").toLowerCase() !== worktree) return false;
    if (state === "working") return entry.working;
    if (state === "blocked") return entry.blocked;
    if (state === "idle") return !entry.working && !entry.blocked;
    return true;
  }).slice(0, limit);
}

// service/tool-executor.ts
var UI_ACTIONS = /* @__PURE__ */ new Set(["teleport_to_session", "approve_permission"]);
var ToolExecutor = class {
  host;
  log = getLogger();
  constructor(host) {
    this.host = host;
  }
  /**
   * Current roster, read live from the host.
   *
   * Always fetched rather than cached: a supervisor that answers "what is
   * running" from a stale snapshot is worse than one that takes an extra
   * moment, because the user acts on what they are told.
   */
  async loadRoster(directory) {
    const [sessions, activity] = await Promise.all([
      this.host.listSessions(directory),
      this.host.getSessionActivity().catch(() => ({}))
    ]);
    return buildRoster({
      sessions,
      activity,
      projectDirectory: directory,
      // The full list is built here; callers trim it. Search needs everything.
      limit: Number.MAX_SAFE_INTEGER
    });
  }
  async execute(name, args, context, callId) {
    const startedAt = Date.now();
    try {
      const outcome = await this.dispatch(name, args, context, callId);
      if (!outcome.delegated) {
        this.log.info("tool.executed", {
          callId,
          name,
          executor: "service",
          durationMs: Date.now() - startedAt,
          failed: Boolean(outcome.result?.error)
        });
      }
      return outcome;
    } catch (error) {
      const message = error instanceof HostClientError ? error.message : error?.message || "The tool failed for an unknown reason.";
      this.log.error("tool.failed", {
        callId,
        name,
        executor: "service",
        durationMs: Date.now() - startedAt,
        err: error
      });
      return { result: { error: message }, delegated: false };
    }
  }
  async dispatch(name, args, context, callId) {
    const directory = context.directory;
    if (UI_ACTIONS.has(name) && context.panelAttached && context.delegateToPanel) {
      return this.handleUiAction(name, args, context, callId);
    }
    if (!this.host.isConfigured()) {
      return {
        result: {
          error: "I cannot reach OpenChamber: no host password is configured for the voice extension. Set host_password in the extension storage file."
        },
        delegated: false
      };
    }
    if (!directory && name !== "list_task_board_tasks") {
      return {
        result: { error: "No project directory is active, so I cannot look at sessions right now." },
        delegated: false
      };
    }
    switch (name) {
      case "list_active_sessions": {
        const roster = await this.loadRoster(directory);
        const shown = roster.slice(0, 20);
        return {
          result: {
            sessionCount: roster.length,
            shown: shown.length,
            sessions: shown.map(rosterEntryForTool),
            // Told explicitly so the model offers search instead of implying
            // the list it can see is everything that exists.
            more: roster.length > shown.length ? roster.length - shown.length : 0
          },
          delegated: false
        };
      }
      case "search_sessions": {
        const roster = await this.loadRoster(directory);
        const found = searchRoster(roster, {
          query: args.query ?? null,
          state: args.state ?? "all",
          worktree: args.worktree ?? null,
          limit: typeof args.limit === "number" ? Math.min(args.limit, 25) : 25
        });
        return {
          result: {
            matchCount: found.length,
            searchedCount: roster.length,
            sessions: found.map(rosterEntryForTool)
          },
          delegated: false
        };
      }
      case "get_session_details": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        if (!entry) {
          return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
        }
        const messages = await this.host.readSessionMessages(sessionId, directory, 3).catch(() => []);
        const last = messages[messages.length - 1];
        return {
          result: {
            ...rosterEntryForTool(entry),
            messageCount: messages.length,
            lastMessage: last ? { role: last.role, text: last.text } : null
          },
          delegated: false
        };
      }
      case "read_session_messages": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 20) : 6;
        const messages = await this.host.readSessionMessages(sessionId, directory, limit);
        return {
          result: {
            sessionId,
            messageCount: messages.length,
            messages: messages.map((message) => ({ role: message.role, text: message.text }))
          },
          delegated: false
        };
      }
      case "send_session_message": {
        const { session_id: sessionId, text } = args;
        if (!sessionId || !text) {
          return { result: { error: "Both a session id and the message text are required." }, delegated: false };
        }
        const model = await this.host.getSessionModel(sessionId, directory);
        await this.host.sendSessionMessage(sessionId, text, directory, model);
        return {
          result: { status: "sent", sessionId, message: "Message delivered to the agent." },
          delegated: false
        };
      }
      case "teleport_to_session":
      case "approve_permission": {
        return this.handleUiAction(name, args, context, callId);
      }
      default:
        return { result: { error: `I do not have a tool called ${name}.` }, delegated: false };
    }
  }
  /**
   * Actions that move the user's desktop view.
   *
   * With a panel attached these are delegated to it, because only a UI on
   * screen can navigate. Without one, the supervisor does whatever part it
   * genuinely can and says plainly what it could not do: the user asked from a
   * phone, and pretending the desktop moved would be a lie they act on.
   */
  async handleUiAction(name, args, context, callId) {
    const sessionId = args.session_id;
    if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
    if (context.panelAttached && context.delegateToPanel) {
      this.log.info("tool.delegated", { callId, name, reason: "panel-attached" });
      context.delegateToPanel(callId, name, args);
      return { result: null, delegated: true };
    }
    const roster = await this.loadRoster(context.directory).catch(() => []);
    const entry = roster.find((candidate) => candidate.id === sessionId);
    this.log.info("tool.uiUnavailable", { callId, name, sessionId, found: Boolean(entry) });
    if (!entry) {
      return {
        result: { error: `No session with id ${sessionId} in this project.` },
        delegated: false
      };
    }
    if (name === "approve_permission") {
      return {
        result: {
          status: "cannot-approve",
          session: rosterEntryForTool(entry),
          // Named precisely so the supervisor can say what is true: the
          // approval itself needs a screen, and this is why.
          message: `The session "${entry.title}" is ${entry.activity}. Approving a permission needs the OpenChamber interface on screen, and no desktop panel is open right now, so I could not approve it for you. Open OpenChamber on your computer to approve it.`
        },
        delegated: false
      };
    }
    return {
      result: {
        status: "cannot-navigate",
        session: rosterEntryForTool(entry),
        message: `I found "${entry.title}" and it is ${entry.activity}, but I could not switch your desktop view to it because no OpenChamber panel is open. I can read it out or send it a message instead.`
      },
      delegated: false
    };
  }
};

// service/server.ts
var ChamberVoiceServer = class {
  config;
  geminiSession = null;
  httpServer = null;
  wss = null;
  pendingAudioChunks = [];
  pendingTranscripts = [];
  pendingToolCalls = [];
  latestSessions = [];
  latestUsage = null;
  latestCost = null;
  pendingTelemetryUpdate = false;
  pollResolvers = [];
  liveServer = null;
  sessionReader;
  taskboardReader;
  log = getLogger();
  hostClient;
  toolExecutor;
  /**
   * Project directory the supervisor is watching.
   *
   * Seeded from the service configuration and refined by the panel when one is
   * attached, so a desktop user following a project is tracked, while a
   * phone-only call still has a directory to work from.
   */
  activeDirectory = null;
  /**
   * When each pending tool call was dispatched, keyed by call id.
   *
   * A tool that never comes back is the failure that leaves the user listening
   * to silence, so the wait itself has to be measurable: without this, a call
   * that hung for ten minutes and one that answered instantly look identical
   * afterwards.
   */
  toolCallStarts = /* @__PURE__ */ new Map();
  constructor(config) {
    this.config = config;
    this.sessionReader = new SessionReader();
    this.taskboardReader = new TaskboardReader({ enabled: config.taskboardEnabled });
    this.hostClient = new HostClient();
    this.toolExecutor = new ToolExecutor(this.hostClient);
    this.activeDirectory = config.projectDirectory ?? null;
    this.log.info("service.start", {
      port: config.port,
      model: config.model,
      voice: config.voice,
      livePort: config.livePort,
      liveOriginConfigured: Boolean(config.livePublicOrigin),
      taskboardEnabled: config.taskboardEnabled,
      // Without host credentials the supervisor is blind and handless on a
      // phone, so this is the first thing to check in a bad call.
      hostConfigured: this.hostClient.isConfigured(),
      hostOrigin: this.hostClient.getOrigin(),
      directory: this.activeDirectory
    });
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
    this.trackInboundAudio(pcmBase64.length);
    this.geminiSession?.sendRealtimeAudio(pcmBase64);
  }
  /**
   * Summarise the inbound microphone stream on a fixed cadence.
   *
   * A chunk arrives roughly every 250ms, so logging each one would bury every
   * other event and burn the retention budget on noise. A periodic summary
   * still answers the question that matters: a gap in these lines is the phone
   * suspending capture, which is exactly what a locked screen looks like.
   */
  audioWindow = { chunks: 0, bytes: 0, since: 0, lastChunkAt: 0 };
  trackInboundAudio(b64Length) {
    const now = Date.now();
    if (this.audioWindow.since === 0) this.audioWindow.since = now;
    const gap = this.audioWindow.lastChunkAt ? now - this.audioWindow.lastChunkAt : 0;
    if (gap > 3e3) {
      this.log.warn("audio.gap", {
        gapMs: gap,
        geminiConnected: this.geminiSession?.getConnected() ?? false,
        liveLinked: this.liveServer?.isLinked() ?? false
      });
    }
    this.audioWindow.lastChunkAt = now;
    this.audioWindow.chunks += 1;
    this.audioWindow.bytes += b64Length;
    if (now - this.audioWindow.since >= 15e3) {
      this.log.debug("audio.in", {
        chunks: this.audioWindow.chunks,
        b64Chars: this.audioWindow.bytes,
        windowMs: now - this.audioWindow.since
      });
      this.audioWindow = { chunks: 0, bytes: 0, since: now, lastChunkAt: now };
    }
  }
  /** Snapshot a voice window receives the moment it connects. */
  buildLiveHello() {
    return {
      connected: this.geminiSession?.getConnected() || false,
      model: this.config.model,
      voice: this.config.voice,
      sessions: this.enrichedSessions(),
      tools: this.voiceToolNames(),
      usage: this.latestUsage || this.geminiSession?.getUsage() || null,
      cost: this.latestCost || this.geminiSession?.getCost() || null
    };
  }
  /** Names of the tools the voice agent can act on, for display. */
  voiceToolNames() {
    return TOOL_DECLARATIONS2.map((t) => t?.name).filter((n) => typeof n === "string");
  }
  /**
   * Push the session list to connected voice windows.
   *
   * Idle durations are computed on the way out so every surface renders the
   * same clock without each one needing its own ticker against raw timestamps.
   */
  pushSessionsToLive() {
    this.liveServer?.broadcast({ type: "sessions", sessions: this.enrichedSessions() });
  }
  enrichedSessions() {
    const now = Date.now();
    return this.latestSessions.map((s) => {
      const createdAt = typeof s.createdAt === "number" ? s.createdAt : null;
      const updatedAt = typeof s.updatedAt === "number" ? s.updatedAt : null;
      return {
        ...s,
        // A busy session's idle time is zero; an idle one shows how long it
        // has been quiet. Creation and last-activity are computed server-side
        // so the voice window needs no clocks of its own.
        createdAgoMs: createdAt ? Math.max(0, now - createdAt) : null,
        idleMs: s.activity === "busy" || s.activity === "running" ? 0 : updatedAt ? Math.max(0, now - updatedAt) : null
      };
    });
  }
  /** Controls issued from the voice window: mute, interrupt, hang up. */
  handleLiveControl(action, payload) {
    if (action === "interrupt") {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: "interrupted" });
      this.broadcastWs({ type: "interrupted" });
      this.notifyPollers();
      return;
    }
    if (action === "disconnect") {
      this.geminiSession?.disconnect();
      this.pendingAudioChunks = [];
      this.pendingToolCalls = [];
      this.broadcastWs({ type: "interrupted" });
      this.liveServer?.endCall();
      this.notifyPollers();
      return;
    }
    if (action === "mute") {
      const muted = payload.muted === true;
      this.broadcastWs({ type: "micMuted", muted });
      this.pendingTranscripts.push({
        role: "model",
        text: muted ? "[Notice] Microphone muted." : "[Notice] Microphone unmuted.",
        timestamp: Date.now()
      });
      this.notifyPollers();
    }
  }
  handleLiveLinkChange(linked) {
    this.log.info(linked ? "voice.linked" : "voice.unlinked", {
      geminiConnected: this.geminiSession?.getConnected() ?? false,
      rosterSize: this.latestSessions.length,
      pendingTools: this.pendingToolCalls.length
    });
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
      if (this.liveServer?.isLinked()) {
        this.liveServer.broadcast({ type: "audioChunk", data: chunk });
      } else {
        this.pendingAudioChunks.push(chunk);
      }
      this.broadcastWs({ type: "audioChunk", data: chunk });
      this.notifyPollers();
    });
    this.geminiSession.on("transcript", (evt) => {
      this.log.info("transcript", {
        role: evt.role,
        text: evt.text,
        turnId: evt.turnId,
        final: evt.final === true
      });
      this.pendingTranscripts.push(evt);
      this.liveServer?.broadcast({ type: "transcript", data: evt });
      this.broadcastWs({ type: "transcript", data: evt });
      this.notifyPollers();
    });
    this.geminiSession.on("interrupted", () => {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: "interrupted" });
      this.broadcastWs({ type: "interrupted" });
      this.notifyPollers();
    });
    this.geminiSession.on("toolCall", (call) => {
      const panelAttached = (this.wss?.clients.size ?? 0) > 0;
      this.log.info("tool.requested", {
        callId: call.callId,
        name: call.name,
        args: call.args,
        panelAttached,
        liveLinked: this.liveServer?.isLinked() ?? false,
        directory: this.activeDirectory
      });
      this.toolCallStarts.set(call.callId, { name: call.name, startedAt: Date.now() });
      void this.toolExecutor.execute(
        call.name,
        call.args ?? {},
        {
          directory: this.activeDirectory,
          panelAttached,
          delegateToPanel: (callId, name, args) => {
            this.toolCallStarts.set(callId, { name, startedAt: Date.now() });
            this.pendingToolCalls.push({ callId, name, args, timestamp: Date.now() });
            this.broadcastWs({ type: "toolCall", data: { callId, name, args } });
            this.notifyPollers();
          }
        },
        call.callId
      ).then((outcome) => {
        if (outcome.delegated) return;
        this.toolCallStarts.delete(call.callId);
        this.geminiSession?.sendToolResponse(call.callId, outcome.result ?? {});
      }).catch((error) => {
        this.toolCallStarts.delete(call.callId);
        this.log.error("tool.dispatchFailed", { callId: call.callId, name: call.name, err: error });
        this.geminiSession?.sendToolResponse(call.callId, {
          error: error?.message || "The tool failed unexpectedly."
        });
      });
    });
    this.geminiSession.on("connected", () => {
      this.log.info("gemini.connected", {
        model: this.config.model,
        voice: this.config.voice,
        rosterSize: this.latestSessions.length,
        liveLinked: this.liveServer?.isLinked() ?? false
      });
      this.pendingTranscripts.push({
        role: "model",
        text: `[Connected] Gemini Live session active (${this.config.model})`,
        timestamp: Date.now()
      });
      this.liveServer?.broadcast({ type: "status", connected: true, model: this.config.model });
      this.broadcastWs({ type: "status", connected: true });
      this.notifyPollers();
    });
    this.geminiSession.on("error", (err) => {
      this.log.error("gemini.error", { err, pendingTools: this.pendingToolCalls.length });
      this.pendingTranscripts.push({
        role: "model",
        text: `[Error] ${err.message || "Gemini Live error"}`,
        timestamp: Date.now()
      });
      this.broadcastWs({ type: "error", error: err.message });
      this.notifyPollers();
    });
    this.geminiSession.on("disconnected", (info) => {
      this.log.info("gemini.disconnected", {
        code: info.code,
        reason: info.reason,
        clean: info.code === 1e3,
        // Tools still outstanding at disconnect never received a response, so
        // the model was left waiting on them when the socket went away.
        abandonedTools: Array.from(this.toolCallStarts.values()).map((entry) => ({
          name: entry.name,
          waitedMs: Date.now() - entry.startedAt
        })),
        usage: this.latestUsage,
        cost: this.latestCost?.formatted?.total ?? null
      });
      this.toolCallStarts.clear();
      if (info.code !== 1e3) {
        this.pendingTranscripts.push({
          role: "model",
          text: `[Error] Disconnected from Gemini (${info.code}): ${info.reason || "Connection closed"}`,
          timestamp: Date.now()
        });
      }
      this.liveServer?.broadcast({ type: "status", connected: false, reason: info.reason });
      this.broadcastWs({ type: "status", connected: false, reason: info.reason });
      this.notifyPollers();
    });
    this.geminiSession.on("usage", (usageData) => {
      this.latestUsage = usageData;
      this.latestCost = this.geminiSession?.getCost() || this.latestCost;
      this.pendingTelemetryUpdate = true;
      this.broadcastWs({ type: "usage", usage: this.latestUsage, cost: this.latestCost });
      this.liveServer?.broadcast({ type: "usage", usage: this.latestUsage, cost: this.latestCost });
      this.notifyPollers();
    });
    this.geminiSession.on("cost", (costData) => {
      this.latestCost = costData.cost || costData;
      if (costData.usage) {
        this.latestUsage = costData.usage;
      } else if (!this.latestUsage) {
        this.latestUsage = this.geminiSession?.getUsage();
      }
      this.pendingTelemetryUpdate = true;
      this.broadcastWs({ type: "cost", cost: this.latestCost, usage: this.latestUsage });
      this.liveServer?.broadcast({ type: "cost", cost: this.latestCost, usage: this.latestUsage });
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
              usage: this.latestUsage || this.geminiSession?.getUsage() || null,
              cost: this.latestCost || this.geminiSession?.getCost() || null,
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
          const hasPending = this.pendingAudioChunks.length > 0 || this.pendingTranscripts.length > 0 || this.pendingToolCalls.length > 0 || this.pendingTelemetryUpdate;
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
          this.pendingTelemetryUpdate = false;
          const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
          const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
          const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);
          this.sendJson(res, 200, {
            status: "ok",
            audioChunks,
            transcripts,
            toolCalls,
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.latestCost || this.geminiSession?.getCost() || null,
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
              if (payload.taskboardEnabled !== void 0) {
                const enabled = Boolean(payload.taskboardEnabled);
                this.config.taskboardEnabled = enabled;
                this.taskboardReader.setEnabled(enabled);
              }
              this.geminiSession?.updateOptions({
                apiKey: this.config.geminiApiKey || void 0,
                model: this.config.model,
                voice: this.config.voice,
                systemPrompt: this.config.systemPromptContext,
                taskboardEnabled: this.config.taskboardEnabled
              });
              this.sendJson(res, 200, {
                status: "ok",
                config: {
                  model: this.config.model,
                  voice: this.config.voice,
                  hasKey: Boolean(this.config.geminiApiKey),
                  taskboardEnabled: this.config.taskboardEnabled
                }
              });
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
              this.geminiSession?.resetUsage();
              this.latestUsage = null;
              this.latestCost = null;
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
              this.pendingAudioChunks = [];
              this.pendingToolCalls = [];
              this.broadcastWs({ type: "interrupted" });
              this.liveServer?.endCall();
              this.notifyPollers();
              this.sendJson(res, 200, { status: "disconnected" });
              return;
            }
            if (action === "live_session") {
              if (!this.liveServer || !this.liveServer.isListening()) {
                this.sendJson(res, 503, {
                  error: `The voice listener is not holding port ${this.config.livePort}.`,
                  reason: "listener-down",
                  livePort: this.config.livePort
                });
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
              this.log.info("voice.linkMinted", {
                origin: this.config.livePublicOrigin,
                expiresAt: minted.expiresAt,
                geminiConnected: this.geminiSession?.getConnected() ?? false,
                rosterSize: this.latestSessions.length
              });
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
              const started = callId ? this.toolCallStarts.get(callId) : void 0;
              if (callId) this.toolCallStarts.delete(callId);
              if (callId && this.geminiSession) {
                this.geminiSession.sendToolResponse(callId, output || {});
              }
              this.log.info("tool.completed", {
                callId,
                name: started?.name ?? "unknown",
                executor: "panel",
                durationMs: started ? Date.now() - started.startedAt : null,
                failed: Boolean(output?.error),
                error: output?.error,
                // A result arriving with no recorded dispatch means the panel
                // answered a call this process never queued (a reconnect, or a
                // second panel), which would otherwise look like a normal reply.
                orphaned: !started,
                delivered: Boolean(this.geminiSession)
              });
              this.sendJson(res, 200, { status: "ok" });
              return;
            }
            if (action === "session_snapshot") {
              if (typeof payload?.directory === "string" && payload.directory.trim()) {
                const next = payload.directory.trim();
                if (next !== this.activeDirectory) {
                  this.log.info("directory.changed", { from: this.activeDirectory, to: next, source: "panel" });
                  this.activeDirectory = next;
                }
              }
              if (Array.isArray(payload?.sessions)) {
                this.log.debug("roster.updated", {
                  source: "panel",
                  count: payload.sessions.length,
                  previousCount: this.latestSessions.length
                });
                this.latestSessions = payload.sessions;
                this.pushSessionsToLive();
              }
              this.sendJson(res, 200, { status: "ok", sessionCount: this.latestSessions.length });
              return;
            }
            if (action === "get_session_details") {
              const sessionId = payload?.sessionId;
              if (!sessionId) {
                this.sendJson(res, 400, { error: "sessionId is required" });
                return;
              }
              const details = this.sessionReader.getSessionDetails(sessionId);
              if (details) {
                this.sendJson(res, 200, { status: "ok", details });
                return;
              }
              const memSession = this.latestSessions.find((s) => s.id === sessionId);
              if (memSession) {
                const now = Date.now();
                const runningMs = memSession.createdAt ? Math.max(0, now - memSession.createdAt) : null;
                const idleMs = memSession.updatedAt ? Math.max(0, now - memSession.updatedAt) : null;
                this.sendJson(res, 200, {
                  status: "ok",
                  details: {
                    id: memSession.id,
                    title: memSession.title || memSession.id,
                    activity: memSession.activity,
                    worktree: memSession.worktree,
                    directory: memSession.directory,
                    runningDuration: formatDurationHuman(runningMs),
                    idleDuration: formatDurationHuman(idleMs),
                    runningSince: formatRunningSince(runningMs),
                    lastActive: formatLastActive(idleMs),
                    runningDurationMs: runningMs ?? 0,
                    idleDurationMs: idleMs ?? 0,
                    messageCount: 0,
                    outcome: memSession.outcome || null,
                    lastMessage: null
                  }
                });
                return;
              }
              this.sendJson(res, 404, { error: `Session not found: ${sessionId}` });
              return;
            }
            if (action === "get_taskboard_tasks") {
              const result = await this.taskboardReader.getTasks(payload?.status);
              this.sendJson(res, 200, { status: "ok", ...result });
              return;
            }
            if (action === "get_taskboard_status") {
              this.sendJson(res, 200, {
                status: "ok",
                installed: isTaskboardInstalled(),
                enabled: this.taskboardReader.getEnabled()
              });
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
        if (pathname === "/logs" && req.method === "GET") {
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
        if (pathname === "/status" && req.method === "GET") {
          this.sendJson(res, 200, {
            connected: this.geminiSession?.getConnected() || false,
            model: this.config.model,
            voice: this.config.voice,
            hasApiKey: Boolean(this.config.geminiApiKey || resolveGeminiApiKey()),
            activeSessions: this.latestSessions.length,
            servicePort: this.config.port,
            liveLinked: this.liveServer?.isLinked() || false,
            liveListening: this.liveServer?.isListening() || false,
            livePort: this.config.livePort,
            liveOriginConfigured: Boolean(this.config.livePublicOrigin),
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.latestCost || this.geminiSession?.getCost() || null,
            taskboard: {
              installed: isTaskboardInstalled(),
              enabled: this.taskboardReader.getEnabled()
            }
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
          voice: this.config.voice,
          usage: this.latestUsage || this.geminiSession?.getUsage() || null,
          cost: this.latestCost || this.geminiSession?.getCost() || null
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
  :root {
    color-scheme: dark;
    --bg: #0b0f17;
    --surf: #121824;
    --surf-muted: #182030;
    --surf-subtle: #1e293b;
    --border-col: #202a3c;
    --border-subtle: rgba(255, 255, 255, 0.07);
    --txt: #f1f5f9;
    --txt-muted: #94a3b8;
    --txt-faint: rgba(255, 255, 255, 0.35);
    --prim: #3b82f6;
    --prim-fg: #ffffff;
    --succ: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --rad: 6px;
    --font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono-family: ui-monospace, "SF Mono", monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--txt);
    font-family: var(--font-family);
    font-size: 13px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .top-toolbar {
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 10px 14px;
    background: var(--surf); border-bottom: 1px solid var(--border-col);
    flex-shrink: 0;
  }
  .toolbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .brand { font-size: 13px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }
  .status-badge {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 9px; border-radius: 999px;
    background: var(--surf-muted); border: 1px solid var(--border-col);
    font-size: 11px; color: var(--txt-muted); white-space: nowrap;
  }
  .status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--txt-faint); flex-shrink: 0; }
  .status-badge.live .status-dot { background: var(--succ); box-shadow: 0 0 0 3px rgba(16,185,129,0.15); }
  .status-badge.live { color: var(--succ); }
  .status-badge.speaking .status-dot { background: var(--prim); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
  .status-badge.speaking { color: var(--prim); }
  .status-badge.error .status-dot { background: var(--err); }
  .status-badge.error { color: var(--err); }
  .status-badge.muted .status-dot { background: var(--warn); }
  .status-badge.muted { color: var(--warn); }

  .toolbar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    padding: 6px 12px; font-family: inherit; font-size: 12px; font-weight: 500;
    color: var(--txt); background: var(--surf-muted);
    border: 1px solid var(--border-col); border-radius: var(--rad);
    cursor: pointer; white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .btn:hover:not(:disabled) { background: var(--surf-subtle); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn-primary { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--prim); }
  .btn-danger { background: var(--err); border-color: var(--err); color: #fff; }
  .btn-danger:hover:not(:disabled) { filter: brightness(1.08); background: var(--err); }
  .btn-warn { background: var(--warn); border-color: var(--warn); color: #1a1205; }
  .btn-warn:hover:not(:disabled) { filter: brightness(1.08); background: var(--warn); }

  .content-container {
    flex: 1; display: grid; grid-template-columns: 1fr 260px;
    gap: 12px; padding: 12px; min-height: 0;
  }
  @media (max-width: 720px) {
    .content-container { grid-template-columns: 1fr; }
    .side-column { display: none; }
  }

  .main-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .side-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }

  .section-card {
    background: var(--surf); border: 1px solid var(--border-col);
    border-radius: var(--rad); overflow: hidden;
    display: flex; flex-direction: column; min-height: 0;
  }
  .section-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 12px; border-bottom: 1px solid var(--border-subtle); flex-shrink: 0;
  }
  .section-title {
    font-size: 11px; font-weight: 600; text-transform: uppercase;
    letter-spacing: 0.06em; color: var(--txt-muted);
  }

  .voice-stage { padding: 18px 14px 14px; flex-shrink: 0; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 72px; margin-bottom: 14px;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: var(--prim); opacity: 0.85; transition: height 70ms linear;
  }
  body.is-speaking #bars i { background: var(--succ); }
  body.is-muted #bars i { background: var(--txt-faint); }
  .voice-status-row { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .voice-status-text { font-size: 12.5px; font-weight: 500; text-align: center; }
  .voice-activity-label {
    display: block; margin-top: 5px; font-size: 11px;
    color: var(--txt-faint); text-align: center; font-family: var(--mono-family);
  }

  .transcript-container { flex: 1; min-height: 0; }
  .transcript-box {
    flex: 1; overflow-y: auto; padding: 10px 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .message-row { display: flex; flex-direction: column; gap: 2px; }
  .message-row.user { align-items: flex-end; }
  .message-bubble {
    max-width: 88%; padding: 7px 10px; border-radius: var(--rad);
    font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
  }
  .message-bubble.user { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .message-bubble.log {
    background: transparent; border: none; padding: 2px 0;
    color: var(--txt-muted); font-size: 11.5px; font-family: var(--mono-family);
  }
  .message-bubble.notice { color: var(--txt-muted); }
  .message-bubble.success { color: var(--succ); }
  .message-bubble.error { color: var(--err); }
  .message-bubble.streaming::after {
    content: ''; display: inline-block; width: 6px; height: 12px;
    margin-left: 3px; vertical-align: -2px; background: currentColor;
    opacity: 0.5; animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink { to { visibility: hidden; } }
  .message-time { font-size: 10px; color: var(--txt-faint); padding: 0 2px; }
  .empty-state {
    margin: auto; text-align: center; color: var(--txt-faint);
    font-size: 12px; padding: 20px;
  }

  .session-list { overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
  .session-item {
    padding: 7px 9px; border-radius: var(--rad);
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
  }
  .session-title {
    font-size: 12px; font-weight: 500; margin-bottom: 3px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-meta { font-size: 10.5px; color: var(--txt-faint); font-family: var(--mono-family); }
  .session-meta.busy { color: var(--warn); }
  .session-meta.idle { color: var(--succ); }

  .hint {
    padding: 9px 12px; font-size: 11px; color: var(--txt-faint);
    line-height: 1.55; border-top: 1px solid var(--border-subtle);
  }
  .transcript-box::-webkit-scrollbar, .session-list::-webkit-scrollbar { width: 8px; }
  .transcript-box::-webkit-scrollbar-thumb, .session-list::-webkit-scrollbar-thumb {
    background: var(--surf-subtle); border-radius: 4px;
  }
</style>
</head>
<body>

<div class="top-toolbar">
  <div class="toolbar-left">
    <span class="brand">ChamberVoice Live</span>
    <div class="status-badge" id="statusBadge">
      <span class="status-dot"></span>
      <span id="statusText">Starting</span>
    </div>
  </div>
  <div class="toolbar-actions">
    <button class="btn" id="btnMute" disabled>Mute</button>
    <button class="btn btn-warn" id="btnStopAudio" style="display:none;">Stop audio</button>
    <button class="btn btn-danger" id="btnHangUp" disabled>Hang up</button>
  </div>
</div>

<div class="content-container">
  <div class="main-column">
    <div class="section-card">
      <div class="voice-stage">
        <div id="bars"></div>
        <div class="voice-status-row">
          <span class="voice-status-text" id="voiceStatusText">Requesting microphone</span>
        </div>
        <span class="voice-activity-label" id="activityLabel">Allow access when the browser asks</span>
      </div>
    </div>

    <div class="section-card transcript-container">
      <div class="section-header">
        <span class="section-title">Live transcript</span>
      </div>
      <div class="transcript-box" id="transcriptBox">
        <div class="empty-state">The conversation will appear here.</div>
      </div>
    </div>
  </div>

  <div class="side-column">
    <div class="section-card" style="flex:1;">
      <div class="section-header">
        <span class="section-title">Active sessions</span>
        <span class="section-title" id="sessionCount">0</span>
      </div>
      <div class="session-list" id="sessionList">
        <div class="empty-state">No active sessions.</div>
      </div>
    </div>
    <div class="section-card">
      <p class="hint" style="border-top:none;margin:0;">
        Audio is captured and played here so echo cancellation works.
        Closing this window ends the microphone.
      </p>
    </div>
  </div>
</div>

<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;
  var OUTPUT_RATE = 24000;

  var barsEl = document.getElementById('bars');
  var statusBadge = document.getElementById('statusBadge');
  var statusText = document.getElementById('statusText');
  var voiceStatusText = document.getElementById('voiceStatusText');
  var activityLabel = document.getElementById('activityLabel');
  var transcriptBox = document.getElementById('transcriptBox');
  var sessionList = document.getElementById('sessionList');
  var sessionCount = document.getElementById('sessionCount');
  var btnMute = document.getElementById('btnMute');
  var btnStopAudio = document.getElementById('btnStopAudio');
  var btnHangUp = document.getElementById('btnHangUp');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var playCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;
  var muted = false;
  var playHead = 0;
  var activeSources = [];
  var turns = {};

  function setStatus(cls, text) {
    statusBadge.className = 'status-badge' + (cls ? ' ' + cls : '');
    statusText.textContent = text;
  }
  function setVoiceText(text) { voiceStatusText.textContent = text; }
  function setActivity(text) { activityLabel.textContent = text; }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 64 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(68, h)) + 'px';
    }
  }
  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

  // ---------- transcript ----------

  function clearEmpty(container) {
    var empty = container.querySelector('.empty-state');
    if (empty) empty.remove();
  }

  function classifyNotice(text, bubble) {
    if (text.indexOf('[Error]') === 0) bubble.classList.add('error');
    else if (text.indexOf('[Notice]') === 0 || text.indexOf('[Supervisor]') === 0) bubble.classList.add('notice');
    else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) bubble.classList.add('success');
  }

  function appendTranscript(role, text, turnId, isFinal) {
    if (turnId && turns[turnId]) {
      var existing = turns[turnId];
      if (text) existing.textContent += text;
      if (isFinal) {
        existing.classList.remove('streaming');
        delete turns[turnId];
      }
      transcriptBox.scrollTop = transcriptBox.scrollHeight;
      return;
    }
    if (!text) return;

    clearEmpty(transcriptBox);

    var row = document.createElement('div');
    row.className = 'message-row ' + role;

    var bubble = document.createElement('div');
    bubble.className = 'message-bubble ' + (role === 'tool' ? 'log' : role);
    classifyNotice(text, bubble);
    bubble.textContent = text;

    var time = document.createElement('span');
    time.className = 'message-time';
    var now = new Date();
    time.textContent = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);

    row.appendChild(bubble);
    row.appendChild(time);
    transcriptBox.appendChild(row);
    transcriptBox.scrollTop = transcriptBox.scrollHeight;

    if (turnId && !isFinal) {
      bubble.classList.add('streaming');
      turns[turnId] = bubble;
    }
  }

  function renderSessions(list) {
    sessionList.innerHTML = '';
    sessionCount.textContent = String(list.length);
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No active sessions.';
      sessionList.appendChild(empty);
      return;
    }
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var item = document.createElement('div');
      item.className = 'session-item';
      var title = document.createElement('div');
      title.className = 'session-title';
      title.textContent = s.title || s.id;
      var meta = document.createElement('div');
      meta.className = 'session-meta ' + (s.activity === 'busy' ? 'busy' : s.activity === 'idle' ? 'idle' : '');
      meta.textContent = (s.activity || 'unknown') + (s.worktree ? ' | ' + s.worktree : '');
      item.appendChild(title);
      item.appendChild(meta);
      sessionList.appendChild(item);
    }
  }

  // ---------- playback ----------

  function ensurePlayCtx() {
    if (!playCtx) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      playCtx = new Ctx({ sampleRate: OUTPUT_RATE });
    }
    if (playCtx.state === 'suspended') playCtx.resume();
    return playCtx;
  }

  function playPcmChunk(base64) {
    if (stopped) return;
    var ctx = ensurePlayCtx();
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var pcm = new Int16Array(bytes.buffer);
    if (!pcm.length) return;

    var buffer = ctx.createBuffer(1, pcm.length, OUTPUT_RATE);
    var channel = buffer.getChannelData(0);
    for (var j = 0; j < pcm.length; j++) channel[j] = pcm[j] / 32768;

    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    var now = ctx.currentTime;
    if (playHead < now) playHead = now + 0.03;
    src.start(playHead);
    playHead += buffer.duration;

    activeSources.push(src);
    src.onended = function () {
      var idx = activeSources.indexOf(src);
      if (idx !== -1) activeSources.splice(idx, 1);
      if (!activeSources.length) onPlaybackIdle();
    };
    onPlaybackBusy();
  }

  function stopPlayback() {
    for (var i = 0; i < activeSources.length; i++) {
      try { activeSources[i].stop(); } catch (e) {}
    }
    activeSources = [];
    playHead = 0;
    onPlaybackIdle();
  }

  function onPlaybackBusy() {
    document.body.classList.add('is-speaking');
    btnStopAudio.style.display = 'inline-flex';
    setStatus('speaking', 'Speaking');
    setVoiceText('Gemini is speaking');
    setActivity('Interrupt at any time by speaking');
  }

  function onPlaybackIdle() {
    document.body.classList.remove('is-speaking');
    btnStopAudio.style.display = 'none';
    if (stopped) return;
    if (muted) {
      setStatus('muted', 'Muted');
      setVoiceText('Microphone muted');
    } else {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
    }
    setActivity('Model: gemini-3.8-live | Standby');
  }

  // ---------- capture ----------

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

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
      setActivity('Model: gemini-3.8-live | Standby');
      btnMute.disabled = false;
      btnHangUp.disabled = false;
    };

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        return;
      }
      if (msg.type === 'audioChunk' && msg.data) { playPcmChunk(msg.data); return; }
      if (msg.type === 'interrupted') { stopPlayback(); return; }
      if (msg.type === 'transcript' && msg.data) {
        var t = msg.data;
        appendTranscript(t.role === 'user' ? 'user' : 'model', t.text || '', t.turnId, t.final === true);
        return;
      }
      if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
      if (msg.type === 'status') {
        if (msg.connected === false) { setStatus('', 'Disconnected'); }
        return;
      }
      if (msg.type === 'callEnded') {
        endCall('The call ended. This window will close.');
        return;
      }
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setStatus('', 'Disconnected');
      setVoiceText('Voice session closed');
      setActivity(event.reason || 'Reopen from the ChamberVoice panel');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setStatus('error', 'Connection error');
      setVoiceText('Could not reach the ChamberVoice service');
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
      setStatus('error', 'Unavailable');
      setVoiceText('Microphone unavailable');
      setActivity('This browser exposes no microphone API on this page');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      ensurePlayCtx();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route through a silent gain node so the graph runs without monitoring.
      var silent = audioCtx.createGain();
      silent.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        if (muted) { paint(0); return; }

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);

        if (!document.body.classList.contains('is-speaking')) paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        send({ type: 'audioInput', pcmBase64: toBase64Pcm16(downsample(input, inputRate)) });
      };

      sourceNode.connect(processor);
      processor.connect(silent);
      silent.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setStatus('error', 'Blocked');
      setVoiceText('Microphone blocked');
      if (name === 'NotAllowedError') {
        setActivity('Permission denied. Allow microphone access, then reload');
      } else if (name === 'NotFoundError') {
        setActivity('No microphone was found on this device');
      } else {
        setActivity(name + ': ' + ((err && err.message) || 'Microphone could not be opened'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    stopPlayback();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (playCtx) { try { playCtx.close(); } catch (e) {} playCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    btnMute.disabled = true;
    btnHangUp.disabled = true;
    btnStopAudio.style.display = 'none';
  }

  function endCall(reason) {
    teardown();
    setStatus('', 'Call ended');
    setVoiceText('Call ended');
    setActivity(reason || 'You can close this window');
    // The window opened itself for the call, so it closes with it. A window
    // the browser refuses to close still shows the ended state above.
    setTimeout(function () {
      try { window.close(); } catch (e) {}
    }, 900);
  }

  btnMute.addEventListener('click', function () {
    muted = !muted;
    document.body.classList.toggle('is-muted', muted);
    btnMute.textContent = muted ? 'Unmute' : 'Mute';
    btnMute.className = muted ? 'btn btn-primary' : 'btn';
    send({ type: 'control', action: 'mute', payload: { muted: muted } });
    if (!document.body.classList.contains('is-speaking')) {
      if (muted) { setStatus('muted', 'Muted'); setVoiceText('Microphone muted'); }
      else { setStatus('live', 'Listening'); setVoiceText('Listening for speech'); }
    }
    paint(0);
  });

  btnStopAudio.addEventListener('click', function () {
    stopPlayback();
    send({ type: 'control', action: 'interrupt' });
  });

  btnHangUp.addEventListener('click', function () {
    send({ type: 'control', action: 'disconnect' });
    endCall('You ended the call');
  });

  window.addEventListener('beforeunload', function () {
    send({ type: 'control', action: 'disconnect' });
    teardown();
  });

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
  listening = false;
  boundPort = null;
  /**
   * True only when the listener actually holds its port.
   *
   * The object exists whether or not the bind succeeded, so callers must ask
   * this before handing out a link. Minting a URL for a port nothing is
   * listening on sends the user to a proxy error instead of the voice window.
   */
  isListening() {
    return this.listening;
  }
  getBoundPort() {
    return this.boundPort;
  }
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
  /**
   * Push an event to every connected voice window.
   *
   * Playback belongs on the surface that owns the microphone: the browser's
   * echo canceller can only subtract audio played by the same page, so routing
   * Gemini's voice anywhere else feeds the speakers straight back into the mic.
   */
  broadcast(message) {
    if (!this.wss) return;
    const text = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket3.OPEN) {
        try {
          client.send(text);
        } catch {
        }
      }
    }
  }
  /**
   * End the call: tell the windows to close themselves, then revoke.
   * The notice goes first so the page can shut down cleanly rather than
   * treating the drop as a connection failure.
   */
  /**
   * End the call: tell the windows to close themselves, then drop the links.
   *
   * Tokens are revoked at once rather than on a timer, because a deferred
   * revoke would also invalidate a token minted for the next call if the user
   * reconnects quickly. Only the sockets open at this moment are closed, and
   * they are given a beat to deliver the notice so the page shuts down
   * cleanly instead of reporting a dropped connection.
   */
  endCall() {
    this.broadcast({ type: "callEnded" });
    this.tokens.revokeAll();
    const openNow = this.wss ? Array.from(this.wss.clients) : [];
    setTimeout(() => {
      for (const client of openNow) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }, 150);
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
          socket.send(JSON.stringify({
            type: "ready",
            ...this.options.buildHello?.() ?? {}
          }));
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
            return;
          }
          if (message.type === "control" && typeof message.action === "string") {
            const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
            this.options.onControl?.(message.action, payload);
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
      const onStartupError = (err) => {
        this.listening = false;
        reject(err);
      };
      this.server.on("error", onStartupError);
      this.server.listen(this.options.port, this.options.host ?? "0.0.0.0", () => {
        const address = this.server?.address();
        const actual = typeof address === "object" && address ? address.port : this.options.port;
        this.listening = true;
        this.boundPort = actual;
        this.server?.off("error", onStartupError);
        this.server?.on("error", () => {
          this.listening = false;
        });
        this.server?.on("close", () => {
          this.listening = false;
        });
        resolve(actual);
      });
    });
  }
  /**
   * Keep trying to take the port.
   *
   * A previous process can still hold it for a moment during a restart, and a
   * listener that lost that race stayed down until the next restart, sending
   * the user to a proxy error with no way back. Retrying recovers on its own.
   */
  async startWithRetry(options = {}) {
    const attempts = options.attempts ?? 12;
    const delayMs = options.delayMs ?? 5e3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.start();
      } catch (err) {
        const code = err?.code;
        await this.discardServer();
        if (attempt === attempts) {
          throw err;
        }
        console.error(
          `[ChamberVoice Service] Voice listener could not take port ${this.options.port} (${code || "error"}). Retry ${attempt} of ${attempts - 1} in ${Math.round(delayMs / 1e3)}s.`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return null;
  }
  /** Drop a half-built server so the next attempt starts clean. */
  discardServer() {
    return new Promise((resolve) => {
      this.listening = false;
      if (this.wss) {
        try {
          this.wss.close();
        } catch {
        }
        this.wss = null;
      }
      if (this.server) {
        const server = this.server;
        this.server = null;
        server.removeAllListeners();
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
        return;
      }
      resolve();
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
  :root {
    color-scheme: dark;
    --bg: #0b0f17;
    --surf: #121824;
    --surf-muted: #182030;
    --surf-subtle: #1e293b;
    --border-col: #202a3c;
    --border-subtle: rgba(255, 255, 255, 0.07);
    --txt: #f1f5f9;
    --txt-muted: #94a3b8;
    --txt-faint: rgba(255, 255, 255, 0.35);
    --prim: #3b82f6;
    --prim-fg: #ffffff;
    --succ: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --rad: 6px;
    --font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono-family: ui-monospace, "SF Mono", monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--txt);
    font-family: var(--font-family);
    font-size: 13px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .top-toolbar {
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 10px 14px;
    background: var(--surf); border-bottom: 1px solid var(--border-col);
    flex-shrink: 0;
  }
  .toolbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .brand { font-size: 13px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }
  .status-badge {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 9px; border-radius: 999px;
    background: var(--surf-muted); border: 1px solid var(--border-col);
    font-size: 11px; color: var(--txt-muted); white-space: nowrap;
  }
  .status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--txt-faint); flex-shrink: 0; }
  .status-badge.live .status-dot { background: var(--succ); box-shadow: 0 0 0 3px rgba(16,185,129,0.15); }
  .status-badge.live { color: var(--succ); }
  .status-badge.speaking .status-dot { background: var(--prim); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
  .status-badge.speaking { color: var(--prim); }
  .status-badge.error .status-dot { background: var(--err); }
  .status-badge.error { color: var(--err); }
  .status-badge.muted .status-dot { background: var(--warn); }
  .status-badge.muted { color: var(--warn); }
  .status-badge.cost-badge {
    background: rgba(59, 130, 246, 0.08);
    border: 1px solid rgba(59, 130, 246, 0.25);
    color: #93c5fd;
    font-family: var(--mono-family);
    font-weight: 600;
  }

  .toolbar-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    padding: 9px 18px; font-family: inherit; font-size: 13.5px; font-weight: 600;
    color: var(--txt); background: var(--surf-muted);
    border: 1px solid var(--border-col); border-radius: var(--rad);
    cursor: pointer; white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease, filter 120ms ease;
  }
  .btn:hover:not(:disabled) { background: var(--surf-subtle); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn svg { width: 15px; height: 15px; flex-shrink: 0; }
  .btn-primary { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--prim); }
  .btn-danger { background: var(--err); border-color: var(--err); color: #fff; }
  .btn-danger:hover:not(:disabled) { filter: brightness(1.08); background: var(--err); }
  .btn-warn { background: var(--warn); border-color: var(--warn); color: #1a1205; }
  .btn-warn:hover:not(:disabled) { filter: brightness(1.08); background: var(--warn); }

  .content-container {
    flex: 1; display: grid; grid-template-columns: 1fr 260px;
    gap: 12px; padding: 12px; min-height: 0;
  }
  @media (max-width: 720px) {
    .content-container { grid-template-columns: 1fr; }
    .side-column { display: none; }
  }

  .main-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .side-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }

  .section-card {
    background: var(--surf); border: 1px solid var(--border-col);
    border-radius: var(--rad); overflow: hidden;
    display: flex; flex-direction: column; min-height: 0;
  }
  .section-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 12px; border-bottom: 1px solid var(--border-subtle); flex-shrink: 0;
  }
  .section-title {
    font-size: 11px; font-weight: 600; text-transform: uppercase;
    letter-spacing: 0.06em; color: var(--txt-muted);
  }

  .voice-stage { padding: 18px 14px 14px; flex-shrink: 0; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 72px; margin-bottom: 14px;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: var(--prim); opacity: 0.85; transition: height 70ms linear;
  }
  body.is-speaking #bars i { background: var(--succ); }
  body.is-muted #bars i { background: var(--txt-faint); }
  .voice-status-row { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .voice-status-text { font-size: 12.5px; font-weight: 500; text-align: center; }
  .voice-activity-label {
    display: block; margin-top: 5px; font-size: 11px;
    color: var(--txt-faint); text-align: center; font-family: var(--mono-family);
  }

  .transcript-container { flex: 1; min-height: 0; }
  .transcript-box {
    flex: 1; overflow-y: auto; padding: 10px 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .message-row { display: flex; flex-direction: column; gap: 2px; }
  .message-row.user { align-items: flex-end; }
  .message-bubble {
    max-width: 88%; padding: 7px 10px; border-radius: var(--rad);
    font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
  }
  .message-bubble.user { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .message-bubble.log {
    background: transparent; border: none; padding: 2px 0;
    color: var(--txt-muted); font-size: 11.5px; font-family: var(--mono-family);
  }
  .message-bubble.notice { color: var(--txt-muted); }
  .message-bubble.success { color: var(--succ); }
  .message-bubble.error { color: var(--err); }
  .message-bubble.streaming::after {
    content: ''; display: inline-block; width: 6px; height: 12px;
    margin-left: 3px; vertical-align: -2px; background: currentColor;
    opacity: 0.5; animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink { to { visibility: hidden; } }
  .message-time { font-size: 10px; color: var(--txt-faint); padding: 0 2px; }
  .empty-state {
    margin: auto; text-align: center; color: var(--txt-faint);
    font-size: 12px; padding: 20px;
  }

  .session-list { overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 7px; }
  .session-item {
    padding: 9px 10px; border-radius: var(--rad);
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--txt-faint);
  }
  .session-item.a-running { border-left-color: var(--succ); }
  .session-item.a-idle { border-left-color: var(--prim); }
  .session-item.a-waiting-permission,
  .session-item.a-waiting-question { border-left-color: var(--warn); background: rgba(245,158,11,0.06); }
  .session-item.a-retrying { border-left-color: var(--err); }
  .session-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .session-title {
    font-size: 12.5px; font-weight: 600; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-duration {
    font-size: 11px; font-weight: 600; color: var(--txt-muted);
    font-family: var(--mono-family); flex-shrink: 0;
  }
  .session-duration.busy { color: var(--succ); }
  .session-duration.waiting { color: var(--warn); }
  .session-rows { display: flex; flex-direction: column; gap: 2px; margin-top: 5px; }
  .session-field { display: flex; gap: 6px; font-size: 10.5px; line-height: 1.45; min-width: 0; }
  .session-field-label {
    color: var(--txt-faint); flex-shrink: 0; width: 58px;
    text-transform: uppercase; letter-spacing: 0.04em; font-size: 9.5px; padding-top: 1px;
  }
  .session-field-value {
    color: var(--txt-muted); font-family: var(--mono-family);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-field-value.outcome-completed { color: var(--succ); }
  .session-field-value.outcome-failed { color: var(--err); }
  .session-field-value.waiting-permission,
  .session-field-value.waiting-question { color: var(--warn); }

  .tool-list { display: flex; flex-wrap: wrap; gap: 5px; padding: 9px; }
  .tool-chip {
    font-size: 10px; font-family: var(--mono-family);
    color: var(--txt-muted); background: var(--surf-muted);
    border: 1px solid var(--border-subtle); border-radius: 999px;
    padding: 3px 9px;
  }

  .hint {
    padding: 9px 12px; font-size: 11px; color: var(--txt-faint);
    line-height: 1.55; border-top: 1px solid var(--border-subtle);
  }
  .transcript-box::-webkit-scrollbar, .session-list::-webkit-scrollbar { width: 8px; }
  .transcript-box::-webkit-scrollbar-thumb, .session-list::-webkit-scrollbar-thumb {
    background: var(--surf-subtle); border-radius: 4px;
  }
</style>
</head>
<body>

<div class="top-toolbar">
  <div class="toolbar-left">
    <span class="brand">ChamberVoice Live</span>
    <div class="status-badge" id="statusBadge">
      <span class="status-dot"></span>
      <span id="statusText">Starting</span>
    </div>
    <div class="status-badge cost-badge" id="costBadge" style="display:none;" title="Estimated session cost">
      <span id="costBadgeValue">$0.0000</span>
    </div>
  </div>
  <div class="toolbar-actions">
    <button class="btn" id="btnMute" disabled>Mute</button>
    <button class="btn btn-warn" id="btnStopAudio" style="display:none;">Stop audio</button>
    <button class="btn btn-danger" id="btnHangUp" disabled>Hang up</button>
  </div>
</div>

<div class="content-container">
  <div class="main-column">
    <div class="section-card">
      <div class="voice-stage">
        <div id="bars"></div>
        <div class="voice-status-row">
          <span class="voice-status-text" id="voiceStatusText">Requesting microphone</span>
        </div>
        <span class="voice-activity-label" id="activityLabel">Allow access when the browser asks</span>
        <div id="voiceCostHud" style="display:flex;align-items:center;justify-content:space-between;width:100%;margin-top:10px;padding:7px 12px;background:var(--surf-muted);border:1px solid var(--border-col);border-radius:var(--rad);font-size:11px;">
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Cost: </span>
            <span id="winCostTotal" style="font-family:var(--mono-family);font-weight:600;color:#60a5fa;">$0.0000</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Audio: </span>
            <span id="winAudioTokens" style="font-family:var(--mono-family);font-weight:500;">0 / 0</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Text: </span>
            <span id="winTextTokens" style="font-family:var(--mono-family);font-weight:500;">0 / 0</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Tokens: </span>
            <span id="winTotalTokens" style="font-family:var(--mono-family);font-weight:600;">0</span>
          </div>
        </div>
      </div>
    </div>

    <div class="section-card transcript-container">
      <div class="section-header">
        <span class="section-title">Live transcript</span>
      </div>
      <div class="transcript-box" id="transcriptBox">
        <div class="empty-state">The conversation will appear here.</div>
      </div>
    </div>
  </div>

  <div class="side-column">
    <div class="section-card" style="flex:1;">
      <div class="section-header">
        <span class="section-title">Active sessions</span>
        <span class="section-title" id="sessionCount">0</span>
      </div>
      <div class="session-list" id="sessionList">
        <div class="empty-state">No active sessions.</div>
      </div>
    </div>
    <div class="section-card">
      <div class="section-header">
        <span class="section-title">Voice tools</span>
      </div>
      <div class="tool-list" id="toolList"></div>
    </div>
    <div class="section-card">
      <p class="hint" style="border-top:none;margin:0;">
        Audio is captured and played here so echo cancellation works.
        Closing this window ends the microphone.
      </p>
    </div>
  </div>
</div>

<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;
  var OUTPUT_RATE = 24000;

  var barsEl = document.getElementById('bars');
  var statusBadge = document.getElementById('statusBadge');
  var statusText = document.getElementById('statusText');
  var voiceStatusText = document.getElementById('voiceStatusText');
  var activityLabel = document.getElementById('activityLabel');
  var transcriptBox = document.getElementById('transcriptBox');
  var sessionList = document.getElementById('sessionList');
  var sessionCount = document.getElementById('sessionCount');
  var btnMute = document.getElementById('btnMute');
  var btnStopAudio = document.getElementById('btnStopAudio');
  var btnHangUp = document.getElementById('btnHangUp');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var playCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;
  var muted = false;
  var playHead = 0;
  var activeSources = [];
  var turns = {};

  function setStatus(cls, text) {
    statusBadge.className = 'status-badge' + (cls ? ' ' + cls : '');
    statusText.textContent = text;
  }
  function setVoiceText(text) { voiceStatusText.textContent = text; }
  function setActivity(text) { activityLabel.textContent = text; }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 64 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(68, h)) + 'px';
    }
  }
  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

  // ---------- transcript ----------

  function clearEmpty(container) {
    var empty = container.querySelector('.empty-state');
    if (empty) empty.remove();
  }

  function classifyNotice(text, bubble) {
    if (text.indexOf('[Error]') === 0) bubble.classList.add('error');
    else if (text.indexOf('[Notice]') === 0 || text.indexOf('[Supervisor]') === 0) bubble.classList.add('notice');
    else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) bubble.classList.add('success');
  }

  function appendTranscript(role, text, turnId, isFinal) {
    if (turnId && turns[turnId]) {
      var existing = turns[turnId];
      if (text) existing.textContent += text;
      if (isFinal) {
        existing.classList.remove('streaming');
        delete turns[turnId];
      }
      transcriptBox.scrollTop = transcriptBox.scrollHeight;
      return;
    }
    if (!text) return;

    clearEmpty(transcriptBox);

    var row = document.createElement('div');
    row.className = 'message-row ' + role;

    var bubble = document.createElement('div');
    bubble.className = 'message-bubble ' + (role === 'tool' ? 'log' : role);
    classifyNotice(text, bubble);
    bubble.textContent = text;

    var time = document.createElement('span');
    time.className = 'message-time';
    var now = new Date();
    time.textContent = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);

    row.appendChild(bubble);
    row.appendChild(time);
    transcriptBox.appendChild(row);
    transcriptBox.scrollTop = transcriptBox.scrollHeight;

    if (turnId && !isFinal) {
      bubble.classList.add('streaming');
      turns[turnId] = bubble;
    }
  }

  function formatDuration(ms) {
    if (ms === null || ms === undefined || isNaN(ms)) return null;
    var totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) return 'just now';
    var minutes = Math.floor(totalSeconds / 60);
    if (minutes < 60) return minutes + ' min';
    var hours = Math.floor(minutes / 60);
    var remMinutes = minutes % 60;
    if (hours < 24) return remMinutes > 0 ? hours + 'h ' + remMinutes + 'm' : hours + 'h';
    var days = Math.floor(hours / 24);
    return days + 'd' + (hours % 24 > 0 ? ' ' + (hours % 24) + 'h' : '');
  }

  function fieldRow(label, value, valueClass) {
    var row = document.createElement('div');
    row.className = 'session-field';
    var labelEl = document.createElement('span');
    labelEl.className = 'session-field-label';
    labelEl.textContent = label;
    var valueEl = document.createElement('span');
    valueEl.className = 'session-field-value' + (valueClass ? ' ' + valueClass : '');
    valueEl.textContent = value;
    valueEl.title = value;
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    return row;
  }

  function summaryFor(s) {
    // The wording mirrors what the voice agent is taught to interpret:
    // busy means working now, idle means finished and quiet.
    if (s.activity === 'busy' || s.activity === 'running') {
      return { label: 'working', detail: 'active now', cls: 'busy' };
    }
    if (s.activity === 'waiting-permission' || s.activity === 'waiting-question') {
      return { label: 'needs you', detail: '', cls: 'waiting' };
    }
    if (s.idleMs !== null && s.idleMs !== undefined) {
      return { label: formatDuration(s.idleMs), detail: 'idle', cls: '' };
    }
    return { label: s.activity || 'unknown', detail: '', cls: '' };
  }

  function renderSessions(list) {
    sessionList.innerHTML = '';
    sessionCount.textContent = String(list.length);
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No active sessions.';
      sessionList.appendChild(empty);
      return;
    }
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var item = document.createElement('div');
      var activity = s.activity || 'unknown';
      item.className = 'session-item a-' + String(activity).replace(/[^a-z-]/gi, '');

      var top = document.createElement('div');
      top.className = 'session-top';
      var title = document.createElement('div');
      title.className = 'session-title';
      title.textContent = s.title || s.id;
      title.title = s.title || s.id;
      var duration = document.createElement('span');
      var sum = summaryFor(s);
      duration.className = 'session-duration ' + sum.cls;
      duration.textContent = sum.label;
      top.appendChild(title);
      top.appendChild(duration);
      item.appendChild(top);

      var rows = document.createElement('div');
      rows.className = 'session-rows';
      rows.appendChild(fieldRow('State', activity + (sum.detail ? ' (' + sum.detail + ')' : ''),
        String(activity).indexOf('waiting') === 0 ? 'waiting-' + activity : ''));
      if (s.idleMs !== null && s.idleMs !== undefined && sum.cls !== 'busy') {
        rows.appendChild(fieldRow('Idle', formatDuration(s.idleMs)));
      }
      if (s.createdAgoMs !== null && s.createdAgoMs !== undefined) {
        rows.appendChild(fieldRow('Created', formatDuration(s.createdAgoMs) + ' ago'));
      }
      if (s.worktree) {
        rows.appendChild(fieldRow('Worktree', s.worktree));
      }
      if (s.outcome) {
        rows.appendChild(fieldRow('Last run', s.outcome, 'outcome-' + s.outcome));
      }
      item.appendChild(rows);
      sessionList.appendChild(item);
    }
  }

  function renderTools(names) {
    var list = document.getElementById('toolList');
    if (!list) return;
    list.innerHTML = '';
    if (!names || !names.length) return;
    for (var i = 0; i < names.length; i++) {
      var chip = document.createElement('span');
      chip.className = 'tool-chip';
      chip.textContent = names[i];
      list.appendChild(chip);
    }
  }

  // ---------- playback ----------

  function ensurePlayCtx() {
    if (!playCtx) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      playCtx = new Ctx({ sampleRate: OUTPUT_RATE });
    }
    if (playCtx.state === 'suspended') playCtx.resume();
    return playCtx;
  }

  function playPcmChunk(base64) {
    if (stopped) return;
    var ctx = ensurePlayCtx();
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var pcm = new Int16Array(bytes.buffer);
    if (!pcm.length) return;

    var buffer = ctx.createBuffer(1, pcm.length, OUTPUT_RATE);
    var channel = buffer.getChannelData(0);
    for (var j = 0; j < pcm.length; j++) channel[j] = pcm[j] / 32768;

    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    var now = ctx.currentTime;
    if (playHead < now) playHead = now + 0.03;
    src.start(playHead);
    playHead += buffer.duration;

    activeSources.push(src);
    src.onended = function () {
      var idx = activeSources.indexOf(src);
      if (idx !== -1) activeSources.splice(idx, 1);
      if (!activeSources.length) onPlaybackIdle();
    };
    onPlaybackBusy();
  }

  function stopPlayback() {
    for (var i = 0; i < activeSources.length; i++) {
      try { activeSources[i].stop(); } catch (e) {}
    }
    activeSources = [];
    playHead = 0;
    onPlaybackIdle();
  }

  function onPlaybackBusy() {
    document.body.classList.add('is-speaking');
    btnStopAudio.style.display = 'inline-flex';
    setStatus('speaking', 'Speaking');
    setVoiceText('Gemini is speaking');
    setActivity('Interrupt at any time by speaking');
  }

  function onPlaybackIdle() {
    document.body.classList.remove('is-speaking');
    btnStopAudio.style.display = 'none';
    if (stopped) return;
    if (muted) {
      setStatus('muted', 'Muted');
      setVoiceText('Microphone muted');
    } else {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
    }
    setActivity('Model: gemini-3.8-live | Standby');
  }

  // ---------- capture ----------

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

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
      setActivity('Model: gemini-3.8-live | Standby');
      btnMute.disabled = false;
      btnHangUp.disabled = false;
    };

    function formatCompact(num) {
      if (!num || num <= 0) return '0';
      if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/.0$/, '') + 'M';
      if (num >= 1000) return (num / 1000).toFixed(1).replace(/.0$/, '') + 'k';
      return String(num);
    }

    function updateCostAndUsage(costData, usageData) {
      if (costData) {
        var text = (costData.formatted && costData.formatted.total) || (typeof costData.totalCost === 'number' ? '$' + costData.totalCost.toFixed(4) : '');
        if (text) {
          var badge = document.getElementById('costBadge');
          var badgeVal = document.getElementById('costBadgeValue');
          if (badge && badgeVal) {
            badgeVal.textContent = text;
            badge.style.display = 'inline-flex';
          }
          var winCost = document.getElementById('winCostTotal');
          if (winCost) winCost.textContent = text;
        }
      }
      if (usageData) {
        var audioIn = usageData.inputAudioTokens || 0;
        var audioOut = usageData.outputAudioTokens || 0;
        var textTokens = (usageData.inputTextTokens || 0) + (usageData.outputTextTokens || 0);
        var thinkTokens = usageData.thoughtsTokens || 0;
        var totalTokens = usageData.totalTokens || ((usageData.promptTokens || 0) + (usageData.candidatesTokens || 0));

        var elAudio = document.getElementById('winAudioTokens');
        if (elAudio) elAudio.textContent = formatCompact(audioIn) + ' / ' + formatCompact(audioOut);
        var elText = document.getElementById('winTextTokens');
        if (elText) elText.textContent = formatCompact(textTokens) + ' / ' + formatCompact(thinkTokens);
        var elTotal = document.getElementById('winTotalTokens');
        if (elTotal) elTotal.textContent = formatCompact(totalTokens);
      }
    }

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        if (Array.isArray(msg.tools)) renderTools(msg.tools);
        if (msg.cost || msg.usage) updateCostAndUsage(msg.cost, msg.usage);
        return;
      }
      if (msg.type === 'cost' || msg.type === 'usage') {
        if (msg.cost || msg.usage) updateCostAndUsage(msg.cost, msg.usage);
        return;
      }
      if (msg.type === 'audioChunk' && msg.data) { playPcmChunk(msg.data); return; }
      if (msg.type === 'interrupted') { stopPlayback(); return; }
      if (msg.type === 'transcript' && msg.data) {
        var t = msg.data;
        appendTranscript(t.role === 'user' ? 'user' : 'model', t.text || '', t.turnId, t.final === true);
        return;
      }
      if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
      if (msg.type === 'status') {
        if (msg.connected === false) { setStatus('', 'Disconnected'); }
        return;
      }
      if (msg.type === 'callEnded') {
        endCall('The call ended. This window will close.');
        return;
      }
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setStatus('', 'Disconnected');
      setVoiceText('Voice session closed');
      setActivity(event.reason || 'Reopen from the ChamberVoice panel');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setStatus('error', 'Connection error');
      setVoiceText('Could not reach the ChamberVoice service');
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
      setStatus('error', 'Unavailable');
      setVoiceText('Microphone unavailable');
      setActivity('This browser exposes no microphone API on this page');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      ensurePlayCtx();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route through a silent gain node so the graph runs without monitoring.
      var silent = audioCtx.createGain();
      silent.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        if (muted) { paint(0); return; }

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);

        if (!document.body.classList.contains('is-speaking')) paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        send({ type: 'audioInput', pcmBase64: toBase64Pcm16(downsample(input, inputRate)) });
      };

      sourceNode.connect(processor);
      processor.connect(silent);
      silent.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setStatus('error', 'Blocked');
      setVoiceText('Microphone blocked');
      if (name === 'NotAllowedError') {
        setActivity('Permission denied. Allow microphone access, then reload');
      } else if (name === 'NotFoundError') {
        setActivity('No microphone was found on this device');
      } else {
        setActivity(name + ': ' + ((err && err.message) || 'Microphone could not be opened'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    stopPlayback();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (playCtx) { try { playCtx.close(); } catch (e) {} playCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    btnMute.disabled = true;
    btnHangUp.disabled = true;
    btnStopAudio.style.display = 'none';
  }

  function endCall(reason) {
    teardown();
    setStatus('', 'Call ended');
    setVoiceText('Call ended');
    setActivity(reason || 'You can close this window');
    // The window opened itself for the call, so it closes with it. A window
    // the browser refuses to close still shows the ended state above.
    setTimeout(function () {
      try { window.close(); } catch (e) {}
    }, 900);
  }

  btnMute.addEventListener('click', function () {
    muted = !muted;
    document.body.classList.toggle('is-muted', muted);
    btnMute.textContent = muted ? 'Unmute' : 'Mute';
    btnMute.className = muted ? 'btn btn-primary' : 'btn';
    send({ type: 'control', action: 'mute', payload: { muted: muted } });
    if (!document.body.classList.contains('is-speaking')) {
      if (muted) { setStatus('muted', 'Muted'); setVoiceText('Microphone muted'); }
      else { setStatus('live', 'Listening'); setVoiceText('Listening for speech'); }
    }
    paint(0);
  });

  btnStopAudio.addEventListener('click', function () {
    stopPlayback();
    send({ type: 'control', action: 'interrupt' });
  });

  btnHangUp.addEventListener('click', function () {
    send({ type: 'control', action: 'disconnect' });
    endCall('You ended the call');
  });

  window.addEventListener('beforeunload', function () {
    send({ type: 'control', action: 'disconnect' });
    teardown();
  });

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
    systemPrompt: config.systemPromptContext,
    taskboardEnabled: config.taskboardEnabled
  });
  const server = new ChamberVoiceServer(config);
  server.setGeminiSession(geminiSession);
  const liveServer = new ChamberVoiceLiveServer({
    port: config.livePort,
    onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
    onLinkChange: (linked) => server.handleLiveLinkChange(linked),
    onControl: (action, payload) => server.handleLiveControl(action, payload),
    buildHello: () => server.buildLiveHello()
  });
  server.setLiveServer(liveServer);
  try {
    const boundPort = await server.start();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);
    void liveServer.startWithRetry().then((livePort) => {
      console.log(`[ChamberVoice Service] Voice window listener on 0.0.0.0:${livePort}`);
      if (config.livePublicOrigin) {
        console.log(`[ChamberVoice Service] Voice window origin: ${config.livePublicOrigin}/live`);
      } else {
        console.log("[ChamberVoice Service] No public voice origin configured. Set live_origin in extension storage to enable the microphone window.");
      }
    }).catch((liveErr) => {
      console.error("[ChamberVoice Service] Voice listener gave up on the port:", liveErr?.message || liveErr);
    });
    if (config.geminiApiKey) {
      console.log(`[ChamberVoice Service] Gemini API key found. Idle until the panel requests a connection (${config.model}).`);
    } else {
      console.log("[ChamberVoice Service] Waiting for Gemini API key configuration from panel...");
    }
  } catch (err) {
    console.error("[ChamberVoice Service] Fatal error starting server:", err);
    process.exit(1);
  }
  const liveSessionTicker = setInterval(() => {
    if (liveServer.isLinked()) {
      server.pushSessionsToLive();
    }
  }, 3e4);
  const shutdown = async (signal) => {
    clearInterval(liveSessionTicker);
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
  ChamberVoiceLogger,
  ChamberVoiceServer,
  DEFAULT_LIVE_PORT,
  DEFAULT_MODEL_PRICING,
  GeminiLiveSession,
  HostClient,
  HostClientError,
  LOG_MAX_BYTES,
  LOG_MAX_FILES,
  LiveCostTracker,
  LiveSessionTokens2 as LiveSessionTokens,
  PRICING_SCHEDULE,
  REDACTED,
  ROSTER_LIMIT,
  ToolExecutor,
  UI_ACTIONS,
  buildRoster,
  calculateLiveSessionCost,
  formatUsd,
  getLogger,
  loadInitialConfig,
  renderLivePage2 as renderLivePage,
  renderRosterForPrompt,
  resolveDataDir2 as resolveDataDir,
  resolveHostOrigin,
  resolveHostPassword,
  resolveLivePort,
  resolveLivePublicOrigin,
  resolvePricing,
  resolveProjectDirectory,
  rosterEntryForTool,
  sanitizeLogValue,
  searchRoster,
  setLogger,
  worktreeLabel
};
