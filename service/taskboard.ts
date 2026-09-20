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
  const baseToolsList = `- list_active_sessions(): the sessions currently in view, with state, worktree, and how long each has been idle or working.
- search_sessions(query, state, worktree): to find a session that is NOT in your current view. Your roster holds only the most recent sessions, so use this whenever the user names something you cannot see, or asks for everything in a given state.
- get_session_details(session_id): to read the last message of a chat, see how long it has been running, and view total message count.
- read_session_messages(session_id, limit): to read the recent conversation in a session and summarise it. Keep the limit small; you are speaking the result aloud.
- start_task_worktree(branch_name, prompt, base_branch): to launch an agent in an isolated worktree.
- teleport_to_session(session_id): to jump the user's UI directly to that session.
- send_session_message(session_id, text): to give instructions or answers to an agent.
- approve_permission(session_id): to approve pending permission/question requests hands-free.`;

  const taskboardToolLine = options?.taskboardEnabled
    ? `\n- list_task_board_tasks(status): to inspect tasks, issues, and to-dos on the active task board.`
    : '';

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
Always execute actions immediately when requested by voice.

Your roster holds only the most recent sessions, so it is a view and not the whole world. If the developer names a session you cannot see, search for it rather than saying it does not exist.

The developer may be talking to you from a phone with no OpenChamber window open. When that is the case you can still read, search, and message sessions, but you cannot move their desktop view: teleporting and approving a permission need the interface on screen. If a tool tells you it could not navigate or approve, say so plainly in one short sentence and offer what you can do instead. Never imply their screen changed when it did not.

Some tools finish instantly and some do not. Starting a worktree agent hands the work to an agent that may run for a long time, so report that it started and move on; do not wait for it to finish or imply it has.`;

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
