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

/** One selectable answer offered by an agent's `question` tool. */
export interface QuestionOption {
  label: string;
  description: string;
}

/**
 * One question in a pending request.
 *
 * Mirrors OpenCode's question schema exactly: a `question` tool call can carry
 * several questions at once, and the reply is an array of label arrays in the
 * same order.
 */
export interface QuestionInfo {
  header: string;
  question: string;
  options: QuestionOption[];
  multiple: boolean;
  custom: boolean;
}

/**
 * A question request still waiting for an answer.
 *
 * `requestId` is what the reply route needs; `sessionId` is what the voice
 * supervisor already knows. Both are carried so answering never has to guess.
 */
export interface PendingQuestionRequest {
  requestId: string;
  sessionId: string;
  questions: QuestionInfo[];
}

/**
 * A permission request waiting for approval.
 */
export interface PendingPermissionRequest {
  requestId: string;
  id: string;
  sessionId: string;
  permission: string;
  patterns: string[];
  metadata: Record<string, any>;
  always: string[];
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
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
        const value = parsed?.host_password;
        if (typeof value === 'string' && value.trim().length > 0) return value.trim();
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
    return null;
  }
  return null;
}

export function resolveHostOrigin(): string {
  const fromEnv = process.env.OPENCHAMBER_HOST_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim().replace(/\/+$/, '');

  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
        const value = parsed?.host_origin;
        if (typeof value === 'string' && value.trim().length > 0) {
          return value.trim().replace(/\/+$/, '');
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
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
  private autoAcceptSessions = new Map<string, boolean>();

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
    options: { body?: unknown; directory?: string | null; signal?: AbortSignal } = {},
  ): Promise<T> {
    const send = async (cookie: string): Promise<Response> => {
      const headers: Record<string, string> = { Cookie: cookie, Accept: 'application/json' };
      if (options.body !== undefined) headers['Content-Type'] = 'application/json';
      if (options.directory) headers['x-opencode-directory'] = options.directory;

      return this.fetchImpl(`${this.origin}${routePath}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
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
   * second round trip per session. Combines the process phase (/api/session-activity)
   * with authoritative pending blocking requests (/api/sessions/status and /api/permission).
   */
  public async getSessionActivity(directory?: string | null): Promise<Record<string, SessionActivity>> {
    const [rawActivity, statusSnapshot, pendingPerms, pendingQuestions, autoAcceptPolicy] = await Promise.all([
      this.request<Record<string, { type?: string }>>('GET', '/api/session-activity').catch(() => ({} as Record<string, any>)),
      this.request<any>('GET', '/api/sessions/status').catch(() => null),
      this.request<any[]>('GET', `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`, { directory: directory ?? undefined }).catch(() => null),
      this.request<any[]>('GET', `/api/question${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`, { directory: directory ?? undefined }).catch(() => null),
      this.request<{ sessions?: Record<string, boolean> }>('GET', '/api/permission-auto-accept').catch(() => null),
    ]);

    if (autoAcceptPolicy?.sessions && typeof autoAcceptPolicy.sessions === 'object') {
      for (const [sId, enabled] of Object.entries(autoAcceptPolicy.sessions)) {
        if (typeof enabled === 'boolean') this.autoAcceptSessions.set(sId, enabled);
      }
    }

    const isAutoAccept = (sessionId: string) =>
      this.autoAcceptSessions.get(sessionId) === true || autoAcceptPolicy?.sessions?.[sessionId] === true;

    const out: Record<string, SessionActivity> = {};
    for (const [id, value] of Object.entries(rawActivity ?? {})) {
      const type = typeof value?.type === 'string' ? value.type : 'unknown';
      out[id] = type as SessionActivity;
    }

    // 1. Overlay pending questions & permissions from /api/sessions/status
    if (statusSnapshot?.pending && typeof statusSnapshot.pending === 'object') {
      for (const [id, pend] of Object.entries(statusSnapshot.pending as Record<string, any>)) {
        if (Array.isArray(pend?.questions) && pend.questions.length > 0) {
          out[id] = 'waiting-question';
        } else if (Array.isArray(pend?.permissions) && pend.permissions.length > 0 && !isAutoAccept(id)) {
          out[id] = 'waiting-permission';
        }
      }
    }

    // 2. Overlay any pending permissions found via /api/permission
    const permsList = Array.isArray(pendingPerms) ? pendingPerms : (Array.isArray((pendingPerms as any)?.data) ? (pendingPerms as any).data : null);
    if (Array.isArray(permsList)) {
      for (const p of permsList) {
        const sId = typeof p?.sessionID === 'string' ? p.sessionID : (typeof p?.sessionId === 'string' ? p.sessionId : null);
        if (sId && out[sId] !== 'waiting-question' && !isAutoAccept(sId)) {
          out[sId] = 'waiting-permission';
        }
      }
    }

    // 3. Overlay any pending questions found via /api/question
    const questionsList = Array.isArray(pendingQuestions) ? pendingQuestions : (Array.isArray((pendingQuestions as any)?.data) ? (pendingQuestions as any).data : null);
    if (Array.isArray(questionsList)) {
      for (const q of questionsList) {
        const sId = typeof q?.sessionID === 'string' ? q.sessionID : (typeof q?.sessionId === 'string' ? q.sessionId : null);
        if (sId) {
          out[sId] = 'waiting-question';
        }
      }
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
   * Raw global sessions across the host without directory filter.
   */
  public async listGlobalSessions(): Promise<any[]> {
    return this.request<any[]>('GET', '/api/session').catch(() => []);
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
    model?: { providerID: string; modelID: string; agent?: string } | null,
  ): Promise<{ ok: boolean }> {
    const body: Record<string, unknown> = {
      parts: [{ type: 'text', text }],
    };
    // The session's own model is used when known, so a follow-up does not
    // silently downgrade an agent mid-task. `agent` is a top-level field in
    // the prompt contract, never a member of `model`, so it is kept separate.
    if (model) {
      body.model = { providerID: model.providerID, modelID: model.modelID };
      if (model.agent) body.agent = model.agent;
    }

    await this.request('POST', `/api/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      directory,
      body,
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
  public async queueSessionMessage(
    sessionId: string,
    text: string,
    directory: string,
    model?: { providerID: string; modelID: string; agent?: string } | null,
  ): Promise<{ ok: boolean; itemId?: string }> {
    const sendConfig: Record<string, string> = model && model.providerID && model.modelID
      ? { providerID: model.providerID, modelID: model.modelID }
      : { providerID: 'openchamber', modelID: 'auto' };
    if (model?.agent) {
      sendConfig.agent = model.agent;
    }

    const body = {
      directory,
      item: {
        content: text,
        text,
        sendConfig,
      },
    };

    const res = await this.request<{ itemId?: string }>(
      'POST',
      `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items`,
      {
        directory,
        body,
      },
    );

    return { ok: true, itemId: res?.itemId };
  }

  /** The model a session is running, used so a follow-up keeps its agent. */
  public async getSessionModel(
    sessionId: string,
    directory: string,
  ): Promise<{ providerID: string; modelID: string; agent?: string } | null> {
    try {
      const sessions = await this.listSessionsRaw(directory);
      const match = sessions.find((entry) => entry?.id === sessionId);
      const providerID = match?.model?.providerID;
      const modelID = match?.model?.id ?? match?.model?.modelID;
      if (typeof providerID === 'string' && typeof modelID === 'string') {
        const agent = typeof match?.agent === 'string' && match.agent ? match.agent : undefined;
        return { providerID, modelID, ...(agent ? { agent } : {}) };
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
  public async getPendingQuestion(
    sessionId: string,
    directory?: string | null,
  ): Promise<PendingQuestionRequest | null> {
    const fromStatus = await this.getPendingQuestionFromStatus(sessionId);
    if (fromStatus) return fromStatus;

    const fromQuestions = await this.getPendingQuestionFromQuestions(sessionId, directory ?? undefined);
    if (fromQuestions) return fromQuestions;

    return this.getPendingQuestionFromMessages(sessionId, directory ?? undefined);
  }

  /**
   * Scan recent messages for a pending question tool call as fallback.
   *
   * Only the latest turn is inspected: an autonomous agent blocks on user
   * input only at the tail of its run, never in an earlier completed turn.
   */
  private async getPendingQuestionFromMessages(
    sessionId: string,
    directory?: string,
  ): Promise<PendingQuestionRequest | null> {
    try {
      const raw = await this.request<any[]>(
        'GET',
        `/api/session/${encodeURIComponent(sessionId)}/message${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`,
        { directory },
      );
      if (!Array.isArray(raw) || raw.length === 0) return null;

      for (let i = raw.length - 1; i >= Math.max(0, raw.length - 3); i--) {
        const entry = raw[i];
        const parts = Array.isArray(entry?.parts) ? entry.parts : [];
        for (const part of parts) {
          if (part?.type === 'tool' && part?.tool === 'question') {
            const state = part?.state;
            if (state?.status !== 'completed' && state?.status !== 'error') {
              const questionsRaw = state?.input?.questions ?? part?.input?.questions ?? [];
              if (Array.isArray(questionsRaw) && questionsRaw.length > 0) {
                return this.normalizeQuestionRequest(
                  {
                    id: part?.callID || part?.id || '',
                    sessionID: sessionId,
                    questions: questionsRaw,
                  },
                  sessionId,
                );
              }
            }
          }
        }
        if (entry?.info?.role === 'assistant' || entry?.role === 'assistant') {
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
  private async getPendingQuestionFromStatus(sessionId: string): Promise<PendingQuestionRequest | null> {
    try {
      const snapshot = await this.request<any>('GET', '/api/sessions/status');
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.questions) ? entry.questions : [];
      const request = requests[0];
      if (!request) return null;

      return this.normalizeQuestionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === 'NOT_FOUND') return null;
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
  private async getPendingQuestionFromQuestions(
    sessionId: string,
    directory?: string,
  ): Promise<PendingQuestionRequest | null> {
    try {
      const raw = await this.request<any[]>('GET', '/api/question', { directory: directory ?? undefined });
      if (!Array.isArray(raw)) return null;

      const request = raw.find((candidate) => candidate?.sessionID === sessionId);
      if (!request) return null;

      return this.normalizeQuestionRequest(request, sessionId);
    } catch {
      return null;
    }
  }

  /** Shape a raw question payload into the interface the executor speaks. */
  private normalizeQuestionRequest(raw: any, sessionId: string): PendingQuestionRequest | null {
    if (!raw) return null;

    const questions = Array.isArray(raw.questions) ? raw.questions : [];
    const normalized: QuestionInfo[] = questions
      .filter((q: any) => q && (typeof q.question === 'string' || typeof q.header === 'string'))
      .map((q: any) => ({
        header: typeof q.header === 'string' ? q.header : '',
        question: typeof q.question === 'string' ? q.question : '',
        options: (Array.isArray(q.options) ? q.options : [])
          .filter((o: any) => o && (typeof o.label === 'string' || typeof o.description === 'string'))
          .map((o: any) => ({
            label: typeof o.label === 'string' ? o.label : '',
            description: typeof o.description === 'string' ? o.description : '',
          })),
        multiple: q.multiple === true,
        custom: q.custom !== false,
      }));

    return {
      requestId: String(raw.id ?? raw.requestID ?? ''),
      sessionId: typeof raw.sessionID === 'string' ? raw.sessionID : sessionId,
      questions: normalized,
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
  public async replyQuestion(
    requestId: string,
    answers: string[][] | string[],
    directory?: string | null,
  ): Promise<{ ok: boolean }> {
    const normalized: string[][] = answers.length > 0 && Array.isArray(answers[0])
      ? (answers as string[][])
      : [(answers as string[]).map(String)];

    await this.request('POST', `/api/question/${encodeURIComponent(requestId)}/reply`, {
      directory: directory ?? undefined,
      body: { answers: normalized },
    });
    return { ok: true };
  }

  /**
   * Pending permission request for a session, if any.
   */
  public async getPendingPermission(
    sessionId: string,
    directory?: string | null,
  ): Promise<PendingPermissionRequest | null> {
    const fromStatus = await this.getPendingPermissionFromStatus(sessionId).catch(() => null);
    if (fromStatus) return fromStatus;

    return this.getPendingPermissionFromList(sessionId, directory ?? undefined);
  }

  private async getPendingPermissionFromStatus(sessionId: string): Promise<PendingPermissionRequest | null> {
    try {
      const snapshot = await this.request<any>('GET', '/api/sessions/status');
      const entry = snapshot?.pending?.[sessionId];
      const requests = Array.isArray(entry?.permissions) ? entry.permissions : [];
      const request = requests[0];
      if (!request) return null;

      return this.normalizePermissionRequest(request, sessionId);
    } catch (error) {
      if (error instanceof HostClientError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  private async getPendingPermissionFromList(
    sessionId: string,
    directory?: string,
  ): Promise<PendingPermissionRequest | null> {
    try {
      const raw = await this.request<any>(
        'GET',
        `/api/permission${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`,
        { directory },
      );
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : null);
      if (!Array.isArray(list)) return null;

      const request = list.find(
        (candidate: any) => candidate?.sessionID === sessionId || candidate?.sessionId === sessionId,
      );
      if (!request) return null;

      return this.normalizePermissionRequest(request, sessionId);
    } catch {
      return null;
    }
  }

  private normalizePermissionRequest(raw: any, sessionId: string): PendingPermissionRequest | null {
    if (!raw) return null;
    const id = String(raw.id ?? raw.requestID ?? raw.requestId ?? '');
    return {
      requestId: id,
      id,
      sessionId: typeof raw.sessionID === 'string' ? raw.sessionID : (typeof raw.sessionId === 'string' ? raw.sessionId : sessionId),
      permission: typeof raw.permission === 'string' ? raw.permission : (typeof raw.type === 'string' ? raw.type : 'permission'),
      patterns: Array.isArray(raw.patterns) ? raw.patterns.map(String) : [],
      metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
      always: Array.isArray(raw.always) ? raw.always.map(String) : [],
    };
  }

  /**
   * Submit reply to a pending permission request.
   */
  public async replyPermission(
    requestId: string,
    reply: 'once' | 'always' | 'reject',
    directory?: string | null,
  ): Promise<{ ok: boolean }> {
    await this.request('POST', `/api/permission/${encodeURIComponent(requestId)}/reply${directory ? `?directory=${encodeURIComponent(directory)}` : ''}`, {
      directory: directory ?? undefined,
      body: { reply },
    });
    return { ok: true };
  }

  /**
   * Set permission auto-accept policy for a session.
   */
  public async setSessionAutoAccept(
    sessionId: string,
    enabled: boolean,
    directory?: string | null,
  ): Promise<{ ok: boolean; enabled: boolean }> {
    this.autoAcceptSessions.set(sessionId, enabled);
    await this.request('PUT', `/api/permission-auto-accept/sessions/${encodeURIComponent(sessionId)}`, {
      directory: directory ?? undefined,
      body: { enabled, directory: directory ?? undefined },
    });
    void this.request('POST', '/api/notifications/auto-accept', {
      body: { sessionId, enabled },
    }).catch(() => {});
    return { ok: true, enabled };
  }

  /**
   * Get permission auto-accept policy for a session.
   */
  public async getSessionAutoAccept(sessionId: string): Promise<boolean> {
    if (this.autoAcceptSessions.has(sessionId)) {
      return this.autoAcceptSessions.get(sessionId) === true;
    }
    try {
      const data = await this.request<{ sessions?: Record<string, boolean> }>('GET', '/api/permission-auto-accept');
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
  public async generateSmallModelText(options: {
    prompt: string;
    system?: string;
    maxOutputTokens?: number;
    model?: string;
    directory?: string | null;
    signal?: AbortSignal;
  }): Promise<{ text: string; providerID?: string; modelID?: string }> {
    const { prompt, system, maxOutputTokens, model, directory, signal } = options;
    const body: Record<string, unknown> = {
      prompt,
      system,
      maxOutputTokens: maxOutputTokens || 1024,
    };
    if (model) {
      body.model = model;
    }
    if (directory) {
      body.directory = directory;
    }

    try {
      const res = await this.request<any>('POST', '/api/small-model/generate', {
        body,
        directory,
        signal,
      });
      if (res && typeof res.text === 'string') {
        return { text: res.text, providerID: res.providerID, modelID: res.modelID };
      }
    } catch (err: any) {
      if (signal?.aborted) throw err;
      // If dynamic resolution found no model (e.g. 404/422), fallback to explicit 9router/intern
      if (!body.model) {
        body.model = '9router/intern';
        const fallbackRes = await this.request<any>('POST', '/api/small-model/generate', {
          body,
          directory,
          signal,
        });
        if (fallbackRes && typeof fallbackRes.text === 'string') {
          return { text: fallbackRes.text, providerID: fallbackRes.providerID, modelID: fallbackRes.modelID };
        }
      }
      throw err;
    }
    throw new HostClientError('Small model generation returned empty text', 'BAD_RESPONSE');
  }
}
