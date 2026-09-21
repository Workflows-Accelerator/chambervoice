import { HostClient, HostClientError, SessionActivity } from './host-client.js';
import {
  buildRoster,
  rosterEntryForTool,
  searchRoster,
  RosterEntry,
} from './roster.js';
import { getLogger } from './logger.js';
import { sanitizeBranchName } from '../shared/session-request.js';
import { TaskboardManager, TaskboardReader } from './taskboard.js';
import { synthesizeSessionPrompt } from './session-synthesizer.js';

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
const UI_ACTIONS: ReadonlySet<string> = new Set(['teleport_to_session']);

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
  private taskboard: TaskboardManager;
  private log = getLogger();

  constructor(host: HostClient, taskboard?: TaskboardManager | null) {
    this.host = host;
    this.taskboard = taskboard ?? new TaskboardManager();
  }

  get taskboardReader(): TaskboardManager {
    return this.taskboard;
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

    if (!directory && name !== 'list_task_board_tasks' && name !== 'taskboard' && (name !== 'openchamber' || args?.action !== 'projects.list')) {
      return {
        result: { error: 'No project directory is active, so I cannot look at sessions right now.' },
        delegated: false,
      };
    }

    switch (name) {
      case 'start_task_worktree': {
        const branchName = args.branch_name;
        const prompt = args.prompt;
        if (!branchName || !prompt) {
          return {
            result: { error: 'Both branch_name and prompt are required to start a worktree agent.' },
            delegated: false,
          };
        }

        let finalPrompt = prompt;
        let selectedModel: string | undefined = undefined;

        if (args.skip_enrichment !== true) {
          const synthesis = await synthesizeSessionPrompt(this.host, {
            prompt,
            directory: directory ?? undefined,
          });

          if (synthesis.valid === false) {
            return {
              result: { error: `I need a bit more detail before starting this session: ${synthesis.error}` },
              delegated: false,
            };
          }

          finalPrompt = synthesis.synthesizedPrompt;
          selectedModel = synthesis.model;
        }

        const cleanBranch = sanitizeBranchName(branchName);
        const res = await this.host.createSession({
          directory: directory!,
          prompt: finalPrompt,
          model: selectedModel,
          title: `Voice: ${cleanBranch}`,
          worktree: {
            name: cleanBranch,
            startRef: args.base_branch || undefined,
          },
        });

        return {
          result: {
            status: 'started',
            sessionId: res.sessionId,
            branch: cleanBranch,
            message: `Created worktree '${cleanBranch}' and started agent session.`,
          },
          delegated: false,
        };
      }

      case 'create_session': {
        const prompt = args.prompt;
        if (!prompt) {
          return { result: { error: 'A prompt is required to create a session.' }, delegated: false };
        }

        let finalPrompt = prompt;
        let selectedModel: string | undefined = undefined;

        if (args.skip_enrichment !== true) {
          const synthesis = await synthesizeSessionPrompt(this.host, {
            prompt,
            directory: directory ?? undefined,
          });

          if (synthesis.valid === false) {
            return {
              result: { error: `I need a bit more detail before starting this session: ${synthesis.error}` },
              delegated: false,
            };
          }

          finalPrompt = synthesis.synthesizedPrompt;
          selectedModel = synthesis.model;
        }

        const branchName = args.branch_name ? sanitizeBranchName(args.branch_name) : null;
        const res = await this.host.createSession({
          directory: directory!,
          projectId: args.project_id || undefined,
          prompt: finalPrompt,
          model: selectedModel,
          title: branchName ? `Voice: ${branchName}` : `Voice: ${finalPrompt.slice(0, 40)}`,
          worktree: branchName ? { name: branchName, startRef: args.base_branch || undefined } : null,
        });

        return {
          result: {
            status: 'started',
            sessionId: res.sessionId,
            worktree: branchName || null,
            message: branchName
              ? `Created worktree '${branchName}' and started agent session.`
              : 'Started agent session in project root.',
          },
          delegated: false,
        };
      }

      case 'openchamber': {
        const action = args.action;
        const params = (args.parameters && typeof args.parameters === 'object') ? args.parameters : {};
        if (!action) {
          return { result: { error: 'An action is required for openchamber tool.' }, delegated: false };
        }

        switch (action) {
          case 'projects.list': {
            const projects = await this.host.listProjects();
            return {
              result: {
                action,
                ok: true,
                projects: projects.map((p) => ({ id: p.id, label: p.label, path: p.path })),
              },
              delegated: false,
            };
          }

          case 'session.list': {
            const targetDir = params.directory || directory!;
            const roster = await this.loadRoster(targetDir);
            const limit = typeof params.limit === 'number' ? Math.min(params.limit, 25) : 10;
            const shown = roster.slice(0, limit);
            return {
              result: {
                action,
                ok: true,
                sessionCount: roster.length,
                shown: shown.length,
                sessions: shown.map(rosterEntryForTool),
              },
              delegated: false,
            };
          }

          case 'session.create': {
            const targetDir = params.directory || directory!;
            const prompt = params.prompt;
            const worktreeName = params.worktree ? sanitizeBranchName(params.worktree) : null;
            const res = await this.host.createSession({
              directory: targetDir,
              projectId: params.projectId || undefined,
              prompt: prompt || undefined,
              agent: params.agent || undefined,
              model: params.model || undefined,
              worktree: worktreeName ? { name: worktreeName, startRef: params.base_branch || undefined } : null,
              title: worktreeName ? `Voice: ${worktreeName}` : (prompt ? `Voice: ${prompt.slice(0, 40)}` : 'Voice session'),
            });
            return {
              result: {
                action,
                ok: true,
                sessionId: res.sessionId,
                directory: res.directory,
                worktree: worktreeName,
                message: worktreeName
                  ? `Created worktree '${worktreeName}' and started agent session.`
                  : 'Started agent session in project root.',
              },
              delegated: false,
            };
          }

          case 'session.messages': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.messages' }, delegated: false };
            const limit = typeof params.limit === 'number' ? Math.min(Math.max(params.limit, 1), 20) : 6;
            const targetDir = params.directory || directory!;
            const messages = await this.host.readSessionMessages(sessionId, targetDir, limit);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                messageCount: messages.length,
                messages: messages.map((m) => ({ role: m.role, text: m.text })),
              },
              delegated: false,
            };
          }

          case 'session.send': {
            const sessionId = params.sessionId;
            const text = params.prompt || params.text;
            if (!sessionId || !text || !String(text).trim()) {
              return { result: { error: 'Both sessionId and prompt/text are required for session.send' }, delegated: false };
            }
            const rawDelivery = params.delivery !== undefined ? String(params.delivery).trim().toLowerCase() : undefined;
            let delivery: 'immediate' | 'pending';
            if (rawDelivery === 'pending' || rawDelivery === 'queued' || rawDelivery === 'queue' || params.pending === true) {
              delivery = 'pending';
            } else if (!rawDelivery || rawDelivery === 'immediate' || params.pending === false) {
              delivery = 'immediate';
            } else {
              return {
                result: { error: `Invalid delivery mode "${params.delivery}". Use "immediate" or "pending".` },
                delegated: false,
              };
            }

            const roster = await this.loadRoster(directory!);
            const entry = roster.find((candidate) => candidate.id === sessionId);
            const targetDir = params.directory || entry?.directory || directory!;
            const model = await this.host.getSessionModel(sessionId, targetDir);

            if (delivery === 'pending') {
              const res = await this.host.queueSessionMessage(sessionId, text, targetDir, model);
              return {
                result: {
                  action,
                  ok: true,
                  status: 'queued',
                  delivery: 'pending',
                  sessionId,
                  itemId: res.itemId,
                  message: 'Message queued for the agent. It will be sent as soon as the agent becomes idle.',
                },
                delegated: false,
              };
            }

            await this.host.sendSessionMessage(sessionId, text, targetDir, model);
            return {
              result: {
                action,
                ok: true,
                status: 'sent',
                delivery: 'immediate',
                sessionId,
                message: 'Message delivered to the agent immediately.',
              },
              delegated: false,
            };
          }

          case 'session.status': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.status' }, delegated: false };
            const targetDir = params.directory || directory!;
            const roster = await this.loadRoster(targetDir);
            const entry = roster.find((candidate) => candidate.id === sessionId);
            if (!entry) {
              return { result: { error: `No session with id ${sessionId} in this project.` }, delegated: false };
            }
            return {
              result: {
                action,
                ok: true,
                session: rosterEntryForTool(entry),
              },
              delegated: false,
            };
          }

          case 'session.question': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.question' }, delegated: false };
            const targetDir = params.directory || directory!;
            const found = await this.getPendingQuestionResult(sessionId, targetDir);
            if (!found) {
              return {
                result: { action, ok: true, sessionId, question: null, message: 'No question is pending for this session.' },
                delegated: false,
              };
            }
            return { result: { action, ok: true, sessionId, question: found }, delegated: false };
          }

          case 'session.answer': {
            const sessionId = params.sessionId;
            const answer = params.answers ?? params.answer ?? params.text;
            if (!sessionId) return { result: { error: 'sessionId is required for session.answer' }, delegated: false };
            if (answer === undefined || answer === null || answer === '') {
              return { result: { error: 'An answer is required for session.answer' }, delegated: false };
            }
            const targetDir = params.directory || directory!;
            const resolved = await this.answerPendingQuestion(sessionId, answer, targetDir, params.requestId);
            return { result: { action, ...resolved }, delegated: false };
          }

          case 'session.permission.approve': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.permission.approve' }, delegated: false };
            const targetDir = params.directory || directory!;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: 'no-pending-permission', sessionId, message: 'No pending permission request found for this session.' },
                delegated: false,
              };
            }
            const scope = params.scope === 'always' ? 'always' : 'once';
            await this.host.replyPermission(requestId, scope, targetDir);
            if (scope === 'always') {
              await this.host.setSessionAutoAccept(sessionId, true, targetDir).catch(() => {});
            }
            return {
              result: {
                action,
                ok: true,
                status: 'approved',
                sessionId,
                requestId,
                scope,
                permission: perm?.permission,
                message: `Permission approved (${scope}).`,
              },
              delegated: false,
            };
          }

          case 'session.permission.deny': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.permission.deny' }, delegated: false };
            const targetDir = params.directory || directory!;
            const perm = await this.host.getPendingPermission(sessionId, targetDir);
            const requestId = params.requestId || perm?.id;
            if (!requestId) {
              return {
                result: { action, ok: false, status: 'no-pending-permission', sessionId, message: 'No pending permission request found for this session.' },
                delegated: false,
              };
            }
            await this.host.replyPermission(requestId, 'reject', targetDir);
            return {
              result: {
                action,
                ok: true,
                status: 'denied',
                sessionId,
                requestId,
                permission: perm?.permission,
                message: 'Permission denied.',
              },
              delegated: false,
            };
          }

          case 'session.auto_accept': {
            const sessionId = params.sessionId;
            if (!sessionId) return { result: { error: 'sessionId is required for session.auto_accept' }, delegated: false };
            const targetDir = params.directory || directory!;
            if (typeof params.enabled === 'boolean') {
              await this.host.setSessionAutoAccept(sessionId, params.enabled, targetDir);
              return {
                result: {
                  action,
                  ok: true,
                  sessionId,
                  autoAccept: params.enabled,
                  message: `Auto-accept permissions set to ${params.enabled}.`,
                },
                delegated: false,
              };
            }
            const autoAccept = await this.host.getSessionAutoAccept(sessionId);
            return {
              result: {
                action,
                ok: true,
                sessionId,
                autoAccept,
              },
              delegated: false,
            };
          }

          case 'tasks.list':
          case 'taskboard.list': {
            const res = await this.taskboard.getTasks(params?.status, params?.label);
            return {
              result: {
                action,
                ok: res.ok ?? res.enabled,
                status: (res.ok ?? res.enabled) ? 'ok' : 'disabled',
                repo: res.repo || null,
                tasksCount: res.tasks?.length ?? 0,
                tasks: (res.tasks ?? []).map((t) => ({
                  number: t.number,
                  title: t.title,
                  state: t.state,
                  labels: t.labels,
                })),
                message: res.message,
              },
              delegated: false,
            };
          }

          default:
            return { result: { error: `Unsupported openchamber action: ${action}` }, delegated: false };
        }
      }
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

        // A blocked session is defined by the question or permission it is blocked on, so
        // the details carry it directly when blocked. For other
        // states we skip the round trips to keep voice latency minimal.
        const pendingQuestion =
          entry.activity === 'waiting-question'
            ? await this.getPendingQuestionResult(sessionId, directory!, true)
            : null;

        const pendingPermission =
          entry.activity === 'waiting-permission'
            ? await this.host.getPendingPermission(sessionId, directory!).catch(() => null)
            : null;

        return {
          result: {
            ...rosterEntryForTool(entry),
            messageCount: messages.length,
            lastMessage: last ? { role: last.role, text: last.text } : null,
            ...(pendingQuestion ? { pendingQuestion } : {}),
            ...(pendingPermission ? { pendingPermission } : {}),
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
        const { session_id: sessionId, text, delivery: rawDelivery, pending } = args;
        if (!sessionId || !text || !String(text).trim()) {
          return { result: { error: 'Both a session id and the message text are required.' }, delegated: false };
        }

        const rawMode = rawDelivery !== undefined ? String(rawDelivery).trim().toLowerCase() : undefined;
        let delivery: 'immediate' | 'pending';
        if (rawMode === 'pending' || rawMode === 'queued' || rawMode === 'queue' || pending === true) {
          delivery = 'pending';
        } else if (!rawMode || rawMode === 'immediate' || pending === false) {
          delivery = 'immediate';
        } else {
          return {
            result: { error: `Invalid delivery mode "${rawDelivery}". Use "immediate" or "pending".` },
            delegated: false,
          };
        }

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const targetDir = entry?.directory || directory!;

        // Keep the session on its own model, so a spoken follow-up never
        // silently downgrades an agent that is mid-task.
        const model = await this.host.getSessionModel(sessionId, targetDir);

        if (delivery === 'pending') {
          const res = await this.host.queueSessionMessage(sessionId, text, targetDir, model);
          return {
            result: {
              status: 'queued',
              delivery: 'pending',
              sessionId,
              itemId: res.itemId,
              message: 'Message queued for the agent. It will be sent as soon as the agent becomes idle.',
            },
            delegated: false,
          };
        }

        await this.host.sendSessionMessage(sessionId, text, targetDir, model);

        return {
          result: {
            status: 'sent',
            delivery: 'immediate',
            sessionId,
            message: 'Message delivered to the agent immediately.',
          },
          delegated: false,
        };
      }

      case 'get_pending_question': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const found = await this.getPendingQuestionResult(sessionId, directory!);
        if (!found) {
          return {
            result: {
              ok: true,
              sessionId,
              question: null,
              message: 'No question is pending for this session.',
            },
            delegated: false,
          };
        }

        return { result: { ok: true, sessionId, ...found }, delegated: false };
      }

      case 'answer_session_question': {
        const sessionId = args.session_id;
        const answer = args.answers ?? args.answer;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };
        if (answer === undefined || answer === null || answer === '') {
          return { result: { error: 'An answer is required to answer a session question.' }, delegated: false };
        }

        const resolved = await this.answerPendingQuestion(sessionId, answer, directory!, args.request_id);
        return { result: resolved, delegated: false };
      }

      case 'approve_permission': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);

        if (entry && entry.activity === 'waiting-question') {
          return {
            result: {
              status: 'is-question',
              sessionId,
              message:
                `The session "${entry.title}" is waiting for an answer to a question, not a permission approval. `
                + 'You can answer it hands-free right now over voice using get_pending_question and answer_session_question.',
            },
            delegated: false,
          };
        }

        const perm = await this.host.getPendingPermission(sessionId, directory!);
        const requestId = args.request_id || perm?.id;

        if (!requestId) {
          return {
            result: {
              status: 'no-pending-permission',
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting for approval.`,
            },
            delegated: false,
          };
        }

        const scope = args.scope === 'always' ? 'always' : 'once';
        await this.host.replyPermission(requestId, scope, directory!);
        if (scope === 'always') {
          await this.host.setSessionAutoAccept(sessionId, true, directory!).catch(() => {});
        }

        return {
          result: {
            status: 'approved',
            sessionId,
            requestId,
            scope,
            permission: perm?.permission,
            message: `Approved permission${perm?.permission ? ` for ${perm.permission}` : ''} in session "${entry?.title || sessionId}" (${scope === 'always' ? 'auto-accept enabled' : 'once'}).`,
          },
          delegated: false,
        };
      }

      case 'deny_permission': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);

        const perm = await this.host.getPendingPermission(sessionId, directory!);
        const requestId = args.request_id || perm?.id;

        if (!requestId) {
          return {
            result: {
              status: 'no-pending-permission',
              sessionId,
              message: `Session "${entry?.title || sessionId}" has no pending permission request waiting.`,
            },
            delegated: false,
          };
        }

        await this.host.replyPermission(requestId, 'reject', directory!);
        return {
          result: {
            status: 'denied',
            sessionId,
            requestId,
            permission: perm?.permission,
            reason: args.reason || undefined,
            message: `Denied permission${perm?.permission ? ` for ${perm.permission}` : ''} in session "${entry?.title || sessionId}".`,
          },
          delegated: false,
        };
      }

      case 'set_session_auto_accept': {
        const sessionId = args.session_id;
        const enabled = Boolean(args.enabled);
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);

        await this.host.setSessionAutoAccept(sessionId, enabled, directory!);
        return {
          result: {
            status: 'success',
            sessionId,
            autoAccept: enabled,
            message: `${enabled ? 'Enabled' : 'Disabled'} auto-accept permissions for session "${entry?.title || sessionId}".`,
          },
          delegated: false,
        };
      }

      case 'get_session_auto_accept': {
        const sessionId = args.session_id;
        if (!sessionId) return { result: { error: 'A session id is required.' }, delegated: false };

        const roster = await this.loadRoster(directory!);
        const entry = roster.find((candidate) => candidate.id === sessionId);
        const autoAccept = await this.host.getSessionAutoAccept(sessionId);

        return {
          result: {
            status: 'success',
            sessionId,
            autoAccept,
            message: `Auto-accept permissions is currently ${autoAccept ? 'enabled' : 'disabled'} for session "${entry?.title || sessionId}".`,
          },
          delegated: false,
        };
      }

      case 'taskboard': {
        const action = args.action;
        const rawParams = (args.parameters && typeof args.parameters === 'object') ? args.parameters : {};
        const params = { ...args, ...rawParams };
        if (!action) {
          return { result: { error: 'An action is required for taskboard tool.' }, delegated: false };
        }

        switch (action) {
          case 'tasks.list': {
            const res = await this.taskboard.getTasks(params.status, params.label);
            return {
              result: {
                action,
                ok: res.ok ?? res.enabled,
                repo: res.repo || null,
                tasksCount: res.tasks?.length ?? 0,
                tasks: (res.tasks ?? []).map((t) => ({
                  number: t.number,
                  title: t.title,
                  body: t.body,
                  state: t.state,
                  labels: t.labels,
                  url: t.url,
                })),
                message: res.message,
              },
              delegated: false,
            };
          }

          case 'tasks.get': {
            const number = Number(params.number);
            const res = await this.taskboard.getTask(number);
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'tasks.create': {
            const labels = Array.isArray(params.labels)
              ? params.labels
              : (params.label ? [params.label] : undefined);
            const res = await this.taskboard.createTask({
              title: params.title,
              body: params.body,
              labels,
            });
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'tasks.update': {
            const number = Number(params.number);
            const labels = Array.isArray(params.labels)
              ? params.labels
              : (params.label ? [params.label] : undefined);
            const res = await this.taskboard.updateTask({
              number,
              title: params.title,
              body: params.body,
              state: params.state,
              labels,
            });
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'tasks.close': {
            const number = Number(params.number);
            const res = await this.taskboard.closeTask({
              number,
              reason: params.reason,
            });
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'scratchpad.read': {
            const res = await this.taskboard.readScratchpad();
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'scratchpad.append': {
            const res = await this.taskboard.appendToScratchpad({
              idea: params.idea,
              theme: params.theme,
            });
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          case 'scratchpad.replace': {
            const res = await this.taskboard.replaceScratchpad({
              content: params.content,
            });
            return {
              result: {
                action,
                ...res,
              },
              delegated: false,
            };
          }

          default:
            return { result: { error: `Unsupported taskboard action: ${action}` }, delegated: false };
        }
      }

      case 'list_task_board_tasks': {
        const status = args?.status;
        const res = await this.taskboard.getTasks(status);
        return {
          result: {
            status: res.enabled ? 'ok' : 'disabled',
            repo: res.repo || null,
            tasksCount: res.tasks?.length ?? 0,
            tasks: (res.tasks ?? []).map((t) => ({
              number: t.number,
              title: t.title,
              state: t.state,
              labels: t.labels,
            })),
            message: res.message,
          },
          delegated: false,
        };
      }

      case 'teleport_to_session': {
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

  /**
   * Strip redundant 'Type your own answer:', 'Other:', or 'Custom:' prompt echo if model includes it.
   */
  private cleanAnswerString(str: string): string {
    const trimmed = str.trim();
    const prefixMatch = trimmed.match(/^(?:type\s+your\s+own\s+answer|custom\s+answer|other|custom)\s*[:\-]\s*(.+)$/i);
    if (prefixMatch && prefixMatch[1].trim()) {
      return prefixMatch[1].trim();
    }
    return trimmed;
  }

  /**
   * Helper to retrieve and format pending question details for a session.
   *
   * `bestEffort` is for callers that enrich an otherwise useful answer: there a
   * failed lookup only means less detail. Explicit question tools leave it
   * false so a host failure surfaces as an error instead of a false "no
   * question pending".
   */
  private async getPendingQuestionResult(
    sessionId: string,
    directory?: string | null,
    bestEffort = false,
  ): Promise<Record<string, any> | null> {
    try {
      const pending = await this.host.getPendingQuestion(sessionId, directory);
      if (!pending) return null;

      const rawQuestions = Array.isArray(pending.questions) ? pending.questions : [];
      const questions = rawQuestions.map((q: any) => {
        const custom = q.custom !== false;
        const options = (Array.isArray(q.options) ? q.options : []).map((o: any) => ({
          label: o.label || '',
          description: o.description || '',
        }));
        const hasCustomOption = options.some(
          (opt: any) =>
            opt?.label?.toLowerCase().includes('type your own answer')
            || opt?.label?.toLowerCase() === 'other',
        );
        if (custom && !hasCustomOption) {
          options.push({
            label: 'Type your own answer',
            description: 'Custom text input — the developer can provide any custom text or alternative response not listed above.',
          });
        }
        return {
          ...q,
          custom,
          options,
        };
      });

      const questionCount = questions.length;
      const isBundle = questionCount > 1;
      const instructions = isBundle
        ? `This request is a bundle of ${questionCount} questions. All questions must be answered before submitting: `
          + questions.map((q, i) => `Q${i + 1}: ${q.header || q.question}`).join('; ')
          + `. Walk through all ${questionCount} questions with the developer. Each question supports choosing an option or providing a custom text answer ("Type your own answer"). Collect their choice (option label or custom text) for every question, and pass answers: [ans1, ans2, ...] to answer_session_question. Do NOT submit a partial answer.`
        : 'Present the question and candidate choices clearly. Note that the developer can either select one of the options or provide a custom text answer ("Type your own answer"). Confirm their decision and submit using answer_session_question.';

      return {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        questions,
        questionCount,
        isBundle,
        instructions,
      };
    } catch (error) {
      if (bestEffort) return null;
      throw error;
    }
  }

  /**
   * Helper to answer a pending question for a session.
   */
  private async answerPendingQuestion(
    sessionId: string,
    answer: unknown,
    directory: string,
    explicitRequestId?: string,
  ): Promise<Record<string, any>> {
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
        error: `No pending question found for session ${sessionId} to answer.`,
      };
    }

    // Format answers as string[][] matching OpenCode's Array<QuestionAnswer> contract
    let normalizedAnswers: string[][];
    if (Array.isArray(answer)) {
      if (answer.length > 0 && Array.isArray(answer[0])) {
        normalizedAnswers = (answer as any[][]).map((sub) =>
          sub.map((s) => this.cleanAnswerString(String(s))),
        );
      } else if (questionCount > 1) {
        // Multi-question request: each array element answers one question
        normalizedAnswers = (answer as any[]).map((ans) =>
          Array.isArray(ans)
            ? ans.map((s) => this.cleanAnswerString(String(s)))
            : [this.cleanAnswerString(String(ans))],
        );
      } else {
        // Single question with multiple choices: all choices answer question 0
        normalizedAnswers = [(answer as any[]).map((s) => this.cleanAnswerString(String(s)))];
      }
    } else {
      normalizedAnswers = [[this.cleanAnswerString(String(answer))]];
    }

    // Guard: for bundled questions (multiple questions asked together), all questions must be answered!
    if (pending && Array.isArray(pending.questions) && pending.questions.length > 1) {
      const expectedCount = pending.questions.length;
      const providedCount = normalizedAnswers.length;

      if (providedCount < expectedCount) {
        const unanswered = pending.questions.slice(providedCount);
        const unansweredHeaders = unanswered
          .map((q, idx) => `Q${providedCount + idx + 1}: "${q.header || q.question}"`)
          .join('; ');

        return {
          error:
            `This question request contains a bundle of ${expectedCount} questions, but only ${providedCount} answer(s) were provided. `
            + `All questions in the bundle must be answered before submitting; partial submissions are rejected. `
            + `Unanswered questions: ${unansweredHeaders}. `
            + `Please ask the developer for their choices on the remaining questions, then submit answers for all questions together: answers: [${pending.questions.map((_, i) => `choice${i + 1}`).join(', ')}].`,
        };
      }
    }

    // Guard: ensure no answer in the list is empty or whitespace
    for (let i = 0; i < normalizedAnswers.length; i++) {
      const sub = normalizedAnswers[i];
      if (!sub || sub.length === 0 || sub.every((s) => !s || !s.trim())) {
        const qHeader = pending?.questions?.[i]?.header || pending?.questions?.[i]?.question || `Question ${i + 1}`;
        return {
          error: `Question ${i + 1} ("${qHeader}") has an empty answer. Please provide a valid answer for all questions in the bundle.`,
        };
      }
    }

    await this.host.replyQuestion(requestId, normalizedAnswers, directory);

    return {
      ok: true,
      status: 'answered',
      sessionId,
      requestId,
      answer,
      message: `Answer submitted to session ${sessionId}. The agent is continuing.`,
    };
  }
}

export { UI_ACTIONS };
