// service/taskboard.ts
import fs2 from "node:fs";
import path2 from "node:path";

// service/tools.js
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

// service/taskboard.ts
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
export {
  TASKBOARD_TOOL_DECLARATION,
  TaskboardReader,
  buildLiveSystemPrompt,
  getToolDeclarations,
  isTaskboardInstalled
};
