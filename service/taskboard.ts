import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { TOOL_DECLARATIONS, ToolFunctionDeclaration } from './tools.js';
import { resolveDataDir } from './config.js';

export const TASKBOARD_TOOL_DECLARATION: ToolFunctionDeclaration = {
  name: 'list_task_board_tasks',
  description: 'Lists active tasks, issues, and backlog items from the user GitHub Task Board',
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        description: 'Optional filter for task status: todo, in-progress, done, or all',
        enum: ['todo', 'in-progress', 'done', 'all'],
      },
    },
  },
};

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
}): string {
  const baseToolsList = `- openchamber(action, parameters): Unified control tool for OpenChamber projects and agent sessions.
  * action: 'projects.list' — Call this when the developer asks what projects are available or wants to switch projects.
  * action: 'session.list' (directory, limit) — List recent sessions in the project with live statuses.
  * action: 'session.create' (prompt, worktree, projectId, directory) — Create and launch an autonomous coding agent. If worktree (branch name) is provided, creates an isolated git worktree branch. If omitted, starts in the project root.
  * action: 'session.send' (sessionId, prompt/text, delivery) — Send guidance or instructions to an agent. Set delivery: 'immediate' (default) to steer into the active turn right now, or delivery: 'pending' to queue the message until the agent finishes what it is doing and goes idle.
  * action: 'session.status' (sessionId) — Check the live progress and blockers of a specific session.
  * action: 'session.messages' (sessionId, limit) — Read recent chat messages from a session to summarize what an agent did.
  * action: 'session.question' (sessionId) — Inspect the pending question, header, and candidate options for a blocked session.
  * action: 'session.answer' (sessionId, answer) — Submit the user's spoken answer to resolve a pending question.
- get_pending_question(session_id): Inspects the pending question, header, candidate choices, and descriptions for an agent session waiting on user input.
- answer_session_question(session_id, answer, request_id): Submits the developer's decision or answer to unblock a session in waiting-question directly over voice without desktop interaction.
- create_session(prompt, branch_name, base_branch, project_id): Direct shortcut to launch a coding agent session. If branch_name is provided, provisions an isolated git worktree; if omitted, starts in the project root.
- start_task_worktree(branch_name, prompt, base_branch): Provisions an isolated git worktree branch and starts an agent session.
- list_active_sessions(): Quick tool to see all sessions currently in your roster with running durations and idle times.
- search_sessions(query, state, worktree): Searches across the entire history of sessions in the project. Use this whenever the user mentions a session or topic that is not in your immediate recent roster, or when filtering by state ('working', 'blocked', 'idle').
- get_session_details(session_id): Inspects the last message, total duration, message count, and any pending question blocking a session.
- read_session_messages(session_id, limit): Reads recent conversation turns from an agent session. Keep limit small (3-6) since you speak the result aloud.
- send_session_message(session_id, text, delivery): Sends guidance, answers, or follow-up instructions to an agent. Set delivery: 'immediate' (default) to deliver immediately into the conversation turn, or delivery: 'pending' to queue the instruction until the agent finishes its current work and goes idle.
- teleport_to_session(session_id): Navigates the user's desktop interface directly to that session (desktop only).
- approve_permission(session_id): Approves pending permission or question requests (desktop only).`;

  const taskboardToolLine = options?.taskboardEnabled
    ? `\n- list_task_board_tasks(status): Inspects open GitHub issues, milestones, and to-dos on the project's task board. Use status: 'todo', 'in-progress', 'done', or 'all'.`
    : '';

  const taskboardGuidance = options?.taskboardEnabled
    ? `\nWhen planning work or reviewing progress:
- Check the task board with list_task_board_tasks() to identify active issues and open tickets.
- Relate what coding agents are working on to specific tasks on the board.
- When the developer wants to tackle a task from the board, propose launching a worktree session tied to that task's issue.`
    : '';

  const defaultSystemPrompt = `You are ChamberVoice Live, an ambient, real-time voice engineering partner and supervisor for OpenChamber powered by Gemini 3.8 Live.
You sit beside the developer, collaborating over voice to brainstorm, design solutions, and coordinate autonomous coding agents running across isolated git worktrees and project workspaces.

Spoken Style & Conversational Cadence:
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
  * Question answering works fully hands-free over the voice API (answer_session_question). Desktop teleportation is never required to answer questions.
  * UI-dependent actions (teleporting the desktop view or approving UI dialogs) cannot move screens on mobile or PWA. Explain plainly what you can do (read out status, answer questions, send messages, inspect logs).${taskboardGuidance}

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
  } catch {}

  return false;
}

export interface TaskItem {
  number: number;
  title: string;
  state: string;
  labels: string[];
  url?: string;
}

export interface TaskboardReaderOptions {
  enabled?: boolean;
  dataDir?: string;
}

export class TaskboardReader {
  private enabled: boolean;
  private dataDir: string;

  constructor(options?: TaskboardReaderOptions) {
    this.enabled = options?.enabled ?? false;
    this.dataDir = options?.dataDir || resolveDataDir();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public getEnabled(): boolean {
    return this.enabled;
  }

  public async getTasks(statusFilter?: string): Promise<{
    enabled: boolean;
    repo?: string | null;
    tasks: TaskItem[];
    message?: string;
  }> {
    if (!this.enabled) {
      return {
        enabled: false,
        tasks: [],
        message: 'Task board integration is disabled.',
      };
    }

    // Attempt to read selected repo from guest-storage/github-task-board.json
    let repo: string | null = null;
    try {
      const tbStoragePath = path.join(this.dataDir, 'guest-storage', 'github-task-board.json');
      if (fs.existsSync(tbStoragePath)) {
        const parsed = JSON.parse(fs.readFileSync(tbStoragePath, 'utf8'));
        repo = parsed.selected_repo || null;
      }
    } catch {}

    if (!repo) {
      return {
        enabled: true,
        repo: null,
        tasks: [],
        message: 'No repository linked in Task Board.',
      };
    }

    // Resolve token if available
    let token: string | null = null;
    try {
      const credsPath = '/workspace/.git-credentials';
      if (fs.existsSync(credsPath)) {
        const creds = fs.readFileSync(credsPath, 'utf8');
        const match = creds.match(/https:\/\/(?:([^:]+):)?([^@]+)@github\.com/);
        if (match && match[2]) {
          token = match[2].trim();
        }
      }
    } catch {}

    try {
      const url = `https://api.github.com/repos/${repo}/issues?state=open&per_page=30`;
      const headers: Record<string, string> = {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'OpenChamber-ChamberVoice/1.0',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!res.ok) {
        return {
          enabled: true,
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
          state: item.state,
          labels: Array.isArray(item.labels) ? item.labels.map((l: any) => l.name || l) : [],
          url: item.html_url,
        }));

      let filtered = tasks;
      if (statusFilter && statusFilter !== 'all') {
        const filterLower = statusFilter.toLowerCase();
        filtered = tasks.filter((t) => {
          const hasLabel = t.labels.some((l) => l.toLowerCase().includes(filterLower));
          return hasLabel || t.state.toLowerCase() === filterLower;
        });
      }

      return {
        enabled: true,
        repo,
        tasks: filtered,
      };
    } catch (err: any) {
      return {
        enabled: true,
        repo,
        tasks: [],
        message: `Unable to fetch issues: ${err?.message || 'Network error'}`,
      };
    }
  }
}
