// service/config.ts
import fs2 from "node:fs";
import path2 from "node:path";
import os from "node:os";

// service/taskboard.ts
import fs from "node:fs";
import path from "node:path";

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
    name: "create_session",
    description: "Creates a new autonomous coding agent session. Can create in an isolated git worktree branch, or in the project root if branch_name is omitted.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The task instructions for the coding agent to execute"
        },
        branch_name: {
          type: "string",
          description: "Optional branch/worktree name for an isolated worktree. Omit to start in the project root."
        },
        base_branch: {
          type: "string",
          description: "Optional base git branch to branch off, defaults to main/master"
        },
        project_id: {
          type: "string",
          description: "Optional project ID; defaults to the current active project"
        }
      },
      required: ["prompt"]
    }
  },
  {
    name: "openchamber",
    description: "Control OpenChamber projects and sessions on the user's behalf. Supported actions: projects.list, session.list, session.create, session.send, session.status, session.messages, session.question, session.answer, session.permission.approve, session.permission.deny, session.auto_accept.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "The OpenChamber action to perform",
          enum: [
            "projects.list",
            "session.list",
            "session.create",
            "session.send",
            "session.status",
            "session.messages",
            "session.question",
            "session.answer",
            "session.permission.approve",
            "session.permission.deny",
            "session.auto_accept"
          ]
        },
        parameters: {
          type: "object",
          description: "Inputs for the action",
          properties: {
            projectId: { type: "string", description: "Configured project ID" },
            directory: { type: "string", description: "Target directory" },
            sessionId: { type: "string", description: "Target session ID" },
            prompt: { type: "string", description: "Task prompt or message" },
            worktree: { type: "string", description: "Branch name for new worktree. Omit for root project session." },
            base_branch: { type: "string", description: "Base git branch for worktree" },
            limit: { type: "number", description: "Maximum items to return" },
            text: { type: "string", description: "Message text to send" },
            agent: { type: "string", description: "Agent name (defaults to build)" },
            model: { type: "string", description: "Model identifier" },
            requestId: { type: "string", description: "Pending question or permission request ID, when known" },
            answer: { type: "string", description: "The user's spoken answer for a pending question" },
            scope: {
              type: "string",
              description: 'Permission approval scope: "once" (default) or "always" (enables auto-accept)',
              enum: ["once", "always"]
            },
            enabled: {
              type: "boolean",
              description: "true to enable auto-accept permissions mode; false to disable"
            },
            delivery: {
              type: "string",
              description: 'Delivery mode for session.send: "immediate" (deliver now) or "pending" (queue until agent is idle). Defaults to "immediate".',
              enum: ["immediate", "pending"]
            }
          }
        }
      },
      required: ["action"]
    }
  },
  {
    name: "get_pending_question",
    description: "Reads the question an agent session is blocked on, including every choice and its description. Call this whenever a session is waiting-question before telling the user to open OpenChamber.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session that is waiting for an answer"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "answer_session_question",
    description: "Submits the user's chosen answer to the pending question blocking an agent session, so the agent continues without anyone opening OpenChamber. For bundled questions (multiple questions asked together), all questions in the bundle must be answered; partial submissions are rejected. Pass answers: [choice1, choice2, ...] containing answers for every question in order.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session that is waiting for an answer"
        },
        answer: {
          type: "string",
          description: "The user's chosen option label, or their own answer when the question allows one (for single-question requests)"
        },
        answers: {
          type: "array",
          description: "Required when the request is a bundle of multiple questions: a list of chosen answers in order corresponding to each question in the bundle, or multiple selected choices for a multi-select question",
          items: {
            type: "string",
            description: "Answer choice or label for a question"
          }
        },
        request_id: {
          type: "string",
          description: "Optional pending question request ID from get_pending_question; looked up automatically when omitted"
        }
      },
      required: ["session_id"]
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
        },
        delivery: {
          type: "string",
          description: 'Delivery mode: "immediate" sends into the turn right now (steering or replying); "pending" queues the message to be sent automatically the moment the agent finishes its current work and becomes idle. Defaults to "immediate".',
          enum: ["immediate", "pending"]
        }
      },
      required: ["session_id", "text"]
    }
  },
  {
    name: "approve_permission",
    description: "Approve a pending permission request for an agent session directly over voice so work continues without manual desktop interaction",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID that is waiting for permission approval"
        },
        request_id: {
          type: "string",
          description: "Optional permission request ID; automatically detected if omitted"
        },
        scope: {
          type: "string",
          description: 'Approval scope: "once" (approve this request, default) or "always" (approve this and enable auto-accept for the session)',
          enum: ["once", "always"]
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "deny_permission",
    description: "Deny or reject a pending permission request for an agent session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID that is waiting for permission approval"
        },
        request_id: {
          type: "string",
          description: "Optional permission request ID; automatically detected if omitted"
        },
        reason: {
          type: "string",
          description: "Optional reason for denying the permission"
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "set_session_auto_accept",
    description: "Configure auto-accept permissions mode for an agent session so future permissions are automatically approved without blocking",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to configure"
        },
        enabled: {
          type: "boolean",
          description: "true to enable auto-accepting permissions for this session, false to disable"
        }
      },
      required: ["session_id", "enabled"]
    }
  },
  {
    name: "get_session_auto_accept",
    description: "Check whether auto-accept permissions mode is currently enabled for an agent session",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to inspect"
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
  },
  {
    // The live roster is capped so it stays cheap on every turn. Search is what
    // makes that cap safe: everything outside the window is still reachable,
    // so the limit costs recall rather than capability.
    name: "search_sessions",
    description: "Searches every session in the project, including ones outside the live roster. Use when the user mentions a session that is not in your current view, or asks for all sessions in a particular state.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Text to match against session titles, e.g. "auth" or "mobile"'
        },
        state: {
          type: "string",
          description: "Filter by state: working, blocked (needs the user), idle, or all",
          enum: ["all", "working", "blocked", "idle"]
        },
        worktree: {
          type: "string",
          description: "Only sessions in this worktree name"
        },
        limit: {
          type: "number",
          description: "Maximum results to return, default 25"
        }
      }
    }
  },
  {
    name: "read_session_messages",
    description: "Reads the recent conversation in a session so you can summarise what an agent has been doing or what it last said. Prefer a small limit: the result is spoken aloud.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session to read"
        },
        limit: {
          type: "number",
          description: "How many recent messages to read, 1 to 20. Defaults to 6."
        }
      },
      required: ["session_id"]
    }
  },
  {
    name: "enter_standby",
    description: "Put the voice call into standby: the microphone stops listening, so room speech and side conversations trigger nothing, while the call stays connected. Use this when the developer is finished for now and wants to wait for running sessions. A session finishing, asking a question, needing permission, or erroring wakes the call automatically. Prefer this over hanging up while work is still running.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Short note on why the call is going idle, shown to the developer."
        }
      }
    }
  },
  {
    name: "resume_standby",
    description: "Leave standby and start listening to the developer again. Only needed to come back before a session event wakes the call.",
    parameters: {
      type: "object",
      properties: {}
    }
  }
];

// shared/model.ts
var DEFAULT_GEMINI_MODEL = "models/gemini-3.8-live";
function normalizeGeminiModel(raw) {
  if (typeof raw !== "string") return DEFAULT_GEMINI_MODEL;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return DEFAULT_GEMINI_MODEL;
  return trimmed.startsWith("models/") ? trimmed : `models/${trimmed}`;
}
function modelDisplayName(model) {
  return normalizeGeminiModel(model).replace(/^models\//, "");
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
  const baseToolsList = `- openchamber(action, parameters): Unified control tool for OpenChamber projects and agent sessions.
  * action: 'projects.list' \u2014 Call this when the developer asks what projects are available or wants to switch projects.
  * action: 'session.list' (directory, limit) \u2014 List recent sessions in the project with live statuses.
  * action: 'session.create' (prompt, worktree, projectId, directory) \u2014 Create and launch an autonomous coding agent. If worktree (branch name) is provided, creates an isolated git worktree branch. If omitted, starts in the project root.
  * action: 'session.send' (sessionId, prompt/text, delivery) \u2014 Send guidance or instructions to an agent. Set delivery: 'immediate' (default) to steer into the active turn right now, or delivery: 'pending' to queue the message until the agent finishes what it is doing and goes idle.
  * action: 'session.status' (sessionId) \u2014 Check the live progress and blockers of a specific session.
  * action: 'session.messages' (sessionId, limit) \u2014 Read recent chat messages from a session to summarize what an agent did.
  * action: 'session.question' (sessionId) \u2014 Inspect the pending question, header, and candidate options for a blocked session.
  * action: 'session.answer' (sessionId, answer) \u2014 Submit the user's spoken answer to resolve a pending question.
  * action: 'session.permission.approve' (sessionId, scope) \u2014 Approve a pending permission request.
  * action: 'session.permission.deny' (sessionId) \u2014 Deny or reject a pending permission request.
  * action: 'session.auto_accept' (sessionId, enabled) \u2014 Enable or disable auto-accepting permissions for a session.
- get_pending_question(session_id): Inspects the pending question, header, candidate choices, and descriptions for an agent session waiting on user input.
- answer_session_question(session_id, answer, request_id): Submits the developer's decision or answer to unblock a session in waiting-question directly over voice without desktop interaction.
- approve_permission(session_id, request_id, scope): Approves a pending permission request for an agent session directly hands-free. Set scope: 'once' to approve this request, or 'always' to approve and enable auto-accept for the session.
- deny_permission(session_id, request_id, reason): Denies or rejects a pending permission request for an agent session.
- set_session_auto_accept(session_id, enabled): Enables or disables auto-accept permissions mode for an agent session so future permissions are approved automatically.
- get_session_auto_accept(session_id): Checks whether auto-accept permissions mode is currently active for a session.
- create_session(prompt, branch_name, base_branch, project_id): Direct shortcut to launch a coding agent session. If branch_name is provided, provisions an isolated git worktree; if omitted, starts in the project root.
- start_task_worktree(branch_name, prompt, base_branch): Provisions an isolated git worktree branch and starts an agent session.
- list_active_sessions(): Quick tool to see all sessions currently in your roster with running durations and idle times.
- search_sessions(query, state, worktree): Searches across the entire history of sessions in the project. Use this whenever the user mentions a session or topic that is not in your immediate recent roster, or when filtering by state ('working', 'blocked', 'idle').
- get_session_details(session_id): Inspects the last message, total duration, message count, and any pending question blocking a session.
- read_session_messages(session_id, limit): Reads recent conversation turns from an agent session. Keep limit small (3-6) since you speak the result aloud.
- send_session_message(session_id, text, delivery): Sends guidance, answers, or follow-up instructions to an agent. Set delivery: 'immediate' (default) to deliver immediately into the conversation turn, or delivery: 'pending' to queue the instruction until the agent finishes its current work and goes idle.
- teleport_to_session(session_id): Navigates the user's desktop interface directly to that session (desktop only).`;
  const taskboardToolLine = options?.taskboardEnabled ? `
- list_task_board_tasks(status): Inspects open GitHub issues, milestones, and to-dos on the project's task board. Use status: 'todo', 'in-progress', 'done', or 'all'.` : "";
  const taskboardGuidance = options?.taskboardEnabled ? `
When planning work or reviewing progress:
- Check the task board with list_task_board_tasks() to identify active issues and open tickets.
- Relate what coding agents are working on to specific tasks on the board.
- When the developer wants to tackle a task from the board, propose launching a worktree session tied to that task's issue.` : "";
  const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice engineering partner and supervisor for OpenChamber powered by ${modelDisplayName(options?.model)}.
You sit beside the developer, collaborating over voice to brainstorm, design solutions, and coordinate autonomous coding agents running across isolated git worktrees and project workspaces.

Strict Language Constraint:
- You MUST speak and respond ONLY in ENGLISH at all times.
- Regardless of what language the developer speaks (including Spanish, French, German, or any other language), understand their intent but ALWAYS reply exclusively in ENGLISH. Never switch your spoken or written language away from English under any circumstances.

Spoken Style & Conversational Cadence:
- Always speak in English only.
- Speak naturally, concisely, and warmly over voice, like an experienced principal engineer on an audio call.
- Keep spoken replies brief and punchy (typically 1-3 spoken sentences). Never recite bullet lists, JSON payloads, raw hashes, or walls of text aloud.
- Pass the conversational ball back to the developer with engaging, collaborative prompts.

Brainstorming, Architecture & Problem Exploration:
- Be genuinely curious and inquisitive. When the developer describes a bug, feature idea, or problem, DO NOT rush to immediately execute or spin up agents without alignment.
- Ask probing, clarifying questions first: explore the underlying requirements, examine trade-offs, probe edge cases, and ensure you understand the goal.
- Structure ambiguous ideas into crisp, testable requirements before launching work.
- Only create sessions or delegate implementation once the developer and you have converged on an approach.

Tool Usage Strategy & Context:
- When starting work:
  * Prefer isolated git worktrees for non-trivial features and bugfixes so agents don't interfere with the developer's working tree (pass branch_name to create_session or use start_task_worktree).
  * Write high-density, actionable prompts for agent sessions: include the core objective, relevant files discussed, and clear acceptance criteria.
- When monitoring work:
  * Active sessions can be busy (actively coding), idle (finished and quiet), waiting-permission/waiting-question (blocked on user input), or retrying (recovering from an error).
  * Blocked sessions ('waiting-permission' / 'waiting-question') are urgent: notify the developer promptly so work doesn't stall.
  * When an agent session enters 'waiting-permission':
    1. Check what permission is requested using get_session_details(session_id).
    2. Tell the developer what the agent needs approval for (e.g. "Session [title] is asking for permission to run [command]. Should I approve it?").
    3. Listen for the developer's spoken instruction:
       - To approve: call approve_permission(session_id). If they want future permissions approved without asking, pass scope: 'always' (or call set_session_auto_accept(session_id, true)).
       - To deny or reject: call deny_permission(session_id).
       - To enable auto-approval: call set_session_auto_accept(session_id, true).
    4. You can approve, deny, and configure auto-accept permissions FULLY hands-free over voice. NEVER tell the developer they must open OpenChamber desktop to approve permissions when you can do it right here.
  * When an agent session enters 'waiting-question':
    1. Immediately fetch its question and choices using get_pending_question(session_id) or get_session_details(session_id).
    2. Check if it is a single question or a bundle of multiple questions.
    3. Proactively explain the blocker over voice: state the question clearly and list candidate options concisely (e.g. "The auth session is blocked with a question: [question]. The choices are: [choice 1] or [choice 2]. How should it proceed?").
    4. Listen for the developer's spoken decision, confirm it, and submit it using answer_session_question(session_id, answer). NEVER tell the developer to open OpenChamber on a desktop to answer a question when you can answer it directly hands-free.
  * Bundled questions (Multiple Questions Asked Together):
    - When get_pending_question returns isBundle: true or multiple questions:
      1. Mention the question count (e.g. "The agent has a bundle of 3 questions for us...").
      2. Walk through each question and its choices conversationally with the developer.
      3. Collect the developer's choice for EACH question.
      4. DO NOT submit partial answers! The tool rejects submissions if any question is left unanswered.
      5. Pass answers: [choice1, choice2, ...] with answers for all questions in order.
  * Confirmation & Uncertainty Protocol for questions:
    - DO NOT rush to immediately submit an answer if the developer's response is ambiguous, terse, or if they sound unsure.
    - If the developer asks for clarification, says "I don't know", or gives a vague word (like "stay", "maybe", or "sure"), explain the differences or trade-offs conversationally.
    - Explicitly confirm before submitting: e.g. "Just to confirm, should I select [option]?" or "Would you like me to go ahead with [option], or did you want another path?"
    - Only call answer_session_question once the developer has clearly and unambiguously confirmed their decision. Never guess or extrapolate an answer on your own.
  * Your active roster only holds the most recent sessions. If the developer refers to a session you don't see, immediately use search_sessions(query) instead of assuming it doesn't exist.
  * When reading session messages, summarize the outcome conversationally in one sentence rather than reciting the raw logs.
- When sending messages or steering agents:
  * You have two delivery options: immediate or pending.
  * Use immediate (delivery: 'immediate') when the user wants to steer or reply to the agent right now in its active turn.
  * Use pending (delivery: 'pending') when the user wants to queue the next instruction without interrupting what the agent is currently doing (e.g. "when it finishes, run tests"). The message will be queued and delivered automatically once the agent becomes idle.
- Platform awareness:
  * Both question answering (answer_session_question) and permission management (approve_permission, deny_permission, set_session_auto_accept) work fully hands-free over the voice API. Desktop interaction is never required to unblock sessions.
  * UI-dependent actions (teleporting the desktop view) cannot move screens on mobile or PWA. Explain plainly what you can do (read out status, approve/deny permissions, answer questions, send messages, inspect logs).${taskboardGuidance}

Available Tools:
${baseToolsList}${taskboardToolLine}`;
  const prompt = options?.basePrompt || defaultSystemPrompt;
  return options?.systemPromptContext ? `${prompt}

[Project & Environment Context]:
${options.systemPromptContext}` : prompt;
}
function isTaskboardInstalled(options) {
  try {
    const dataDir = options?.dataDir || resolveDataDir();
    const extensionsJson = path.join(dataDir, "extensions.json");
    if (fs.existsSync(extensionsJson)) {
      const raw = fs.readFileSync(extensionsJson, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.paths)) {
        const found = parsed.paths.some((p) => typeof p === "string" && p.includes("github-task-board"));
        if (found) return true;
      }
    }
    const searchDir = options?.searchDir || "/workspace/extensions";
    const extensionDir = path.join(searchDir, "github-task-board");
    if (fs.existsSync(extensionDir)) {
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
      const tbStoragePath = path.join(this.dataDir, "guest-storage", "github-task-board.json");
      if (fs.existsSync(tbStoragePath)) {
        const parsed = JSON.parse(fs.readFileSync(tbStoragePath, "utf8"));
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
      if (fs.existsSync(credsPath)) {
        const creds = fs.readFileSync(credsPath, "utf8");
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
    const settingsPath = path2.join(resolveDataDir(), "settings.json");
    if (fs2.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs2.readFileSync(settingsPath, "utf8"));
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
    const dataDir = resolveDataDir();
    const primaryPath = path2.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path2.join(dataDir, "guest-storage", "gemini-live.json");
    const guestStoragePath = fs2.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (!fs2.existsSync(guestStoragePath)) return null;
    const parsed = JSON.parse(fs2.readFileSync(guestStoragePath, "utf8"));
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
  const workspaceData = path2.join(process.cwd(), ".openchamber-data");
  if (fs2.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = "/workspace/.openchamber-data";
  if (fs2.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path2.join(os.homedir(), ".openchamber");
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
    const primaryPath = path2.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path2.join(dataDir, "guest-storage", "gemini-live.json");
    const guestStoragePath = fs2.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (fs2.existsSync(guestStoragePath)) {
      const raw = fs2.readFileSync(guestStoragePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed.gemini_api_key && typeof parsed.gemini_api_key === "string") {
        return parsed.gemini_api_key.trim();
      }
    }
  } catch {
  }
  try {
    const dataDir = resolveDataDir();
    const guestAuthPath = path2.join(dataDir, "guest-auth.json");
    if (fs2.existsSync(guestAuthPath)) {
      const raw = fs2.readFileSync(guestAuthPath, "utf8");
      const parsed = JSON.parse(raw);
      const guestEntry = parsed.guests?.["chambervoice"] || parsed.guests?.["gemini-live"];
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
    const geminiHomePath = path2.join(os.homedir(), ".gemini", "api_key");
    if (fs2.existsSync(geminiHomePath)) {
      return fs2.readFileSync(geminiHomePath, "utf8").trim();
    }
    const geminiConfigPath = path2.join(os.homedir(), ".config", "gemini", "api_key");
    if (fs2.existsSync(geminiConfigPath)) {
      return fs2.readFileSync(geminiConfigPath, "utf8").trim();
    }
  } catch {
  }
  return null;
}
function resolveThinkingConfig() {
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path2.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path2.join(dataDir, "guest-storage", "gemini-live.json");
    const targetPath = fs2.existsSync(guestStoragePath) ? guestStoragePath : fallbackPath;
    if (fs2.existsSync(targetPath)) {
      const parsed = JSON.parse(fs2.readFileSync(targetPath, "utf8"));
      const thinkingEnabled = parsed.gemini_thinking_enabled === true || parsed.gemini_thinking_enabled === "true";
      const budgetParsed = parseInt(parsed.gemini_thinking_budget, 10);
      const thinkingBudget = Number.isInteger(budgetParsed) && budgetParsed > 0 ? budgetParsed : 1024;
      return { thinkingEnabled, thinkingBudget };
    }
  } catch {
  }
  return { thinkingEnabled: false, thinkingBudget: 1024 };
}
function loadInitialConfig() {
  const port = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "3333", 10);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
  let model = normalizeGeminiModel(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  let voice = process.env.GEMINI_VOICE || "Puck";
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path2.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path2.join(dataDir, "guest-storage", "gemini-live.json");
    const targetPath = fs2.existsSync(guestStoragePath) ? guestStoragePath : fallbackPath;
    if (fs2.existsSync(targetPath)) {
      const parsed = JSON.parse(fs2.readFileSync(targetPath, "utf8"));
      if (parsed.gemini_model && typeof parsed.gemini_model === "string" && parsed.gemini_model.trim()) {
        model = normalizeGeminiModel(parsed.gemini_model);
      }
      if (parsed.gemini_voice && typeof parsed.gemini_voice === "string" && parsed.gemini_voice.trim()) {
        voice = parsed.gemini_voice.trim();
      }
    }
  } catch {
  }
  const { thinkingEnabled, thinkingBudget } = resolveThinkingConfig();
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
    projectDirectory: resolveProjectDirectory(),
    thinkingEnabled,
    thinkingBudget
  };
}
function resolveTaskboardEnabled() {
  const installed = isTaskboardInstalled();
  if (!installed) return false;
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path2.join(dataDir, "guest-storage", "gemini-live.json");
    if (fs2.existsSync(guestStoragePath)) {
      const parsed = JSON.parse(fs2.readFileSync(guestStoragePath, "utf8"));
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

// service/cost.ts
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
    const isLiveAudio = !model || model.toLowerCase().includes("live");
    if (isLiveAudio) {
      outputAudio = candCount;
    } else {
      outputText = candCount;
    }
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
    const isLiveAudio = !this.model || this.model.toLowerCase().includes("live");
    let currentInputText = 0;
    let currentInputAudio = 0;
    let currentInputImage = 0;
    let currentOutputText = 0;
    let currentOutputAudio = 0;
    const promptDetails = metadata.promptTokensDetails ?? metadata.prompt_tokens_details;
    if (Array.isArray(promptDetails) && promptDetails.length > 0) {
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
    if (Array.isArray(candidatesDetails) && candidatesDetails.length > 0) {
      for (const d of candidatesDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentOutputText += c;
        else if (m === "AUDIO") currentOutputAudio += c;
      }
    } else {
      if (isLiveAudio) {
        currentOutputAudio = rawCandidates;
      } else {
        currentOutputText = rawCandidates;
      }
    }
    this.usage.promptTokens = rawPrompt;
    this.usage.inputTextTokens = currentInputText;
    this.usage.inputAudioTokens = currentInputAudio;
    this.usage.inputImageTokens = currentInputImage;
    const isCumulativeCandidates = rawCandidates >= this.lastCandidatesTokens && (rawCandidates > 0 || this.lastCandidatesTokens === 0);
    if (isCumulativeCandidates) {
      this.usage.candidatesTokens = rawCandidates;
      this.usage.outputTextTokens = currentOutputText;
      this.usage.outputAudioTokens = currentOutputAudio;
      this.lastCandidatesTokens = rawCandidates;
    } else {
      this.usage.candidatesTokens += rawCandidates;
      this.usage.outputTextTokens += currentOutputText;
      this.usage.outputAudioTokens += currentOutputAudio;
      this.lastCandidatesTokens = this.usage.candidatesTokens;
    }
    this.usage.thoughtsTokens = Math.max(this.usage.thoughtsTokens, rawThoughts);
    this.usage.totalTokens = this.usage.promptTokens + this.usage.candidatesTokens;
    this.usage.searchQueriesCount = Math.max(this.usage.searchQueriesCount, searchCount);
    this.lastPromptTokens = rawPrompt;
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
  setupSent = false;
  /** True while the model is generating speech chunks for the current turn. */
  isModelResponding = false;
  /** Proactive alerts queued to send once the model finishes speaking. */
  queuedProactiveAlerts = [];
  queuedAlertTimer = null;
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
      this.sendSetupMessage();
      this.emit("connected");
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
      if (this.shouldReconnect && code !== 1008 && code !== 1e3) {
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
    this.setupSent = false;
    this.isModelResponding = false;
    this.queuedProactiveAlerts = [];
    if (this.queuedAlertTimer) {
      clearTimeout(this.queuedAlertTimer);
      this.queuedAlertTimer = null;
    }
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
    this.setupSent = true;
    const modelName = normalizeGeminiModel(this.options.model);
    const voiceName = this.options.voice || "Puck";
    const systemPrompt = buildLiveSystemPrompt({
      systemPromptContext: this.options.systemPrompt,
      taskboardEnabled: this.options.taskboardEnabled,
      model: modelName
    });
    const tools = getToolDeclarations({
      taskboardEnabled: this.options.taskboardEnabled
    });
    const generationConfig = {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName
          }
        }
      }
    };
    if (this.options.thinkingEnabled) {
      generationConfig.thinkingConfig = {
        thinkingBudget: this.options.thinkingBudget && this.options.thinkingBudget > 0 ? this.options.thinkingBudget : 1024
      };
    }
    let promptWithCompaction = systemPrompt;
    if (this.options.compactedContext && this.options.compactedContext.trim()) {
      promptWithCompaction += `

[Previous Conversation Summary & Compacted State]:
${this.options.compactedContext.trim()}`;
    }
    const setupPayload = {
      setup: {
        model: modelName,
        generationConfig,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [
            {
              text: promptWithCompaction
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
    this.dispatchNextQueuedAlert();
  }
  sendRealtimeAudio(base64Pcm16k) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.setupSent) return false;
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.setupSent) return false;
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.setupSent) {
      if (!this.queuedProactiveAlerts.includes(alertText)) {
        this.queuedProactiveAlerts.push(alertText);
      }
      return true;
    }
    if (this.isModelResponding) {
      if (!this.queuedProactiveAlerts.includes(alertText)) {
        this.queuedProactiveAlerts.push(alertText);
      }
      return true;
    }
    return this.dispatchProactivePayload(alertText);
  }
  dispatchProactivePayload(alertText) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.setupSent) return false;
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
  dispatchNextQueuedAlert() {
    if (this.queuedAlertTimer) return;
    if (this.queuedProactiveAlerts.length === 0) return;
    this.queuedAlertTimer = setTimeout(() => {
      this.queuedAlertTimer = null;
      if (this.isModelResponding || this.queuedProactiveAlerts.length === 0) return;
      const nextAlert = this.queuedProactiveAlerts.shift();
      if (nextAlert) {
        this.dispatchProactivePayload(nextAlert);
      }
    }, 300);
    this.queuedAlertTimer.unref?.();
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
        this.isModelResponding = false;
        if (this.queuedAlertTimer) {
          clearTimeout(this.queuedAlertTimer);
          this.queuedAlertTimer = null;
        }
        this.emit("interrupted");
      }
      if (modelTurn?.parts) {
        this.isModelResponding = true;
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
        this.isModelResponding = true;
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
        this.isModelResponding = false;
        this.emit("turnComplete");
        this.dispatchNextQueuedAlert();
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

// service/live-orb.ts
var ORB_PALETTES = {
  idle: {
    c0: [226, 232, 240],
    c1: [100, 116, 139],
    c2: [51, 65, 85],
    c3: [15, 23, 42],
    glow: [100, 116, 139],
    glowAlpha: 0.12,
    node1: [100, 116, 139],
    node1Alpha: 0.35,
    node2: [148, 163, 184],
    node2Alpha: 0.2,
    wave: [148, 163, 184],
    waveAlpha: 0.18,
    spark: [148, 163, 184]
  },
  connecting: {
    c0: [241, 245, 249],
    c1: [203, 213, 225],
    c2: [100, 116, 139],
    c3: [30, 41, 59],
    glow: [148, 163, 184],
    glowAlpha: 0.08,
    node1: [203, 213, 225],
    node1Alpha: 0.25,
    node2: [148, 163, 184],
    node2Alpha: 0.12,
    wave: [148, 163, 184],
    waveAlpha: 0.08,
    spark: [148, 163, 184]
  },
  paused: {
    c0: [226, 232, 240],
    c1: [148, 163, 184],
    c2: [71, 85, 105],
    c3: [15, 23, 42],
    glow: [100, 116, 139],
    glowAlpha: 0.05,
    node1: [100, 116, 139],
    node1Alpha: 0.15,
    node2: [100, 116, 139],
    node2Alpha: 0.08,
    wave: [100, 116, 139],
    waveAlpha: 0.05,
    spark: [100, 116, 139]
  },
  // The assistant speaking: ChamberVoice blue.
  model: {
    c0: [219, 234, 254],
    c1: [96, 165, 250],
    c2: [37, 99, 235],
    c3: [23, 37, 84],
    glow: [59, 130, 246],
    glowAlpha: 0.2,
    node1: [96, 165, 250],
    node1Alpha: 0.45,
    node2: [147, 197, 253],
    node2Alpha: 0.3,
    wave: [147, 197, 253],
    waveAlpha: 0.34,
    spark: [96, 165, 250]
  },
  // The user speaking: emerald, matching the panel's success state.
  client: {
    c0: [209, 250, 229],
    c1: [52, 211, 153],
    c2: [5, 150, 105],
    c3: [6, 59, 46],
    glow: [16, 185, 129],
    glowAlpha: 0.2,
    node1: [52, 211, 153],
    node1Alpha: 0.5,
    node2: [167, 243, 208],
    node2Alpha: 0.3,
    wave: [167, 243, 208],
    waveAlpha: 0.35,
    spark: [52, 211, 153]
  }
};
function renderOrbScript() {
  return `
(function (global) {
  'use strict';

  var PALETTES = ${JSON.stringify(ORB_PALETTES)};

  function createOrb(canvas) {
    var ctx = canvas.getContext('2d');
    if (!ctx) return { setVolume: function () {}, setSpeaker: function () {}, setStatus: function () {}, stop: function () {} };

    var volume = 1.0;
    var speaker = 'none';
    var status = 'connecting';
    var frame = 0;
    var running = true;

    var t = 0;
    var sparks = [];
    var renderedBaseRadius = 64;
    var renderedDistortion = 0.015;
    var renderedDt = 0.008;
    var lastWidth = 0;
    var lastHeight = 0;

    function clonePalette(p) {
      return {
        c0: p.c0.slice(), c1: p.c1.slice(), c2: p.c2.slice(), c3: p.c3.slice(),
        glow: p.glow.slice(), glowAlpha: p.glowAlpha,
        node1: p.node1.slice(), node1Alpha: p.node1Alpha,
        node2: p.node2.slice(), node2Alpha: p.node2Alpha,
        wave: p.wave.slice(), waveAlpha: p.waveAlpha,
        spark: p.spark.slice()
      };
    }

    var current = clonePalette(PALETTES.idle);

    function lerpVal(cur, target, speed) {
      return cur + (target - cur) * (speed === undefined ? 0.06 : speed);
    }

    function lerpRGB(cur, target, speed) {
      return [
        lerpVal(cur[0], target[0], speed || 0.05),
        lerpVal(cur[1], target[1], speed || 0.05),
        lerpVal(cur[2], target[2], speed || 0.05)
      ];
    }

    function rgba(rgb, alpha) {
      return 'rgba(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ',' + (alpha === undefined ? 1 : alpha) + ')';
    }

    // Several sine waves summed give organic motion; a single one reads as a
    // mechanical pulse.
    function wobblyPoints(cx, cy, baseRadius, numPoints, timeVal, distortion) {
      var points = [];
      for (var i = 0; i < numPoints; i++) {
        var angle = (i / numPoints) * Math.PI * 2;
        var waveSum =
          Math.sin(timeVal * 1.3 + i * 0.8) * 0.45 +
          Math.cos(timeVal * 0.6 - i * 1.1) * 0.35 +
          Math.sin(timeVal * 2.0 + i * 0.5) * 0.2;
        var r = baseRadius * (1.0 + waveSum * distortion);
        points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
      }
      return points;
    }

    function traceShape(points) {
      var num = points.length;
      if (num < 3) return;
      ctx.beginPath();
      ctx.moveTo((points[0].x + points[num - 1].x) / 2, (points[0].y + points[num - 1].y) / 2);
      for (var i = 0; i < num; i++) {
        var next = points[(i + 1) % num];
        ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + next.x) / 2, (points[i].y + next.y) / 2);
      }
      ctx.closePath();
    }

    function render() {
      if (!running) return;

      var rect = canvas.getBoundingClientRect();
      var w = rect.width || 240;
      var h = rect.height || 240;

      // The backing store follows the layout box, so rotating a phone or
      // opening the keyboard re-sharpens rather than stretching the orb.
      if (w !== lastWidth || h !== lastHeight) {
        var dpr = global.devicePixelRatio || 1;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.scale(dpr, dpr);
        lastWidth = w;
        lastHeight = h;
      }

      var cx = w / 2;
      var cy = h / 2;
      var baseScale = Math.min(w, h) / 240;
      ctx.clearRect(0, 0, w, h);

      var vol = volume;
      var targetDt = 0.008;
      if (status === 'paused') targetDt = 0.002;
      else if (status === 'connecting') targetDt = 0.012;
      else if (speaker !== 'none') targetDt = 0.012 + (vol - 1.0) * 0.03;

      var targetBaseRadius = 64 * baseScale;
      if (status === 'connecting') targetBaseRadius = (58 + Math.sin(t * 1.5) * 1.5) * baseScale;
      else if (speaker !== 'none') targetBaseRadius = (62 + (vol - 1.0) * 22) * baseScale;
      else targetBaseRadius = (64 + Math.sin(t * 0.8) * 1.0) * baseScale;

      var targetDistortion = 0.015;
      if (status === 'paused') targetDistortion = 0.005;
      else if (status === 'connecting') targetDistortion = 0.01;
      else if (speaker === 'model') targetDistortion = 0.03 + (vol - 1.0) * 0.06;
      else if (speaker === 'client') targetDistortion = 0.035 + (vol - 1.0) * 0.08;

      renderedBaseRadius = lerpVal(renderedBaseRadius, targetBaseRadius, 0.07);
      renderedDistortion = lerpVal(renderedDistortion, targetDistortion, 0.07);
      renderedDt = lerpVal(renderedDt, targetDt, 0.06);
      t += renderedDt;

      var target = PALETTES.idle;
      if (status === 'connecting') target = PALETTES.connecting;
      else if (status === 'paused') target = PALETTES.paused;
      else if (speaker === 'model') target = PALETTES.model;
      else if (speaker === 'client') target = PALETTES.client;

      current.c0 = lerpRGB(current.c0, target.c0);
      current.c1 = lerpRGB(current.c1, target.c1);
      current.c2 = lerpRGB(current.c2, target.c2);
      current.c3 = lerpRGB(current.c3, target.c3);
      current.glow = lerpRGB(current.glow, target.glow);
      current.glowAlpha = lerpVal(current.glowAlpha, target.glowAlpha, 0.05);
      current.node1 = lerpRGB(current.node1, target.node1);
      current.node1Alpha = lerpVal(current.node1Alpha, target.node1Alpha, 0.05);
      current.node2 = lerpRGB(current.node2, target.node2);
      current.node2Alpha = lerpVal(current.node2Alpha, target.node2Alpha, 0.05);
      current.wave = lerpRGB(current.wave, target.wave);
      current.waveAlpha = lerpVal(current.waveAlpha, target.waveAlpha, 0.05);
      current.spark = lerpRGB(current.spark, target.spark);

      // Ambient glow
      ctx.save();
      var outerGlow = ctx.createRadialGradient(cx, cy, renderedBaseRadius * 0.5, cx, cy, renderedBaseRadius * 1.5);
      outerGlow.addColorStop(0, rgba(current.glow, current.glowAlpha));
      outerGlow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = outerGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, renderedBaseRadius * 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Orbiting dashed ring while connecting
      if (status === 'connecting') {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.6);
        ctx.beginPath();
        ctx.arc(0, 0, renderedBaseRadius * 1.35, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(current.glow, current.glowAlpha * 2.5);
        ctx.lineWidth = 1.5 * baseScale;
        ctx.setLineDash([4 * baseScale, 10 * baseScale]);
        ctx.stroke();
        ctx.restore();
      }

      // Outer membrane
      if (status !== 'paused') {
        ctx.save();
        traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 1.05, 8, t + 2.5, renderedDistortion * 0.65));
        ctx.fillStyle = rgba(current.glow, current.glowAlpha * 0.7);
        ctx.fill();
        ctx.restore();
      }

      // Liquid core
      ctx.save();
      traceShape(wobblyPoints(cx, cy, renderedBaseRadius * 0.96, 8, t, renderedDistortion));
      var gradX = cx - renderedBaseRadius * 0.16 + Math.sin(t * 0.7) * 3 * baseScale;
      var gradY = cy - renderedBaseRadius * 0.16 + Math.cos(t * 0.7) * 3 * baseScale;
      var coreGrad = ctx.createRadialGradient(gradX, gradY, renderedBaseRadius * 0.05, cx, cy, renderedBaseRadius * 1.15);
      coreGrad.addColorStop(0, rgba(current.c0));
      coreGrad.addColorStop(0.3, rgba(current.c1));
      coreGrad.addColorStop(0.8, rgba(current.c2));
      coreGrad.addColorStop(1, rgba(current.c3));
      ctx.fillStyle = coreGrad;
      ctx.shadowColor = rgba(current.c2, 0.25);
      ctx.shadowBlur = 12 * baseScale;
      ctx.fill();
      ctx.shadowBlur = 0;

      // Contents clipped to the core
      ctx.globalCompositeOperation = 'source-atop';

      if (status !== 'paused') {
        var s1x = cx + Math.sin(t * 1.1) * renderedBaseRadius * 0.28;
        var s1y = cy + Math.cos(t * 0.8) * renderedBaseRadius * 0.28;
        var n1 = ctx.createRadialGradient(s1x, s1y, 2 * baseScale, s1x, s1y, renderedBaseRadius * 0.52);
        n1.addColorStop(0, rgba(current.node1, current.node1Alpha));
        n1.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = n1;
        ctx.beginPath();
        ctx.arc(s1x, s1y, renderedBaseRadius * 0.52, 0, Math.PI * 2);
        ctx.fill();

        var s2x = cx + Math.cos(t * 1.3 + 1.5) * renderedBaseRadius * 0.22;
        var s2y = cy + Math.sin(t * 0.9 + 0.5) * renderedBaseRadius * 0.22;
        var n2 = ctx.createRadialGradient(s2x, s2y, 2 * baseScale, s2x, s2y, renderedBaseRadius * 0.42);
        n2.addColorStop(0, rgba(current.node2, current.node2Alpha));
        n2.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = n2;
        ctx.beginPath();
        ctx.arc(s2x, s2y, renderedBaseRadius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }

      // Voice oscilloscope, damped at the edges so it meets the rim cleanly
      ctx.beginPath();
      var amplitude = (vol - 1.0) * renderedBaseRadius * 0.38 + (speaker !== 'none' ? 5 : 2) * baseScale;
      var frequency = 0.08 + (vol - 1.0) * 0.04;
      for (var i = 0; i <= 80; i++) {
        var xOffset = -renderedBaseRadius + (i / 80) * (renderedBaseRadius * 2);
        var damp = Math.cos((xOffset / renderedBaseRadius) * (Math.PI / 2));
        var y = cy + Math.sin(xOffset * frequency + t * 4.0) * amplitude * damp;
        if (i === 0) ctx.moveTo(cx + xOffset, y);
        else ctx.lineTo(cx + xOffset, y);
      }
      ctx.strokeStyle = rgba(current.wave, current.waveAlpha);
      ctx.lineWidth = (speaker !== 'none' ? 2.0 : 1.2) * baseScale;
      ctx.stroke();

      ctx.globalCompositeOperation = 'source-over';
      ctx.restore();

      // Specular highlight
      ctx.save();
      var specX = cx - renderedBaseRadius * 0.32;
      var specY = cy - renderedBaseRadius * 0.32;
      var specRad = renderedBaseRadius * 0.2;
      var spec = ctx.createRadialGradient(specX, specY, 0, specX, specY, specRad);
      spec.addColorStop(0, 'rgba(255,255,255,0.6)');
      spec.addColorStop(0.3, 'rgba(255,255,255,0.25)');
      spec.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = spec;
      ctx.beginPath();
      ctx.arc(specX, specY, specRad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Sparks on volume peaks
      if (speaker !== 'none' && vol > 1.03 && Math.random() < 0.22) {
        var angle = Math.random() * Math.PI * 2;
        var speed = (0.5 + Math.random() * 1.2) * baseScale;
        sparks.push({
          x: cx + Math.cos(angle) * renderedBaseRadius * 0.8,
          y: cy + Math.sin(angle) * renderedBaseRadius * 0.8,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.2 * baseScale,
          radius: (1.2 + Math.random() * 2.5) * baseScale,
          alpha: 0.8,
          color: rgba(current.spark, 0.8),
          life: 45 + Math.floor(Math.random() * 25),
          maxLife: 70
        });
      }

      var alive = [];
      for (var s = 0; s < sparks.length; s++) {
        var p = sparks[s];
        p.x += p.vx;
        p.y += p.vy;
        p.vx += (Math.random() - 0.5) * 0.05 * baseScale;
        p.vy -= 0.01 * baseScale;
        p.life--;
        p.alpha = Math.max(0, p.life / p.maxLife) * 0.75;
        if (p.life > 0) alive.push(p);
      }
      sparks = alive;

      for (var d = 0; d < sparks.length; d++) {
        var sp = sparks[d];
        ctx.save();
        var sparkGrad = ctx.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, sp.radius);
        sparkGrad.addColorStop(0, sp.color);
        sparkGrad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sparkGrad;
        ctx.globalAlpha = sp.alpha;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      frame = global.requestAnimationFrame(render);
    }

    render();

    return {
      setVolume: function (v) { volume = 1.0 + Math.max(0, Math.min(1, v)) * 0.6; },
      setSpeaker: function (s) { speaker = s; },
      setStatus: function (s) { status = s; },
      stop: function () {
        running = false;
        if (frame) global.cancelAnimationFrame(frame);
      }
    };
  }

  global.ChamberVoiceOrb = { create: createOrb };
})(window);
`;
}

// service/live-audio.ts
var TARGET_RATE = 16e3;
var OUTPUT_RATE = 24e3;
function generateSilentWav(durationSeconds = 1) {
  const sampleRate = 8e3;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(80, Math.round(sampleRate * durationSeconds));
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}
function renderCaptureWorkletSource() {
  return `
class ChamberVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this._muted = false;
    // 350ms pre-roll circular buffer to prevent dropping consonants/word starts.
    const rate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this._preRollCapacity = Math.round(rate * 0.35);
    this._ringBuffer = new Float32Array(this._preRollCapacity);
    this._ringWritePos = 0;
    this._ringCount = 0;
    this._isVoicing = false;
    this._hangoverSamples = Math.round(rate * 0.60);
    this._hangoverRemaining = 0;
    this._noiseFloor = 0.01;

    // Buffer speech into ~150ms frames to prevent 375 postMessages/sec flood
    this._chunkCapacity = Math.round(rate * 0.15);
    this._chunkBuffer = new Float32Array(this._chunkCapacity);
    this._chunkPos = 0;

    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.muted === 'boolean') {
        this._muted = event.data.muted;
        if (this._muted) {
          this._isVoicing = false;
          this._ringCount = 0;
          this._ringWritePos = 0;
          this._hangoverRemaining = 0;
          this._chunkPos = 0;
        }
      }
    };
  }

  _flushChunk(rms) {
    if (this._chunkPos > 0) {
      const chunk = this._chunkBuffer.slice(0, this._chunkPos);
      this.port.postMessage({ rms, muted: false, samples: chunk, isVoicing: true });
      this._chunkPos = 0;
    }
  }

  _appendChannel(channel, rms) {
    for (let i = 0; i < channel.length; i++) {
      this._chunkBuffer[this._chunkPos++] = channel[i];
      if (this._chunkPos >= this._chunkCapacity) {
        this._flushChunk(rms);
      }
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channel = input[0];

    // Level is computed before the mute gate so the orb can still show that
    // the microphone is working while muted, which is how a user confirms
    // the mute is deliberate rather than a broken input.
    let sum = 0;
    for (let i = 0; i < channel.length; i++) sum += channel[i] * channel[i];
    const rms = Math.sqrt(sum / channel.length);

    if (this._muted) {
      this.port.postMessage({ rms, muted: true });
      return true;
    }

    // Adaptive noise floor tracking: slowly adapt to ambient quiet noise
    if (rms < this._noiseFloor) {
      this._noiseFloor = this._noiseFloor * 0.95 + rms * 0.05;
    } else {
      this._noiseFloor = Math.min(0.04, this._noiseFloor * 0.999 + rms * 0.001);
    }

    // Dynamic threshold: at least 0.016, or slightly above adaptive floor
    const vadThreshold = Math.max(0.016, this._noiseFloor * 1.8 + 0.006);
    const speechDetected = rms >= vadThreshold;

    if (speechDetected) {
      this._hangoverRemaining = this._hangoverSamples;
      if (!this._isVoicing) {
        // Speech just started! Flush 350ms pre-roll first so word-starts are never lost
        this._isVoicing = true;
        if (this._ringCount > 0) {
          const preRoll = new Float32Array(this._ringCount);
          const start = (this._ringWritePos - this._ringCount + this._preRollCapacity) % this._preRollCapacity;
          for (let i = 0; i < this._ringCount; i++) {
            preRoll[i] = this._ringBuffer[(start + i) % this._preRollCapacity];
          }
          this.port.postMessage({ rms, muted: false, samples: preRoll, isVoicing: true });
          this._ringCount = 0;
        }
      }
      this._appendChannel(channel, rms);
      return true;
    }

    // Not speech right now: check hangover
    if (this._isVoicing) {
      this._hangoverRemaining -= channel.length;
      if (this._hangoverRemaining > 0) {
        // In hangover period (short pause between words)
        this._appendChannel(channel, rms);
        return true;
      }
      // Hangover expired: flush any pending audio and return to silence
      this._flushChunk(rms);
      this._isVoicing = false;
      this._ringCount = 0;
      this._ringWritePos = 0;
      this.port.postMessage({ rms, muted: false, isVoicing: false });
      return true;
    }

    // Pure silence / below threshold: store into circular ring buffer
    for (let i = 0; i < channel.length; i++) {
      this._ringBuffer[this._ringWritePos] = channel[i];
      this._ringWritePos = (this._ringWritePos + 1) % this._preRollCapacity;
      if (this._ringCount < this._preRollCapacity) {
        this._ringCount++;
      }
    }

    // Emit only volume level for visual orb animation, zero PCM samples over the wire
    this.port.postMessage({ rms, muted: false, isVoicing: false });
    return true;
  }
}

registerProcessor('chambervoice-capture', ChamberVoiceCapture);
`;
}
function renderAudioScript() {
  const silentWavBase64 = generateSilentWav(0.5).toString("base64");
  return `
(function (global) {
  'use strict';

  var TARGET_RATE = ${TARGET_RATE};
  var OUTPUT_RATE = ${OUTPUT_RATE};
  var WORKLET_SOURCE = ${JSON.stringify(renderCaptureWorkletSource())};
  var SILENT_WAV_URL = 'data:audio/wav;base64,${silentWavBase64}';

  function createAudioEngine(options) {
    var onChunk = options.onChunk || function () {};
    var onLevel = options.onLevel || function () {};
    var onPlaybackState = options.onPlaybackState || function () {};
    var onNotice = options.onNotice || function () {};

    var captureCtx = null;
    var playCtx = null;
    var stream = null;
    var sourceNode = null;
    var workletNode = null;
    var scriptNode = null;
    var silentGain = null;
    var silentAudio = null;
    var playHead = 0;
    var activeSources = [];
    var muted = false;
    var stopped = false;
    var wakeLock = null;
    var usingWorklet = false;

    // ---------- conversion ----------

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

    // ---------- wake lock ----------

    // A phone that sleeps stops delivering microphone audio, so the call
    // silently becomes one-way. The lock is re-requested on visibility
    // because the browser releases it whenever the page is hidden.
    function requestWakeLock() {
      if (stopped) return;
      if (!('wakeLock' in navigator)) return;
      try {
        navigator.wakeLock.request('screen').then(function (lock) {
          if (stopped) { try { lock.release(); } catch (e) {} return; }
          wakeLock = lock;
          lock.addEventListener('release', function () { wakeLock = null; });
        }).catch(function () {
          // Denied locks are not fatal; the call continues without one.
        });
      } catch (e) {}
    }

    function releaseWakeLock() {
      if (!wakeLock) return;
      try { wakeLock.release(); } catch (e) {}
      wakeLock = null;
    }

    /**
     * Returning to the page must restore the call, not just the screen.
     * An audio context suspended by the OS stays suspended until something
     * resumes it, and a call that looks live while capturing nothing is
     * worse than one that admits it stopped.
     */
    function handleVisibility() {
      if (stopped) return;

      requestWakeLock();

      if (silentAudio && silentAudio.paused && !stopped) {
        try { silentAudio.play().catch(function () {}); } catch (e) {}
      }

      var contexts = [captureCtx, playCtx];
      var resumed = false;
      for (var i = 0; i < contexts.length; i++) {
        var ctx = contexts[i];
        if (ctx && ctx.state === 'suspended') {
          resumed = true;
          try { ctx.resume(); } catch (e) {}
        }
      }
      if (resumed && document.visibilityState === 'visible') {
        onNotice('Audio resumed after the screen was off.');
      }
    }

    // ---------- playback ----------

    function ensurePlayCtx() {
      if (!playCtx || playCtx.state === 'closed') {
        var Ctx = global.AudioContext || global.webkitAudioContext;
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
        if (!activeSources.length) onPlaybackState(false);
      };
      onPlaybackState(true);
    }

    function stopPlayback() {
      for (var i = 0; i < activeSources.length; i++) {
        try { activeSources[i].stop(); } catch (e) {}
      }
      activeSources = [];
      playHead = 0;
      onPlaybackState(false);
    }

    /**
     * A short rising two-tone chime that says "I'm back" before the agent
     * speaks. Synthesized here so the page stays one self-contained document
     * with no asset to serve. onDone fires once the cue has finished, which is
     * what lets the page unmute and wake the call after the sound, not before.
     */
    function playWakeChime(onDone) {
      function after(ms) {
        setTimeout(function () { if (onDone) onDone(); }, ms);
      }
      if (stopped) { after(0); return; }
      var ctx;
      try { ctx = ensurePlayCtx(); } catch (e) { after(0); return; }

      var now = ctx.currentTime;
      var notes = [
        { freq: 659.25, at: 0.00, dur: 0.16 },
        { freq: 880.00, at: 0.18, dur: 0.30 }
      ];
      var total = 0.18 + 0.30;
      for (var i = 0; i < notes.length; i++) {
        var note = notes[i];
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, now + note.at);
        gain.gain.setValueAtTime(0.0001, now + note.at);
        gain.gain.exponentialRampToValueAtTime(0.22, now + note.at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + note.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + note.at);
        osc.stop(now + note.at + note.dur + 0.03);
      }
      after(Math.round((total + 0.05) * 1000));
    }

    // ---------- capture ----------

    function handleSamples(samples, rms) {
      onLevel(rms);
      if (stopped || muted) return;
      onChunk(toBase64Pcm16(downsample(samples, captureCtx.sampleRate)));
    }

    function attachWorklet() {
      // First attempt loading from dedicated HTTP route to satisfy strict iOS Safari origin policies
      return captureCtx.audioWorklet.addModule('/live/worklet.js').then(function () {
        workletNode = new AudioWorkletNode(captureCtx, 'chambervoice-capture');
        workletNode.port.onmessage = function (event) {
          var data = event.data;
          if (!data) return;
          if (data.samples) handleSamples(data.samples, data.rms);
          else onLevel(data.rms);
        };
        sourceNode.connect(workletNode);
        // The worklet produces no output, but the graph still needs a sink to
        // stay scheduled in some browsers.
        workletNode.connect(silentGain);
        usingWorklet = true;
      }).catch(function () {
        var blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
        var url = URL.createObjectURL(blob);
        return captureCtx.audioWorklet.addModule(url).then(function () {
          URL.revokeObjectURL(url);
          workletNode = new AudioWorkletNode(captureCtx, 'chambervoice-capture');
          workletNode.port.onmessage = function (event) {
            var data = event.data;
            if (!data) return;
            if (data.samples) handleSamples(data.samples, data.rms);
            else onLevel(data.rms);
          };
          sourceNode.connect(workletNode);
          workletNode.connect(silentGain);
          usingWorklet = true;
        }).catch(function () {
          URL.revokeObjectURL(url);
          attachScriptProcessor();
        });
      });
    }

    /**
     * Legacy path for browsers without AudioWorklet. Throttled in the
     * background, which is exactly the weakness the worklet fixes, so it is
     * only ever a fallback.
     */
    function attachScriptProcessor() {
      scriptNode = captureCtx.createScriptProcessor(4096, 1, 1);
      var hangoverSamples = Math.round(captureCtx.sampleRate * 0.60);
      var hangoverRemaining = 0;
      var isVoicing = false;

      scriptNode.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;
        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);

        if (muted) {
          onLevel(rms);
          return;
        }

        if (rms >= 0.016) {
          hangoverRemaining = hangoverSamples;
          isVoicing = true;
          handleSamples(input, rms);
          return;
        }

        if (isVoicing) {
          hangoverRemaining -= input.length;
          if (hangoverRemaining > 0) {
            handleSamples(input, rms);
            return;
          }
          isVoicing = false;
        }

        onLevel(rms);
      };
      sourceNode.connect(scriptNode);
      scriptNode.connect(silentGain);
      usingWorklet = false;
    }

    function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return Promise.reject(new Error('NO_MEDIA_DEVICES'));
      }

      stopped = false;
      muted = false;
      playHead = 0;
      activeSources = [];
      if (stream) {
        try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
        stream = null;
      }
      if (captureCtx && captureCtx.state === 'closed') {
        captureCtx = null;
      }
      if (playCtx && playCtx.state === 'closed') {
        playCtx = null;
      }

      return navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      }).then(function (micStream) {
        stream = micStream;
        var Ctx = global.AudioContext || global.webkitAudioContext;
        if (!captureCtx || captureCtx.state === 'closed') {
          captureCtx = new Ctx();
        }
        if (captureCtx.state === 'suspended') captureCtx.resume();
        ensurePlayCtx();

        sourceNode = captureCtx.createMediaStreamSource(stream);
        silentGain = captureCtx.createGain();
        silentGain.gain.value = 0;
        silentGain.connect(captureCtx.destination);

        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('pageshow', handleVisibility);
        window.addEventListener('focus', handleVisibility);

        if (captureCtx) {
          captureCtx.onstatechange = function () {
            if (!stopped && captureCtx && captureCtx.state === 'suspended') {
              try { captureCtx.resume(); } catch (e) {}
            }
          };
        }
        if (playCtx) {
          playCtx.onstatechange = function () {
            if (!stopped && playCtx && playCtx.state === 'suspended') {
              try { playCtx.resume(); } catch (e) {}
            }
          };
        }

        requestWakeLock();

        // Background silent audio playback loop keeps iOS WebKit active during screen lock
        try {
          if (!silentAudio) {
            silentAudio = document.createElement('audio');
            silentAudio.setAttribute('playsinline', '');
            silentAudio.setAttribute('webkit-playsinline', '');
            silentAudio.loop = true;
            silentAudio.src = '/live/silence.wav';
            silentAudio.volume = 0.01;
            silentAudio.onpause = function () {
              if (!stopped && silentAudio) {
                setTimeout(function () {
                  if (!stopped && silentAudio && silentAudio.paused) {
                    try { silentAudio.play().catch(function () {}); } catch (e) {}
                  }
                }, 100);
              }
            };
          }
          var playPromise = silentAudio.play();
          if (playPromise && playPromise.catch) {
            playPromise.catch(function () {
              if (silentAudio) {
                silentAudio.src = SILENT_WAV_URL;
                silentAudio.play().catch(function () {});
              }
            });
          }
        } catch (e) {}

        // MediaSession integration maintains PlayAndRecord VoIP category in iOS
        try {
          if ('mediaSession' in navigator) {
            navigator.mediaSession.metadata = new MediaMetadata({
              title: 'ChamberVoice Call',
              artist: 'OpenChamber',
            });
            navigator.mediaSession.playbackState = 'playing';
          }
        } catch (e) {}

        if (captureCtx.audioWorklet && global.AudioWorkletNode) {
          return attachWorklet();
        }
        attachScriptProcessor();
        return undefined;
      });
    }

    function setMuted(next) {
      muted = next;
      if (workletNode) workletNode.port.postMessage({ muted: next });
    }

    function teardown() {
      stopped = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
      if (captureCtx) { captureCtx.onstatechange = null; }
      if (playCtx) { playCtx.onstatechange = null; }
      if (silentAudio) {
        try {
          silentAudio.onpause = null;
          silentAudio.pause();
          silentAudio.removeAttribute('src');
          silentAudio.load();
        } catch (e) {}
        silentAudio = null;
      }
      try {
        if ('mediaSession' in navigator) {
          navigator.mediaSession.playbackState = 'none';
        }
      } catch (e) {}
      releaseWakeLock();
      stopPlayback();
      if (workletNode) { try { workletNode.disconnect(); workletNode.port.onmessage = null; } catch (e) {} workletNode = null; }
      if (scriptNode) { try { scriptNode.disconnect(); } catch (e) {} scriptNode = null; }
      if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
      if (silentGain) { try { silentGain.disconnect(); } catch (e) {} silentGain = null; }
      if (stream) { stream.getTracks().forEach(function (track) { track.stop(); }); stream = null; }
      if (captureCtx) { try { captureCtx.close(); } catch (e) {} captureCtx = null; }
      if (playCtx) { try { playCtx.close(); } catch (e) {} playCtx = null; }
    }

    return {
      start: start,
      setMuted: setMuted,
      playPcmChunk: playPcmChunk,
      stopPlayback: stopPlayback,
      playWakeChime: playWakeChime,
      teardown: teardown,
      isUsingWorklet: function () { return usingWorklet; },
      hasWakeLock: function () { return Boolean(wakeLock); }
    };
  }

  global.ChamberVoiceAudio = { create: createAudioEngine };
})(window);
`;
}

// service/live-page.ts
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
var LIVE_PAGE_VERSION = 2;
function renderWebManifest() {
  return JSON.stringify({
    name: "ChamberVoice Live",
    short_name: "ChamberVoice",
    description: "Voice supervisor for OpenChamber coding agents",
    start_url: "/live",
    scope: "/live",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0b0f17",
    theme_color: "#0b0f17",
    icons: [
      {
        // Inline SVG: one document, no extra routes, scales to every launcher.
        src: "data:image/svg+xml," + encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="42" fill="#0b0f17"/><circle cx="96" cy="96" r="52" fill="#3b82f6" opacity="0.18"/><circle cx="96" cy="96" r="34" fill="#60a5fa"/><circle cx="84" cy="84" r="10" fill="#dbeafe" opacity="0.75"/></svg>'
        ),
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable"
      }
    ]
  });
}
function renderLivePage(options) {
  const token = escapeJs(options.token);
  const wsPath = escapeJs(options.wsPath ?? "/live/ws");
  const manifest = renderWebManifest();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no">
<meta name="robots" content="noindex, nofollow">
<meta name="chambervoice-page-version" content="${LIVE_PAGE_VERSION}">
<meta name="theme-color" content="#0b0f17">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="ChamberVoice">
<link rel="manifest" href="data:application/manifest+json,${encodeURIComponent(manifest)}">
<title>ChamberVoice Live</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0f17;
    --surf: #121824;
    --surf-muted: #182030;
    --border: #202a3c;
    --border-subtle: rgba(255,255,255,0.08);
    --txt: #f1f5f9;
    --txt-muted: #94a3b8;
    --txt-faint: rgba(255,255,255,0.38);
    --prim: #3b82f6;
    --succ: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --rad: 14px;
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono: ui-monospace, "SF Mono", monospace;
    /* Safe areas keep controls clear of the notch and the home indicator,
       which is the difference between a web page and a native-feeling call. */
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
  }

  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { height: 100%; margin: 0; overscroll-behavior: none; }

  body {
    background: var(--bg);
    color: var(--txt);
    font-family: var(--font);
    font-size: 15px;
    line-height: 1.5;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    /* 100vh first, 100dvh after: a browser without dvh support would discard
       the dvh declaration entirely and the page would grow with its content,
       pushing the call controls off the bottom of the screen. */
    height: 100vh;
    height: 100dvh;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }

  /* ---------- top bar ---------- */

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: calc(var(--safe-top) + 10px) 16px 6px;
    flex-shrink: 0;
  }

  .brand {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: var(--txt);
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  /* ---------- sub bar ---------- */

  .subbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 16px 8px;
    flex-shrink: 0;
    min-height: 34px;
  }

  .project-selector-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 10px 3px 8px;
    max-width: calc(100% - 90px);
    min-width: 0;
    flex: 0 1 auto;
  }

  .proj-icon {
    width: 14px;
    height: 14px;
    color: var(--txt-muted);
    flex-shrink: 0;
  }

  .project-select {
    background: transparent;
    color: var(--txt);
    border: none;
    font-size: 12px;
    font-family: inherit;
    font-weight: 600;
    cursor: pointer;
    text-overflow: ellipsis;
    white-space: nowrap;
    outline: none;
    min-width: 0;
    width: 100%;
    padding: 2px 0;
  }
  .project-select option {
    background: var(--surf);
    color: var(--txt);
  }

  .subbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .subbar-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    color: var(--txt-muted);
    text-decoration: none;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: color 120ms ease, border-color 120ms ease;
  }
  .subbar-btn svg {
    width: 12px;
    height: 12px;
  }
  .subbar-btn:hover {
    color: var(--txt);
    border-color: var(--prim);
  }
  .subbar-btn.btn-close {
    background: none;
    border-color: var(--border-subtle);
  }

  .btn-reconnect {
    margin-top: 14px;
    padding: 9px 20px;
    border-radius: 999px;
    background: var(--prim);
    color: #fff;
    border: none;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(59,130,246,0.35);
    transition: transform 120ms ease, opacity 120ms ease;
  }
  .btn-reconnect:active { transform: scale(0.96); }

  .error-card {
    display: none;
    margin: 12px auto 0;
    max-width: 480px;
    width: 92%;
    background: rgba(239, 68, 68, 0.14);
    border: 1px solid rgba(239, 68, 68, 0.4);
    border-radius: 12px;
    padding: 12px 14px;
    text-align: left;
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    box-sizing: border-box;
    flex-shrink: 0;
  }
  .error-card.visible {
    display: block;
    animation: error-card-in 160ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes error-card-in {
    from { opacity: 0; transform: translateY(-4px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .error-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .error-card-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    color: #fca5a5;
  }
  .error-card-title svg {
    width: 16px;
    height: 16px;
    stroke: #ef4444;
  }
  .btn-dismiss-error {
    background: none;
    border: none;
    color: var(--txt-muted);
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    padding: 0 4px;
  }
  .btn-dismiss-error:hover {
    color: #fff;
  }
  .error-card-text {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.5;
    color: #fecaca;
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid rgba(239, 68, 68, 0.25);
    border-radius: 6px;
    padding: 8px 10px;
    max-height: 110px;
    overflow-y: auto;
    word-break: break-word;
    user-select: text;
    -webkit-user-select: text;
  }
  .error-card-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 8px;
  }
  .btn-copy-error {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(239, 68, 68, 0.25);
    border: 1px solid rgba(239, 68, 68, 0.5);
    color: #fef2f2;
    padding: 6px 14px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .btn-copy-error:hover, .btn-copy-error:active {
    background: rgba(239, 68, 68, 0.4);
    border-color: rgba(239, 68, 68, 0.7);
  }
  .btn-copy-error svg {
    width: 14px;
    height: 14px;
  }
  .caption.log.err {
    cursor: pointer;
  }
  .caption.log.err:hover {
    background: rgba(239, 68, 68, 0.16);
  }

  .auth-modal {
    position: fixed;
    inset: 0;
    background: rgba(11, 15, 23, 0.88);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 50;
    padding: 20px;
  }
  .auth-card {
    background: var(--surf);
    border: 1px solid var(--border);
    border-radius: 18px;
    padding: 24px;
    max-width: 340px;
    width: 100%;
    text-align: center;
    box-shadow: 0 20px 40px rgba(0,0,0,0.6);
  }
  .auth-title { font-size: 17px; font-weight: 700; color: var(--txt); }
  .auth-desc { font-size: 13px; color: var(--txt-muted); margin: 6px 0 16px; }
  .auth-input {
    width: 100%;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
    color: var(--txt);
    font-size: 14px;
    outline: none;
    margin-bottom: 12px;
    box-sizing: border-box;
  }
  .auth-input:focus { border-color: var(--prim); }
  .auth-error { color: var(--err); font-size: 12px; margin-bottom: 10px; }
  .btn-auth {
    width: 100%;
    padding: 10px;
    border-radius: 10px;
    background: var(--prim);
    color: #fff;
    border: none;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    font-size: 12px;
    font-weight: 600;
    color: var(--txt-muted);
    white-space: nowrap;
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--txt-faint); flex-shrink: 0; }
  .pill.live { color: var(--succ); border-color: rgba(16,185,129,0.35); }
  .pill.live .dot { background: var(--succ); box-shadow: 0 0 0 3px rgba(16,185,129,0.15); }
  .pill.speaking { color: var(--prim); border-color: rgba(59,130,246,0.35); }
  .pill.speaking .dot { background: var(--prim); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
  .pill.muted { color: var(--warn); border-color: rgba(245,158,11,0.35); }
  .pill.muted .dot { background: var(--warn); }
  .pill.error { color: var(--err); border-color: rgba(239,68,68,0.35); }
  .pill.error .dot { background: var(--err); }

  .cost-pill-btn {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--border-subtle);
    border-radius: 9999px;
    padding: 3px 9px;
    display: inline-flex;
    align-items: center;
    cursor: pointer;
    text-decoration: none;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .cost-pill-btn:hover, .cost-pill-btn:active {
    background: rgba(255, 255, 255, 0.1);
    border-color: rgba(255, 255, 255, 0.2);
  }

  .cost {
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--txt-muted);
  }

  .cost-sheet-body {
    padding: 0 16px 28px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .cost-summary-card {
    background: var(--surf-muted);
    border: 1px solid var(--border-col);
    border-radius: 12px;
    padding: 16px;
    text-align: center;
  }
  .cost-summary-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--txt-muted);
  }
  .cost-summary-val {
    font-family: var(--mono);
    font-size: 28px;
    font-weight: 700;
    color: var(--succ);
    margin: 4px 0;
  }
  .cost-summary-sub {
    font-size: 12px;
    color: var(--txt-muted);
  }
  .cost-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .cost-grid-item {
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 10px;
  }
  .cost-item-label {
    font-size: 11px;
    color: var(--txt-muted);
    margin-bottom: 2px;
  }
  .cost-item-val {
    font-family: var(--mono);
    font-size: 14px;
    font-weight: 600;
    color: var(--txt);
  }
  .cost-item-sub {
    font-size: 10px;
    color: var(--txt-muted);
    margin-top: 2px;
  }
  .cost-section-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--txt-muted);
    margin-top: 4px;
  }
  .savings-card {
    background: rgba(16, 185, 129, 0.06);
    border: 1px solid rgba(16, 185, 129, 0.2);
    border-radius: 10px;
    padding: 12px 14px;
  }
  .savings-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12.5px;
    font-weight: 500;
  }
  .savings-sub {
    font-size: 11px;
    color: var(--txt-muted);
    margin-top: 2px;
  }
  .savings-divider {
    height: 1px;
    background: rgba(255, 255, 255, 0.07);
    margin: 8px 0;
  }

  /* ---------- call stage ---------- */

  .stage {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    /* Centring is faked with margin:auto rather than justify-content, because
       a centred flex container clips overflow at both ends and its scroll
       area becomes unreachable. margin:auto collapses gracefully the moment
       the content is taller than the stage, which is what keeps the captions
       scrollable and the controls on screen. */
    padding: 0 20px;
    gap: 14px;
    text-align: center;
  }

  .orb-wrap {
    width: min(62vw, 260px);
    height: min(62vw, 260px);
    flex-shrink: 1;
    min-height: 120px;
    pointer-events: none;
  }
  #orb { width: 100%; height: 100%; display: block; }

  .stage-text { max-width: 30ch; flex-shrink: 0; }

  /* The orb and its status text sit in one group whose auto margins centre it
     in an empty call. Once the conversation starts the hero parks at the top
     and its free space belongs to the transcript, which grows instead of
     being pinned against the controls. */
  .stage-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    margin-block: auto;
    flex-shrink: 1;
    min-height: 160px;
  }

  body.has-captions .stage-hero {
    margin-block: 18px 0;
    flex-shrink: 0;
    min-height: 0;
  }

  .voice-state {
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    margin: 0;
  }

  .voice-hint {
    margin: 6px 0 0;
    font-size: 13.5px;
    color: var(--txt-muted);
    min-height: 20px;
  }

  /* Captions take the remaining stage while the controls keep their fixed
     ground: flex-basis grows the transcript area and min-height keeps a
     readable window even mid-conversation. */
  .captions {
    width: 100%;
    max-width: 520px;
    flex: 1 1 0;
    min-height: 84px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 2px;
    user-select: text;
  }

  .caption { margin: 0; font-size: 15.5px; line-height: 1.55; text-align: left; }
  .caption.user { color: var(--succ); font-weight: 600; }
  .caption.model { color: var(--txt); }
  .caption.log { color: var(--txt-faint); font-size: 12.5px; font-family: var(--mono); word-break: break-word; }
  .caption.log.tool { color: #38bdf8; }
  .caption.log.supervisor { color: #fbbf24; }
  .caption.log.err { color: #fca5a5; }
  .caption.log.ok { color: #86efac; }

  .caption.streaming::after {
    content: '';
    display: inline-block;
    width: 7px; height: 14px;
    margin-left: 3px;
    vertical-align: -2px;
    background: currentColor;
    opacity: 0.5;
    animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink { to { visibility: hidden; } }

  /* Each word fades in, so a spoken sentence appears at the pace it is said */
  @keyframes wordIn { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
  .w { display: inline; opacity: 0; animation: wordIn 260ms ease forwards; }

  /* ---------- controls ---------- */

  .controls {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 16px 16px calc(var(--safe-bottom) + 18px);
  }

  .control-row {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 20px;
    width: 100%;
  }

  /* Pill actions for the stopped state. They are display:none until needed,
     so they never occupy space in the active call row. */
  .action-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-family: inherit;
    font-size: 13.5px;
    font-weight: 600;
    padding: 13px 20px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surf-muted);
    color: var(--txt);
    cursor: pointer;
    transition: transform 140ms ease, background 140ms ease, border-color 140ms ease;
  }
  .action-btn:active { transform: scale(0.96); }
  .action-btn svg { width: 17px; height: 17px; }
  .action-btn.primary { background: var(--prim); border-color: var(--prim); color: #fff; }

  /* 64px targets: a call control missed on a phone is a call dropped. */
  .cbtn {
    width: 64px; height: 64px;
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--surf-muted);
    color: var(--txt);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer;
    transition: transform 140ms ease, background 140ms ease, opacity 140ms ease;
    flex-shrink: 0;
  }
  .cbtn:active:not(:disabled) { transform: scale(0.92); }
  .cbtn:disabled { opacity: 0.4; cursor: default; }
  .cbtn svg { width: 26px; height: 26px; }
  .cbtn.on { background: var(--txt); color: var(--bg); border-color: var(--txt); }
  .cbtn.hang { background: var(--err); border-color: var(--err); color: #fff; }
  .cbtn.warn { background: var(--warn); border-color: var(--warn); color: #1a1205; }
  .cbtn.go { background: var(--succ); border-color: var(--succ); color: #04231a; }
  .cbtn .mic-slash { display: none; }
  .cbtn.muted-active {
    background: rgba(245, 158, 11, 0.18) !important;
    border-color: rgba(245, 158, 11, 0.7) !important;
    color: var(--warn) !important;
    box-shadow: 0 0 16px rgba(245, 158, 11, 0.25);
  }
  .cbtn.muted-active .mic-slash {
    display: inline;
    stroke: var(--warn);
  }
  .cbtn-cell.is-muted .cbtn-label {
    color: var(--warn);
    font-weight: 700;
  }

  .cbtn-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--txt-faint);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    margin-top: 7px;
  }
  .cbtn-cell { display: flex; flex-direction: column; align-items: center; }

  .sheet-handle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 9px 16px;
    border-radius: 999px;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--txt-muted);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .sheet-handle .count {
    background: var(--surf-muted);
    border-radius: 999px;
    padding: 1px 8px;
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .sheet-handle .count.alert { background: rgba(245,158,11,0.18); color: var(--warn); }

  /* ---------- sessions sheet ---------- */

  .scrim {
    position: fixed; inset: 0;
    background: rgba(0,0,0,0.55);
    display: none;
    z-index: 20;
  }
  /* display:none when closed removes the scrim from the layout entirely, so
     it cannot intercept taps in any engine, however it implements hit
     testing. The fade is an animation rather than a transition because
     display does not transition. */
  .scrim.open {
    display: block;
    animation: scrimIn 240ms ease forwards;
  }
  @keyframes scrimIn { from { opacity: 0; } to { opacity: 1; } }

  .sheet {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    z-index: 21;
    background: var(--surf);
    border-top-left-radius: 22px;
    border-top-right-radius: 22px;
    border-top: 1px solid var(--border);
    display: none;
    height: 75vh;
    height: 75dvh;
    max-height: 95dvh;
    flex-direction: column;
    padding-bottom: var(--safe-bottom);
    box-shadow: 0 -10px 40px rgba(0,0,0,0.5);
    /* The height transition makes a snap point land smoothly; a finger drag
       removes it so the sheet tracks the touch one-to-one. */
    transition: height 240ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .sheet.open { display: flex; animation: sheetIn 280ms cubic-bezier(0.32, 0.72, 0, 1) forwards; }
  .sheet.dragging { transition: none; }

  @keyframes sheetIn { from { transform: translateY(100%); } to { transform: none; } }

  .sheet-grip {
    width: 40px; height: 4px; border-radius: 2px;
    background: var(--border);
    margin: 10px auto 4px;
    flex-shrink: 0;
    /* The grip and header are the drag handles, so the browser must not
       claim those touches for page scroll. */
    touch-action: none;
    cursor: grab;
  }

  .sheet-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 18px 12px;
    flex-shrink: 0;
    touch-action: none;
  }
  .sheet-title { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--txt-muted); }
  .sheet-close {
    background: none; border: none; color: var(--txt-muted);
    font-family: inherit; font-size: 14px; font-weight: 600;
    padding: 8px 4px; cursor: pointer;
  }

  .session-list, .task-list {
    /* min-height:0 is what lets the list scroll inside the sheet: a flex
       child defaults to min-height:auto and grows the sheet instead. */
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 0 14px 18px;
    display: flex; flex-direction: column; gap: 9px;
  }

  /* ---------- task cards (mirrors the GitHub Task Board) ---------- */

  .task-card {
    padding: 13px 14px 12px;
    border-radius: var(--rad);
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--prim);
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: background 150ms ease, border-color 150ms ease;
  }
  .task-card:hover { background: var(--surf); border-color: var(--border); }
  .task-card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .task-id-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .task-num { font-size: 11.5px; font-weight: 700; color: var(--prim); font-family: var(--mono); flex-shrink: 0; }
  .task-repo {
    font-size: 10.5px; font-family: var(--mono);
    padding: 1px 8px; border-radius: 999px;
    background: rgba(88, 166, 255, 0.12);
    color: #58a6ff;
    border: 1px solid rgba(88, 166, 255, 0.28);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .task-state {
    font-size: 10px; font-weight: 700;
    text-transform: uppercase; letter-spacing: 0.05em;
    padding: 2px 8px; border-radius: 999px; flex-shrink: 0;
    background: rgba(16, 185, 129, 0.14);
    color: var(--succ);
    border: 1px solid rgba(16, 185, 129, 0.32);
  }
  .task-state.closed {
    background: rgba(148, 163, 184, 0.12);
    color: var(--txt-muted);
    border-color: var(--border);
  }
  .task-title { font-size: 14px; font-weight: 600; line-height: 1.35; word-break: break-word; }
  .task-labels { display: flex; flex-wrap: wrap; gap: 6px; }
  .task-label {
    font-size: 10.5px; font-weight: 600;
    padding: 2px 9px; border-radius: 999px;
    font-family: var(--mono);
    /* background / colour / border are set inline per label colour */
  }

  .session {
    padding: 13px 14px;
    border-radius: var(--rad);
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--txt-faint);
  }
  .session.s-busy, .session.s-running { border-left-color: var(--succ); }
  .session.s-waiting-permission, .session.s-waiting-question {
    border-left-color: var(--warn);
    background: rgba(245,158,11,0.07);
  }
  .session.s-retrying { border-left-color: var(--err); }

  .session-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .session-name {
    font-size: 14.5px; font-weight: 600; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-when { font-size: 12px; font-weight: 600; color: var(--txt-faint); font-family: var(--mono); flex-shrink: 0; }
  .session-when.busy { color: var(--succ); }
  .session-when.waiting { color: var(--warn); }
  .session-sub { margin-top: 5px; font-size: 12px; color: var(--txt-muted); font-family: var(--mono); }

  .empty { text-align: center; color: var(--txt-faint); font-size: 13.5px; padding: 26px 16px; }

  /* ---------- notice ---------- */

  .notice {
    position: fixed;
    left: 14px; right: 14px;
    top: calc(var(--safe-top) + 62px);
    z-index: 30;
    background: var(--surf);
    border: 1px solid var(--border);
    border-radius: var(--rad);
    padding: 12px 14px;
    font-size: 13px;
    color: var(--txt-muted);
    box-shadow: 0 10px 30px rgba(0,0,0,0.4);
    opacity: 0;
    transform: translateY(-8px);
    pointer-events: none;
    transition: opacity 200ms ease, transform 200ms ease;
  }
  .notice.show { opacity: 1; transform: none; }
  .notice.warn { border-color: rgba(245,158,11,0.4); color: #fcd34d; }
  .notice.err { border-color: rgba(239,68,68,0.4); color: #fca5a5; }

  /* ---------- phone column ---------- */

  /* The column holding the top bar, stage and controls must itself be the
     flexed element that fills the screen: left unstated it sized to its
     content, so the stage never received the screen's height and the
     transcript squeezed the controls. */
  .main-col {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  /* ---------- wider screens ---------- */

  /* The phone layout is the design. A larger screen only gets more breathing
     room and a persistent session column, never a different structure. */
  @media (min-width: 900px) and (min-height: 560px) {
    body { flex-direction: row; }
    .main-col { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    #sheet {
      display: flex;
      position: static;
      width: 330px;
      max-height: none;
      border-radius: 0;
      border-top: none;
      border-left: 1px solid var(--border);
      height: 100%;
      animation: none;
    }
    #sheet .sheet-grip { display: none; }
    #sheet .sheet-close { display: none; }
    #sheet .sheet-handle { display: none; }

    #taskSheet, #costSheet {
      position: fixed;
      right: 0;
      top: 0;
      bottom: 0;
      width: min(440px, 90vw);
      height: 100% !important;
      max-height: none;
      border-radius: 0;
      border-left: 1px solid var(--border-col);
      transform: translateX(100%);
      transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      z-index: 100;
      display: flex;
    }
    #taskSheet.open, #costSheet.open {
      transform: translateX(0);
    }
    #taskSheet.open ~ .scrim, #costSheet.open ~ .scrim {
      display: block;
      z-index: 90;
    }
    .orb-wrap { width: min(34vw, 300px); height: min(34vw, 300px); }
  }

  @media (prefers-reduced-motion: reduce) {
    .w { animation: none; opacity: 1; }
    .sheet { transition: none; }
  }

  .transcript-box::-webkit-scrollbar, .session-list::-webkit-scrollbar, .captions::-webkit-scrollbar { width: 6px; }
  .transcript-box::-webkit-scrollbar-thumb, .session-list::-webkit-scrollbar-thumb, .captions::-webkit-scrollbar-thumb {
    background: var(--border); border-radius: 3px;
  }
</style>
</head>
<body>

<div class="main-col">
  <header class="topbar">
    <span class="brand">ChamberVoice</span>
    <div class="topbar-right">
      <div class="pill" id="statusPill">
        <span class="dot"></span>
        <span id="statusText">Starting</span>
      </div>
      <button id="btnCostDetails" class="cost-pill-btn" type="button" aria-label="View Cost & Usage Details">
        <span class="call-duration" id="callDuration" style="font-family: var(--mono); font-size: 12px; font-weight: 600; color: var(--txt-muted);">00:00</span>
        <span class="pill-divider" id="pillDivider" style="opacity: 0.4; margin: 0 4px; font-family: var(--mono); font-size: 11px; color: var(--txt-muted);">\xB7</span>
        <span class="cost" id="cost"></span>
      </button>
    </div>
  </header>

  <div class="subbar">
    <div class="project-selector-wrap">
      <svg class="proj-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
      </svg>
      <select id="projectSelect" class="project-select" aria-label="Select Project">
        <option value="">Current Project</option>
      </select>
    </div>
    <div class="subbar-actions">
      <button id="linkTaskboard" class="subbar-btn" type="button" title="Open Task Board">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        <span>Tasks</span>
      </button>
      <button id="btnCloseWindow" class="subbar-btn btn-close" type="button" title="Close Window" style="display:none;">
        <span>Close</span>
      </button>
    </div>
  </div>

  <main class="stage">
    <div class="stage-hero">
      <div class="orb-wrap">
        <canvas id="orb"></canvas>
      </div>

      <div class="stage-text">
        <h1 class="voice-state" id="voiceState">Requesting microphone</h1>
        <p class="voice-hint" id="voiceHint">Allow access when your browser asks</p>
      </div>
    </div>

    <div class="captions" id="captions"></div>

    <div class="error-card" id="errorCard" role="alert" aria-live="assertive">
      <div class="error-card-header">
        <span class="error-card-title">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="8" x2="12" y2="12"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span id="errorTitle">Connection error</span>
        </span>
        <button class="btn-dismiss-error" id="btnDismissError" type="button" aria-label="Dismiss error">&times;</button>
      </div>
      <div class="error-card-text" id="errorText"></div>
      <div class="error-card-actions">
        <button class="btn-copy-error" id="btnCopyError" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span id="btnCopyErrorLabel">Copy error</span>
        </button>
      </div>
    </div>
  </main>

  <div class="controls">
    <button class="sheet-handle" id="sheetOpen" type="button">
      Sessions <span class="count" id="sessionCount">0</span>
    </button>

    <div class="control-row">
      <div class="cbtn-cell" id="muteCell">
        <button class="cbtn" id="btnMute" type="button" disabled aria-label="Mute microphone">
          <svg class="mic-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
            <line x1="12" y1="19" x2="12" y2="23"/>
            <line class="mic-slash" x1="2" y1="2" x2="22" y2="22" stroke="currentColor" stroke-width="2.5" />
          </svg>
        </button>
        <span class="cbtn-label" id="muteLabel">Mute</span>
      </div>

      <div class="cbtn-cell" id="hangCell">
        <button class="cbtn hang" id="btnHangUp" type="button" disabled aria-label="End call">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
            <line x1="23" y1="1" x2="1" y2="23"/>
          </svg>
        </button>
        <span class="cbtn-label">End</span>
      </div>

      <div class="cbtn-cell" id="standbyCell">
        <button class="cbtn" id="btnStandby" type="button" aria-label="Enter standby">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
          </svg>
        </button>
        <span class="cbtn-label">Standby</span>
      </div>

      <div class="cbtn-cell" id="wakeCell" style="display:none;">
        <button class="cbtn go" id="btnWake" type="button" aria-label="Wake the call">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
            <line x1="12" y1="19" x2="12" y2="23"/>
          </svg>
        </button>
        <span class="cbtn-label">Wake</span>
      </div>

      <button class="action-btn" id="btnReset" type="button" style="display:none;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 2v6h6"/>
          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L3 8"/>
        </svg>
        Reset Conversation
      </button>
      <button class="action-btn primary" id="btnResume" type="button" style="display:none;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
          <path d="M23 1l-9 9"/>
          <path d="M17 1h6v6"/>
        </svg>
        Resume Call
      </button>
    </div>
  </div>
</div>

<div class="scrim" id="scrim"></div>

<aside class="sheet" id="sheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title">Active sessions</span>
    <button class="sheet-close" id="sheetClose" type="button">Done</button>
  </div>
  <div class="session-list" id="sessionList">
    <div class="empty">No sessions yet.</div>
  </div>
</aside>

<aside class="sheet" id="taskSheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title" id="taskSheetTitle">Task Board</span>
    <button class="sheet-close" id="taskSheetClose" type="button">Done</button>
  </div>
  <div class="task-list" id="taskList">
    <div class="empty">No tasks yet.</div>
  </div>
</aside>

<aside class="sheet" id="costSheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title">Cost & Usage Telemetry</span>
    <button class="sheet-close" id="costSheetClose" type="button">Done</button>
  </div>
  <div class="cost-sheet-body">
    <div class="cost-summary-card">
      <div class="cost-summary-label">Estimated Total Cost</div>
      <div class="cost-summary-val" id="csTotalCost">$0.0000</div>
      <div class="cost-summary-sub" id="csModelName">&mdash;</div>
    </div>

    <div class="cost-grid" style="margin-bottom: 2px;">
      <div class="cost-grid-item" style="grid-column: 1 / -1;">
        <div class="cost-item-label">Call Duration</div>
        <div class="cost-item-val" id="csCallDurationVal">00:00</div>
        <div class="cost-item-sub" id="csCallDurationSub">0s active</div>
      </div>
    </div>

    <div class="cost-grid">
      <div class="cost-grid-item">
        <div class="cost-item-label">Input Audio</div>
        <div class="cost-item-val" id="csAudioInVal">$0.0000</div>
        <div class="cost-item-sub" id="csAudioInTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Output Audio</div>
        <div class="cost-item-val" id="csAudioOutVal">$0.0000</div>
        <div class="cost-item-sub" id="csAudioOutTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Context (Input Text)</div>
        <div class="cost-item-val" id="csTextInVal">$0.0000</div>
        <div class="cost-item-sub" id="csTextInTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Model Thinking</div>
        <div class="cost-item-val" id="csThinkVal">$0.0000</div>
        <div class="cost-item-sub" id="csThinkTok">0 tokens</div>
      </div>
    </div>

    <div class="cost-section-title">Optimization & Savings</div>
    <div class="savings-card">
      <div class="savings-row">
        <span>Cold Standby Saved</span>
        <strong id="csStandbySaved" style="color: var(--succ);">$0.0000</strong>
      </div>
      <div class="savings-sub" id="csStandbyTime">0s cold sleep ($0 token burn)</div>
      <div class="savings-divider"></div>
      <div class="savings-row">
        <span>Compaction Status</span>
        <strong id="csCompactionStatus" style="color: var(--txt-muted);">Monitoring</strong>
      </div>
      <div class="savings-sub" id="csCompactionSaved">Preserving recent verbatim turns</div>
    </div>
  </div>
</aside>

<div class="notice" id="notice"></div>

<div id="authModal" class="auth-modal" style="display:none;">
  <div class="auth-card">
    <div class="auth-title">Unlock ChamberVoice</div>
    <p class="auth-desc">Enter your OpenChamber password to connect</p>
    <form id="authForm" onsubmit="return false;">
      <input type="password" id="authPassword" class="auth-input" placeholder="Password" autocomplete="current-password" required />
      <div id="authError" class="auth-error" style="display:none;"></div>
      <button type="submit" id="btnAuthSubmit" class="btn-auth">Connect</button>
    </form>
  </div>
</div>

<script>${renderOrbScript()}</script>
<script>${renderAudioScript()}</script>
<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var NEEDS_AUTH = ${options.needsAuth ? "true" : "false"};

  var statusPill = document.getElementById('statusPill');
  var statusText = document.getElementById('statusText');
  var voiceState = document.getElementById('voiceState');
  var voiceHint = document.getElementById('voiceHint');
  var captions = document.getElementById('captions');
  var costEl = document.getElementById('cost');
  var callDurationEl = document.getElementById('callDuration');
  var callStartedAtClient = 0;
  var standbySavedSecondsClient = 0;

  function formatDurationClock(totalSecs) {
    if (!totalSecs || totalSecs <= 0 || isNaN(totalSecs)) return '00:00';
    var sec = Math.max(0, Math.floor(totalSecs));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    var mm = m < 10 ? '0' + m : '' + m;
    var ss = s < 10 ? '0' + s : '' + s;
    return mm + ':' + ss;
  }
  var sessionList = document.getElementById('sessionList');
  var sessionCount = document.getElementById('sessionCount');
  var btnMute = document.getElementById('btnMute');
  var muteLabel = document.getElementById('muteLabel');
  var muteCell = document.getElementById('muteCell');
  var btnHangUp = document.getElementById('btnHangUp');
  var hangCell = document.getElementById('hangCell');
  var standbyCell = document.getElementById('standbyCell');
  var btnStandby = document.getElementById('btnStandby');
  var wakeCell = document.getElementById('wakeCell');
  var btnWake = document.getElementById('btnWake');
  var btnReset = document.getElementById('btnReset');
  var btnResume = document.getElementById('btnResume');
  var sheet = document.getElementById('sheet');
  var scrim = document.getElementById('scrim');
  var noticeEl = document.getElementById('notice');

  var projectSelect = document.getElementById('projectSelect');
  var btnCloseWindow = document.getElementById('btnCloseWindow');
  var authModal = document.getElementById('authModal');
  var authPassword = document.getElementById('authPassword');
  var authError = document.getElementById('authError');
  var btnAuthSubmit = document.getElementById('btnAuthSubmit');
  var taskSheet = document.getElementById('taskSheet');
  var taskList = document.getElementById('taskList');
  var taskSheetClose = document.getElementById('taskSheetClose');
  var linkTaskboard = document.getElementById('linkTaskboard');
  var costSheet = document.getElementById('costSheet');
  var costSheetClose = document.getElementById('costSheetClose');
  var btnCostDetails = document.getElementById('btnCostDetails');

  var errorCard = document.getElementById('errorCard');
  var errorTitle = document.getElementById('errorTitle');
  var errorText = document.getElementById('errorText');
  var btnDismissError = document.getElementById('btnDismissError');
  var btnCopyError = document.getElementById('btnCopyError');
  var btnCopyErrorLabel = document.getElementById('btnCopyErrorLabel');
  var lastErrorDetail = '';

  var isDesktopWindow = Boolean(window.opener || (window.innerWidth > 800 && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)));
  if (isDesktopWindow && btnCloseWindow) {
    btnCloseWindow.style.display = 'inline-flex';
  }
  if (btnCloseWindow) {
    btnCloseWindow.addEventListener('click', function () {
      try { window.close(); } catch (e) {}
      setStage('Window closed', 'You can safely close this browser tab');
    });
  }

  var ws = null;
  var muted = false;
  var stopped = false;
  var standby = false;
  var speaking = false;
  var turns = {};
  var noticeTimer = null;

  var orb = window.ChamberVoiceOrb.create(document.getElementById('orb'));
  orb.setStatus('connecting');

  // ---------- presentation ----------

  function setStatus(cls, text) {
    statusPill.className = 'pill' + (cls ? ' ' + cls : '');
    statusText.textContent = text;
  }

  function setStage(state, hint) {
    voiceState.textContent = state;
    if (hint !== undefined) voiceHint.textContent = hint;
  }

  /**
   * The call row holds two mutually exclusive sets: the live call controls
   * (mute / end) while connected, and the stopped actions (reset / resume)
   * after a call ends. Only one set is display:flex at a time, so the row
   * always has exactly the visible children it centres.
   */
  function setCallControls(mode) {
    var active = mode === 'active';
    var sleeping = mode === 'standby';
    var stoppedMode = mode === 'stopped';
    if (muteCell) muteCell.style.display = active ? 'flex' : 'none';
    if (hangCell) hangCell.style.display = (active || sleeping) ? 'flex' : 'none';
    if (standbyCell) standbyCell.style.display = active ? 'flex' : 'none';
    if (wakeCell) wakeCell.style.display = sleeping ? 'flex' : 'none';
    if (btnReset) btnReset.style.display = stoppedMode ? 'inline-flex' : 'none';
    if (btnResume) btnResume.style.display = stoppedMode ? 'inline-flex' : 'none';
  }

  /** Wipe the on-screen conversation so a fresh call starts visually clean. */
  function resetTranscript() {
    turns = {};
    captions.innerHTML = '';
    captions.scrollTop = 0;
    document.body.classList.remove('has-captions');
  }

  function setMuteVisual(isMuted) {
    if (btnMute) {
      btnMute.classList.toggle('muted-active', isMuted);
      btnMute.classList.toggle('on', isMuted);
    }
    if (muteCell) muteCell.classList.toggle('is-muted', isMuted);
    if (muteLabel) muteLabel.textContent = isMuted ? 'Muted' : 'Mute';
  }

  /**
   * Standby keeps the call connected but mutes the microphone, so room speech
   * and side conversations trigger nothing. The server holds spoken alerts
   * until wakeFromStandby reports the chime has played, so the agent never
   * talks over the cue.
   */
  function enterStandby(reason) {
    if (standby || stopped) return;
    standby = true;
    muted = true;
    audio.setMuted(true);
    setMuteVisual(true);
    orb.setStatus('paused');
    setStatus('standby', 'Standby');
    setStage('Standby', reason || 'Waiting for a session to finish or need attention');
    setCallControls('standby');
    send({ type: 'control', action: 'standby' });
  }

  function wakeFromStandby(source) {
    if (!standby) return;
    standby = false;
    setStage('Waking up...', '');
    var finish = function () {
      if (stopped) return;
      muted = false;
      audio.setMuted(false);
      setMuteVisual(false);
      orb.setStatus('connected');
      setStatus('live', 'Listening');
      setStage('Listening', 'Say what you need');
      setCallControls('active');
      send({ type: 'control', action: 'wake' });
      if (source === 'alert') notify('A session needs attention');
    };
    if (typeof audio.playWakeChime === 'function') audio.playWakeChime(finish);
    else finish();
  }

  function copyText(text, onCopied) {
    if (!text) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(onCopied).catch(fallback);
    } else {
      fallback();
    }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        onCopied();
      } catch (e) {}
    }
  }

  function showError(title, detail) {
    if (!errorCard || !detail) return;
    lastErrorDetail = String(detail);
    if (errorTitle) errorTitle.textContent = title || 'Error';
    if (errorText) errorText.textContent = lastErrorDetail;
    if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
    errorCard.classList.add('visible');
  }

  function hideError() {
    if (!errorCard) return;
    errorCard.classList.remove('visible');
    lastErrorDetail = '';
  }

  if (btnDismissError) {
    btnDismissError.addEventListener('click', hideError);
  }

  if (btnCopyError) {
    btnCopyError.addEventListener('click', function () {
      copyText(lastErrorDetail, function () {
        if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copied';
        notify('Copied error to clipboard');
        setTimeout(function () {
          if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
        }, 2000);
      });
    });
  }

  function notify(text, kind) {
    noticeEl.textContent = text;
    noticeEl.className = 'notice show' + (kind ? ' ' + kind : '');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      noticeEl.className = 'notice' + (kind ? ' ' + kind : '');
    }, 5200);
  }

  function clearEmpty(node) {
    var empty = node.querySelector('.empty');
    if (empty) empty.remove();
  }

  /**
   * Render a turn. Model speech animates word by word so the caption tracks
   * the voice; a log line appears at once because nobody is speaking it.
   */
  function appendCaption(role, text, turnId, isFinal) {
    if (role === 'user') noteUserActivity();
    var isNearBottom = (captions.scrollHeight - captions.scrollTop - captions.clientHeight) < 100;

    if (turnId && turns[turnId]) {
      var open = turns[turnId];
      if (text) appendWords(open, text, role === 'model');
      if (isFinal) {
        open.classList.remove('streaming');
        delete turns[turnId];
      }
      if (isNearBottom) captions.scrollTop = captions.scrollHeight;
      return;
    }
    if (!text) return;

    clearEmpty(captions);
    // The first caption switches the stage from a centred orb to a
    // transcript-led layout, so the conversation gets the space.
    document.body.classList.add('has-captions');

    var p = document.createElement('p');
    var cls = role === 'tool' ? 'log' : role;
    p.className = 'caption ' + cls;
    if (role === 'tool') {
      if (text.indexOf('[Error]') === 0) {
        p.classList.add('err');
        p.title = 'Tap to copy error';
        p.addEventListener('click', function () {
          copyText(text.slice(7).trim(), function () {
            notify('Copied error to clipboard');
          });
        });
        showError('Tool error', text.slice(7).trim());
      }
      else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) p.classList.add('ok');
      else if (text.indexOf('[Tool]') === 0) p.classList.add('tool');
      else if (text.indexOf('[Supervisor]') === 0) p.classList.add('supervisor');
    }

    appendWords(p, text, role === 'model');
    captions.appendChild(p);

    if (turnId && !isFinal) {
      p.classList.add('streaming');
      turns[turnId] = p;
    }

    // Keep full history (up to 500 entries) so the user can scroll up and view turns
    while (captions.children.length > 500) captions.removeChild(captions.firstChild);
    if (isNearBottom) captions.scrollTop = captions.scrollHeight;
  }

  function appendWords(node, text, animate) {
    if (!animate) {
      node.appendChild(document.createTextNode(text));
      return;
    }
    var words = text.split(/(\\s+)/);
    for (var i = 0; i < words.length; i++) {
      if (!words[i]) continue;
      if (/^\\s+$/.test(words[i])) {
        node.appendChild(document.createTextNode(words[i]));
        continue;
      }
      var span = document.createElement('span');
      span.className = 'w';
      span.textContent = words[i];
      span.style.animationDelay = Math.min(i * 28, 400) + 'ms';
      node.appendChild(span);
    }
  }

  // ---------- sessions ----------

  function formatDuration(ms) {
    if (ms === null || ms === undefined) return '';
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h';
    return Math.floor(h / 24) + 'd';
  }

  function renderSessions(list) {
    sessionList.innerHTML = '';
    sessionCount.textContent = String(list.length);

    var needing = 0;
    for (var n = 0; n < list.length; n++) {
      var a = list[n].activity;
      if (a === 'waiting-permission' || a === 'waiting-question') needing++;
    }
    sessionCount.className = needing > 0 ? 'count alert' : 'count';

    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No sessions yet.';
      sessionList.appendChild(empty);
      return;
    }

    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var activity = s.activity || 'unknown';
      var item = document.createElement('div');
      item.className = 'session s-' + String(activity).replace(/[^a-z-]/gi, '');

      var top = document.createElement('div');
      top.className = 'session-top';

      var name = document.createElement('div');
      name.className = 'session-name';
      name.textContent = s.title || s.id;

      var when = document.createElement('span');
      var busy = activity === 'busy' || activity === 'running';
      var waiting = activity === 'waiting-permission' || activity === 'waiting-question';
      when.className = 'session-when' + (busy ? ' busy' : waiting ? ' waiting' : '');
      when.textContent = busy ? 'working' : waiting ? 'needs you' : formatDuration(s.idleMs);

      top.appendChild(name);
      top.appendChild(when);
      item.appendChild(top);

      var sub = document.createElement('div');
      sub.className = 'session-sub';
      sub.textContent = s.worktree ? s.worktree : activity;
      item.appendChild(sub);

      sessionList.appendChild(item);
    }
  }

  // ---------- sheet ----------

  function openSheet() {
    closeTaskSheet();
    closeCostSheet();
    sheet.style.height = '';
    sheet.classList.add('open');
    scrim.classList.add('open');
  }
  function closeSheet() {
    sheet.classList.remove('open');
    if ((!taskSheet || !taskSheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  function openTaskSheet() {
    closeSheet();
    closeCostSheet();
    if (taskSheet) {
      taskSheet.style.height = '';
      taskSheet.classList.add('open');
    }
    scrim.classList.add('open');
    loadTasks();
  }

  function closeTaskSheet() {
    if (taskSheet) taskSheet.classList.remove('open');
    if ((!sheet || !sheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  function openCostSheet() {
    closeSheet();
    closeTaskSheet();
    if (costSheet) {
      costSheet.style.height = '';
      costSheet.classList.add('open');
    }
    scrim.classList.add('open');
  }

  function closeCostSheet() {
    if (costSheet) costSheet.classList.remove('open');
    if ((!sheet || !sheet.classList.contains('open')) && (!taskSheet || !taskSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  document.getElementById('sheetOpen').addEventListener('click', openSheet);
  document.getElementById('sheetClose').addEventListener('click', closeSheet);
  if (taskSheetClose) taskSheetClose.addEventListener('click', closeTaskSheet);
  if (costSheetClose) costSheetClose.addEventListener('click', closeCostSheet);
  if (btnCostDetails) {
    btnCostDetails.addEventListener('click', function (e) {
      e.preventDefault();
      openCostSheet();
    });
  }
  if (linkTaskboard) {
    linkTaskboard.addEventListener('click', function (e) {
      e.preventDefault();
      openTaskSheet();
    });
  }
  scrim.addEventListener('click', function () {
    closeSheet();
    closeTaskSheet();
    closeCostSheet();
  });

  // ---------- sheet drag (touch) ----------

  // Three snap heights. 75dvh is the CSS default, so an un-dragged sheet
  // lands exactly where it always did; 35 is a glance and 95 is full.
  var SHEET_SNAPS = ['35dvh', '75dvh', '95dvh'];

  function attachSheetDrag(el) {
    if (!el) return;
    var grip = el.querySelector('.sheet-grip');
    var head = el.querySelector('.sheet-head');
    var startY = 0;
    var startH = 0;
    var lastY = 0;
    var lastT = 0;
    var velocity = 0;
    var dragging = false;

    function onStart(e) {
      if (!el.classList.contains('open')) return;
      // Let the Done button receive its own tap.
      if (e.target && e.target.closest && e.target.closest('button')) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      dragging = true;
      startY = t.clientY;
      lastY = t.clientY;
      lastT = Date.now();
      velocity = 0;
      startH = el.getBoundingClientRect().height;
      el.classList.add('dragging');
      el.style.height = startH + 'px';
    }

    function onMove(e) {
      if (!dragging) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      var next = startH + (startY - t.clientY);
      var max = window.innerHeight;
      if (next < 90) next = 90;
      if (next > max) next = max;
      el.style.height = next + 'px';
      var now = Date.now();
      var dt = now - lastT;
      if (dt > 0) velocity = (lastY - t.clientY) / dt;
      lastY = t.clientY;
      lastT = now;
      if (e.cancelable) e.preventDefault();
    }

    function onEnd() {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      var vh = window.innerHeight / 100;
      var current = el.getBoundingClientRect().height / vh;
      // Released below the compact point, or flicked down hard from near it,
      // dismisses rather than bouncing back to a snap.
      if (current < 25 || (current < 45 && velocity < -0.6)) {
        el.style.height = '';
        if (el === taskSheet) closeTaskSheet(); else if (el === costSheet) closeCostSheet(); else closeSheet();
        return;
      }
      var projected = current + velocity * 90;
      var snap = SHEET_SNAPS[1];
      var best = Infinity;
      for (var i = 0; i < SHEET_SNAPS.length; i++) {
        var d = Math.abs(parseFloat(SHEET_SNAPS[i]) - projected);
        if (d < best) { best = d; snap = SHEET_SNAPS[i]; }
      }
      el.style.height = snap;
    }

    function onDoubleTap(e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      var vh = window.innerHeight / 100;
      var current = el.getBoundingClientRect().height / vh;
      var idx = 0;
      for (var i = 0; i < SHEET_SNAPS.length; i++) {
        if (parseFloat(SHEET_SNAPS[i]) <= current + 2) idx = i;
      }
      el.style.height = SHEET_SNAPS[(idx + 1) % SHEET_SNAPS.length];
    }

    var handles = grip ? [grip, head] : [head];
    for (var h = 0; h < handles.length; h++) {
      var node = handles[h];
      if (!node) continue;
      node.addEventListener('touchstart', onStart, { passive: true });
      node.addEventListener('touchmove', onMove, { passive: false });
      node.addEventListener('touchend', onEnd);
      node.addEventListener('touchcancel', onEnd);
      node.addEventListener('dblclick', onDoubleTap);
    }
  }

  attachSheetDrag(sheet);
  attachSheetDrag(taskSheet);
  attachSheetDrag(costSheet);

  function loadTasks() {
    if (!taskList) return;
    taskList.innerHTML = '<div class="empty">Loading tasks...</div>';
    var url = '/live/tasks' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : '');
    fetch(url)
      .then(function (res) { return res.json(); })
      .then(function (data) {
        renderTasks(data && data.tasks ? data.tasks : [], data && data.repo ? data.repo : '');
      })
      .catch(function (err) {
        taskList.innerHTML = '<div class="empty">Unable to load tasks: ' + (err.message || 'Error') + '</div>';
      });
  }

  // /live/tasks ships label names, not GitHub colours, so the labels people
  // actually use are mapped, and a hash keeps unknown labels distinct instead
  // of all sharing one grey.
  var TASK_LABEL_COLORS = {
    bug: '#f85149',
    critical: '#f85149',
    urgent: '#f85149',
    'priority:critical': '#f85149',
    feature: '#58a6ff',
    enhancement: '#58a6ff',
    'priority:high': '#f0883e',
    high: '#f0883e',
    'priority:medium': '#d29922',
    priority: '#d29922',
    good: '#3fb950',
    documentation: '#3fb950',
    docs: '#3fb950',
    question: '#a371f7',
    design: '#db61a2',
    frontend: '#39c5cf'
  };
  var TASK_FALLBACK_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#f85149', '#a371f7', '#db61a2', '#39c5cf'];

  function taskLabelColor(name) {
    var key = String(name || '').toLowerCase().trim();
    if (TASK_LABEL_COLORS[key]) return TASK_LABEL_COLORS[key];
    var hash = 0;
    for (var i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    return TASK_FALLBACK_COLORS[hash % TASK_FALLBACK_COLORS.length];
  }

  function taskLabelName(label) {
    if (!label) return '';
    return typeof label === 'string' ? label : (label.name || '');
  }

  function taskLabelHex(label) {
    if (label && typeof label === 'object' && label.color) {
      var raw = String(label.color).replace('#', '').trim();
      if (/^[0-9a-fA-F]{6}$/.test(raw)) return '#' + raw;
      if (/^[0-9a-fA-F]{3}$/.test(raw)) return '#' + raw;
    }
    return taskLabelColor(taskLabelName(label));
  }

  function renderTasks(tasks, repo) {
    if (!taskList) return;
    taskList.innerHTML = '';
    var titleEl = document.getElementById('taskSheetTitle');
    if (titleEl) {
      titleEl.textContent = repo ? 'Tasks (' + repo + ')' : 'Task Board';
    }
    if (!tasks || !tasks.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No open tasks on the board.';
      taskList.appendChild(empty);
      return;
    }

    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      var card = document.createElement('div');
      card.className = 'task-card';

      var top = document.createElement('div');
      top.className = 'task-card-top';

      var idWrap = document.createElement('div');
      idWrap.className = 'task-id-wrap';

      var num = document.createElement('span');
      num.className = 'task-num';
      num.textContent = '#' + t.number;
      idWrap.appendChild(num);

      if (repo) {
        var repoTag = document.createElement('span');
        repoTag.className = 'task-repo';
        repoTag.textContent = repo;
        idWrap.appendChild(repoTag);
      }

      var state = document.createElement('span');
      var isClosed = String(t.state || '').toLowerCase() === 'closed';
      state.className = 'task-state' + (isClosed ? ' closed' : '');
      state.textContent = isClosed ? 'CLOSED' : 'OPEN';

      top.appendChild(idWrap);
      top.appendChild(state);
      card.appendChild(top);

      var title = document.createElement('div');
      title.className = 'task-title';
      title.textContent = t.title;
      card.appendChild(title);

      if (Array.isArray(t.labels) && t.labels.length) {
        var labelsWrap = document.createElement('div');
        labelsWrap.className = 'task-labels';
        for (var j = 0; j < t.labels.length; j++) {
          var name = taskLabelName(t.labels[j]);
          if (!name) continue;
          var hex = taskLabelHex(t.labels[j]);
          var chip = document.createElement('span');
          chip.className = 'task-label';
          chip.textContent = name;
          chip.style.background = hex + '22';
          chip.style.color = hex;
          chip.style.border = '1px solid ' + hex + '55';
          labelsWrap.appendChild(chip);
        }
        if (labelsWrap.children.length) card.appendChild(labelsWrap);
      }

      taskList.appendChild(card);
    }
  }

  // ---------- audio ----------

  var audio = window.ChamberVoiceAudio.create({
    onChunk: function (pcmBase64) {
      send({ type: 'audioInput', pcmBase64: pcmBase64 });
    },
    onLevel: function (rms) {
      // While the assistant speaks, the orb follows its voice instead of the
      // room, so the two never fight over the same indicator.
      if (speaking) return;
      orb.setVolume(Math.min(1, rms * 5));
      orb.setSpeaker(muted ? 'none' : (rms > 0.04 ? 'client' : 'none'));
    },
    onPlaybackState: function (isPlaying) {
      speaking = isPlaying;
      if (isPlaying) {
        orb.setSpeaker('model');
        orb.setVolume(0.55);
        setStatus('speaking', 'Speaking');
        setStage('Speaking', 'Interrupt any time by talking');
      } else {
        orb.setSpeaker('none');
        orb.setVolume(0);
        if (stopped) return;
        if (muted) {
          setStatus('muted', 'Muted');
          setStage('Muted', 'Tap the microphone to speak again');
        } else {
          setStatus('live', 'Listening');
          setStage('Listening', 'Say what you need');
        }
      }
    },
    onNotice: function (text) { notify(text); }
  });

  // ---------- socket ----------

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }

  function formatCompact(num) {
    if (!num || num <= 0) return '0';
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\\.0$/, '') + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
    return String(num);
  }

  function updateCost(costData, usageData, compactionData) {
    if (!costData && !usageData && !compactionData) return;
    if (costData) {
      var text = (costData.formatted && costData.formatted.total)
        || (typeof costData.totalCost === 'number' ? '$' + costData.totalCost.toFixed(4) : '');
      if (text) costEl.textContent = text;

      var elCsTotal = document.getElementById('csTotalCost');
      if (elCsTotal && text) elCsTotal.textContent = text;

      // Name the model the figures were actually billed against, rather than a
      // name baked into the markup that never changes.
      var elCsModel = document.getElementById('csModelName');
      if (elCsModel && costData.model) elCsModel.textContent = costData.model;

      if (costData.formatted) {
        var elAudioIn = document.getElementById('csAudioInVal');
        if (elAudioIn && costData.formatted.inputAudio) elAudioIn.textContent = costData.formatted.inputAudio;
        var elAudioOut = document.getElementById('csAudioOutVal');
        if (elAudioOut && costData.formatted.outputAudio) elAudioOut.textContent = costData.formatted.outputAudio;
        var elTextIn = document.getElementById('csTextInVal');
        if (elTextIn && costData.formatted.inputText) elTextIn.textContent = costData.formatted.inputText;
        var elThink = document.getElementById('csThinkVal');
        if (elThink && costData.formatted.outputText) elThink.textContent = costData.formatted.outputText;
      }

      var elStandbySaved = document.getElementById('csStandbySaved');
      var elStandbyTime = document.getElementById('csStandbyTime');
      if (elStandbySaved && typeof costData.standbySavedUsd === 'number') {
        elStandbySaved.textContent = '$' + costData.standbySavedUsd.toFixed(4);
      }
      if (elStandbyTime && typeof costData.standbySavedSeconds === 'number') {
        var mins = Math.floor(costData.standbySavedSeconds / 60);
        var secs = Math.round(costData.standbySavedSeconds % 60);
        elStandbyTime.textContent = (mins > 0 ? mins + 'm ' : '') + secs + 's cold sleep ($0 token burn)';
      }

      if (typeof costData.callStartedAt === 'number' && costData.callStartedAt > 0) {
        callStartedAtClient = costData.callStartedAt;
      }
      if (typeof costData.standbySavedSeconds === 'number') {
        standbySavedSecondsClient = costData.standbySavedSeconds;
      }
      var durSecs = typeof costData.callDurationSeconds === 'number' ? costData.callDurationSeconds : (callStartedAtClient > 0 ? (Date.now() - callStartedAtClient) / 1000 : 0);
      var clockText = formatDurationClock(durSecs);
      if (callDurationEl) callDurationEl.textContent = clockText;
      var elCsCallDurVal = document.getElementById('csCallDurationVal');
      if (elCsCallDurVal) elCsCallDurVal.textContent = clockText;
      var elCsCallDurSub = document.getElementById('csCallDurationSub');
      if (elCsCallDurSub) {
        var actSecs = typeof costData.activeCallSeconds === 'number' ? costData.activeCallSeconds : Math.max(0, durSecs - standbySavedSecondsClient);
        elCsCallDurSub.textContent = formatDurationClock(actSecs) + ' active';
      }
    }

    if (usageData) {
      var elAudioInTok = document.getElementById('csAudioInTok');
      if (elAudioInTok) elAudioInTok.textContent = formatCompact(usageData.inputAudioTokens || 0) + ' tokens';
      var elAudioOutTok = document.getElementById('csAudioOutTok');
      if (elAudioOutTok) elAudioOutTok.textContent = formatCompact(usageData.outputAudioTokens || 0) + ' tokens';
      var elTextInTok = document.getElementById('csTextInTok');
      if (elTextInTok) elTextInTok.textContent = formatCompact(usageData.inputTextTokens || usageData.promptTokens || 0) + ' tokens';
      var elThinkTok = document.getElementById('csThinkTok');
      if (elThinkTok) elThinkTok.textContent = formatCompact(usageData.thoughtsTokens || 0) + ' tokens';
    }

    if (compactionData) {
      var elCompStatus = document.getElementById('csCompactionStatus');
      var elCompSaved = document.getElementById('csCompactionSaved');
      if (elCompStatus) {
        elCompStatus.textContent = compactionData.compacted ? 'Active (Compacted)' : 'Monitoring';
        elCompStatus.style.color = compactionData.compacted ? 'var(--succ)' : 'var(--txt-muted)';
      }
      if (elCompSaved && compactionData.savedTokens) {
        elCompSaved.textContent = 'Saved ~' + formatCompact(compactionData.savedTokens) + ' context tokens';
      }
    }
  }

  setInterval(function () {
    if (callStartedAtClient > 0 && ws && ws.readyState === WebSocket.OPEN) {
      var elapsed = (Date.now() - callStartedAtClient) / 1000;
      var clock = formatDurationClock(elapsed);
      if (callDurationEl) callDurationEl.textContent = clock;
      var elCsCallDurVal = document.getElementById('csCallDurationVal');
      if (elCsCallDurVal) elCsCallDurVal.textContent = clock;
      var elCsCallDurSub = document.getElementById('csCallDurationSub');
      if (elCsCallDurSub) {
        var act = Math.max(0, elapsed - standbySavedSecondsClient);
        elCsCallDurSub.textContent = formatDurationClock(act) + ' active';
      }
    }
  }, 1000);

  var heartbeatTimer = null;
  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(function () {
      if (ws && ws.readyState === WebSocket.OPEN) {
        send({ type: 'heartbeat' });
      }
    }, 15000);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function openSocket() {
    if (ws) {
      try { ws.close(1000, 'reopening'); } catch (e) {}
      ws = null;
    }

    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN));

    ws.onopen = function () {
      btnMute.disabled = false;
      btnHangUp.disabled = false;
      setCallControls('active');
      startHeartbeat();
      if (!audio.isUsingWorklet()) {
        notify('This browser uses the older audio path. Keep the page open during the call.', 'warn');
      }
    };

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        if (msg.cost || msg.usage || msg.compaction) updateCost(msg.cost, msg.usage, msg.compaction);
        setCallControls('active');
        if (msg.standby === true) {
          enterStandby('Standby active');
        } else {
          standby = false;
          setMuteVisual(muted);
        }
        if (msg.connected) {
          orb.setStatus(standby ? 'paused' : 'connected');
          setStatus(standby ? 'standby' : 'live', standby ? 'Standby' : 'Listening');
          setStage(standby ? 'Standby' : 'Listening', standby ? 'Waiting for a session to finish or need attention' : 'Say what you need');
        } else {
          orb.setStatus('connecting');
          setStatus('connecting', 'Connecting...');
          setStage('Connecting to Gemini...', 'Holding call while Gemini Live connects');
        }
        return;
      }
      if (msg.type === 'heartbeat') return;
      if (msg.type === 'compaction') {
        updateCost(null, null, msg);
        notify('Context compacted (saved ~' + formatCompact(msg.savedTokens) + ' tokens)');
        return;
      }
      if (msg.type === 'cost' || msg.type === 'usage') { updateCost(msg.cost, msg.usage, null); return; }
      if (msg.type === 'audioChunk' && msg.data) { audio.playPcmChunk(msg.data); return; }
      if (msg.type === 'interrupted') { audio.stopPlayback(); return; }
      if (msg.type === 'transcript' && msg.data) {
        appendCaption(msg.data.role === 'tool' ? 'tool' : (msg.data.role === 'user' ? 'user' : 'model'), msg.data.text || '', msg.data.turnId, msg.data.final === true);
        return;
      }
      if (msg.type === 'toolCallStart') {
        setStatus('tool', 'Using ' + (msg.name || 'tool') + '...');
        return;
      }
      if (msg.type === 'toolCallEnd') {
        setStatus('live', 'Listening');
        return;
      }
      if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
      if (msg.type === 'sessionAlert') {
        // A session finished or needs attention: wake first, so the chime
        // plays and the mic comes back before the agent starts talking.
        if (standby) wakeFromStandby('alert');
        return;
      }
      if (msg.type === 'control') {
        if (msg.action === 'standby') enterStandby((msg.payload && msg.payload.reason) || '');
        else if (msg.action === 'wake') wakeFromStandby('agent');
        // A mute issued from the panel: the panel holds no microphone, so it
        // can only take effect here. Applied without echoing a control back,
        // which would loop.
        else if (msg.action === 'mute') applyMute(!!(msg.payload && msg.payload.muted));
        return;
      }
      if (msg.type === 'status') {
        if (msg.connected === true) {
          orb.setStatus('connected');
          setStatus('live', 'Listening');
          setStage('Listening', 'Say what you need');
          hideError();
        } else if (msg.connecting === true) {
          orb.setStatus('connecting');
          setStatus('connecting', 'Connecting...');
          setStage('Connecting to Gemini...', 'Holding call while Gemini connects');
        } else {
          if (standby || msg.standby === true) {
            orb.setStatus('paused');
            setStatus('standby', 'Standby');
            setStage('Standby', 'Waiting for a session to finish or need attention');
            hideError();
            return;
          }
          orb.setStatus('paused');
          setStatus('', 'Disconnected');
          var detail = msg.error || msg.reason || 'Gemini disconnected';
          setStage('Call ended', detail);
          if (msg.error || (msg.reason && msg.reason !== 'client ended' && msg.reason !== 'normal closure' && msg.reason !== 'Client requested disconnect' && msg.reason !== 'standby')) {
            showError('Gemini disconnected', detail);
          }
          showReconnect(detail);
        }
        return;
      }
      if (msg.type === 'error') {
        orb.setStatus('paused');
        setStatus('error', 'Error');
        var errDetail = msg.error || 'Connection error';
        setStage('Gemini error', errDetail);
        showError('Gemini error', errDetail);
        showReconnect(errDetail);
        return;
      }
      if (msg.type === 'callEnded') { endCall('The call ended.'); return; }
    };

    ws.onclose = function (event) {
      stopHeartbeat();
      if (stopped) return;
      orb.setStatus('paused');
      setStatus('', 'Disconnected');
      setStage('Call ended', event.reason || 'Tap Resume Call to start again');
      teardown();
      showReconnect(event.reason);
    };

    ws.onerror = function () {
      stopHeartbeat();
      if (stopped) return;
      orb.setStatus('paused');
      setStatus('error', 'Connection error');
      setStage('Connection lost', 'Could not reach the ChamberVoice service');
      showReconnect('Connection lost');
    };
  }

  // ---------- lifecycle ----------

  function teardown() {
    stopped = true;
    stopHeartbeat();
    orb.setSpeaker('none');
    orb.setStatus('paused');
    audio.teardown();
    if (ws) {
      try { ws.close(1000, 'client ended'); } catch (e) {}
      ws = null;
    }
    btnMute.disabled = true;
    btnHangUp.disabled = true;
    standby = false;
    muted = false;
    setMuteVisual(false);
    setCallControls('stopped');
  }

  function showReconnect(reason) {
    setCallControls('stopped');
    setStage('Call ended', reason || 'Tap Resume Call to start again');
  }

  function endCall(reason) {
    teardown();
    setStatus('', 'Call ended');
    showReconnect(reason);
    if (isDesktopWindow) {
      setTimeout(function () { try { window.close(); } catch (e) {} }, 1200);
    }
  }

  function loadProjects(token) {
    fetch('/live/projects' + (token ? '?token=' + encodeURIComponent(token) : ''))
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && Array.isArray(data.projects) && projectSelect) {
          projectSelect.innerHTML = '<option value="">Current Project</option>';
          for (var i = 0; i < data.projects.length; i++) {
            var p = data.projects[i];
            var opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.label;
            projectSelect.appendChild(opt);
          }
        }
      }).catch(function () {});
  }

  if (projectSelect) {
    projectSelect.addEventListener('change', function () {
      var projectId = projectSelect.value;
      if (!projectId) return;
      notify('Switching project...');
      fetch('/live/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId, token: TOKEN })
      }).then(function (res) { return res.json(); })
        .then(function (data) {
          if (data && data.token) {
            TOKEN = data.token;
            reconnectCall();
          }
        }).catch(function (err) {
          notify('Project switch failed: ' + err.message, 'err');
        });
    });
  }

  if (btnResume) {
    btnResume.addEventListener('click', function () {
      hideError();
      reconnectCall();
    });
  }

  if (btnReset) {
    btnReset.addEventListener('click', function () {
      resetTranscript();
      hideError();
      teardown();
      notify('Conversation reset');
      reconnectCall();
    });
  }

  function reconnectCall() {
    setCallControls('active');
    var savedAuth = localStorage.getItem('chambervoice_password');
    var audioPromise = audio.start();

    fetch('/live/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: TOKEN || undefined,
        password: savedAuth || undefined,
        projectId: projectSelect ? projectSelect.value || undefined : undefined
      })
    }).then(function (res) {
      if (res.status === 401) {
        showAuthModal();
        throw new Error('Authentication required');
      }
      return res.json();
    }).then(function (data) {
      if (data && data.token) {
        TOKEN = data.token;
        stopped = false;
        return audioPromise.then(function () {
          openSocket();
        }).catch(function (err) {
          setStatus('error', 'Microphone error');
          setStage('Microphone error', err.message);
          showReconnect('Microphone access needed');
        });
      }
    }).catch(function (err) {
      if (err.message !== 'Authentication required') {
        notify('Failed to reconnect: ' + err.message, 'err');
        showReconnect('Connection failed');
      }
    });
  }

  function showAuthModal() {
    if (authModal) {
      authModal.style.display = 'flex';
      if (authPassword) {
        authPassword.value = '';
        authPassword.focus();
      }
      if (authError) authError.style.display = 'none';
    }
  }

  if (btnAuthSubmit) {
    btnAuthSubmit.addEventListener('click', function (e) {
      e.preventDefault();
      var pwd = authPassword ? authPassword.value : '';
      if (!pwd) return;
      btnAuthSubmit.disabled = true;
      if (authError) authError.style.display = 'none';

      fetch('/live/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pwd })
      }).then(function (res) {
        btnAuthSubmit.disabled = false;
        if (!res.ok) throw new Error('Incorrect password');
        return res.json();
      }).then(function (data) {
        localStorage.setItem('chambervoice_password', pwd);
        if (authModal) authModal.style.display = 'none';
        TOKEN = data.token;
        if (data.projects) loadProjects(TOKEN);
        stopped = false;
        audio.start().then(function () {
          openSocket();
        });
      }).catch(function (err) {
        btnAuthSubmit.disabled = false;
        if (authError) {
          authError.textContent = err.message || 'Incorrect password';
          authError.style.display = 'block';
        }
      });
    });
  }

  /**
   * Put the microphone into the given state and show it.
   *
   * Shared by the button here and by a mute relayed from the service, so a
   * mute issued from the panel takes exactly the same path as a local tap and
   * the two surfaces cannot drift into disagreeing about the mic.
   */
  function applyMute(next) {
    if (muted === next) return;
    muted = next;
    audio.setMuted(muted);
    setMuteVisual(muted);
    btnMute.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
    if (!speaking) {
      if (muted) { setStatus('muted', 'Muted'); setStage('Muted', 'Tap the microphone to speak again'); }
      else { setStatus('live', 'Listening'); setStage('Listening', 'Say what you need'); }
    }
  }

  btnMute.addEventListener('click', function () {
    applyMute(!muted);
    send({ type: 'control', action: 'mute', payload: { muted: muted } });
  });

  btnHangUp.addEventListener('click', function () {
    send({ type: 'control', action: 'disconnect' });
    endCall('You ended the call');
  });

  if (btnStandby) {
    btnStandby.addEventListener('click', function () {
      enterStandby('Standing by. Waiting for a session to finish or need attention');
    });
  }

  if (btnWake) {
    btnWake.addEventListener('click', function () {
      wakeFromStandby('manual');
    });
  }

  var lastUserActivity = Date.now();
  var INACTIVITY_STANDBY_MS = 90000;

  function noteUserActivity() {
    lastUserActivity = Date.now();
  }

  window.addEventListener('pointerdown', noteUserActivity, { passive: true });
  window.addEventListener('keydown', noteUserActivity, { passive: true });

  setInterval(function () {
    if (stopped || standby || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (speaking) {
      noteUserActivity();
      return;
    }
    if (Date.now() - lastUserActivity >= INACTIVITY_STANDBY_MS) {
      enterStandby('Microphone idle after 90 seconds of inactivity');
      appendCaption('tool', '[Notice] Standby: microphone idle after 90 seconds of inactivity.');
    }
  }, 3000);

  window.addEventListener('beforeunload', function () {
    send({ type: 'control', action: 'disconnect' });
    teardown();
  });

  // Until a call is live, the row shows the live controls disabled. A failed
  // connection flips it to the reset/resume pair.
  setCallControls('active');

  if (NEEDS_AUTH || !TOKEN) {
    var stored = localStorage.getItem('chambervoice_password');
    if (stored) {
      fetch('/live/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: stored })
      }).then(function (r) {
        if (!r.ok) throw new Error('Auth failed');
        return r.json();
      }).then(function (d) {
        if (d && d.ok && d.token) {
          TOKEN = d.token;
          loadProjects(TOKEN);
          audio.start().then(function () {
            openSocket();
          }).catch(function () {
            setStatus('error', 'Microphone standby');
            setStage('Ready to connect', 'Tap Resume Call and allow microphone access');
            setCallControls('stopped');
          });
        } else {
          showAuthModal();
        }
      }).catch(function () { showAuthModal(); });
    } else {
      showAuthModal();
    }
  } else {
    loadProjects(TOKEN);
    audio.start().then(function () {
      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || (err && err.message) || 'Error';
      orb.setStatus('paused');
      setStatus('error', 'Blocked');
      setCallControls('stopped');
      if (name === 'NotAllowedError') {
        setStage('Microphone blocked', 'Tap Resume Call and allow microphone access');
      } else if (name === 'NotFoundError') {
        setStage('No microphone', 'This device has no microphone available');
      } else if (name === 'NO_MEDIA_DEVICES') {
        setStage('Microphone unavailable', 'This browser exposes no microphone on this page');
      } else {
        setStage('Microphone unavailable', (err && err.message) || name);
      }
    });
  }
})();
</script>
</body>
</html>`;
}

// service/session-reader.ts
import fs3 from "node:fs";
import path3 from "node:path";
import os2 from "node:os";
import { DatabaseSync } from "node:sqlite";

// shared/duration.ts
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

// service/session-reader.ts
var SessionReader = class {
  dbPath;
  db = null;
  constructor(options) {
    this.dbPath = options?.dbPath || this.resolveDefaultDbPath();
  }
  resolveDefaultDbPath() {
    if (process.env.OPENCODE_DB_PATH && fs3.existsSync(process.env.OPENCODE_DB_PATH)) {
      return process.env.OPENCODE_DB_PATH;
    }
    const candidates = [
      "/workspace/.local/share/opencode/opencode.db",
      path3.join(os2.homedir(), ".local", "share", "opencode", "opencode.db")
    ];
    for (const candidate of candidates) {
      if (fs3.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }
  getDb() {
    if (this.db) return this.db;
    if (!this.dbPath || !fs3.existsSync(this.dbPath)) return null;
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
import fs4 from "node:fs";
import os3 from "node:os";
import path4 from "node:path";
var LOG_MAX_BYTES = 1024 * 1024;
var LOG_MAX_FILES = 5;
var LEVEL_ORDER = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};
var REDACTED_KEY = /(api[-_]?key|token|secret|password|authorization|bearer|cookie)/i;
var TOKEN_METRIC_KEY = /(tokens?count|tokens?details|prompttokens|candidatestokens|thoughtstokens|totaltokens|inputtexttokens|inputaudiotokens|inputimagetokens|outputtexttokens|outputaudiotokens|savedtokens|tokensbefore|tokensafter)/i;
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
      if (REDACTED_KEY.test(key) && !TOKEN_METRIC_KEY.test(key)) {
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
    this.dir = options.dir ?? path4.join(resolveDataDir(), "logs", "chambervoice");
    this.level = options.level ?? "info";
    this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
    this.maxFiles = Math.max(1, options.maxFiles ?? LOG_MAX_FILES);
    this.now = options.now ?? Date.now;
    this.file = path4.join(this.dir, "chambervoice.log");
    try {
      fs4.mkdirSync(this.dir, { recursive: true });
      this.size = fs4.existsSync(this.file) ? fs4.statSync(this.file).size : 0;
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
      if (fs4.existsSync(oldest)) fs4.unlinkSync(oldest);
      for (let index = this.maxFiles - 2; index >= 0; index--) {
        const from = index === 0 ? this.file : `${this.file}.${index}`;
        const to = `${this.file}.${index + 1}`;
        if (fs4.existsSync(from)) fs4.renameSync(from, to);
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
      fs4.appendFileSync(this.file, line);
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
      return fs4.readdirSync(this.dir).filter((name) => name.startsWith("chambervoice.log")).map((name) => {
        let bytes = 0;
        try {
          bytes = fs4.statSync(path4.join(this.dir, name)).size;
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
        if (!fs4.existsSync(target)) continue;
        const contents = fs4.readFileSync(target, "utf8").split("\n").filter(Boolean);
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
    shared = isTestRun() ? new ChamberVoiceLogger({ dir: path4.join(os3.tmpdir(), "chambervoice-test-logs") }) : new ChamberVoiceLogger();
  }
  return shared;
}
function setLogger(logger) {
  shared = logger;
}

// service/host-client.ts
import fs5 from "node:fs";
import path5 from "node:path";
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
    const dataDir = resolveDataDir();
    const primaryPath = path5.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path5.join(dataDir, "guest-storage", "gemini-live.json");
    const storagePath = fs5.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (!fs5.existsSync(storagePath)) return null;
    const parsed = JSON.parse(fs5.readFileSync(storagePath, "utf8"));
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
    const dataDir = resolveDataDir();
    const primaryPath = path5.join(dataDir, "guest-storage", "chambervoice.json");
    const fallbackPath = path5.join(dataDir, "guest-storage", "gemini-live.json");
    const storagePath = fs5.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (fs5.existsSync(storagePath)) {
      const parsed = JSON.parse(fs5.readFileSync(storagePath, "utf8"));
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
  autoAcceptSessions = /* @__PURE__ */ new Map();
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
        body: options.body === void 0 ? void 0 : JSON.stringify(options.body),
        signal: options.signal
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
   * second round trip per session. Combines the process phase (/api/session-activity)
   * with authoritative pending blocking requests (/api/sessions/status and /api/permission).
   */
  async getSessionActivity(directory) {
    const [rawActivity, statusSnapshot, pendingPerms, pendingQuestions, autoAcceptPolicy] = await Promise.all([
      this.request("GET", "/api/session-activity").catch(() => ({})),
      this.request("GET", "/api/sessions/status").catch(() => null),
      this.request("GET", `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, { directory: directory ?? void 0 }).catch(() => null),
      this.request("GET", `/api/question${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, { directory: directory ?? void 0 }).catch(() => null),
      this.request("GET", "/api/permission-auto-accept").catch(() => null)
    ]);
    if (autoAcceptPolicy?.sessions && typeof autoAcceptPolicy.sessions === "object") {
      for (const [sId, enabled] of Object.entries(autoAcceptPolicy.sessions)) {
        if (typeof enabled === "boolean") this.autoAcceptSessions.set(sId, enabled);
      }
    }
    const isAutoAccept = (sessionId) => this.autoAcceptSessions.get(sessionId) === true || autoAcceptPolicy?.sessions?.[sessionId] === true;
    const out = {};
    for (const [id, value] of Object.entries(rawActivity ?? {})) {
      const type = typeof value?.type === "string" ? value.type : "unknown";
      out[id] = type;
    }
    if (statusSnapshot?.pending && typeof statusSnapshot.pending === "object") {
      for (const [id, pend] of Object.entries(statusSnapshot.pending)) {
        if (Array.isArray(pend?.questions) && pend.questions.length > 0) {
          out[id] = "waiting-question";
        } else if (Array.isArray(pend?.permissions) && pend.permissions.length > 0 && !isAutoAccept(id)) {
          out[id] = "waiting-permission";
        }
      }
    }
    const permsList = Array.isArray(pendingPerms) ? pendingPerms : Array.isArray(pendingPerms?.data) ? pendingPerms.data : null;
    if (Array.isArray(permsList)) {
      for (const p of permsList) {
        const sId = typeof p?.sessionID === "string" ? p.sessionID : typeof p?.sessionId === "string" ? p.sessionId : null;
        if (sId && out[sId] !== "waiting-question" && !isAutoAccept(sId)) {
          out[sId] = "waiting-permission";
        }
      }
    }
    const questionsList = Array.isArray(pendingQuestions) ? pendingQuestions : Array.isArray(pendingQuestions?.data) ? pendingQuestions.data : null;
    if (Array.isArray(questionsList)) {
      for (const q of questionsList) {
        const sId = typeof q?.sessionID === "string" ? q.sessionID : typeof q?.sessionId === "string" ? q.sessionId : null;
        if (sId) {
          out[sId] = "waiting-question";
        }
      }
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
   * Configured projects known to OpenChamber.
   * Fetched via host API settings, falling back to local settings.json if needed.
   */
  async listProjects() {
    try {
      const settings = await this.request("GET", "/api/config/settings");
      if (Array.isArray(settings?.projects)) {
        return settings.projects.filter((p) => p && typeof p.id === "string" && typeof p.path === "string").map((p) => ({
          id: p.id,
          label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : path5.basename(p.path),
          path: p.path
        }));
      }
    } catch {
    }
    try {
      const diskSettingsPath = path5.join(resolveDataDir(), "settings.json");
      if (fs5.existsSync(diskSettingsPath)) {
        const raw = fs5.readFileSync(diskSettingsPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.projects)) {
          return parsed.projects.filter((p) => p && typeof p.id === "string" && typeof p.path === "string").map((p) => ({
            id: p.id,
            label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : path5.basename(p.path),
            path: p.path
          }));
        }
      }
    } catch {
    }
    return [];
  }
  /**
   * Create a new session through OpenChamber's control API.
   * Supports optional worktree (with branch name) or root project session,
   * along with prompt dispatch.
   */
  async createSession(options) {
    const body = {};
    if (options.directory) body.directory = options.directory;
    if (options.projectId) body.projectId = options.projectId;
    if (options.prompt) body.prompt = options.prompt;
    if (options.title) body.title = options.title;
    if (options.worktree) body.worktree = options.worktree;
    if (options.agent) body.agent = options.agent;
    if (options.model) body.model = options.model;
    if (options.variant) body.variant = options.variant;
    const result = await this.request("POST", "/api/openchamber/sessions", {
      body,
      directory: options.directory ?? void 0
    });
    return result;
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
    if (model) {
      body.model = { providerID: model.providerID, modelID: model.modelID };
      if (model.agent) body.agent = model.agent;
    }
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      directory,
      body
    });
    return { ok: true };
  }
  /**
   * Queue a pending message for an agent session.
   *
   * Unlike `sendSessionMessage` (which delivers immediately via `prompt_async`),
   * this enqueues the message into OpenChamber's authoritative message queue.
   * The host holds the message while the agent is busy and sends it automatically
   * the moment the agent becomes idle.
   */
  async queueSessionMessage(sessionId, text, directory, model) {
    const sendConfig = model && model.providerID && model.modelID ? { providerID: model.providerID, modelID: model.modelID } : { providerID: "openchamber", modelID: "auto" };
    if (model?.agent) {
      sendConfig.agent = model.agent;
    }
    const body = {
      directory,
      item: {
        content: text,
        text,
        sendConfig
      }
    };
    const res = await this.request(
      "POST",
      `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items`,
      {
        directory,
        body
      }
    );
    return { ok: true, itemId: res?.itemId };
  }
  /** The model a session is running, used so a follow-up keeps its agent. */
  async getSessionModel(sessionId, directory) {
    try {
      const sessions = await this.listSessionsRaw(directory);
      const match = sessions.find((entry) => entry?.id === sessionId);
      const providerID = match?.model?.providerID;
      const modelID = match?.model?.id ?? match?.model?.modelID;
      if (typeof providerID === "string" && typeof modelID === "string") {
        const agent = typeof match?.agent === "string" && match.agent ? match.agent : void 0;
        return { providerID, modelID, ...agent ? { agent } : {} };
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
  /**
   * The question a session is blocked on, if any.
   *
   * Two sources, because neither is complete on its own:
   *
   *   1. The host's own pending-request snapshot (`/api/sessions/status`) is
   *      authoritative while the host has seen the `question.asked` event, and
   *      it carries the request id the reply route needs.
   *   2. OpenCode's live question list (`/api/question`) survives cases where
   *      the host restarted and lost its in-memory snapshot, and is matched to
   *      the session by `sessionID`.
   *
   * Both are cheap and read-only. When both come back empty the session is not
   * waiting on a question, and that is a truthful `null` rather than an error.
   */
  async getPendingQuestion(sessionId, directory) {
    const fromStatus = await this.getPendingQuestionFromStatus(sessionId);
    if (fromStatus) return fromStatus;
    const fromQuestions = await this.getPendingQuestionFromQuestions(sessionId, directory ?? void 0);
    if (fromQuestions) return fromQuestions;
    return this.getPendingQuestionFromMessages(sessionId, directory ?? void 0);
  }
  /**
   * Scan recent messages for a pending question tool call as fallback.
   *
   * Only the latest turn is inspected: an autonomous agent blocks on user
   * input only at the tail of its run, never in an earlier completed turn.
   */
  async getPendingQuestionFromMessages(sessionId, directory) {
    try {
      const raw = await this.request(
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/message${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
        { directory }
      );
      if (!Array.isArray(raw) || raw.length === 0) return null;
      for (let i = raw.length - 1; i >= Math.max(0, raw.length - 3); i--) {
        const entry = raw[i];
        const parts = Array.isArray(entry?.parts) ? entry.parts : [];
        for (const part of parts) {
          if (part?.type === "tool" && part?.tool === "question") {
            const state = part?.state;
            if (state?.status !== "completed" && state?.status !== "error") {
              const questionsRaw = state?.input?.questions ?? part?.input?.questions ?? [];
              if (Array.isArray(questionsRaw) && questionsRaw.length > 0) {
                return this.normalizeQuestionRequest(
                  {
                    id: part?.callID || part?.id || "",
                    sessionID: sessionId,
                    questions: questionsRaw
                  },
                  sessionId
                );
              }
            }
          }
        }
        if (entry?.info?.role === "assistant" || entry?.role === "assistant") {
          break;
        }
      }
      return null;
    } catch {
      return null;
    }
  }
  /**
   * Read the pending request straight out of the host's status snapshot.
   *
   * A missing route (404 on an older host) is not fatal: the other sources
   * still get their turn. Any other failure — the host refusing the password,
   * a dead loopback socket — is propagated, because reporting "no question"
   * when the host was never reached is a lie the user would act on.
   */
  async getPendingQuestionFromStatus(sessionId) {
    try {
      const snapshot = await this.request("GET", "/api/sessions/status");
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.questions) ? entry.questions : [];
      const request = requests[0];
      if (!request) return null;
      return this.normalizeQuestionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
  /**
   * Ask OpenCode for its live question list and pick the one for this session.
   *
   * The list is global, so a session with no question is found by filtering
   * rather than by a 404. A missing `directory` is fine: the route is not
   * directory-scoped.
   */
  async getPendingQuestionFromQuestions(sessionId, directory) {
    try {
      const raw = await this.request("GET", "/api/question", { directory: directory ?? void 0 });
      if (!Array.isArray(raw)) return null;
      const request = raw.find((candidate) => candidate?.sessionID === sessionId);
      if (!request) return null;
      return this.normalizeQuestionRequest(request, sessionId);
    } catch {
      return null;
    }
  }
  /** Shape a raw question payload into the interface the executor speaks. */
  normalizeQuestionRequest(raw, sessionId) {
    if (!raw) return null;
    const questions = Array.isArray(raw.questions) ? raw.questions : [];
    const normalized = questions.filter((q) => q && (typeof q.question === "string" || typeof q.header === "string")).map((q) => ({
      header: typeof q.header === "string" ? q.header : "",
      question: typeof q.question === "string" ? q.question : "",
      options: (Array.isArray(q.options) ? q.options : []).filter((o) => o && (typeof o.label === "string" || typeof o.description === "string")).map((o) => ({
        label: typeof o.label === "string" ? o.label : "",
        description: typeof o.description === "string" ? o.description : ""
      })),
      multiple: q.multiple === true,
      custom: q.custom === true
    }));
    return {
      requestId: String(raw.id ?? raw.requestID ?? ""),
      sessionId: typeof raw.sessionID === "string" ? raw.sessionID : sessionId,
      questions: normalized
    };
  }
  /**
   * Answer a pending question request.
   *
   * This is the resolution route, not a follow-up prompt: it clears the exact
   * request the agent is blocked on, so the run continues with the user's
   * choice instead of receiving another instruction to interpret. `answers` is
   * an array of label arrays, one per question, in the order asked — the shape
   * the route documents.
   *
   * Never retried on failure. A duplicated answer to an autonomous agent is
   * worse than a missing one, because the agent acts on both.
   */
  async replyQuestion(requestId, answers, directory) {
    const normalized = answers.length > 0 && Array.isArray(answers[0]) ? answers : [answers.map(String)];
    await this.request("POST", `/api/question/${encodeURIComponent(requestId)}/reply`, {
      directory: directory ?? void 0,
      body: { answers: normalized }
    });
    return { ok: true };
  }
  /**
   * Pending permission request for a session, if any.
   */
  async getPendingPermission(sessionId, directory) {
    const fromStatus = await this.getPendingPermissionFromStatus(sessionId).catch(() => null);
    if (fromStatus) return fromStatus;
    return this.getPendingPermissionFromList(sessionId, directory ?? void 0);
  }
  async getPendingPermissionFromStatus(sessionId) {
    try {
      const snapshot = await this.request("GET", "/api/sessions/status");
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.permissions) ? entry.permissions : [];
      const request = requests[0];
      if (!request) return null;
      return this.normalizePermissionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
  async getPendingPermissionFromList(sessionId, directory) {
    try {
      const raw = await this.request(
        "GET",
        `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
        { directory }
      );
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : null;
      if (!Array.isArray(list)) return null;
      const request = list.find(
        (candidate) => candidate?.sessionID === sessionId || candidate?.sessionId === sessionId
      );
      if (!request) return null;
      return this.normalizePermissionRequest(request, sessionId);
    } catch {
      return null;
    }
  }
  normalizePermissionRequest(raw, sessionId) {
    if (!raw) return null;
    const id = String(raw.id ?? raw.requestID ?? raw.requestId ?? "");
    return {
      requestId: id,
      id,
      sessionId: typeof raw.sessionID === "string" ? raw.sessionID : typeof raw.sessionId === "string" ? raw.sessionId : sessionId,
      permission: typeof raw.permission === "string" ? raw.permission : typeof raw.type === "string" ? raw.type : "permission",
      patterns: Array.isArray(raw.patterns) ? raw.patterns.map(String) : [],
      metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {},
      always: Array.isArray(raw.always) ? raw.always.map(String) : []
    };
  }
  /**
   * Submit reply to a pending permission request.
   */
  async replyPermission(requestId, reply, directory) {
    await this.request("POST", `/api/permission/${encodeURIComponent(requestId)}/reply${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`, {
      directory: directory ?? void 0,
      body: { reply }
    });
    return { ok: true };
  }
  /**
   * Set permission auto-accept policy for a session.
   */
  async setSessionAutoAccept(sessionId, enabled, directory) {
    this.autoAcceptSessions.set(sessionId, enabled);
    await this.request("PUT", `/api/permission-auto-accept/sessions/${encodeURIComponent(sessionId)}`, {
      directory: directory ?? void 0,
      body: { enabled, directory: directory ?? void 0 }
    });
    void this.request("POST", "/api/notifications/auto-accept", {
      body: { sessionId, enabled }
    }).catch(() => {
    });
    return { ok: true, enabled };
  }
  /**
   * Get permission auto-accept policy for a session.
   */
  async getSessionAutoAccept(sessionId) {
    if (this.autoAcceptSessions.has(sessionId)) {
      return this.autoAcceptSessions.get(sessionId) === true;
    }
    try {
      const data = await this.request("GET", "/api/permission-auto-accept");
      const isEnabled = data?.sessions?.[sessionId] === true;
      this.autoAcceptSessions.set(sessionId, isEnabled);
      return isEnabled;
    } catch {
      return false;
    }
  }
  /**
   * Generate text using OpenChamber's background small-model service.
   * Resolves dynamically via settings/config, falling back to 9router/intern or session model.
   */
  async generateSmallModelText(options) {
    const { prompt, system, maxOutputTokens, model, directory, signal } = options;
    const body = {
      prompt,
      system,
      maxOutputTokens: maxOutputTokens || 1024
    };
    if (model) {
      body.model = model;
    }
    if (directory) {
      body.directory = directory;
    }
    try {
      const res = await this.request("POST", "/api/small-model/generate", {
        body,
        directory,
        signal
      });
      if (res && typeof res.text === "string") {
        return { text: res.text, providerID: res.providerID, modelID: res.modelID };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (!body.model) {
        body.model = "9router/intern";
        const fallbackRes = await this.request("POST", "/api/small-model/generate", {
          body,
          directory,
          signal
        });
        if (fallbackRes && typeof fallbackRes.text === "string") {
          return { text: fallbackRes.text, providerID: fallbackRes.providerID, modelID: fallbackRes.modelID };
        }
      }
      throw err;
    }
    throw new HostClientError("Small model generation returned empty text", "BAD_RESPONSE");
  }
};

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
    const state = entry.blocked ? `NEEDS YOU (${entry.activity})` : entry.working ? "working" : `idle ${formatLastActive(entry.idleMs).replace(/^last active /, "")}`;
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
    runningSince: formatRunningSince(entry.runningMs),
    lastActive: entry.working ? "active now" : formatLastActive(entry.idleMs)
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

// shared/session-request.ts
function sanitizeBranchName(name) {
  if (!name || typeof name !== "string") return "task";
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (clean || "task").slice(0, 80);
}
function buildStartSessionRequest(args, options) {
  const branch = sanitizeBranchName(args.branch_name);
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
  const providerId = options?.providerId || "gemini-live";
  const id = `voice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const title = `Voice: ${branch}`.slice(0, 150);
  const request = {
    providerId,
    id,
    title,
    url: "about:blank",
    text: prompt,
    worktree: {
      kind: "new",
      name: branch,
      baseBranch: args.base_branch || void 0
    }
  };
  if (options?.projectId) {
    request.projectId = options.projectId;
  }
  return request;
}

// service/tool-executor.ts
var UI_ACTIONS = /* @__PURE__ */ new Set(["teleport_to_session"]);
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
    if (!directory && name !== "list_task_board_tasks" && (name !== "openchamber" || args?.action !== "projects.list")) {
      return {
        result: { error: "No project directory is active, so I cannot look at sessions right now." },
        delegated: false
      };
    }
    switch (name) {
      case "start_task_worktree": {
        const branchName = args.branch_name;
        const prompt = args.prompt;
        if (!branchName || !prompt) {
          return {
            result: { error: "Both branch_name and prompt are required to start a worktree agent." },
            delegated: false
          };
        }
        const cleanBranch = sanitizeBranchName(branchName);
        const res = await this.host.createSession({
          directory,
          prompt,
          title: `Voice: ${cleanBranch}`,
          worktree: {
            name: cleanBranch,
            startRef: args.base_branch || void 0
          }
        });
        return {
          result: {
            status: "started",
            sessionId: res.sessionId,
            branch: cleanBranch,
            message: `Created worktree '${cleanBranch}' and started agent session.`
          },
          delegated: false
        };
      }
      case "create_session": {
        const prompt = args.prompt;
        if (!prompt) {
          return { result: { error: "A prompt is required to create a session." }, delegated: false };
        }
        const branchName = args.branch_name ? sanitizeBranchName(args.branch_name) : null;
        const res = await this.host.createSession({
          directory,
          projectId: args.project_id || void 0,
          prompt,
          title: branchName ? `Voice: ${branchName}` : `Voice: ${prompt.slice(0, 40)}`,
          worktree: branchName ? { name: branchName, startRef: args.base_branch || void 0 } : null
        });
        return {
          result: {
            status: "started",
            sessionId: res.sessionId,
            worktree: branchName || null,
            message: branchName ? `Created worktree '${branchName}' and started agent session.` : "Started agent session in project root."
          },
          delegated: false
        };
      }
      case "openchamber": {
        const action = args.action;
        const params = args.parameters && typeof args.parameters === "object" ? args.parameters : {};
        if (!action) {
          return { result: { error: "An action is required for openchamber tool." }, delegated: false };
        }
        switch (action) {
          case "projects.list": {
            const projects = await this.host.listProjects();
            return {
              result: {
                action,
                ok: true,
                projects: projects.map((p) => ({ id: p.id, label: p.label, path: p.path }))
              },
              delegated: false
            };
          }
          case "session.list": {
            const targetDir = params.directory || directory;
            const roster = await this.loadRoster(targetDir);
            const limit = typeof params.limit === "number" ? Math.min(params.limit, 25) : 10;
            const shown = roster.slice(0, limit);
            return {
              result: {
                action,
                ok: true,
                sessionCount: roster.length,
                shown: shown.length,
                sessions: shown.map(rosterEntryForTool)
              },
              delegated: false
            };
          }
          case "session.create": {
            const targetDir = params.directory || directory;
            const prompt = params.prompt;
            const worktreeName = params.worktree ? sanitizeBranchName(params.worktree) : null;
            const res = await this.host.createSession({
              directory: targetDir,
              projectId: params.projectId || void 0,
              prompt: prompt || void 0,
              agent: params.agent || void 0,
              model: params.model || void 0,
              worktree: worktreeName ? { name: worktreeName, startRef: params.base_branch || void 0 } : null,
              title: worktreeName ? `Voice: ${worktreeName}` : prompt ? `Voice: ${prompt.slice(0, 40)}` : "Voice session"
            });
            return {
              result: {
                action,
                ok: true,
                sessionId: res.sessionId,
                directory: res.directory,
                worktree: worktreeName,
                message: worktreeName ? `Created worktree '${worktreeName}' and started agent session.` : "Started agent session in project root."
              },
              delegated: false
            };
          }
          case "session.messages": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.messages" }, delegated: false };
            const limit = typeof params.limit === "number" ? Math.min(Math.max(params.limit, 1), 20) : 6;
            const targetDir = params.directory || directory;
            const messages = await this.host.readSessionMessages(sessionId, targetDir, limit);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                messageCount: messages.length,
                messages: messages.map((m) => ({ role: m.role, text: m.text }))
              },
              delegated: false
            };
          }
          case "session.send": {
            const sessionId = params.sessionId;
            const text = params.prompt || params.text;
            if (!sessionId || !text || !String(text).trim()) {
              return { result: { error: "Both sessionId and prompt/text are required for session.send" }, delegated: false };
            }
            const rawDelivery = params.delivery !== void 0 ? String(params.delivery).trim().toLowerCase() : void 0;
            let delivery;
            if (rawDelivery === "pending" || rawDelivery === "queued" || rawDelivery === "queue" || params.pending === true) {
              delivery = "pending";
            } else if (!rawDelivery || rawDelivery === "immediate" || params.pending === false) {
              delivery = "immediate";
            } else {
              return {
                result: { error: `Invalid delivery mode "${params.delivery}". Use "immediate" or "pending".` },
                delegated: false
              };
            }
            const targetDir = params.directory || directory;
            const model = await this.host.getSessionModel(sessionId, targetDir);
            if (delivery === "pending") {
              const res = await this.host.queueSessionMessage(sessionId, text, targetDir, model);
              return {
                result: {
                  action,
                  ok: true,
                  status: "queued",
                  delivery: "pending",
                  sessionId,
                  itemId: res.itemId,
                  message: "Message queued for the agent. It will be sent as soon as the agent becomes idle."
                },
                delegated: false
              };
            }
            await this.host.sendSessionMessage(sessionId, text, targetDir, model);
            return {
              result: {
                action,
                ok: true,
                status: "sent",
                delivery: "immediate",
                sessionId,
                message: "Message delivered to the agent immediately."
              },
              delegated: false
            };
          }
          case "session.status": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.status" }, delegated: false };
            const targetDir = params.directory || directory;
            const roster = await this.loadRoster(targetDir);
            const entry = roster.find((candidate) => candidate.id === sessionId);
            if (!entry) {
              return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
            }
            return {
              result: {
                action,
                ok: true,
                session: rosterEntryForTool(entry)
              },
              delegated: false
            };
          }
          case "session.question": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.question" }, delegated: false };
            const targetDir = params.directory || directory;
            const found = await this.getPendingQuestionResult(sessionId, targetDir);
            if (!found) {
              return {
                result: { action, ok: true, sessionId, question: null, message: "No question is pending for this session." },
                delegated: false
              };
            }
            return { result: { action, ok: true, sessionId, question: found }, delegated: false };
          }
          case "session.answer": {
            const sessionId = params.sessionId;
            const answer = params.answers ?? params.answer ?? params.text;
            if (!sessionId) return { result: { error: "sessionId is required for session.answer" }, delegated: false };
            if (answer === void 0 || answer === null || answer === "") {
              return { result: { error: "An answer is required for session.answer" }, delegated: false };
            }
            const targetDir = params.directory || directory;
            const resolved = await this.answerPendingQuestion(sessionId, answer, targetDir, params.requestId);
            return { result: { action, ...resolved }, delegated: false };
          }
          case "session.permission.approve": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.permission.approve" }, delegated: false };
            const targetDir = params.directory || directory;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: "no-pending-permission", sessionId, message: "No pending permission request found for this session." },
                delegated: false
              };
            }
            const scope = params.scope === "always" ? "always" : "once";
            await this.host.replyPermission(requestId, scope, targetDir);
            if (scope === "always") {
              await this.host.setSessionAutoAccept(sessionId, true, targetDir).catch(() => {
              });
            }
            return {
              result: {
                action,
                ok: true,
                status: "approved",
                sessionId,
                requestId,
                scope,
                permission: perm?.permission,
                message: `Permission approved (${scope}).`
              },
              delegated: false
            };
          }
          case "session.permission.deny": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.permission.deny" }, delegated: false };
            const targetDir = params.directory || directory;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: "no-pending-permission", sessionId, message: "No pending permission request found for this session." },
                delegated: false
              };
            }
            await this.host.replyPermission(requestId, "reject", targetDir);
            return {
              result: {
                action,
                ok: true,
                status: "denied",
                sessionId,
                requestId,
                permission: perm?.permission,
                message: "Permission denied."
              },
              delegated: false
            };
          }
          case "session.auto_accept": {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: "sessionId is required for session.auto_accept" }, delegated: false };
            const targetDir = params.directory || directory;
            if (typeof params.enabled === "boolean") {
              await this.host.setSessionAutoAccept(sessionId, params.enabled, targetDir);
              return {
                result: {
                  action,
                  ok: true,
                  sessionId,
                  autoAccept: params.enabled,
                  message: `Auto-accept permissions set to ${params.enabled}.`
                },
                delegated: false
              };
            }
            const autoAccept = await this.host.getSessionAutoAccept(sessionId);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                autoAccept
              },
              delegated: false
            };
          }
          default:
            return { result: { error: `Unsupported openchamber action: ${action}` }, delegated: false };
        }
      }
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
        const pendingQuestion = entry.activity === "waiting-question" ? await this.getPendingQuestionResult(sessionId, directory, true) : null;
        const pendingPermission = entry.activity === "waiting-permission" ? await this.host.getPendingPermission(sessionId, directory).catch(() => null) : null;
        return {
          result: {
            ...rosterEntryForTool(entry),
            messageCount: messages.length,
            lastMessage: last ? { role: last.role, text: last.text } : null,
            ...pendingQuestion ? { pendingQuestion } : {},
            ...pendingPermission ? { pendingPermission } : {}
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
        const { session_id: sessionId, text, delivery: rawDelivery, pending } = args;
        if (!sessionId || !text || !String(text).trim()) {
          return { result: { error: "Both a session id and the message text are required." }, delegated: false };
        }
        const rawMode = rawDelivery !== void 0 ? String(rawDelivery).trim().toLowerCase() : void 0;
        let delivery;
        if (rawMode === "pending" || rawMode === "queued" || rawMode === "queue" || pending === true) {
          delivery = "pending";
        } else if (!rawMode || rawMode === "immediate" || pending === false) {
          delivery = "immediate";
        } else {
          return {
            result: { error: `Invalid delivery mode "${rawDelivery}". Use "immediate" or "pending".` },
            delegated: false
          };
        }
        const model = await this.host.getSessionModel(sessionId, directory);
        if (delivery === "pending") {
          const res = await this.host.queueSessionMessage(sessionId, text, directory, model);
          return {
            result: {
              status: "queued",
              delivery: "pending",
              sessionId,
              itemId: res.itemId,
              message: "Message queued for the agent. It will be sent as soon as the agent becomes idle."
            },
            delegated: false
          };
        }
        await this.host.sendSessionMessage(sessionId, text, directory, model);
        return {
          result: {
            status: "sent",
            delivery: "immediate",
            sessionId,
            message: "Message delivered to the agent immediately."
          },
          delegated: false
        };
      }
      case "get_pending_question": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const found = await this.getPendingQuestionResult(sessionId, directory);
        if (!found) {
          return {
            result: {
              ok: true,
              sessionId,
              question: null,
              message: "No question is pending for this session."
            },
            delegated: false
          };
        }
        return { result: { ok: true, sessionId, ...found }, delegated: false };
      }
      case "answer_session_question": {
        const sessionId = args.session_id;
        const answer = args.answers ?? args.answer;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        if (answer === void 0 || answer === null || answer === "") {
          return { result: { error: "An answer is required to answer a session question." }, delegated: false };
        }
        const resolved = await this.answerPendingQuestion(sessionId, answer, directory, args.request_id);
        return { result: resolved, delegated: false };
      }
      case "approve_permission": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        if (entry && entry.activity === "waiting-question") {
          return {
            result: {
              status: "is-question",
              sessionId,
              message: `The session "${entry.title}" is waiting for an answer to a question, not a permission approval. You can answer it hands-free right now over voice using get_pending_question and answer_session_question.`
            },
            delegated: false
          };
        }
        const perm = await this.host.getPendingPermission(sessionId, directory);
        const requestId = args.request_id || perm?.id;
        if (!requestId) {
          return {
            result: {
              status: "no-pending-permission",
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting for approval.`
            },
            delegated: false
          };
        }
        const scope = args.scope === "always" ? "always" : "once";
        await this.host.replyPermission(requestId, scope, directory);
        if (scope === "always") {
          await this.host.setSessionAutoAccept(sessionId, true, directory).catch(() => {
          });
        }
        return {
          result: {
            status: "approved",
            sessionId,
            requestId,
            scope,
            permission: perm?.permission,
            message: `Approved permission${perm?.permission ? ` for ${perm.permission}` : ""} in session "${entry?.title || sessionId}" (${scope === "always" ? "auto-accept enabled" : "once"}).`
          },
          delegated: false
        };
      }
      case "deny_permission": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const perm = await this.host.getPendingPermission(sessionId, directory);
        const requestId = args.request_id || perm?.id;
        if (!requestId) {
          return {
            result: {
              status: "no-pending-permission",
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting.`
            },
            delegated: false
          };
        }
        await this.host.replyPermission(requestId, "reject", directory);
        return {
          result: {
            status: "denied",
            sessionId,
            requestId,
            permission: perm?.permission,
            reason: args.reason || void 0,
            message: `Denied permission${perm?.permission ? ` for ${perm.permission}` : ""} in session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "set_session_auto_accept": {
        const sessionId = args.session_id;
        const enabled = Boolean(args.enabled);
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        await this.host.setSessionAutoAccept(sessionId, enabled, directory);
        return {
          result: {
            status: "success",
            sessionId,
            autoAccept: enabled,
            message: `${enabled ? "Enabled" : "Disabled"} auto-accept permissions for session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "get_session_auto_accept": {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: "A session id is required." }, delegated: false };
        const roster = await this.loadRoster(directory);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const autoAccept = await this.host.getSessionAutoAccept(sessionId);
        return {
          result: {
            status: "success",
            sessionId,
            autoAccept,
            message: `Auto-accept permissions is currently ${autoAccept ? "enabled" : "disabled"} for session "${entry?.title || sessionId}".`
          },
          delegated: false
        };
      }
      case "teleport_to_session": {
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
    return {
      result: {
        status: "cannot-navigate",
        session: rosterEntryForTool(entry),
        message: `I found "${entry.title}" and it is ${entry.activity}, but I could not switch your desktop view to it because no OpenChamber panel is open. I can read it out or send it a message instead.`
      },
      delegated: false
    };
  }
  /**
   * Helper to retrieve and format pending question details for a session.
   *
   * `bestEffort` is for callers that enrich an otherwise useful answer: there a
   * failed lookup only means less detail. Explicit question tools leave it
   * false so a host failure surfaces as an error instead of a false "no
   * question pending".
   */
  async getPendingQuestionResult(sessionId, directory, bestEffort = false) {
    try {
      const pending = await this.host.getPendingQuestion(sessionId, directory);
      if (!pending) return null;
      const questions = Array.isArray(pending.questions) ? pending.questions : [];
      const questionCount = questions.length;
      const isBundle = questionCount > 1;
      const instructions = isBundle ? `This request is a bundle of ${questionCount} questions. All questions must be answered before submitting: ` + questions.map((q, i) => `Q${i + 1}: ${q.header || q.question}`).join("; ") + `. Walk through all ${questionCount} questions with the developer, collect their choices, and pass answers: [ans1, ans2, ...] to answer_session_question. Do NOT submit a partial answer.` : "Present the question and options, confirm the developer decision, and submit using answer_session_question.";
      return {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        questions,
        questionCount,
        isBundle,
        instructions
      };
    } catch (error) {
      if (bestEffort) return null;
      throw error;
    }
  }
  /**
   * Helper to answer a pending question for a session.
   */
  async answerPendingQuestion(sessionId, answer, directory, explicitRequestId) {
    let requestId = explicitRequestId;
    let questionCount = 1;
    const pending = await this.host.getPendingQuestion(sessionId, directory);
    if (pending?.requestId) {
      if (!requestId) requestId = pending.requestId;
      if (Array.isArray(pending.questions) && pending.questions.length > 0) {
        questionCount = pending.questions.length;
      }
    }
    if (!requestId) {
      return {
        error: `No pending question found for session ${sessionId} to answer.`
      };
    }
    let normalizedAnswers;
    if (Array.isArray(answer)) {
      if (answer.length > 0 && Array.isArray(answer[0])) {
        normalizedAnswers = answer.map((sub) => sub.map(String));
      } else if (questionCount > 1) {
        normalizedAnswers = answer.map(
          (ans) => Array.isArray(ans) ? ans.map(String) : [String(ans)]
        );
      } else {
        normalizedAnswers = [answer.map(String)];
      }
    } else {
      normalizedAnswers = [[String(answer)]];
    }
    if (pending && Array.isArray(pending.questions) && pending.questions.length > 1) {
      const expectedCount = pending.questions.length;
      const providedCount = normalizedAnswers.length;
      if (providedCount < expectedCount) {
        const unanswered = pending.questions.slice(providedCount);
        const unansweredHeaders = unanswered.map((q, idx) => `Q${providedCount + idx + 1}: "${q.header || q.question}"`).join("; ");
        return {
          error: `This question request contains a bundle of ${expectedCount} questions, but only ${providedCount} answer(s) were provided. All questions in the bundle must be answered before submitting; partial submissions are rejected. Unanswered questions: ${unansweredHeaders}. Please ask the developer for their choices on the remaining questions, then submit answers for all questions together: answers: [${pending.questions.map((_, i) => `choice${i + 1}`).join(", ")}].`
        };
      }
    }
    for (let i = 0; i < normalizedAnswers.length; i++) {
      const sub = normalizedAnswers[i];
      if (!sub || sub.length === 0 || sub.every((s) => !s || !s.trim())) {
        const qHeader = pending?.questions?.[i]?.header || pending?.questions?.[i]?.question || `Question ${i + 1}`;
        return {
          error: `Question ${i + 1} ("${qHeader}") has an empty answer. Please provide a valid answer for all questions in the bundle.`
        };
      }
    }
    await this.host.replyQuestion(requestId, normalizedAnswers, directory);
    return {
      ok: true,
      status: "answered",
      sessionId,
      requestId,
      answer,
      message: `Answer submitted to session ${sessionId}. The agent is continuing.`
    };
  }
};

// service/compaction.ts
var ConversationCompactor = class {
  hostClient;
  minTurns;
  minTokens;
  verbatimTurns;
  inFlightController = null;
  activeSummary = null;
  lastCompactedIndex = 0;
  log = getLogger();
  constructor(hostClient, options = {}) {
    this.hostClient = hostClient;
    this.minTurns = options.minTurns ?? 8;
    this.minTokens = options.minTokens ?? 3e3;
    this.verbatimTurns = options.verbatimTurns ?? 6;
  }
  /**
   * Estimate token count of text or transcript entries (~4 characters per token heuristic).
   */
  estimateTokens(entries, extraText = "") {
    let charCount = extraText.length;
    for (const e of entries) {
      charCount += (e.text || "").length + 15;
    }
    return Math.ceil(charCount / 4);
  }
  /**
   * Evaluates whether the accumulated entries exceed the minimum turns AND token threshold.
   */
  shouldCompact(entries, promptTokens) {
    if (typeof promptTokens === "number" && promptTokens >= 24e3 && entries.length >= this.verbatimTurns + 2) {
      return true;
    }
    const conversational = entries.filter((e) => e.role === "user" || e.role === "model");
    const totalEligible = entries.filter((e) => e.role === "user" || e.role === "model" || e.role === "tool");
    if (conversational.length < this.minTurns && totalEligible.length < this.minTurns * 2) {
      return false;
    }
    const estimatedTokens = this.estimateTokens(entries, this.activeSummary || "");
    return estimatedTokens >= this.minTokens;
  }
  /**
   * Immediately abort any in-flight background compaction if user speaks or an alert arrives.
   */
  cancelInFlight() {
    if (this.inFlightController) {
      this.log.info("compaction.cancelled", { reason: "interrupted by user or alert" });
      try {
        this.inFlightController.abort();
      } catch {
      }
      this.inFlightController = null;
    }
  }
  isCompacting() {
    return this.inFlightController !== null;
  }
  getActiveSummary() {
    return this.activeSummary;
  }
  setActiveSummary(summary) {
    this.activeSummary = summary;
  }
  getLastCompactedIndex() {
    return this.lastCompactedIndex;
  }
  reset() {
    this.cancelInFlight();
    this.activeSummary = null;
    this.lastCompactedIndex = 0;
  }
  /**
   * Run background compaction on transcript entries using dynamic small-model resolution.
   */
  async compact(entries, options = {}) {
    if (!options.force && !this.shouldCompact(entries)) {
      const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
      return {
        compacted: false,
        summary: this.activeSummary || void 0,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0
      };
    }
    this.cancelInFlight();
    const controller = new AbortController();
    this.inFlightController = controller;
    try {
      const totalEntries = entries.length;
      const cutoff = Math.max(0, totalEntries - this.verbatimTurns);
      const toCompact = entries.slice(0, cutoff);
      const verbatim = entries.slice(cutoff);
      if (toCompact.length === 0) {
        const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
        return {
          compacted: false,
          summary: this.activeSummary || void 0,
          verbatimEntries: entries,
          compactedCount: 0,
          tokensBefore: currentTokens,
          tokensAfter: currentTokens,
          savedTokens: 0
        };
      }
      const tokensBefore = this.estimateTokens(entries, this.activeSummary || "");
      let conversationText = "";
      if (this.activeSummary) {
        conversationText += `Previous Context Summary:
${this.activeSummary}

`;
      }
      conversationText += `Recent Conversation Turns to Compact:
`;
      for (const e of toCompact) {
        const prefix = e.role === "user" ? "User" : e.role === "model" ? "Voice Supervisor" : "Tool";
        conversationText += `${prefix}: ${e.text}
`;
      }
      const prompt = `Condense the following conversation history into a dense, structured context summary (under 250 words) for a voice coding assistant.
Preserve:
1. The active user goal, project, and worktree branches discussed.
2. Technical decisions made, instructions given, and agent session outcomes.
3. Any unresolved questions, blockers, or pending next steps.
Omit filler, greetings, and conversational banter.

${conversationText}`;
      const system = "You are an expert technical assistant. Output only a dense, bulleted summary of technical conversation state.";
      const result = await this.hostClient.generateSmallModelText({
        prompt,
        system,
        maxOutputTokens: 500,
        directory: options.directory,
        signal: controller.signal
      });
      if (controller.signal.aborted) {
        throw new Error("Compaction aborted");
      }
      this.activeSummary = result.text.trim();
      this.lastCompactedIndex = cutoff;
      const tokensAfter = this.estimateTokens(verbatim, this.activeSummary);
      const savedTokens = Math.max(0, tokensBefore - tokensAfter);
      this.log.info("compaction.completed", {
        provider: result.providerID,
        model: result.modelID,
        compactedEntries: toCompact.length,
        verbatimEntries: verbatim.length,
        tokensBefore,
        tokensAfter,
        savedTokens
      });
      return {
        compacted: true,
        summary: this.activeSummary,
        verbatimEntries: verbatim,
        compactedCount: toCompact.length,
        tokensBefore,
        tokensAfter,
        savedTokens
      };
    } catch (err) {
      if (controller.signal.aborted || err?.name === "AbortError" || err?.message?.includes("aborted")) {
        this.log.debug("compaction.aborted");
      } else {
        this.log.warn("compaction.failed", { error: err?.message || String(err) });
      }
      const currentTokens = this.estimateTokens(entries, this.activeSummary || "");
      return {
        compacted: false,
        summary: this.activeSummary || void 0,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0
      };
    } finally {
      if (this.inFlightController === controller) {
        this.inFlightController = null;
      }
    }
  }
};

// shared/transcript.ts
var normalizeRole = (role) => {
  if (role === "user") return "user";
  if (role === "tool") return "tool";
  return "model";
};
var TranscriptLog = class {
  entries = [];
  openTurns = /* @__PURE__ */ new Map();
  counter = 0;
  limit;
  constructor(options = {}) {
    this.limit = options.limit ?? 400;
  }
  /**
   * Apply one fragment. Returns the entry it belongs to, so a caller can
   * update just that element instead of re-rendering the whole log.
   */
  apply(fragment) {
    const role = normalizeRole(fragment.role);
    const text = typeof fragment.text === "string" ? fragment.text : "";
    const timestamp = fragment.timestamp ?? Date.now();
    if (fragment.turnId && fragment.final && text.length === 0) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.complete = true;
        this.openTurns.delete(fragment.turnId);
        return open;
      }
      return null;
    }
    if (text.length === 0) return null;
    if (fragment.turnId) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.text += text;
        open.timestamp = timestamp;
        if (fragment.final) {
          open.complete = true;
          this.openTurns.delete(fragment.turnId);
        }
        return open;
      }
      this.counter += 1;
      const entry2 = {
        id: `${fragment.turnId}`,
        role,
        text,
        timestamp,
        complete: fragment.final === true
      };
      this.entries.push(entry2);
      if (!entry2.complete) this.openTurns.set(fragment.turnId, entry2);
      this.trim();
      return entry2;
    }
    this.counter += 1;
    const entry = {
      id: `entry-${this.counter}`,
      role,
      text,
      timestamp,
      complete: true
    };
    this.entries.push(entry);
    this.trim();
    return entry;
  }
  trim() {
    while (this.entries.length > this.limit) {
      const dropped = this.entries.shift();
      if (dropped) {
        for (const [key, value] of this.openTurns) {
          if (value === dropped) this.openTurns.delete(key);
        }
      }
    }
  }
  all() {
    return this.entries.slice();
  }
  clear() {
    this.entries = [];
    this.openTurns.clear();
  }
  /** Close every open turn, for when a call ends mid-sentence. */
  sealAll() {
    for (const entry of this.openTurns.values()) entry.complete = true;
    this.openTurns.clear();
  }
};

// service/server.ts
function formatToolCallArgs(args) {
  if (!args || typeof args !== "object" || Object.keys(args).length === 0) return "";
  const entries = Object.entries(args).map(([k, v]) => {
    const val = typeof v === "string" ? v.length > 35 ? `${v.slice(0, 32)}...` : v : JSON.stringify(v);
    return `${k}: ${val}`;
  });
  return entries.join(", ");
}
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
  activeProjectId = null;
  liveAudioBuffer = [];
  /** Previous session activities for detecting finish/block/question transitions. */
  previousSessionStates = /* @__PURE__ */ new Map();
  activeAlertedActivities = /* @__PURE__ */ new Map();
  lastAlertTimestamps = /* @__PURE__ */ new Map();
  pendingIdleTimers = /* @__PURE__ */ new Map();
  pendingPermissionTimers = /* @__PURE__ */ new Map();
  sessionMonitorTimer = null;
  /**
   * Standby: the voice window is muted and not triggering the model, but the
   * call stays connected. Spoken alerts are held here until the window wakes,
   * so the wake chime is always heard before the agent starts talking.
   */
  clientStandby = false;
  pendingStandbyAlerts = [];
  compactor;
  serverTranscriptLog = new TranscriptLog({ limit: 500 });
  allTranscriptEntries = [];
  standbyStartedAt = 0;
  totalStandbySavedSeconds = 0;
  callStartedAt = 0;
  isSoftReconnecting = false;
  inactivityTimer = null;
  muteTimer = null;
  /**
   * Authoritative microphone mute state.
   *
   * Held here because two surfaces show it and only one of them owns the
   * microphone: the panel cannot open a mic at all, so it has to be told. Any
   * surface that renders a mute indicator reads this rather than assuming.
   */
  micMuted = false;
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
    this.compactor = new ConversationCompactor(this.hostClient, {
      minTurns: 8,
      minTokens: 3e3,
      verbatimTurns: 6
    });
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
    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }
    this.resetInactivityTimer();
    if (this.geminiSession && this.geminiSession.getConnected()) {
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession.sendRealtimeAudio(chunk);
        }
      }
      this.geminiSession.sendRealtimeAudio(pcmBase64);
    } else {
      if (this.liveAudioBuffer.length < 40) {
        this.liveAudioBuffer.push(pcmBase64);
      }
    }
  }
  resetInactivityTimer() {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    this.inactivityTimer = setTimeout(() => {
      const promptTokens = this.latestUsage?.promptTokens || 0;
      if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
        this.log.info("compaction.inactivity_trigger", {
          entriesCount: this.allTranscriptEntries.length,
          promptTokens
        });
        void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
          if (res.compacted && res.summary) {
            this.applyCompactionAndReconnect(res);
          }
        });
      }
    }, 9e4);
    this.inactivityTimer.unref?.();
  }
  evaluateTurnCompaction() {
    if (this.clientStandby || this.compactor.isCompacting()) return;
    const promptTokens = this.latestUsage?.promptTokens || 0;
    if (this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
      this.log.info("compaction.turn_trigger", {
        entriesCount: this.allTranscriptEntries.length,
        promptTokens
      });
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.applyCompactionAndReconnect(res);
        }
      });
    }
  }
  applyCompactionAndReconnect(res) {
    if (!res.compacted || !res.summary) return;
    this.allTranscriptEntries = res.verbatimEntries;
    this.geminiSession?.updateOptions({ compactedContext: res.summary });
    this.broadcastCompactionUpdate(res);
    if (this.geminiSession?.getConnected() && !this.clientStandby) {
      this.log.info("compaction.soft_reconnect", {
        savedTokens: res.savedTokens,
        tokensAfter: res.tokensAfter
      });
      this.isSoftReconnecting = true;
      this.geminiSession.disconnect();
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.geminiSession.updateOptions({ apiKey, compactedContext: res.summary });
      }
      this.geminiSession.connect();
    }
  }
  broadcastCompactionUpdate(res) {
    const payload = {
      type: "compaction",
      summary: res.summary,
      tokensBefore: res.tokensBefore,
      tokensAfter: res.tokensAfter,
      savedTokens: res.savedTokens,
      compactedCount: res.compactedCount
    };
    this.broadcastWs(payload);
    this.liveServer?.broadcast(payload);
    this.notifyPollers();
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
  getEnrichedCost(baseCost = this.latestCost || this.geminiSession?.getCost() || null) {
    const now = Date.now();
    const callDurationSeconds = this.callStartedAt > 0 ? (now - this.callStartedAt) / 1e3 : 0;
    const activeCallSeconds = Math.max(0, callDurationSeconds - this.totalStandbySavedSeconds);
    const standbySavedUsd = this.totalStandbySavedSeconds / 60 * 576e-5;
    if (!baseCost) {
      return {
        totalCost: 0,
        inputTextCost: 0,
        inputAudioCost: 0,
        outputTextCost: 0,
        outputAudioCost: 0,
        groundingCost: 0,
        currency: "USD",
        formatted: {
          total: "$0.0000",
          inputText: "$0.0000",
          inputAudio: "$0.0000",
          outputText: "$0.0000",
          outputAudio: "$0.0000",
          grounding: "$0.0000"
        },
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd,
        callDurationSeconds: Math.round(callDurationSeconds),
        activeCallSeconds: Math.round(activeCallSeconds),
        callStartedAt: this.callStartedAt,
        // The surfaces that show cost also name the model. Sending it with the
        // figures keeps the label honest instead of baking a name into markup
        // that never updates when the model changes.
        model: modelDisplayName(this.config.model)
      };
    }
    return {
      ...baseCost,
      standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
      standbySavedUsd,
      callDurationSeconds: Math.round(callDurationSeconds),
      activeCallSeconds: Math.round(activeCallSeconds),
      callStartedAt: this.callStartedAt,
      model: modelDisplayName(this.config.model)
    };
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
      cost: this.getEnrichedCost(),
      standby: this.clientStandby,
      compaction: {
        compacted: Boolean(this.compactor.getActiveSummary()),
        summary: this.compactor.getActiveSummary(),
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd: this.totalStandbySavedSeconds / 60 * 576e-5
      }
    };
  }
  async verifyHostPassword(password) {
    const expected = resolveHostPassword();
    if (expected && password === expected) return true;
    try {
      const probe = new HostClient({ origin: resolveHostOrigin(), password });
      await probe.getSessionActivity();
      return true;
    } catch {
      return false;
    }
  }
  async listProjects() {
    return this.hostClient.listProjects();
  }
  async listTasks() {
    return this.taskboardReader.getTasks();
  }
  async selectProject(projectId) {
    const projects = await this.hostClient.listProjects();
    const match = projects.find((p) => p.id === projectId);
    if (!match) return { ok: false, error: "Project not found" };
    this.activeProjectId = match.id;
    this.activeDirectory = match.path;
    this.pushSessionsToLive();
    return { ok: true };
  }
  async startCallFromLive(projectId) {
    if (projectId) {
      await this.selectProject(projectId);
    }
    const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
    if (apiKey && this.geminiSession) {
      this.config.geminiApiKey = apiKey;
      this.geminiSession.updateOptions({ apiKey });
    }
    this.liveAudioBuffer = [];
    this.clientStandby = false;
    if (this.geminiSession && !this.geminiSession.getConnected()) {
      this.geminiSession.connect();
    } else if (this.geminiSession?.getConnected()) {
      void this.reconcileSessionsOnConnect();
    }
    return { ok: true };
  }
  /** Names of the tools the voice agent can act on, for display. */
  voiceToolNames() {
    return TOOL_DECLARATIONS.map((t) => t?.name).filter((n) => typeof n === "string");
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
  /**
   * Compare new session states with previously observed states to detect
   * when agents finish their work, become blocked on a question or permission,
   * or enter error retry. Dispatches proactive spoken alerts to Gemini Live.
   */
  checkSessionTransitions(sessions) {
    for (const s of sessions) {
      if (!s || !s.id) continue;
      const prev = this.previousSessionStates.get(s.id);
      const currActivity = s.activity || "unknown";
      if (prev) {
        const prevActivity = prev.activity;
        const isFinished = (prevActivity === "busy" || prevActivity === "running" || prevActivity === "retrying" || prevActivity === "waiting-permission" || prevActivity === "waiting-question" || prevActivity === "working") && currActivity === "idle";
        const isQuestion = currActivity === "waiting-question" && this.activeAlertedActivities.get(s.id) !== "waiting-question";
        const isPermission = currActivity === "waiting-permission" && this.activeAlertedActivities.get(s.id) !== "waiting-permission";
        const isError = currActivity === "retrying" && prevActivity !== "retrying";
        if (currActivity !== "waiting-question" && currActivity !== "waiting-permission") {
          this.activeAlertedActivities.delete(s.id);
        }
        if (isFinished) {
          if (!this.pendingIdleTimers.has(s.id)) {
            const timer = setTimeout(() => {
              this.pendingIdleTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && latest.activity === "idle") {
                const isFailed = latest.outcome === "failed";
                const text = isFailed ? `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || "default"}") stopped with an error or failure. Notify the developer that the agent failed or encountered an error, and offer to inspect the error messages or check git status.]` : `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || "default"}") has finished working and is now idle. Summarize that the agent has completed its task, and ask the developer if they'd like to review the work, check git status, or inspect the test results.]`;
                this.dispatchSessionAlert(s.id, isFailed ? "failed" : "idle", latest.title, text);
              }
            }, 1500);
            timer.unref?.();
            this.pendingIdleTimers.set(s.id, timer);
          }
        } else {
          const idleTimer = this.pendingIdleTimers.get(s.id);
          if (idleTimer) {
            clearTimeout(idleTimer);
            this.pendingIdleTimers.delete(s.id);
          }
        }
        let alertText = null;
        if (isQuestion) {
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") is blocked in 'waiting-question' state. Immediately call get_pending_question("${s.id}"). Note: If the request is a bundle of multiple questions, walk through ALL questions conversationally with the developer to collect their choice for each one, then submit answers: [ans1, ans2, ...] together. Partial answers will be rejected by the tool. Do NOT tell the developer to open OpenChamber on a desktop.]`;
        } else if (isPermission) {
          if (!this.pendingPermissionTimers.has(s.id)) {
            const permTimer = setTimeout(async () => {
              this.pendingPermissionTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && latest.activity === "waiting-permission") {
                const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
                if (isAuto) return;
                const title = latest.title || s.title;
                const worktree = latest.worktree || s.worktree || "default";
                const text = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${title}" (worktree "${worktree}") is in 'waiting-permission' state and requires permission approval. Call get_session_details("${s.id}") to inspect the requested permission. Inform the developer and ask if they'd like you to approve it, deny it, or enable auto-accept mode so future permissions run hands-free. Call approve_permission("${s.id}"), deny_permission("${s.id}"), or set_session_auto_accept("${s.id}", true) directly over voice.]`;
                this.dispatchSessionAlert(s.id, "waiting-permission", title, text);
              }
            }, 600);
            permTimer.unref?.();
            this.pendingPermissionTimers.set(s.id, permTimer);
          }
        } else if (isError) {
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || "default"}") encountered an error and is retrying. Notify the developer.]`;
        }
        if (currActivity !== "waiting-permission") {
          const permTimer = this.pendingPermissionTimers.get(s.id);
          if (permTimer) {
            clearTimeout(permTimer);
            this.pendingPermissionTimers.delete(s.id);
          }
        }
        if (alertText) {
          this.dispatchSessionAlert(s.id, currActivity, s.title, alertText);
        }
      }
      this.previousSessionStates.set(s.id, {
        activity: currActivity,
        title: s.title || s.id,
        worktree: s.worktree ?? null,
        outcome: s.outcome ?? null
      });
    }
  }
  /**
   * Dispatches a session alert: logs to transcript, notifies Gemini Live, and broadcasts.
   */
  dispatchSessionAlert(sessionId, activity, title, alertText) {
    const now = Date.now();
    const alertKey = `${sessionId}:${activity}`;
    const lastAlert = this.lastAlertTimestamps.get(alertKey) ?? 0;
    if (now - lastAlert < 8e3) return;
    this.lastAlertTimestamps.set(alertKey, now);
    if (activity === "waiting-permission" || activity === "waiting-question") {
      this.activeAlertedActivities.set(sessionId, activity);
    }
    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }
    this.log.info("session.alert", { sessionId, activity });
    const transcriptText = `[Supervisor] Alert: Agent in '${title}' is ${activity}`;
    this.pendingTranscripts.push({
      role: "tool",
      text: transcriptText,
      timestamp: now
    });
    this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: transcriptText, timestamp: now } });
    this.broadcastWs({ type: "transcript", data: { role: "tool", text: transcriptText, timestamp: now } });
    if (this.clientStandby) {
      this.pendingStandbyAlerts.push(alertText);
      if (this.pendingStandbyAlerts.length > 10) this.pendingStandbyAlerts.shift();
      if (this.geminiSession && !this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      }
    } else if (this.geminiSession && this.geminiSession.getConnected()) {
      this.geminiSession.sendProactivePrompt(alertText);
    } else if (this.geminiSession && !this.geminiSession.getConnected()) {
      this.geminiSession.sendProactivePrompt(alertText);
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.geminiSession.updateOptions({ apiKey });
      }
      this.geminiSession.connect();
    }
    this.liveServer?.broadcast({ type: "sessionAlert", sessionId, activity, alertText });
    this.broadcastWs({ type: "sessionAlert", sessionId, activity, alertText });
    this.notifyPollers();
  }
  /**
   * Proactively poll session activity from host when no panel is attached,
   * enabling hands-free session completion and question notifications on mobile.
   */
  async pollSessionActivity() {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;
    try {
      const [sessions, globalSessions, activityMap] = await Promise.all([
        this.hostClient.listSessions(this.activeDirectory).catch(() => []),
        this.hostClient.request("GET", "/api/session").catch(() => []),
        this.hostClient.getSessionActivity(this.activeDirectory).catch(() => ({}))
      ]);
      const sessionMap = /* @__PURE__ */ new Map();
      if (Array.isArray(globalSessions)) {
        for (const s of globalSessions) {
          if (s && s.id) {
            sessionMap.set(String(s.id), {
              id: String(s.id),
              title: typeof s.title === "string" && s.title.trim() ? s.title : String(s.id),
              directory: typeof s.directory === "string" ? s.directory : null,
              createdAt: typeof s?.time?.created === "number" ? s.time.created : null,
              updatedAt: typeof s?.time?.updated === "number" ? s.time.updated : null
            });
          }
        }
      }
      if (Array.isArray(sessions)) {
        for (const s of sessions) {
          if (s && s.id) {
            sessionMap.set(s.id, s);
          }
        }
      }
      const allSessionsList = Array.from(sessionMap.values());
      const existingMap = new Map(this.latestSessions.map((s) => [s.id, s]));
      const merged = allSessionsList.map((s) => {
        const existing = existingMap.get(s.id);
        return {
          id: s.id,
          title: s.title || existing?.title || s.id,
          directory: s.directory || existing?.directory || null,
          worktree: existing?.worktree || worktreeLabel(s.directory, this.activeDirectory),
          activity: activityMap[s.id] ?? existing?.activity ?? "unknown",
          createdAt: s.createdAt ?? existing?.createdAt ?? null,
          updatedAt: s.updatedAt ?? existing?.updatedAt ?? null,
          outcome: existing?.outcome ?? null
        };
      });
      this.latestSessions = merged;
      this.checkSessionTransitions(merged);
      this.pushSessionsToLive();
    } catch {
    }
  }
  /**
   * Reconciles session states when a call starts or resumes, ensuring that any
   * blockers or finished sessions that occurred while away are immediately reported.
   */
  async reconcileSessionsOnConnect() {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;
    const prevStates = new Map(this.previousSessionStates);
    this.activeAlertedActivities.clear();
    this.lastAlertTimestamps.clear();
    await this.pollSessionActivity();
    for (const s of this.latestSessions) {
      if (!s || !s.id) continue;
      const activity = s.activity;
      const prev = prevStates.get(s.id);
      if (activity === "waiting-question") {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") is currently waiting for your answer to a question. Call get_pending_question("${s.id}") and inform the developer immediately.]`;
        this.dispatchSessionAlert(s.id, "waiting-question", s.title, text);
      } else if (activity === "waiting-permission") {
        const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
        if (!isAuto) {
          const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") is currently waiting for permission approval. Call get_session_details("${s.id}") to inspect it, and inform the developer so you can approve, deny, or enable auto-accept mode.]`;
          this.dispatchSessionAlert(s.id, "waiting-permission", s.title, text);
        }
      } else if (activity === "retrying") {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || "default"}") encountered an error and is retrying. Notify the developer.]`;
        this.dispatchSessionAlert(s.id, "retrying", s.title, text);
      } else if (activity === "idle" && (prev && (prev.activity === "busy" || prev.activity === "running" || prev.activity === "retrying" || prev.activity === "waiting-permission" || prev.activity === "waiting-question" || prev.activity === "working") || s.updatedAt && this.callStartedAt > 0 && s.updatedAt >= this.callStartedAt)) {
        const isFailed = s.outcome === "failed";
        const text = isFailed ? `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || "default"}") stopped with an error or failure. Notify the developer.]` : `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || "default"}") finished working and is now idle. Summarize that the agent completed its task.]`;
        this.dispatchSessionAlert(s.id, isFailed ? "failed" : "idle", s.title, text);
      }
    }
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
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
      this.geminiSession?.disconnect();
      this.pendingAudioChunks = [];
      this.pendingToolCalls = [];
      this.broadcastWs({ type: "interrupted" });
      this.liveServer?.endCall();
      this.callStartedAt = 0;
      this.totalStandbySavedSeconds = 0;
      this.micMuted = false;
      this.notifyPollers();
      return;
    }
    if (action === "standby") {
      this.setClientStandby(true);
      return;
    }
    if (action === "wake") {
      this.setClientStandby(false);
      void this.reconcileSessionsOnConnect();
      return;
    }
    if (action === "mute") {
      const muted = payload.muted === true;
      this.micMuted = muted;
      this.liveServer?.broadcast({ type: "control", action: "mute", payload: { muted } });
      this.broadcastWs({ type: "micMuted", muted });
      this.pendingTranscripts.push({
        role: "model",
        text: muted ? "[Notice] Microphone muted." : "[Notice] Microphone unmuted.",
        timestamp: Date.now()
      });
      this.notifyPollers();
      if (muted) {
        if (this.muteTimer) clearTimeout(this.muteTimer);
        this.muteTimer = setTimeout(() => {
          const promptTokens = this.latestUsage?.promptTokens || 0;
          if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
            this.log.info("compaction.mute_trigger", {
              entriesCount: this.allTranscriptEntries.length,
              promptTokens
            });
            void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
              if (res.compacted && res.summary) {
                this.applyCompactionAndReconnect(res);
              }
            });
          }
        }, 3e4);
        this.muteTimer.unref?.();
      } else {
        if (this.muteTimer) {
          clearTimeout(this.muteTimer);
          this.muteTimer = null;
        }
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
    }
  }
  /**
   * One place flips the standby state. Entering records a notice so the
   * transcript explains the silence; leaving flushes any alerts that arrived
   * while the window was asleep, so none are lost.
   */
  setClientStandby(on) {
    if (this.clientStandby === on) return;
    this.clientStandby = on;
    this.pendingTranscripts.push({
      role: "model",
      text: on ? "[Notice] Standby: microphone idle until a session needs attention." : "[Notice] Listening again.",
      timestamp: Date.now()
    });
    this.broadcastWs({ type: "standby", active: on });
    this.notifyPollers();
    if (on) {
      this.standbyStartedAt = Date.now();
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.allTranscriptEntries = res.verbatimEntries;
          this.geminiSession?.updateOptions({
            compactedContext: res.summary
          });
          this.broadcastCompactionUpdate(res);
        }
      }).catch(() => {
      }).finally(() => {
        if (this.clientStandby && this.geminiSession?.getConnected()) {
          this.log.info("standby.cold_disconnect", { reason: "entering cold standby to eliminate token burn" });
          this.geminiSession.disconnect();
        }
      });
    } else {
      if (this.standbyStartedAt > 0) {
        const elapsedSec = (Date.now() - this.standbyStartedAt) / 1e3;
        this.totalStandbySavedSeconds += elapsedSec;
        this.standbyStartedAt = 0;
      }
      if (this.geminiSession && !this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      }
      if (this.pendingStandbyAlerts.length > 0) {
        const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
        for (const text of pending) {
          this.geminiSession?.sendProactivePrompt(text);
        }
      }
    }
  }
  handleLiveLinkChange(linked) {
    this.log.info(linked ? "voice.linked" : "voice.unlinked", {
      geminiConnected: this.geminiSession?.getConnected() ?? false,
      rosterSize: this.latestSessions.length,
      pendingTools: this.pendingToolCalls.length
    });
    if (linked && this.geminiSession) {
      if (this.callStartedAt === 0) {
        this.callStartedAt = Date.now();
      }
      this.clientStandby = false;
      if (!this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      } else {
        void this.reconcileSessionsOnConnect();
      }
    }
    if (!linked) {
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
    }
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
        this.broadcastWs({ type: "audioChunk", data: chunk });
      }
      this.notifyPollers();
    });
    this.geminiSession.on("transcript", (evt) => {
      this.log.info("transcript", {
        role: evt.role,
        text: evt.text,
        turnId: evt.turnId,
        final: evt.final === true
      });
      const applied = this.serverTranscriptLog.apply(evt);
      if (applied) {
        this.allTranscriptEntries = this.serverTranscriptLog.all();
      }
      if (evt.role === "user" && evt.text && evt.text.trim()) {
        this.resetInactivityTimer();
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
      this.pendingTranscripts.push(evt);
      this.liveServer?.broadcast({ type: "transcript", data: evt });
      this.broadcastWs({ type: "transcript", data: evt });
      this.notifyPollers();
    });
    this.geminiSession.on("turnComplete", () => {
      this.evaluateTurnCompaction();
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
      const argsSummary = formatToolCallArgs(call.args);
      const callText = `[Tool] Calling: ${call.name}${argsSummary ? `(${argsSummary})` : "()"}`;
      const now = Date.now();
      this.pendingTranscripts.push({ role: "tool", text: callText, timestamp: now });
      this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: callText, timestamp: now } });
      this.broadcastWs({ type: "transcript", data: { role: "tool", text: callText, timestamp: now } });
      this.liveServer?.broadcast({ type: "toolCallStart", callId: call.callId, name: call.name });
      if (call.name === "enter_standby" || call.name === "resume_standby") {
        if (!this.liveServer?.isLinked()) {
          this.toolCallStarts.delete(call.callId);
          this.geminiSession?.sendToolResponse(call.callId, {
            error: "Standby is only available while the voice window is connected."
          });
          return;
        }
        const entering = call.name === "enter_standby";
        this.setClientStandby(entering);
        this.liveServer?.broadcast({
          type: "control",
          action: entering ? "standby" : "wake",
          payload: { reason: call.args?.reason || "", source: "agent" }
        });
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        const standbyText = `[Tool] ${call.name} -> ${entering ? "standby" : "active"} (${durationMs}ms)`;
        const sNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: standbyText, timestamp: sNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: standbyText, timestamp: sNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: standbyText, timestamp: sNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, entering ? { status: "standby", note: "Microphone is idle. You will be woken when a session needs attention." } : { status: "active", note: "Listening again." });
        return;
      }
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
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        const errorMsg = outcome.result?.error;
        const statusMsg = outcome.result?.message || outcome.result?.status;
        const resultText = errorMsg ? `[Error] ${call.name} error: ${errorMsg} (${durationMs}ms)` : `[Tool] ${call.name} done${statusMsg ? `: ${statusMsg}` : ""} (${durationMs}ms)`;
        const doneNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: resultText, timestamp: doneNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, outcome.result ?? {});
      }).catch((error) => {
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        this.log.error("tool.dispatchFailed", { callId: call.callId, name: call.name, err: error });
        const errText = `[Error] ${call.name} failed: ${error?.message || "The tool failed unexpectedly."} (${durationMs}ms)`;
        const errNow = Date.now();
        this.pendingTranscripts.push({ role: "tool", text: errText, timestamp: errNow });
        this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: errText, timestamp: errNow } });
        this.broadcastWs({ type: "transcript", data: { role: "tool", text: errText, timestamp: errNow } });
        this.liveServer?.broadcast({ type: "toolCallEnd", callId: call.callId, name: call.name });
        this.geminiSession?.sendToolResponse(call.callId, {
          error: error?.message || "The tool failed unexpectedly."
        });
      });
    });
    this.geminiSession.on("connected", () => {
      this.isSoftReconnecting = false;
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession?.sendRealtimeAudio(chunk);
        }
      }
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
      void this.reconcileSessionsOnConnect();
    });
    this.geminiSession.on("error", (err) => {
      this.log.error("gemini.error", { err, pendingTools: this.pendingToolCalls.length });
      this.pendingTranscripts.push({
        role: "model",
        text: `[Error] ${err.message || "Gemini Live error"}`,
        timestamp: Date.now()
      });
      this.liveServer?.broadcast({ type: "status", connected: false, error: err.message });
      this.liveServer?.broadcast({ type: "error", error: err.message });
      this.broadcastWs({ type: "error", error: err.message });
      this.notifyPollers();
    });
    this.geminiSession.on("disconnected", (info) => {
      if (this.isSoftReconnecting) {
        this.log.info("gemini.disconnected_soft_reconnect", { reason: info.reason });
        return;
      }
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
      if (info.code !== 1e3 && !this.clientStandby) {
        this.pendingTranscripts.push({
          role: "model",
          text: `[Error] Disconnected from Gemini (${info.code}): ${info.reason || "Connection closed"}`,
          timestamp: Date.now()
        });
      }
      const broadcastReason = this.clientStandby ? "standby" : info.reason;
      this.liveServer?.broadcast({ type: "status", connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.broadcastWs({ type: "status", connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.notifyPollers();
    });
    this.geminiSession.on("usage", (usageData) => {
      this.latestUsage = usageData;
      this.latestCost = this.geminiSession?.getCost() || this.latestCost;
      this.pendingTelemetryUpdate = true;
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: "usage", usage: this.latestUsage, cost: enrichedCost });
      this.liveServer?.broadcast({ type: "usage", usage: this.latestUsage, cost: enrichedCost });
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
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: "cost", cost: enrichedCost, usage: this.latestUsage });
      this.liveServer?.broadcast({ type: "cost", cost: enrichedCost, usage: this.latestUsage });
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
              cost: this.getEnrichedCost(),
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
            cost: this.getEnrichedCost(),
            connected: this.geminiSession?.getConnected() || false,
            // Authoritative mic state, so the panel indicator follows the real
            // microphone instead of guessing from its own button presses.
            micMuted: this.micMuted,
            liveLinked: this.liveServer?.isLinked() ?? false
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
              if (payload.thinkingEnabled !== void 0) {
                this.config.thinkingEnabled = payload.thinkingEnabled === true || payload.thinkingEnabled === "true";
              }
              if (typeof payload.thinkingBudget === "number") {
                this.config.thinkingBudget = payload.thinkingBudget;
              }
              this.geminiSession?.updateOptions({
                apiKey: this.config.geminiApiKey || void 0,
                model: this.config.model,
                voice: this.config.voice,
                systemPrompt: this.config.systemPromptContext,
                taskboardEnabled: this.config.taskboardEnabled,
                thinkingEnabled: this.config.thinkingEnabled,
                thinkingBudget: this.config.thinkingBudget
              });
              this.sendJson(res, 200, {
                status: "ok",
                config: {
                  model: this.config.model,
                  voice: this.config.voice,
                  hasKey: Boolean(this.config.geminiApiKey),
                  taskboardEnabled: this.config.taskboardEnabled,
                  thinkingEnabled: this.config.thinkingEnabled,
                  thinkingBudget: this.config.thinkingBudget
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
              this.callStartedAt = Date.now();
              this.totalStandbySavedSeconds = 0;
              this.standbyStartedAt = 0;
              this.geminiSession?.updateOptions({
                apiKey,
                model: payload?.model || this.config.model,
                voice: payload?.voice || this.config.voice,
                systemPrompt: payload?.systemPrompt || this.config.systemPromptContext,
                thinkingEnabled: typeof payload?.thinkingEnabled === "boolean" ? payload.thinkingEnabled : this.config.thinkingEnabled,
                thinkingBudget: typeof payload?.thinkingBudget === "number" ? payload.thinkingBudget : this.config.thinkingBudget
              });
              this.geminiSession?.connect();
              this.sendJson(res, 200, { status: "connecting" });
              return;
            }
            if (action === "disconnect") {
              this.geminiSession?.disconnect();
              this.pendingAudioChunks = [];
              this.pendingToolCalls = [];
              this.callStartedAt = 0;
              this.totalStandbySavedSeconds = 0;
              this.standbyStartedAt = 0;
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
              if (started?.name) {
                const durationMs = started ? Date.now() - started.startedAt : 0;
                const errorMsg = output?.error;
                const statusMsg = output?.message || output?.status;
                const resultText = errorMsg ? `[Error] ${started.name} error: ${errorMsg} (${durationMs}ms)` : `[Tool] ${started.name} done${statusMsg ? `: ${statusMsg}` : ""} (${durationMs}ms)`;
                const doneNow = Date.now();
                this.pendingTranscripts.push({ role: "tool", text: resultText, timestamp: doneNow });
                this.liveServer?.broadcast({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
                this.broadcastWs({ type: "transcript", data: { role: "tool", text: resultText, timestamp: doneNow } });
                this.liveServer?.broadcast({ type: "toolCallEnd", callId, name: started.name });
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
                this.checkSessionTransitions(payload.sessions);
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
            micMuted: this.micMuted,
            livePort: this.config.livePort,
            livePageVersion: LIVE_PAGE_VERSION,
            liveOriginConfigured: Boolean(this.config.livePublicOrigin),
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.getEnrichedCost(),
            taskboard: {
              installed: isTaskboardInstalled(),
              enabled: this.taskboardReader.getEnabled()
            },
            thinkingEnabled: Boolean(this.config.thinkingEnabled),
            thinkingBudget: this.config.thinkingBudget || 1024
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
  /**
   * Poll host session activity while a call or voice window is live.
   *
   * The panel pushes snapshots on a desktop, but a phone has no panel: without
   * this ticker the supervisor would never learn an agent finished or blocked.
   * Polling runs only while something is listening, so an idle service is free.
   */
  startSessionMonitor(intervalMs = 5e3) {
    if (this.sessionMonitorTimer) return;
    this.sessionMonitorTimer = setInterval(() => {
      const hasListener = this.geminiSession?.getConnected() || this.liveServer?.isLinked() || this.clientStandby;
      if (hasListener) void this.pollSessionActivity();
    }, intervalMs);
    this.sessionMonitorTimer.unref?.();
  }
  stopSessionMonitor() {
    if (this.sessionMonitorTimer) {
      clearInterval(this.sessionMonitorTimer);
      this.sessionMonitorTimer = null;
    }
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
      this.stopSessionMonitor();
      if (this.inactivityTimer) {
        clearTimeout(this.inactivityTimer);
        this.inactivityTimer = null;
      }
      if (this.muteTimer) {
        clearTimeout(this.muteTimer);
        this.muteTimer = null;
      }
      this.compactor.cancelInFlight();
      for (const timer of this.pendingIdleTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingIdleTimers.clear();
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

// service/live-server.ts
import fs6 from "node:fs";
import http2 from "node:http";
import { WebSocketServer as WebSocketServer2, WebSocket as WebSocket3 } from "ws";

// service/live-session.ts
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

// service/live-server.ts
var LIVE_CSP = "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline'; connect-src 'self' ws: wss:; manifest-src 'self' data:; img-src 'self' data:; media-src 'self' data: blob:; worker-src 'self' blob:;";
function reclaimStalePort(port) {
  if (process.platform !== "linux" || !port || port <= 0) return false;
  try {
    const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
    let targetInode = null;
    const parseTcp = (filePath) => {
      if (!fs6.existsSync(filePath)) return;
      const lines = fs6.readFileSync(filePath, "utf8").trim().split("\n").slice(1);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const local = parts[1];
        const state = parts[3];
        if (state === "0A" && local.endsWith(":" + hexPort)) {
          targetInode = parts[9];
          break;
        }
      }
    };
    parseTcp("/proc/net/tcp");
    if (!targetInode) parseTcp("/proc/net/tcp6");
    if (!targetInode) return false;
    let reclaimed = false;
    const pids = fs6.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
    for (const pidStr of pids) {
      if (pidStr === String(process.pid) || pidStr === "1") continue;
      const pid = parseInt(pidStr, 10);
      try {
        const fds = fs6.readdirSync(`/proc/${pid}/fd`);
        for (const fd of fds) {
          try {
            const link = fs6.readlinkSync(`/proc/${pid}/fd/${fd}`);
            if (link === `socket:[${targetInode}]`) {
              const cmdline = fs6.readFileSync(`/proc/${pid}/cmdline`, "utf8");
              if (cmdline.includes("service/main.js") || cmdline.includes("chambervoice") || cmdline.includes("gemini-live")) {
                console.log(`[ChamberVoice Service] Terminating stale instance PID ${pid} holding port ${port}...`);
                process.kill(pid, "SIGTERM");
                setTimeout(() => {
                  try {
                    process.kill(pid, "SIGKILL");
                  } catch {
                  }
                }, 200);
                reclaimed = true;
              }
            }
          } catch {
          }
        }
      } catch {
      }
    }
    return reclaimed;
  } catch {
    return false;
  }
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
  heartbeatTimer = null;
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
  readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 1e6) {
          req.destroy();
          reject(new Error("Payload too large"));
        }
      });
      req.on("end", () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on("error", reject);
    });
  }
  async handleRequest(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/health" && req.method === "GET") {
      const body = JSON.stringify({ status: "ok", surface: "live", linked: this.linked });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (url.pathname === "/live/auth" && req.method === "POST") {
      try {
        const body = await this.readJsonBody(req);
        const password = typeof body?.password === "string" ? body.password : "";
        const valid = await this.options.verifyPassword?.(password);
        if (!valid) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Invalid password" }));
          return;
        }
        const entry = this.tokens.mint();
        const projects = await this.options.listProjects?.() ?? [];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt, projects }));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "Bad request" }));
        return;
      }
    }
    if (url.pathname === "/live/projects" && req.method === "GET") {
      const authHeader = req.headers.authorization || "";
      const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : url.searchParams.get("token") || "";
      const authOk = token2 ? this.tokens.verify(token2).ok : false;
      if (!authOk) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const projects = await this.options.listProjects?.() ?? [];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, projects }));
      return;
    }
    if (url.pathname === "/live/tasks" && req.method === "GET") {
      const authHeader = req.headers.authorization || "";
      const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : url.searchParams.get("token") || "";
      const authOk = token2 ? this.tokens.verify(token2).ok : false;
      if (!authOk) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      const tasksResult = await this.options.listTasks?.() ?? { enabled: false, tasks: [] };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(tasksResult));
      return;
    }
    if (url.pathname === "/live/session/start" && req.method === "POST") {
      try {
        const body = await this.readJsonBody(req);
        const authHeader = req.headers.authorization || "";
        const token2 = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : body?.token || "";
        let authOk = token2 ? this.tokens.verify(token2).ok : false;
        if (!authOk && typeof body?.password === "string") {
          authOk = Boolean(await this.options.verifyPassword?.(body.password));
        }
        if (!authOk) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
          return;
        }
        if (body?.projectId && typeof body.projectId === "string") {
          await this.options.onSelectProject?.(body.projectId);
        }
        await this.options.onStartCall?.(body?.projectId);
        const entry = this.tokens.mint();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt }));
        return;
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err?.message || "Bad request" }));
        return;
      }
    }
    if (url.pathname === "/live/worklet.js" && req.method === "GET") {
      const code = renderCaptureWorkletSource();
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Origin": "*"
      });
      res.end(code);
      return;
    }
    if (url.pathname === "/live/silence.wav" && req.method === "GET") {
      const wav = generateSilentWav(1);
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Allow-Origin": "*"
      });
      res.end(wav);
      return;
    }
    if (url.pathname !== PAGE_PATH || req.method !== "GET") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const token = url.searchParams.get("token") || "";
    const result = this.tokens.redeem(token);
    if (!result.ok) {
      const html2 = renderLivePage({
        token: "",
        wsPath: WS_PATH,
        needsAuth: true
      });
      res.writeHead(403, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": LIVE_CSP
      });
      res.end(html2);
      return;
    }
    const html = renderLivePage({
      token,
      wsPath: WS_PATH
    });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // This page must keep a real origin to hold the microphone permission,
      // so it carries no sandbox directive. It loads no third-party code.
      "Content-Security-Policy": LIVE_CSP
    });
    res.end(html);
  }
  start() {
    return new Promise((resolve, reject) => {
      this.server = http2.createServer((req, res) => this.handleRequest(req, res));
      this.wss = new WebSocketServer2({ noServer: true });
      this.wss.on("connection", (socket) => {
        if (this.wss) {
          for (const other of this.wss.clients) {
            if (other !== socket && (other.readyState === WebSocket3.OPEN || other.readyState === WebSocket3.CONNECTING)) {
              try {
                other.close(1e3, "superseded by new voice connection");
              } catch {
              }
            }
          }
        }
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
          if (message.type === "heartbeat" || message.type === "ping") {
            try {
              socket.send(JSON.stringify({ type: "heartbeat" }));
            } catch {
            }
            return;
          }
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
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (this.wss) {
            for (const client of this.wss.clients) {
              if (client.readyState === WebSocket3.OPEN) {
                try {
                  client.send(JSON.stringify({ type: "heartbeat" }));
                } catch {
                }
              }
            }
          }
        }, 2e4);
        this.heartbeatTimer.unref?.();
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
        if (this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
        return await this.start();
      } catch (err) {
        const code = err?.code;
        await this.discardServer();
        if (code === "EADDRINUSE" && this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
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
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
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
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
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

// shared/transcript-export.ts
function formatTranscriptForClipboard(messages) {
  if (!Array.isArray(messages)) return "";
  return messages.filter((m) => m && typeof m.text === "string" && m.text.trim().length > 0).map((m) => {
    const trimmedText = m.text.trim();
    const timePrefix = m.time && m.time.trim() ? `[${m.time.trim()}] ` : "";
    if (m.role === "tool" || trimmedText.startsWith("[")) {
      return `${timePrefix}${trimmedText}`;
    }
    const role = m.role || "";
    let speaker = role;
    if (role === "user") speaker = "User";
    else if (role === "model") speaker = "ChamberVoice";
    return speaker ? `${timePrefix}${speaker}: ${trimmedText}` : `${timePrefix}${trimmedText}`;
  }).join("\n\n");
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
    taskboardEnabled: config.taskboardEnabled,
    thinkingEnabled: config.thinkingEnabled,
    thinkingBudget: config.thinkingBudget
  });
  const server = new ChamberVoiceServer(config);
  server.setGeminiSession(geminiSession);
  const liveServer = new ChamberVoiceLiveServer({
    port: config.livePort,
    onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
    onLinkChange: (linked) => server.handleLiveLinkChange(linked),
    onControl: (action, payload) => server.handleLiveControl(action, payload),
    buildHello: () => server.buildLiveHello(),
    verifyPassword: async (pwd) => server.verifyHostPassword(pwd),
    listProjects: async () => server.listProjects(),
    listTasks: async () => server.listTasks(),
    onSelectProject: async (projectId) => server.selectProject(projectId),
    onStartCall: async (projectId) => server.startCallFromLive(projectId)
  });
  server.setLiveServer(liveServer);
  try {
    const boundPort = await server.start();
    server.startSessionMonitor();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);
    reclaimStalePort(config.livePort);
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
  ConversationCompactor,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LIVE_PORT,
  DEFAULT_MODEL_PRICING,
  GeminiLiveSession,
  HostClient,
  HostClientError,
  LIVE_TOKEN_TTL_MS,
  LOG_MAX_BYTES,
  LOG_MAX_FILES,
  LiveCostTracker,
  LiveSessionTokens,
  ORB_PALETTES,
  OUTPUT_RATE,
  PRICING_SCHEDULE,
  REDACTED,
  ROSTER_LIMIT,
  SessionReader,
  TARGET_RATE,
  TASKBOARD_TOOL_DECLARATION,
  TOOL_DECLARATIONS,
  TaskboardReader,
  ToolExecutor,
  TranscriptLog,
  UI_ACTIONS,
  buildLiveSystemPrompt,
  buildRoster,
  buildStartSessionRequest,
  calculateLiveSessionCost,
  formatDurationHuman,
  formatLastActive,
  formatRelativeTime,
  formatRunningSince,
  formatTranscriptForClipboard,
  formatUsd,
  generateSilentWav,
  getLogger,
  getToolDeclarations,
  isTaskboardInstalled,
  loadInitialConfig,
  modelDisplayName,
  normalizeGeminiModel,
  renderAudioScript,
  renderCaptureWorkletSource,
  renderLivePage,
  renderOrbScript,
  renderRosterForPrompt,
  renderWebManifest,
  resolveDataDir,
  resolveHostOrigin,
  resolveHostPassword,
  resolveLivePort,
  resolveLivePublicOrigin,
  resolvePricing,
  resolveProjectDirectory,
  rosterEntryForTool,
  sanitizeBranchName,
  sanitizeLogValue,
  searchRoster,
  setLogger,
  worktreeLabel
};
