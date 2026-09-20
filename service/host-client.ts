import fs from 'node:fs';
import path from 'node:path';

import { resolveDataDir } from './config.js';
import { getLogger } from './logger.js';

/**
 * Authenticated client for the OpenChamber host API.
 *
 * The voice supervisor used to see the world only through the desktop panel:
 * the panel pushed a session snapshot and executed every tool inside its
 * iframe. On a phone there is no panel, so the supervisor had no roster and
 * every tool call queued forever against a frame that would never answer.
 *
 * This client gives the service its own eyes and hands. It talks to the same
 * loopback HTTP API the browser uses, so nothing here depends on a UI being
 * open anywhere.
 */

/** Where the host listens. The service shares its host, so this is loopback. */
const DEFAULT_HOST_ORIGIN = 'http://127.0.0.1:3000';

export interface HostClientOptions {
  origin?: string;
  password?: string | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface HostSession {
  id: string;
  title: string;
  directory: string | null;
  projectId: string | null;
  parentId: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  agent: string | null;
}

export interface HostProject {
  id: string;
  label: string;
  path: string;
}

export interface CreateSessionOptions {
  directory?: string | null;
  projectId?: string | null;
  prompt?: string | null;
  title?: string | null;
  worktree?: {
    name: string;
    branchName?: string;
    startRef?: string;
  } | null;
  agent?: string | null;
  model?: string | null;
  variant?: string | null;
}

export interface CreateSessionResult {
  sessionId: string;
  directory: string;
  projectId?: string;
  title?: string;
  worktree?: Record<string, unknown>;
  promptDispatched?: boolean;
  promptError?: string;
  [key: string]: unknown;
}

/**
 * Live per-session state, which exists only in the running host.
 *
 * It is deliberately not in the OpenCode database: "busy" is a fact about a
 * process that is running right now, not a row that was written. Reading it
 * from the API is the only way to know a session is blocked waiting for the
 * user rather than simply finished.
 */
export type SessionActivity =
  | 'idle'
  | 'busy'
  | 'running'
  | 'retrying'
  | 'waiting-permission'
  | 'waiting-question'
  | 'unknown';

export class HostClientError extends Error {
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'HostClientError';
    this.code = code;
  }
}

/**
 * Resolve the UI password.
 *
 * The host spawns guest services with a small environment allowlist, so the
 * password the operator set on the host does not survive into this process.
 * It therefore has to be read from the extension's own storage file, which is
 * the same place `live_origin` already lives. The environment is still honoured
 * first for standalone runs outside the host.
 */
export function resolveHostPassword(): string | null {
  const fromEnv = process.env.OPENCHAMBER_UI_PASSWORD;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();

  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    const storagePath = fs.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (!fs.existsSync(storagePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
    const value = parsed?.host_password;
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  } catch {
    return null;
  }
}

export function resolveHostOrigin(): string {
  const fromEnv = process.env.OPENCHAMBER_HOST_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim().replace(/\/+$/, '');

  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    const storagePath = fs.existsSync(primaryPath) ? primaryPath : fallbackPath;
    if (fs.existsSync(storagePath)) {
      const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      const value = parsed?.host_origin;
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim().replace(/\/+$/, '');
      }
    }
  } catch {
    // fall through to the loopback default
  }

  return DEFAULT_HOST_ORIGIN;
}

export class HostClient {
  private origin: string;
  private password: string | null;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private log = getLogger();

  /** Session cookie from the last successful login, with its expiry. */
  private cookie: string | null = null;
  private cookieIssuedAt = 0;

  /**
   * One login at a time.
   *
   * Several tool calls can land together at the start of a conversation; each
   * discovering an expired cookie would otherwise fire its own login and the
   * last one to finish would win, wasting round trips on the critical path of
   * a live call.
   */
  private loginInFlight: Promise<string> | null = null;

  constructor(options: HostClientOptions = {}) {
    this.origin = options.origin ?? resolveHostOrigin();
    this.password = options.password !== undefined ? options.password : resolveHostPassword();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  public isConfigured(): boolean {
    return typeof this.password === 'string' && this.password.length > 0;
  }

  public getOrigin(): string {
    return this.origin;
  }

  /** Drop the cached cookie so the next call authenticates again. */
  public invalidateSession(): void {
    this.cookie = null;
    this.cookieIssuedAt = 0;
  }

  private async login(): Promise<string> {
    if (!this.password) {
      throw new HostClientError(
        'No host password configured. Set host_password in the extension storage file.',
        'NO_CREDENTIALS',
      );
    }

    const response = await this.fetchImpl(`${this.origin}/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ password: this.password }),
    });

    if (!response.ok) {
      throw new HostClientError(`Host rejected the password (HTTP ${response.status}).`, 'AUTH_FAILED');
    }

    const raw = response.headers.get('set-cookie');
    if (!raw) {
      throw new HostClientError('Host returned no session cookie.', 'AUTH_FAILED');
    }

    const cookie = raw.split(';', 1)[0];
    this.cookie = cookie;
    this.cookieIssuedAt = this.now();
    this.log.debug('host.authenticated', { origin: this.origin });
    return cookie;
  }

  private async getCookie(): Promise<string> {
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
  public async request<T = any>(
    method: string,
    routePath: string,
    options: { body?: unknown; directory?: string | null } = {},
  ): Promise<T> {
    const send = async (cookie: string): Promise<Response> => {
      const headers: Record<string, string> = { Cookie: cookie, Accept: 'application/json' };
      if (options.body !== undefined) headers['Content-Type'] = 'application/json';
      if (options.directory) headers['x-opencode-directory'] = options.directory;

      return this.fetchImpl(`${this.origin}${routePath}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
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
        response.status === 404 ? 'NOT_FOUND' : 'REQUEST_FAILED',
      );
    }

    const text = await response.text();
    if (!text) return undefined as T;

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new HostClientError(`Host returned a non-JSON body for ${routePath}.`, 'BAD_RESPONSE');
    }
  }

  /**
   * Live activity per session id.
   *
   * Returned as a plain map so a caller can join it onto a roster without a
   * second round trip per session.
   */
  public async getSessionActivity(): Promise<Record<string, SessionActivity>> {
    const raw = await this.request<Record<string, { type?: string }>>('GET', '/api/session-activity');
    const out: Record<string, SessionActivity> = {};
    for (const [id, value] of Object.entries(raw ?? {})) {
      const type = typeof value?.type === 'string' ? value.type : 'unknown';
      out[id] = type as SessionActivity;
    }
    return out;
  }

  /** Sessions for one project directory, newest activity first. */
  public async listSessions(directory: string): Promise<HostSession[]> {
    const raw = await this.request<any[]>(
      'GET',
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory },
    );

    if (!Array.isArray(raw)) return [];

    return raw.map((entry) => ({
      id: String(entry?.id ?? ''),
      title: typeof entry?.title === 'string' && entry.title.trim() ? entry.title : String(entry?.id ?? 'untitled'),
      directory: typeof entry?.directory === 'string' ? entry.directory : null,
      projectId: typeof entry?.projectID === 'string' ? entry.projectID : null,
      parentId: typeof entry?.parentID === 'string' ? entry.parentID : null,
      createdAt: typeof entry?.time?.created === 'number' ? entry.time.created : null,
      updatedAt: typeof entry?.time?.updated === 'number' ? entry.time.updated : null,
      agent: typeof entry?.agent === 'string' ? entry.agent : null,
    }));
  }

  /**
   * Configured projects known to OpenChamber.
   * Fetched via host API settings, falling back to local settings.json if needed.
   */
  public async listProjects(): Promise<HostProject[]> {
    try {
      const settings = await this.request<{ projects?: any[] }>('GET', '/api/config/settings');
      if (Array.isArray(settings?.projects)) {
        return settings.projects
          .filter((p) => p && typeof p.id === 'string' && typeof p.path === 'string')
          .map((p) => ({
            id: p.id,
            label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : path.basename(p.path),
            path: p.path,
          }));
      }
    } catch {
      // Fall through to local disk settings if API request fails
    }

    try {
      const diskSettingsPath = path.join(resolveDataDir(), 'settings.json');
      if (fs.existsSync(diskSettingsPath)) {
        const raw = fs.readFileSync(diskSettingsPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.projects)) {
          return parsed.projects
            .filter((p: any) => p && typeof p.id === 'string' && typeof p.path === 'string')
            .map((p: any) => ({
              id: p.id,
              label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : path.basename(p.path),
              path: p.path,
            }));
        }
      }
    } catch {
      // Disk settings not found or malformed
    }

    return [];
  }

  /**
   * Create a new session through OpenChamber's control API.
   * Supports optional worktree (with branch name) or root project session,
   * along with prompt dispatch.
   */
  public async createSession(options: CreateSessionOptions): Promise<CreateSessionResult> {
    const body: Record<string, unknown> = {};
    if (options.directory) body.directory = options.directory;
    if (options.projectId) body.projectId = options.projectId;
    if (options.prompt) body.prompt = options.prompt;
    if (options.title) body.title = options.title;
    if (options.worktree) body.worktree = options.worktree;
    if (options.agent) body.agent = options.agent;
    if (options.model) body.model = options.model;
    if (options.variant) body.variant = options.variant;

    const result = await this.request<CreateSessionResult>('POST', '/api/openchamber/sessions', {
      body,
      directory: options.directory ?? undefined,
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
  public async readSessionMessages(
    sessionId: string,
    directory: string,
    limit = 10,
  ): Promise<Array<{ role: string; text: string; createdAt: number | null }>> {
    const raw = await this.request<any[]>(
      'GET',
      `/api/session/${encodeURIComponent(sessionId)}/message?directory=${encodeURIComponent(directory)}`,
      { directory },
    );

    if (!Array.isArray(raw)) return [];

    const messages = raw
      .map((entry) => {
        const info = entry?.info ?? entry;
        const parts = Array.isArray(entry?.parts) ? entry.parts : [];
        const text = parts
          .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
          .map((part: any) => part.text)
          .join('\n')
          .trim();
        return {
          role: typeof info?.role === 'string' ? info.role : 'unknown',
          text: text.length > 800 ? `${text.slice(0, 800)}...` : text,
          createdAt: typeof info?.time?.created === 'number' ? info.time.created : null,
        };
      })
      .filter((message) => message.text.length > 0);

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
  public async sendSessionMessage(
    sessionId: string,
    text: string,
    directory: string,
    model?: { providerID: string; modelID: string } | null,
  ): Promise<{ ok: boolean }> {
    const body: Record<string, unknown> = {
      parts: [{ type: 'text', text }],
    };
    // The session's own model is used when known, so a follow-up does not
    // silently downgrade an agent mid-task.
    if (model) body.model = model;

    await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      directory,
      body,
    });
    return { ok: true };
  }

  /** The model a session is running, used so a follow-up keeps its agent. */
  public async getSessionModel(
    sessionId: string,
    directory: string,
  ): Promise<{ providerID: string; modelID: string } | null> {
    try {
      const sessions = await this.listSessionsRaw(directory);
      const match = sessions.find((entry) => entry?.id === sessionId);
      const providerID = match?.model?.providerID;
      const modelID = match?.model?.id ?? match?.model?.modelID;
      if (typeof providerID === 'string' && typeof modelID === 'string') {
        return { providerID, modelID };
      }
    } catch {
      // A missing model is not fatal: the host falls back to its default.
    }
    return null;
  }

  private async listSessionsRaw(directory: string): Promise<any[]> {
    const raw = await this.request<any[]>(
      'GET',
      `/api/session?directory=${encodeURIComponent(directory)}`,
      { directory },
    );
    return Array.isArray(raw) ? raw : [];
  }
}
