import { HostSession, SessionActivity } from './host-client.js';
import { formatRunningSince, formatLastActive } from '../shared/duration.js';

/**
 * The voice supervisor's view of the world.
 *
 * Context here is spoken, not read. Every token in the roster is one the model
 * carries on every turn of a live call, so the roster is deliberately a
 * summary and never a transcript: detail is fetched on demand by a tool when
 * the user actually asks for it.
 *
 * Two rules shape the selection:
 *   - recency is the default ordering, because "what am I working on" almost
 *     always means the last few things touched;
 *   - a blocked session is never dropped for being old, because a session
 *     waiting on the user is the single most important thing the supervisor
 *     can mention, and it becomes stale precisely because it is blocked.
 */

/** How many sessions ride in the live context. */
export const ROSTER_LIMIT = 20;

/** States that mean an agent cannot continue without the user. */
const BLOCKED: ReadonlySet<string> = new Set(['waiting-permission', 'waiting-question']);

/** States that mean an agent is doing work right now. */
const WORKING: ReadonlySet<string> = new Set(['busy', 'running', 'retrying']);

export interface RosterEntry {
  id: string;
  title: string;
  activity: SessionActivity;
  directory: string | null;
  worktree: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  idleMs: number | null;
  runningMs: number | null;
  blocked: boolean;
  working: boolean;
}

export interface BuildRosterOptions {
  sessions: HostSession[];
  activity: Record<string, SessionActivity>;
  limit?: number;
  now?: number;
  /** Directory of the active project, used to derive worktree names. */
  projectDirectory?: string | null;
}

/**
 * Derive a worktree label from a session directory.
 *
 * A session in the project root has no worktree; one inside a worktree
 * checkout is named by its leaf directory, which is what the user called it
 * when they created it.
 */
export function worktreeLabel(directory: string | null, projectDirectory?: string | null): string | null {
  if (!directory) return null;
  if (projectDirectory && directory === projectDirectory) return null;
  const norm = directory.replace(/\\/g, '/');
  if (!norm.includes('/worktree/') && !norm.includes('/.worktrees/')) {
    return projectDirectory && directory.startsWith(projectDirectory) ? null : null;
  }
  const leaf = norm.split('/').filter(Boolean).pop();
  return leaf ?? null;
}

export function buildRoster(options: BuildRosterOptions): RosterEntry[] {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? ROSTER_LIMIT;

  const entries: RosterEntry[] = options.sessions.map((session) => {
    const activity = options.activity[session.id] ?? 'unknown';
    const working = WORKING.has(activity);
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
      idleMs: working ? 0 : session.updatedAt ? Math.max(0, now - session.updatedAt) : null,
      runningMs: session.createdAt ? Math.max(0, now - session.createdAt) : null,
      blocked: BLOCKED.has(activity),
      working,
    };
  });

  const byRecency = (a: RosterEntry, b: RosterEntry): number => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);

  // Blocked first, then working, then everything else by recency. The user
  // hears the roster in this order, so it must lead with what needs them.
  const blocked = entries.filter((entry) => entry.blocked).sort(byRecency);
  const working = entries.filter((entry) => entry.working && !entry.blocked).sort(byRecency);
  const rest = entries.filter((entry) => !entry.blocked && !entry.working).sort(byRecency);

  // Blocked sessions are never trimmed: one that fell outside the recency
  // window is exactly the one the user has forgotten and most needs told.
  const remaining = Math.max(0, limit - blocked.length);
  return [...blocked, ...working.slice(0, remaining), ...rest.slice(0, Math.max(0, remaining - working.length))];
}

/**
 * Render the roster as the compact block that rides in the system prompt.
 *
 * One line per session, no JSON, no ids the user would never say aloud. The
 * id is included because the model needs it to call a tool, but it is placed
 * last so it does not dominate the line.
 */
export function renderRosterForPrompt(entries: RosterEntry[]): string {
  if (entries.length === 0) {
    return 'No sessions are currently open in this project.';
  }

  const lines = entries.map((entry) => {
    const state = entry.blocked
      ? `NEEDS YOU (${entry.activity})`
      : entry.working
        ? 'working'
        : `idle ${formatLastActive(entry.idleMs).replace(/^last active /, '')}`;

    const where = entry.worktree ? ` [worktree ${entry.worktree}]` : '';
    return `- "${entry.title}"${where} - ${state} - id ${entry.id}`;
  });

  const blockedCount = entries.filter((entry) => entry.blocked).length;
  const workingCount = entries.filter((entry) => entry.working).length;
  const header = `${entries.length} session(s) in view: ${workingCount} working, ${blockedCount} needing you.`;

  return `${header}\n${lines.join('\n')}`;
}

/**
 * Shape a roster entry for a tool result.
 *
 * Durations are pre-formatted into the phrasing the supervisor should speak,
 * so the model never has to do arithmetic on timestamps out loud and never
 * invents a unit.
 */
export function rosterEntryForTool(entry: RosterEntry): Record<string, unknown> {
  return {
    id: entry.id,
    title: entry.title,
    activity: entry.activity,
    worktree: entry.worktree,
    needsYou: entry.blocked,
    working: entry.working,
    runningSince: formatRunningSince(entry.runningMs),
    lastActive: entry.working ? 'active now' : formatLastActive(entry.idleMs),
  };
}

export interface SearchOptions {
  query?: string | null;
  state?: 'all' | 'working' | 'blocked' | 'idle' | null;
  worktree?: string | null;
  limit?: number;
}

/**
 * Filter a full session list.
 *
 * This is what makes the tight roster safe: anything outside the live context
 * is still reachable, so the limit costs recall rather than capability.
 */
export function searchRoster(entries: RosterEntry[], options: SearchOptions): RosterEntry[] {
  const limit = options.limit ?? 25;
  const query = options.query?.trim().toLowerCase() ?? '';
  const state = options.state ?? 'all';
  const worktree = options.worktree?.trim().toLowerCase() ?? '';

  return entries
    .filter((entry) => {
      if (query && !entry.title.toLowerCase().includes(query) && !entry.id.toLowerCase().includes(query)) {
        return false;
      }
      if (worktree && (entry.worktree ?? '').toLowerCase() !== worktree) return false;
      if (state === 'working') return entry.working;
      if (state === 'blocked') return entry.blocked;
      if (state === 'idle') return !entry.working && !entry.blocked;
      return true;
    })
    .slice(0, limit);
}
