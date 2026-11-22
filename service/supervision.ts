/**
 * What the service knows about the developer's sessions, and how a spoken name
 * becomes one.
 *
 * This replaces the two old sources of the same facts: `service/roster.ts`
 * (which asked a `HostClient` for a session list on every turn) and the
 * panel-supplied `session_snapshot` (a second source of truth the panel had to
 * keep current). Under 2.7.2 the host pushes instead: OpenChamber posts each
 * subscribed `sessionEvents` event to the service, carrying the session id, its
 * project directory, and — with the `transcript` grant the manifest asks for —
 * the title, the reply, the permission and the form's fields. That is enough to
 * answer a name, and it is the only source the new service has: the SDK's
 * `ServiceHost` exposes no "list sessions" call.
 *
 * Wiring for the service (`service/server.ts`, wave C1): the `POST
 * /session-events` handler calls `supervision.record(body)` and, when the
 * returned change carries an `announcement`, speaks it with
 * `provider.sendText(announcement, { role: 'assistant' })`. Nothing else needs
 * to know that a roster exists.
 *
 * Deliberately free of runtime imports beyond the SDK's *types* and the
 * tracking the executor needs, so it can be exercised with no host, no network
 * and no key.
 */
import type {
  GuestFormField,
  GuestSessionEventRequest,
  GuestSessionEventType,
} from '@openchamber/sdk';
import { defaultSessionScope } from '../shared/protocol.js';
import type { CallScope } from '../shared/protocol.js';
import { announcements, renderOne } from './announcements.js';
import type { AnnouncementKind } from './announcements.js';

/** What a session is doing, as far as the pushed events can tell. */
export type SessionActivity = 'idle' | 'busy' | 'waiting-question' | 'waiting-permission';

/** The form or page a session is blocked on, from `question-asked`. */
export interface PendingForm {
  kind: 'form' | 'page';
  /** `sessions.answerForm` takes this as `formId`. */
  id: string;
  title: string;
  fields: GuestFormField[];
}

/** The permission a session is blocked on, from `permission-asked`. */
export interface PendingPermission {
  /** `sessions.answerPermission` takes this as `requestId`. */
  requestId: string;
  action: string;
  resources: string[];
  message: string | null;
}

export interface SupervisionSession {
  id: string;
  /** The spoken name: clipped so a title is a name, not a paragraph. */
  title: string;
  /**
   * The title as the host sent it (bounded to `FULL_TITLE_MAX_CHARS`), kept so
   * a developer can name the tail of a title that was truncated for speech.
   */
  fullTitle: string;
  directory: string | null;
  /** Set for a subagent's session; those are not what the developer means. */
  parentId: string | null;
  activity: SessionActivity;
  updatedAt: number;
  lastEvent: GuestSessionEventType | null;
  lastReply: string | null;
  /** When `lastReply` arrived, from the host event's `at`; `null` before one did. */
  lastReplyAt: number | null;
  pendingForm: PendingForm | null;
  pendingPermission: PendingPermission | null;
}

/** The outcome of turning a spoken reference into a session. */
export type Resolution =
  | { kind: 'one'; session: SupervisionSession }
  | { kind: 'none' }
  | { kind: 'ambiguous'; candidates: SupervisionSession[] };

/** What one pushed event changed, and the one sentence worth saying about it. */
export interface SessionChange {
  kind: GuestSessionEventType;
  session: SupervisionSession;
  /** A spoken sentence for the call, or `null` when the event is not news. */
  announcement: string | null;
}

/** How many sessions are remembered; beyond this the coldest non-blocked one goes. */
export const MAX_KNOWN_SESSIONS = 500;

/** Announcer lines are spoken, so they are bounded. */
export const ANNOUNCEMENT_MAX_CHARS = 240;

/** A title is a name, not a paragraph. */
const TITLE_MAX_CHARS = 80;

/** The untruncated title is kept for matching, but a hostile body cannot make it unbounded. */
const FULL_TITLE_MAX_CHARS = 300;

export class Supervision {
  private readonly sessions = new Map<string, SupervisionSession>();
  /** Told when a `turn-started` event lands; the executor drops its retry cooldown. */
  private readonly turnStarted = new Set<(sessionId: string) => void>();

  /**
   * Registers interest in `turn-started`. It is the only proof a retry worked:
   * without it the executor's cooldown and the `lastEvent === 'turn-failed'`
   * check both still describe a session that has moved on.
   *
   * C1 must declare `turn-started` in the manifest, or this never fires
   * (`package.json` `contributes.sessionEvents.events`).
   */
  onTurnStarted(listener: (sessionId: string) => void): () => void {
    this.turnStarted.add(listener);
    return () => {
      this.turnStarted.delete(listener);
    };
  }

  /**
   * Takes one posted `sessionEvents` body and folds it into the roster.
   *
   * Never throws: the route that calls this answers `{ ok: true }` to the host,
   * and a malformed body must not become a failed delivery the host retries.
   * Returns `null` only when the body names no session at all.
   */
  record(request: GuestSessionEventRequest | null | undefined): SessionChange | null {
    const event = request?.event;
    const id = event?.session?.id;
    if (!event || typeof id !== 'string' || id === '') return null;

    const type = event.type;
    const content = request?.content;
    const existing = this.sessions.get(id);
    const directory =
      typeof event.project?.directory === 'string' ? event.project.directory : (existing?.directory ?? null);
    const fullTitle = rawTitle(content) ?? existing?.fullTitle ?? existing?.title ?? 'Untitled session';
    const title = clip(fullTitle, TITLE_MAX_CHARS);

    const session: SupervisionSession = {
      id,
      title,
      fullTitle,
      directory,
      parentId: typeof event.session.parentId === 'string' ? event.session.parentId : null,
      activity: existing?.activity ?? 'idle',
      updatedAt: typeof event.at === 'number' ? event.at : Date.now(),
      lastEvent: type,
      lastReply: existing?.lastReply ?? null,
      lastReplyAt: existing?.lastReplyAt ?? null,
      pendingForm: existing?.pendingForm ?? null,
      pendingPermission: existing?.pendingPermission ?? null,
    };

    // In the map before the label is built, so a second session with the same
    // title makes both labels carry a qualifier.
    this.remember(session);
    const label = this.labelFor(session);

    let speech: Speech | null = null;

    switch (type) {
      case 'turn-started':
        session.activity = 'busy';
        // A new turn means whatever blocked the last one is gone; it also
        // clears the retry guard in the executor, which reads `lastEvent`.
        session.pendingForm = null;
        session.pendingPermission = null;
        break;

      case 'turn-finished': {
        session.activity = 'idle';
        session.pendingForm = null;
        session.pendingPermission = null;
        const finished = content?.type === 'turn-finished' ? content : null;
        if (finished) {
          session.lastReply = finished.reply;
          // The event's own time; a body without one is not dated rather than
          // dated by receipt.
          session.lastReplyAt = typeof event.at === 'number' ? event.at : null;
        }
        const detail = finished && finished.reply.trim() ? clip(finished.reply, 160) : null;
        speech = { kind: 'finished', detail, text: null };
        break;
      }

      case 'turn-failed': {
        session.activity = 'idle';
        session.pendingForm = null;
        session.pendingPermission = null;
        const failed = content?.type === 'turn-failed' ? content : null;
        speech = { kind: 'failed', detail: failed ? clip(failed.error.message, 160) : null, text: null };
        break;
      }

      case 'permission-asked': {
        const asked = content?.type === 'permission-asked' ? content : null;
        const requestId = event.permission?.requestId;
        session.activity = 'waiting-permission';
        session.pendingPermission =
          asked && typeof requestId === 'string' && requestId !== ''
            ? {
                requestId,
                action: asked.action,
                resources: Array.isArray(asked.resources) ? asked.resources : [],
                message: typeof asked.message === 'string' ? asked.message : null,
              }
            : null;
        speech = {
          kind: 'permission',
          detail: null,
          text: session.pendingPermission
            ? permissionAnnouncement(label, session.pendingPermission)
            : `${label} is waiting for a permission.`,
        };
        break;
      }

      case 'question-asked': {
        const asked = content?.type === 'question-asked' ? content : null;
        const formId = event.question?.id;
        session.activity = 'waiting-question';
        session.pendingForm =
          asked && typeof formId === 'string' && formId !== ''
            ? {
                kind: asked.ask.kind,
                id: formId,
                title: asked.ask.title,
                fields: asked.ask.kind === 'form' ? asked.ask.fields : [],
              }
            : null;
        speech = {
          kind: 'question',
          detail: null,
          text: session.pendingForm
            ? questionAnnouncement(label, session.pendingForm)
            : `${label} is waiting for an answer.`,
        };
        break;
      }

      case 'session-created':
        session.activity = 'idle';
        break;

      case 'session-archived':
      case 'session-deleted':
        this.sessions.delete(id);
        return { kind: type, session, announcement: null };

      default:
        break;
    }

    if (type === 'turn-started') {
      for (const listener of this.turnStarted) {
        try {
          listener(id);
        } catch {
          // A listener must never cost the roster its update.
        }
      }
    }

    if (!speech) return { kind: type, session, announcement: null };
    if (announcements.isBound()) {
      announcements.offer({
        sessionId: id,
        // Captured now, with the news, so an archive or delete later cannot
        // turn this line into "belongs to no project".
        directory: session.directory,
        kind: speech.kind,
        label,
        detail: speech.detail,
        text: speech.text,
      });
      return { kind: type, session, announcement: null };
    }
    // No sink yet: the caller speaks it directly, unserialised, so a forgotten
    // `announcements.bind` is audible rather than silent.
    return {
      kind: type,
      session,
      announcement: clip(renderOne({ label, ...speech }), ANNOUNCEMENT_MAX_CHARS),
    };
  }

  /**
   * Adds a session the service started itself. `start_work` does this so the
   * very next sentence ("tell it to also run the tests") resolves, without
   * waiting for a `session-created` event that may not be subscribed.
   */
  register(input: { id: string; title: string; directory: string | null }): SupervisionSession {
    const existing = this.sessions.get(input.id);
    const fullTitle = input.title || 'Untitled session';
    const session: SupervisionSession = {
      id: input.id,
      title: clip(fullTitle, TITLE_MAX_CHARS),
      fullTitle: clip(fullTitle, FULL_TITLE_MAX_CHARS),
      directory: input.directory ?? existing?.directory ?? null,
      parentId: existing?.parentId ?? null,
      activity: 'busy',
      updatedAt: Date.now(),
      lastEvent: existing?.lastEvent ?? null,
      lastReply: null,
      lastReplyAt: null,
      pendingForm: existing?.pendingForm ?? null,
      pendingPermission: existing?.pendingPermission ?? null,
    };
    this.remember(session);
    return session;
  }

  /** Clears a blocker the service just answered, so a repeat call is refused honestly. */
  clearPending(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.pendingForm = null;
    session.pendingPermission = null;
    session.activity = 'idle';
  }

  get(id: string): SupervisionSession | null {
    return this.sessions.get(id) ?? null;
  }

  /** Everything this call may see, most useful first: blocked, then busy, then recent. */
  roster(scope: CallScope = defaultSessionScope()): SupervisionSession[] {
    const all = [...this.sessions.values()].filter((session) => session.parentId === null);
    const pool = all.filter((session) => scopeCovers(scope, session));
    const weight = (session: SupervisionSession): number => {
      if (session.activity === 'waiting-question' || session.activity === 'waiting-permission') return 0;
      if (session.activity === 'busy') return 1;
      return 2;
    };
    return pool.sort((a, b) => weight(a) - weight(b) || b.updatedAt - a.updatedAt);
  }

  /**
   * A spoken reference to a session, resolved only inside the call's scope.
   *
   * Order inside the scope: exact id, exact title, exact folder name, then a
   * unique substring of the title, the untruncated title, the id or the folder.
   *
   * A call's scope is a boundary, not a hint. An exact id or a folder name
   * identifies a session, but it does **not** authorize reaching outside the
   * scope: a window in session or project scope that says a foreign id or
   * worktree gets `none`, exactly as if the session did not exist here. Only a
   * `workspace` scope may select across projects. This is what stops a spoken
   * name from widening a call the person did not widen.
   *
   * A session whose project the host never named is visible only in workspace
   * scope (or when it is the one session a session scope names by id). Project
   * scope matches a directory, and a null directory never matches it.
   *
   * Ambiguity is reported, never guessed. Subagent sessions are excluded
   * exactly as `roster` excludes them: an exact title must never target the
   * session a subagent runs in, because `show` would open it.
   */
  resolve(reference: string, scope: CallScope = defaultSessionScope()): Resolution {
    const raw = typeof reference === 'string' ? reference.trim() : '';
    if (!raw) return { kind: 'none' };
    const needle = normalise(raw);

    const eligible = [...this.sessions.values()].filter(
      (session) => session.parentId === null && scopeCovers(scope, session),
    );
    if (eligible.length === 0) return { kind: 'none' };

    const byId = eligible.find((session) => session.id === raw);
    if (byId) return { kind: 'one', session: byId };

    const titled = eligible.filter((session) => normalise(session.title) === needle);
    if (titled.length > 1) return { kind: 'ambiguous', candidates: titled };
    if (titled[0]) return { kind: 'one', session: titled[0] };

    const byFolder = eligible.filter((session) => {
      const folder = folderName(session.directory);
      return folder !== '' && normalise(folder) === needle;
    });
    if (byFolder.length > 1) return { kind: 'ambiguous', candidates: byFolder };
    if (byFolder[0]) return { kind: 'one', session: byFolder[0] };

    const partial = eligible.filter(
      (session) =>
        normalise(session.title).includes(needle) ||
        normalise(session.fullTitle).includes(needle) ||
        normalise(session.id).includes(needle) ||
        normalise(folderName(session.directory)).includes(needle),
    );
    if (partial.length === 1) {
      const session = partial[0];
      if (session) return { kind: 'one', session };
    }
    if (partial.length > 1) return { kind: 'ambiguous', candidates: partial };
    return { kind: 'none' };
  }

  forget(id: string): boolean {
    return this.sessions.delete(id);
  }

  clear(): void {
    this.sessions.clear();
    announcements.clear();
  }

  /** The quoted, qualified name a list or an announcement uses. */
  private labelFor(session: SupervisionSession): string {
    const peers = [...this.sessions.values()].filter(
      (entry) => normalise(entry.title) === normalise(session.title),
    );
    return sessionLabel(session, peers);
  }

  private remember(session: SupervisionSession): void {
    this.sessions.delete(session.id);
    this.sessions.set(session.id, session);
    if (this.sessions.size <= MAX_KNOWN_SESSIONS) return;
    const coldest = [...this.sessions.values()]
      .filter((entry) => entry.activity === 'idle')
      .sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (coldest) this.sessions.delete(coldest.id);
  }
}

/**
 * The service's one roster. `server.ts` records into it from the
 * `/session-events` route; the tool executor reads it to resolve a name.
 */
export const supervision = new Supervision();

/** A session as an announcement knows it: its id and the project captured with it. */
export interface ScopeTarget {
  sessionId: string;
  directory: string | null;
}

/**
 * Whether a scope reaches a session. This is the one rule used for reads,
 * actions, wakes and announcements, so a call cannot be narrow for tools and
 * broad for news.
 *
 * A session scope reaches exactly its id; a project scope reaches a session
 * whose captured project is exactly its directory; a workspace scope reaches
 * everything. A null id or directory matches nothing: missing context is not a
 * wildcard.
 */
export function scopeCoversTarget(scope: CallScope, target: ScopeTarget): boolean {
  if (scope.mode === 'workspace') return true;
  if (scope.mode === 'session') {
    return scope.sessionId !== null && scope.sessionId === target.sessionId;
  }
  return scope.directory !== null && target.directory !== null && scope.directory === target.directory;
}

function scopeCovers(scope: CallScope, session: SupervisionSession): boolean {
  return scopeCoversTarget(scope, { sessionId: session.id, directory: session.directory });
}

/** A name the developer would say, without the punctuation they typed. */
function normalise(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[\s"'`“”‘’]+|[\s"'`“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One sentence's worth of news, before the announcer decides when to say it. */
interface Speech {
  kind: AnnouncementKind;
  detail: string | null;
  text: string | null;
}

/**
 * The quoted name used in a list or an announcement. Two sessions with the
 * same title are never shown as the same string: the folder distinguishes
 * them when it can, and a short id when the folder cannot.
 */
export function sessionLabel(session: SupervisionSession, peers: SupervisionSession[] = []): string {
  const sameTitle = peers.filter((entry) => normalise(entry.title) === normalise(session.title));
  if (sameTitle.length <= 1) return `"${session.title}"`;
  const folder = folderName(session.directory);
  if (folder) {
    const sharesFolder = sameTitle.some(
      (entry) => entry.id !== session.id && folderName(entry.directory) === folder,
    );
    if (!sharesFolder) return `"${session.title}" in ${folder}`;
  }
  return `"${session.title}" ending ${shortId(session.id)}`;
}

/** The last path segment, without importing `node:path` into a roster module. */
function folderName(directory: string | null): string {
  if (typeof directory !== 'string' || directory === '') return '';
  const parts = directory.split(/[\\/]+/).filter((part) => part !== '');
  return parts.at(-1) ?? '';
}

/** The last four alphanumerics of an id, for a session no folder can separate. */
function shortId(id: string): string {
  const compact = id.replace(/[^A-Za-z0-9]/g, '');
  return compact.slice(-4) || id.slice(-4);
}

function rawTitle(content: GuestSessionEventRequest['content']): string | null {
  const title = (content as { sessionTitle?: unknown } | undefined)?.sessionTitle;
  if (typeof title !== 'string') return null;
  const trimmed = title.trim();
  return trimmed ? clip(trimmed, FULL_TITLE_MAX_CHARS) : null;
}

function permissionAnnouncement(label: string, pending: PendingPermission): string {
  const what = pending.resources.length > 0 ? `${pending.action} ${pending.resources.join(' ')}` : pending.action;
  return `${label} is asking to ${clip(what, 120)}.`;
}

function questionAnnouncement(label: string, pending: PendingForm): string {
  if (pending.kind === 'page') {
    return `${label} is showing a page that needs a click.`;
  }
  const first = pending.fields[0];
  if (!first) return `${label} is waiting for an answer.`;
  const options = (first.options ?? []).slice(0, 3).map((option) => option.label);
  const suffix = options.length > 0 ? ` Options: ${options.join(', ')}.` : '';
  const count = pending.fields.length > 1 ? ` (1 of ${pending.fields.length})` : '';
  return `${label} is asking${count}: ${clip(first.title, 120)}.${suffix}`;
}

function clip(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}
