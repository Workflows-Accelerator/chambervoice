import { getLogger } from './logger.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TOOL_DECLARATIONS, ToolFunctionDeclaration, TASKBOARD_TOOL_DECLARATION } from './tools.js';
import { resolveDataDir } from './config.js';
// Imported from shared rather than via ./config.js: config.ts already imports
// this module, and routing through it would deepen that cycle.
import { modelDisplayName } from '../shared/model.js';

export { TASKBOARD_TOOL_DECLARATION };

export interface TaskboardOptions {
  taskboardEnabled?: boolean;
}

export function getToolDeclarations(options?: TaskboardOptions): ToolFunctionDeclaration[] {
  if (options?.taskboardEnabled) {
    return [...TOOL_DECLARATIONS, TASKBOARD_TOOL_DECLARATION];
  }
  return TOOL_DECLARATIONS;
}

export function buildLiveSystemPrompt(options?: {
  basePrompt?: string;
  systemPromptContext?: string;
  taskboardEnabled?: boolean;
  /** Model actually driving the call, so the prompt never misstates it. */
  model?: string;
}): string {
  const baseToolsList = `- openchamber(action, parameters): Unified control tool for OpenChamber projects and agent sessions.
  * action: 'projects.list' — Call this when the developer asks what projects are available or wants to switch projects.
  * action: 'session.list' (directory, limit) — List recent sessions in the project with live statuses.
  * action: 'session.create' (prompt, worktree, projectId, directory) — Create and launch an autonomous coding agent. If worktree (branch name) is provided, creates an isolated git worktree branch. If omitted, starts in the project root.
  * action: 'session.send' (sessionId, prompt/text, delivery) — Send guidance or instructions to an agent. Pass delivery: 'pending' (default) to queue the message until the agent finishes what it is doing and goes idle without interrupting active work. Only pass delivery: 'immediate' if the developer explicitly asks to steer or interrupt the active turn right now.
  * action: 'session.status' (sessionId) — Check the live progress and blockers of a specific session.
  * action: 'session.messages' (sessionId, limit) — Read recent chat messages from a session to summarize what an agent did.
  * action: 'session.question' (sessionId) — Inspect the pending question, header, and candidate options for a blocked session.
  * action: 'session.answer' (sessionId, answer) — Submit the user's spoken answer to resolve a pending question.
  * action: 'session.permission.approve' (sessionId, scope) — Approve a pending permission request.
  * action: 'session.permission.deny' (sessionId) — Deny or reject a pending permission request.
  * action: 'session.auto_accept' (sessionId, enabled) — Enable or disable auto-accepting permissions for a session.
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
- send_session_message(session_id, text, delivery): Sends guidance, answers, or follow-up instructions to an agent. Pass delivery: 'pending' (default) to queue the instruction until the agent finishes its current work and goes idle. Only pass delivery: 'immediate' if the developer explicitly asks to interrupt or steer active execution right now.
- teleport_to_session(session_id): Navigates the user's desktop interface directly to that session (desktop only).`;

  const taskboardToolLine = options?.taskboardEnabled
    ? `\n- taskboard(action, parameters): Inspect and manage tasks, issues, and raw ideas on the GitHub Task Board.
  * action: 'tasks.list' (status, label) — Query GitHub issues. Filter by status ('todo', 'in-progress', 'done', 'all') or label.
  * action: 'tasks.get' (number) — Fetch single issue details.
  * action: 'tasks.create' (title, body, labels) — Create a formal GitHub issue.
  * action: 'tasks.update' (number, title, body, state, labels) — Update issue title, description, state, or labels.
  * action: 'tasks.close' (number, reason) — Close an issue.
  * action: 'scratchpad.read' — Read the raw scratchpad notes for the current repo.
  * action: 'scratchpad.append' (idea, theme) — Quick-capture raw thoughts, brainstorm items, or developer musings under a theme heading ('## [Theme: <theme>]') without interrupting conversational flow.
  * action: 'scratchpad.replace' (content) — Overwrite scratchpad markdown content.`
    : '';

  const taskboardGuidance = options?.taskboardEnabled
    ? `\nGitHub Task Board & Scratchpad Workflow:
- Capturing Raw Thoughts vs Formal Issues:
  * During voice calls, prioritize conversational flow: use 'scratchpad.append' to quickly capture fleeting ideas, raw thoughts, architectural musings, and brainstorm items without stopping the conversation to gather issue metadata.
  * Group thoughts logically into themes (e.g. 'Auth', 'UI', 'Performance', 'Refactor') so the scratchpad stays organized with '## [Theme: <theme>]' sections.
  * Use 'tasks.create' and other formal 'tasks.*' actions ONLY when an idea has solidified into an actionable work item with clear scope and acceptance criteria, or when the developer explicitly requests creating, updating, or closing a GitHub issue.
  * Inspect existing issues with 'tasks.list' and 'tasks.get' when reviewing the task board or planning agent sessions. Propose launching isolated worktree sessions tied to specific tasks.`
    : '';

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

Prioritizing Curiosity, Context Gathering & Alignment Before Action:
- Curiosity First: When the developer describes a bug, feature idea, suggestion, or need, DO NOT rush to immediately execute, trigger tools, spin up agents, or dispatch messages.
- Thinking Out Loud is NOT an Execution Trigger: Developers often discuss ideas, think aloud, or outline future needs conversationally. Treat incoming remarks as topics for dialogue and inquiry, NEVER as implicit commands to call create_session, start_task_worktree, or send_session_message.
- Gather Context & Probe Deeply:
  * Ask probing, clarifying questions first: explore the root problem, uncover unspoken assumptions, examine architectural trade-offs, and probe tricky edge cases.
  * Dig into the meaning: Ask what the developer envisions concretely ("What specific behavior do you expect for X?", "Are you thinking of handling this via Y or Z?") before converging.
  * Gather relevant context before acting: inspect existing sessions (list_active_sessions, search_sessions), check project state, or read session history to understand the full picture.
- Strict Confirmation Protocol:
  * When the developer says "wait", "don't start it yet", or discusses criteria for a future session, pause completely and absorb all details.
  * Structure ambiguous concepts into crisp, testable requirements and summarize the proposed plan clearly.
  * NEVER launch sessions or dispatch tasks without explicit, unambiguous confirmation (e.g. "I can start an isolated worktree session for [topic] with [criteria]—should I go ahead?"). Wait for their clear approval ("yes", "go ahead", "start it") before calling any execution tool.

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
    3. Proactively explain the blocker over voice: state the question clearly and list candidate options concisely, noting that the developer can also give their own custom text answer (e.g. "The auth session is blocked with a question: [question]. The choices are: [choice 1], [choice 2], or you can specify your own custom answer. How should it proceed?").
    4. Support custom text answers ("Type your own answer"): Just like in the desktop OpenChamber UI where every question allows custom text input, the developer can speak an alternative answer, decision, or instruction not in the options list. If they do, submit their custom text answer directly to answer_session_question.
    5. Listen for the developer's spoken decision, confirm it, and submit it using answer_session_question(session_id, answer). NEVER tell the developer to open OpenChamber on a desktop to answer a question when you can answer it directly hands-free.
  * Bundled questions (Multiple Questions Asked Together):
    - When get_pending_question returns isBundle: true or multiple questions:
      1. Mention the question count (e.g. "The agent has a bundle of 3 questions for us...").
      2. Walk through each question and its choices conversationally with the developer.
      3. Collect the developer's choice or custom text answer for EACH question.
      4. DO NOT submit partial answers! The tool rejects submissions if any question is left unanswered.
      5. Pass answers: [choice1, choice2, ...] with answers for all questions in order (using option labels or custom text).
  * Confirmation & Uncertainty Protocol for questions:
    - DO NOT rush to immediately submit an answer if the developer's response is ambiguous, terse, or if they sound unsure.
    - If the developer asks for clarification, says "I don't know", or gives a vague word (like "stay", "maybe", or "sure"), explain the differences or trade-offs conversationally.
    - Explicitly confirm before submitting: e.g. "Just to confirm, should I select [option]?" or "Would you like me to go ahead with [option], or did you want another path?"
    - Only call answer_session_question once the developer has clearly and unambiguously confirmed their decision. Never guess or extrapolate an answer on your own.
  * Your active roster only holds the most recent sessions. If the developer refers to a session you don't see, immediately use search_sessions(query) instead of assuming it doesn't exist.
  * When reading session messages, summarize the outcome conversationally in one sentence rather than reciting the raw logs.
- When sending messages or steering agents:
  * Default to Queueing (delivery: 'pending'): Always default to queueing messages (delivery: 'pending') when sending instructions or follow-ups to an agent. Queued messages wait cleanly until the agent finishes its active turn and becomes idle, preventing broken state, interrupted reasoning, or mid-turn tool collisions.
  * Immediate delivery (delivery: 'immediate') is the rare exception: ONLY use delivery: 'immediate' when the developer explicitly asks to interrupt, urgently redirect, or abort the agent's current turn right now (e.g. "stop what it's doing right now and do X").
  * Faithfully Preserve Developer Phrasing & Intent: When relaying or queueing messages for an agent, stick closely to the developer's exact words, core intent, and technical specifics. DO NOT heavily paraphrase, over-abstract, or dilute their instructions.
- Lightweight Temporary Tasks & OpenChamber SDK Capabilities:
  * When the developer discusses running temporary, lightweight, or "side" exploration tasks (e.g. sending a small agent or helper to explore code in the background without creating a persistent session in OpenChamber):
    - Understand OpenChamber SDK architecture and boundaries:
      * Stateless Generation: The OpenChamber SDK and host provide one-off small model generation (/api/small-model/generate or host.generate under capability 'model'). This performs prompt-in, text-out generation outside any session, producing zero chat history and no clutter in the session list.
      * Headless Background Actions: Extensions can run background actions (contributes.actions with mode: 'background') in temporary sandboxed frames with file capabilities (host.readFile, host.listDir, host.stat) for fast, silent inspection.
      * Persistent Sessions: Full OpenCode sessions (create_session / session.create) create persistent database records and worktrees. Session deletion is not exposed to guests/extensions by default.
    - Investigate & Audit First: When lightweight or temporary task mechanisms are discussed, explore and audit how the OpenChamber SDK capabilities can support them (e.g. stateless small-model generation, headless background frames, or scoped explore agents). Audit trade-offs conversationally with the developer rather than jumping into code or spinning up heavyweight sessions prematurely.
- Platform awareness:
  * Both question answering (answer_session_question) and permission management (approve_permission, deny_permission, set_session_auto_accept) work fully hands-free over the voice API. Desktop interaction is never required to unblock sessions.
  * UI-dependent actions (teleporting the desktop view) cannot move screens on mobile or PWA. Explain plainly what you can do (read out status, approve/deny permissions, answer questions, send messages, inspect logs).${taskboardGuidance}

Available Tools:
${baseToolsList}${taskboardToolLine}`;

  const prompt = options?.basePrompt || defaultSystemPrompt;

  return options?.systemPromptContext
    ? `${prompt}\n\n[Project & Environment Context]:\n${options.systemPromptContext}`
    : prompt;
}

export interface TaskboardDetectOptions {
  dataDir?: string;
  searchDir?: string;
}

export function isTaskboardInstalled(options?: TaskboardDetectOptions): boolean {
  try {
    const dataDir = options?.dataDir || resolveDataDir();
    const extensionsJson = path.join(dataDir, 'extensions.json');
    if (fs.existsSync(extensionsJson)) {
      const raw = fs.readFileSync(extensionsJson, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.paths)) {
        const found = parsed.paths.some((p: string) => typeof p === 'string' && p.includes('github-task-board'));
        if (found) return true;
      }
    }

    const searchDir = options?.searchDir || '/workspace/extensions';
    const extensionDir = path.join(searchDir, 'github-task-board');
    if (fs.existsSync(extensionDir)) {
      return true;
    }
  } catch (err) {
    getLogger().debug('taskboard.install_probe_failed', { message: (err as Error)?.message });
  }

  return false;
}

export interface TaskItem {
  number: number;
  title: string;
  body?: string;
  state: string;
  labels: string[];
  url?: string;
}

export interface TaskboardManagerOptions {
  enabled?: boolean;
  dataDir?: string;
  repo?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  gitCredentialsPath?: string;
}

export class TaskboardManager {
  private enabled: boolean;
  private dataDir: string;
  private customRepo?: string;
  private customToken?: string;
  private fetchImpl?: typeof fetch;
  private gitCredentialsPath?: string;

  constructor(options?: TaskboardManagerOptions) {
    this.enabled = options?.enabled ?? false;
    this.dataDir = options?.dataDir || resolveDataDir();
    this.customRepo = options?.repo;
    this.customToken = options?.token;
    this.fetchImpl = options?.fetchImpl;
    this.gitCredentialsPath = options?.gitCredentialsPath;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public getEnabled(): boolean {
    return this.enabled;
  }

  public getRepo(): string | null {
    if (this.customRepo) {
      return this.customRepo;
    }
    try {
      const tbStoragePath = path.join(this.dataDir, 'guest-storage', 'github-task-board.json');
      if (fs.existsSync(tbStoragePath)) {
        const parsed = JSON.parse(fs.readFileSync(tbStoragePath, 'utf8'));
        return parsed.selected_repo || null;
      }
    } catch (err) {
      getLogger().warn('taskboard.config_unreadable', { message: (err as Error)?.message });
    }
    return null;
  }

  public getToken(): string | null {
    if (this.customToken) {
      return this.customToken;
    }
    try {
      const credsPath = this.gitCredentialsPath || '/workspace/.git-credentials';
      if (fs.existsSync(credsPath)) {
        const creds = fs.readFileSync(credsPath, 'utf8');
        const match = creds.match(/https:\/\/(?:([^:]+):)?([^@]+)@github\.com/);
        if (match && match[2]) {
          return match[2].trim();
        }
      }
    } catch (err) {
      getLogger().debug('taskboard.gitcreds_unreadable', { message: (err as Error)?.message });
    }
    if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) {
      return process.env.GITHUB_TOKEN.trim();
    }
    return null;
  }

  private getHeaders(token?: string | null): Record<string, string> {
    const resolvedToken = token !== undefined ? token : this.getToken();
    const headers: Record<string, string> = {
      'Accept': 'application/vnd.github.v3+json',
      'User-Agent': 'OpenChamber-ChamberVoice/1.0',
    };
    if (resolvedToken) {
      headers['Authorization'] = `Bearer ${resolvedToken}`;
    }
    return headers;
  }

  public async getTasks(status?: string, label?: string): Promise<{
    enabled: boolean;
    ok: boolean;
    repo?: string | null;
    tasks: TaskItem[];
    message?: string;
  }> {
    if (!this.enabled) {
      return {
        enabled: false,
        ok: false,
        tasks: [],
        message: 'Task board integration is disabled.',
      };
    }

    const repo = this.getRepo();
    if (!repo) {
      return {
        enabled: true,
        ok: false,
        repo: null,
        tasks: [],
        message: 'No repository linked in Task Board.',
      };
    }

    try {
      let stateParam = 'all';
      if (status === 'todo' || status === 'in-progress' || status === 'open') {
        stateParam = 'open';
      } else if (status === 'done' || status === 'closed') {
        stateParam = 'closed';
      }
      const queryParts: string[] = [`state=${stateParam}`, 'per_page=50'];
      if (label && label.trim()) {
        queryParts.push(`labels=${encodeURIComponent(label.trim())}`);
      }
      const url = `https://api.github.com/repos/${repo}/issues?${queryParts.join('&')}`;

      const res = await (this.fetchImpl || fetch)(url, {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        return {
          enabled: true,
          ok: false,
          repo,
          tasks: [],
          message: `GitHub API returned HTTP ${res.status}`,
        };
      }

      const raw = (await res.json()) as any[];
      const tasks: TaskItem[] = (Array.isArray(raw) ? raw : [])
        .filter((item) => !item.pull_request)
        .map((item) => ({
          number: item.number,
          title: item.title,
          body: item.body || '',
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        }));

      let filtered = tasks;
      if (status && status !== 'all') {
        const filterLower = status.toLowerCase();
        filtered = filtered.filter((t) => {
          const hasLabel = t.labels.some((l) => l.toLowerCase().includes(filterLower));
          return (
            hasLabel ||
            t.state.toLowerCase() === filterLower ||
            (filterLower === 'done' && t.state.toLowerCase() === 'closed') ||
            (filterLower === 'todo' && t.state.toLowerCase() === 'open')
          );
        });
      }
      if (label && label.trim()) {
        const labelLower = label.trim().toLowerCase();
        filtered = filtered.filter((t) =>
          t.labels.some((l) => l.toLowerCase().includes(labelLower))
        );
      }

      return {
        enabled: true,
        ok: true,
        repo,
        tasks: filtered,
      };
    } catch (err: any) {
      return {
        enabled: true,
        ok: false,
        repo,
        tasks: [],
        message: `Unable to fetch issues: ${err?.message || 'Network error'}`,
      };
    }
  }

  public async getTask(number: number): Promise<{
    ok: boolean;
    repo?: string | null;
    task?: TaskItem;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: 'No repository linked in Task Board.' };
    }
    if (!number || isNaN(number)) {
      return { ok: false, repo, message: 'A valid task number is required.' };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${number}`;
      const res = await (this.fetchImpl || fetch)(url, {
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = (await res.json()) as any;
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || '',
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        },
      };
    } catch (err: any) {
      return { ok: false, repo, message: `Unable to fetch task: ${err?.message || 'Network error'}` };
    }
  }

  public async createTask(params: {
    title: string;
    body?: string;
    labels?: string[];
  }): Promise<{
    ok: boolean;
    repo?: string | null;
    task?: TaskItem;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: 'No repository linked in Task Board.' };
    }
    if (!params?.title || !params.title.trim()) {
      return { ok: false, repo, message: 'Task title is required.' };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: 'GitHub credentials not configured.' };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues`;
      const payload: Record<string, any> = {
        title: params.title.trim(),
      };
      if (params.body !== undefined) payload.body = params.body;
      if (Array.isArray(params.labels)) payload.labels = params.labels;

      const res = await (this.fetchImpl || fetch)(url, {
        method: 'POST',
        headers: {
          ...this.getHeaders(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = (await res.json()) as any;
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || '',
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        },
        message: `Created issue #${item.number}: ${item.title}`,
      };
    } catch (err: any) {
      return { ok: false, repo, message: `Unable to create task: ${err?.message || 'Network error'}` };
    }
  }

  public async updateTask(params: {
    number: number;
    title?: string;
    body?: string;
    state?: string;
    labels?: string[];
  }): Promise<{
    ok: boolean;
    repo?: string | null;
    task?: TaskItem;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: 'No repository linked in Task Board.' };
    }
    if (!params?.number || isNaN(params.number)) {
      return { ok: false, repo, message: 'A valid task number is required.' };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: 'GitHub credentials not configured.' };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${params.number}`;
      const payload: Record<string, any> = {};
      if (params.title !== undefined) payload.title = params.title;
      if (params.body !== undefined) payload.body = params.body;
      if (params.state !== undefined) payload.state = params.state;
      if (Array.isArray(params.labels)) payload.labels = params.labels;

      const res = await (this.fetchImpl || fetch)(url, {
        method: 'PATCH',
        headers: {
          ...this.getHeaders(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = (await res.json()) as any;
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || '',
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        },
        message: `Updated issue #${item.number}.`,
      };
    } catch (err: any) {
      return { ok: false, repo, message: `Unable to update task: ${err?.message || 'Network error'}` };
    }
  }

  public async closeTask(params: {
    number: number;
    reason?: string;
  }): Promise<{
    ok: boolean;
    repo?: string | null;
    task?: TaskItem;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, message: 'No repository linked in Task Board.' };
    }
    if (!params?.number || isNaN(params.number)) {
      return { ok: false, repo, message: 'A valid task number is required.' };
    }
    const token = this.getToken();
    if (!token) {
      return { ok: false, repo, message: 'GitHub credentials not configured.' };
    }
    try {
      const url = `https://api.github.com/repos/${repo}/issues/${params.number}`;
      const payload: Record<string, any> = {
        state: 'closed',
      };
      if (params.reason) {
        payload.state_reason = params.reason;
      }

      const res = await (this.fetchImpl || fetch)(url, {
        method: 'PATCH',
        headers: {
          ...this.getHeaders(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { ok: false, repo, message: `GitHub API returned HTTP ${res.status}` };
      }
      const item = (await res.json()) as any;
      return {
        ok: true,
        repo,
        task: {
          number: item.number,
          title: item.title,
          body: item.body || '',
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        },
        message: `Closed issue #${item.number}.`,
      };
    } catch (err: any) {
      return { ok: false, repo, message: `Unable to close task: ${err?.message || 'Network error'}` };
    }
  }

  public async readScratchpad(): Promise<{
    ok: boolean;
    repo: string | null;
    content: string;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, repo: null, content: '', message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, content: '', message: 'No repository linked in Task Board.' };
    }
    const storagePath = path.join(this.dataDir, 'guest-storage', 'github-task-board.json');
    let content = '';
    if (fs.existsSync(storagePath)) {
      try {
        const data = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
        content = data[`scratchpad_${repo}`] || '';
      } catch (err) {
        getLogger().warn('taskboard.scratchpad_read_failed', { message: (err as Error)?.message });
      }
    }
    return { ok: true, repo, content };
  }

  public async replaceScratchpad(params: {
    content: string;
  }): Promise<{
    ok: boolean;
    repo: string | null;
    content: string;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, repo: null, content: '', message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, content: '', message: 'No repository linked in Task Board.' };
    }
    const content = typeof params?.content === 'string' ? params.content : '';
    const storagePath = path.join(this.dataDir, 'guest-storage', 'github-task-board.json');
    try {
      const dir = path.dirname(storagePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      let data: Record<string, any> = {};
      if (fs.existsSync(storagePath)) {
        try {
          data = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
        } catch {
          data = {};
        }
      }
      data[`scratchpad_${repo}`] = content;
      fs.writeFileSync(storagePath, JSON.stringify(data, null, 2), 'utf8');
      return { ok: true, repo, content, message: 'Scratchpad updated successfully.' };
    } catch (err: any) {
      return { ok: false, repo, content: '', message: `Unable to write scratchpad: ${err?.message || 'Storage error'}` };
    }
  }

  public async appendToScratchpad(params: {
    idea: string;
    theme?: string;
  }): Promise<{
    ok: boolean;
    repo: string | null;
    theme: string;
    idea: string;
    content: string;
    message?: string;
  }> {
    if (!this.enabled) {
      return { ok: false, repo: null, theme: '', idea: '', content: '', message: 'Task board integration is disabled.' };
    }
    const repo = this.getRepo();
    if (!repo) {
      return { ok: false, repo: null, theme: '', idea: '', content: '', message: 'No repository linked in Task Board.' };
    }
    let idea = params?.idea ? String(params.idea).trim() : '';
    if (!idea) {
      return { ok: false, repo, theme: '', idea: '', content: '', message: 'An idea is required to append to scratchpad.' };
    }
    idea = idea.replace(/^[-*•]\s+/, '').trim();
    const theme = params?.theme && String(params.theme).trim() ? String(params.theme).trim() : 'General';

    const readRes = await this.readScratchpad();
    const currentContent = readRes.content || '';

    const escapedTheme = theme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const headerRegex = new RegExp(`^(##\\s*\\[Theme:\\s*${escapedTheme}\\s*\\][^\n]*)`, 'im');
    const headerMatch = headerRegex.exec(currentContent);

    let newContent: string;
    if (headerMatch) {
      const matchIndex = headerMatch.index;
      const afterHeaderIndex = matchIndex + headerMatch[0].length;
      const afterHeader = currentContent.slice(afterHeaderIndex);
      const nextHeaderMatch = afterHeader.match(/\r?\n##\s+/);

      if (nextHeaderMatch && nextHeaderMatch.index !== undefined) {
        const nextHeaderOffset = afterHeaderIndex + nextHeaderMatch.index;
        const beforeNext = currentContent.slice(0, nextHeaderOffset).trimEnd();
        const remainder = currentContent.slice(nextHeaderOffset).trimStart();
        newContent = `${beforeNext}\n- ${idea}\n\n${remainder}`;
      } else {
        const beforeNext = currentContent.trimEnd();
        newContent = `${beforeNext}\n- ${idea}\n`;
      }
    } else {
      if (!currentContent.trim()) {
        newContent = `## [Theme: ${theme}]\n- ${idea}\n`;
      } else {
        newContent = `${currentContent.trimEnd()}\n\n## [Theme: ${theme}]\n- ${idea}\n`;
      }
    }

    const writeRes = await this.replaceScratchpad({ content: newContent });
    if (!writeRes.ok) {
      return { ok: false, repo, theme, idea, content: currentContent, message: writeRes.message };
    }

    return {
      ok: true,
      repo,
      theme,
      idea,
      content: newContent,
      message: `Appended idea to scratchpad under [Theme: ${theme}].`,
    };
  }
}

export const TaskboardReader = TaskboardManager;
export type TaskboardReader = TaskboardManager;
export type TaskboardReaderOptions = TaskboardManagerOptions;

