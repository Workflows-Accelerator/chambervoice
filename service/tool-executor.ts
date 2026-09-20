import { HostClient, HostClientError, SessionActivity } from './host-client.js';
import {
  buildRoster,
  rosterEntryForTool,
  searchRoster,
  RosterEntry,
} from './roster.js';
import { getLogger } from './logger.js';

/**
 * Server-side execution of the voice supervisor's tools.
 *
 * Tools used to run inside the desktop panel's iframe. That was invisible on a
 * desktop, where a panel is always open, and fatal on a phone, where there is
 * none: the call was queued for a frame that would never answer, so the model
 * waited forever and truthfully reported it was still working.
 *
 * Execution now happens here, in the service, which is always running. Only
 * the few actions that move the user's desktop view still need the panel, and
 * those degrade to an honest spoken explanation rather than a silent hang.
 */

/** Actions that can only be performed by a UI that is actually on screen. */
const UI_ACTIONS: ReadonlySet<string> = new Set(['teleport_to_session', 'approve_permission']);

export interface ToolContext {
  /** Directory of the project the supervisor is watching. */
  directory: string | null;
  /** True when a desktop panel is currently attached and can move the view. */
  panelAttached: boolean;
  /** Delegate a UI action to the attached panel. Resolves when acknowledged. */
  delegateToPanel?: (callId: string, name: string, args: Record<string, any>) => void;
}

export interface ToolOutcome {
  /** Result handed back to the model, or null when the panel owns the reply. */
  result: Record<string, any> | null;
  /** True when the panel will answer instead of this executor. */
  delegated: boolean;
}

export class ToolExecutor {
  private host: HostClient;
  private log = getLogger();

  constructor(host: HostClient) {
    this.host = host;
  }

  /**
   * Current roster, read live from the host.
   *
   * Always fetched rather than cached: a supervisor that answers "what is
   * running" from a stale snapshot is worse than one that takes an extra
   * moment, because the user acts on what they are told.
   */
  public async loadRoster(directory: string): Promise<RosterEntry[]> {
    const [sessions, activity] = await Promise.all([
      this.host.listSessions(directory),
      this.host.getSessionActivity().catch((): Record<string, SessionActivity> => ({})),
    ]);

    return buildRoster({
      sessions,
      activity,
      projectDirectory: directory,
      // The full list is built here; callers trim it. Search needs everything.
      limit: Number.MAX_SAFE_INTEGER,
    });
  }

  public async execute(
    name: string,
    args: Record<string, any>,
    context: ToolContext,
    callId: string,
  ): Promise<ToolOutcome> {
    const startedAt = Date.now();

    try {
      const outcome = await this.dispatch(name, args, context, callId);
      if (!outcome.delegated) {
        this.log.info('tool.executed', {
          callId,
          name,
          executor: 'service',
          durationMs: Date.now() - startedAt,
          failed: Boolean(outcome.result?.error),
        });
      }
      return outcome;
    } catch (error: any) {
      // A failure is reported to the model as a result, never thrown away.
      // Silence is the failure mode this whole change exists to remove.
      const message =
        error instanceof HostClientError
          ? error.message
          : error?.message || 'The tool failed for an unknown reason.';

      this.log.error('tool.failed', {
        callId,
        name,
        executor: 'service',
        durationMs: Date.now() - startedAt,
        err: error,
      });

      return { result: { error: message }, delegated: false };
    }
  }

  private async dispatch(
    name: string,
    args: Record<string, any>,
    context: ToolContext,
    callId: string,
  ): Promise<ToolOutcome> {
    const directory = context.directory;

    // A UI action with a panel attached is pure delegation: the panel performs
    // it through its own host connection, so neither host credentials nor a
    // directory are needed here. Checking those first would refuse a teleport
    // on a desktop that is perfectly capable of performing it.
    if (UI_ACTIONS.has(name) && context.panelAttached && context.delegateToPanel) {
      return this.handleUiAction(name, args, context, callId);
    }

    if (!this.host.isConfigured()) {
      return {
        result: {
          error:
            'I cannot reach OpenChamber: no host password is configured for the voice extension. '
            + 'Set host_password in the extension storage file.',
        },
        delegated: false,
      };
    }

    if (!directory && name !== 'list_task_board_tasks') {
      return {
        result: { error: 'No project directory is active, so I cannot look at sessions right now.' },
        delegated: false,
      };
    }

    switch (name) {
      case 'list_active_sessions': {
        const roster = await this.loadRoster(directory!);
        const shown = roster.slice(0, 20);
        return {
          result: {
            sessionCount: roster.length,
            shown: shown.length,
            sessions: shown.map(rosterEntryForTool),
            // Told explicitly so the model offers search instead of implying
            // the list it can see is everything that exists.
            more: roster.length > shown.length ? roster.length - shown.length : 0,
          },
          delegated: false,
        };
      }

      case 'search_sessions': {
        const roster = await this.loadRoster(directory!);
        const found = searchRoster(roster, {
          query: args.query ?? null,
          state: args.state ?? 'all',
          worktree: args.worktree ?? null,
          limit: typeof args.limit === 'number' ? Math.min(args.limit, 25) : 25,
        });
        return {
          result: {
            matchCount: found.length,
            searchedCount: roster.length,
            sessions: found.map(rosterEntryForTool),
          },
          delegated: false,
        };
      }

      case 'get_session_details': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        if (!entry) {
          return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
        }

        const messages = await this.host
          .readSessionMessages(sessionId, directory!, 3)
          .catch(() => []);
        const last = messages[messages.length - 1];

        return {
          result: {
            ...rosterEntryForTool(entry),
            messageCount: messages.length,
            lastMessage: last ? { role: last.role, text: last.text } : null,
          },
          delegated: false,
        };
      }

      case 'read_session_messages': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const limit = typeof args.limit === 'number' ? Math.min(Math.max(args.limit, 1), 20) : 6;
        const messages = await this.host.readSessionMessages(sessionId, directory!, limit);

        return {
          result: {
            sessionId,
            messageCount: messages.length,
            messages: messages.map((message) => ({ role: message.role, text: message.text })),
          },
          delegated: false,
        };
      }

      case 'send_session_message': {
        const { session_id: sessionId, text } = args;
        if (!sessionId || !text) {
          return { result: { error: 'Both a session id and the message text are required.' }, delegated: false };
        }

        // Keep the session on its own model, so a spoken follow-up never
        // silently downgrades an agent that is mid-task.
        const model = await this.host.getSessionModel(sessionId, directory!);
        await this.host.sendSessionMessage(sessionId, text, directory!, model);

        return {
          result: { status: 'sent', sessionId, message: 'Message delivered to the agent.' },
          delegated: false,
        };
      }

      case 'teleport_to_session':
      case 'approve_permission': {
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
  private async handleUiAction(
    name: string,
    args: Record<string, any>,
    context: ToolContext,
    callId: string,
  ): Promise<ToolOutcome> {
    const sessionId = args.session_id;
    if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

    if (context.panelAttached && context.delegateToPanel) {
      this.log.info('tool.delegated', { callId, name, reason: 'panel-attached' });
      context.delegateToPanel(callId, name, args);
      return { result: null, delegated: true };
    }

    const roster = await this.loadRoster(context.directory!).catch(() => [] as RosterEntry[]);
    const entry = roster.find((candidate) => candidate.id === sessionId);

    this.log.info('tool.uiUnavailable', { callId, name, sessionId, found: Boolean(entry) });

    if (!entry) {
      return {
        result: { error: `No session with id ${sessionId} in this project.` },
        delegated: false,
      };
    }

    if (name === 'approve_permission') {
      return {
        result: {
          status: 'cannot-approve',
          session: rosterEntryForTool(entry),
          // Named precisely so the supervisor can say what is true: the
          // approval itself needs a screen, and this is why.
          message:
            `The session "${entry.title}" is ${entry.activity}. Approving a permission needs the OpenChamber `
            + 'interface on screen, and no desktop panel is open right now, so I could not approve it for you. '
            + 'Open OpenChamber on your computer to approve it.',
        },
        delegated: false,
      };
    }

    return {
      result: {
        status: 'cannot-navigate',
        session: rosterEntryForTool(entry),
        message:
          `I found "${entry.title}" and it is ${entry.activity}, but I could not switch your desktop view to it `
          + 'because no OpenChamber panel is open. I can read it out or send it a message instead.',
      },
      delegated: false,
    };
  }
}

export { UI_ACTIONS };
