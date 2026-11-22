/**
 * Where each of the nine tools actually runs, and what the model hears back.
 *
 * Contract: `.agents/run/oc-v2-revamp/explore/panel-service-contract.md` §5,
 * with §13 ruling R8 — only `show` and `standby` produce a `tool_call` record.
 * A `toolCall` for any of the other seven is executed here and produces the two
 * `[Tool]` transcript lines of §5.5 and nothing else.
 *
 * Three rules hold for every path in this file:
 *
 *   1. **Nothing throws into the call.** A failure — a refused host call, a
 *      malformed argument — becomes a `ToolOutput { ok: false,
 *      say }`. Silence, or an exception reaching the socket loop, is the one
 *      outcome the model cannot recover from.
 *   2. **Nothing waits forever.** A service tool answers before it returns; a
 *      panel tool arms `LIMITS.panelToolTimeoutMs` and answers itself when the
 *      panel is gone, superseded, or asleep.
 *   3. **Nothing is answered twice.** A `tool_result` for a call that is not
 *      outstanding is refused. Forwarding one twice is a second
 *      `function_call_output`, which is a second response on OpenAI.
 *
 * The two panel tools travel the ordered downlink (`emitToolCall`) and come
 * back as a `tool_result` control action, so a call that loses its panel
 * degrades to one honest spoken sentence instead of a hang.
 *
 * This module's only coupling to `service/server.ts` is the shape below. The
 * brief names one of its types differently from `service/host.ts`; the alias is
 * exported here so the server binds to the published name and not to the module.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import type { GuestFormField } from '@openchamber/sdk';

import { LIMITS } from '../shared/protocol.js';
import type {
  CallScope,
  JsonValue,
  MicGate,
  ServiceErrorCode,
  ToolCallEvent,
  ToolOutput,
} from '../shared/protocol.js';
import { sanitizeBranchName } from '../shared/session-request.js';
import { TOOL_NAMES } from './tools.js';
import type { ToolName } from './tools.js';
import type { Host } from './host.js';
import { getLogger } from './logger.js';
import type { ChamberVoiceLogger } from './logger.js';
import type { CallProvider } from './providers/types.js';
import { supervision, sessionLabel } from './supervision.js';
import type { Resolution, SupervisionSession } from './supervision.js';

/** The host wrapper in `service/host.ts` (its own type is `Host`). */
export type ServiceHost = Host;

/**
 * The `error` record the downlink carries (`ServiceEvent`'s error variant in
 * `shared/protocol.ts` §6), narrowed to what a tool failure needs.
 *
 * It exists as its own name because a tool failure has two audiences: the model
 * reads `ToolOutput.say`, and the panel renders this record. Saying it only to
 * the model is what made a panel timeout invisible to every consumer.
 */
export interface ToolCallErrorEvent {
  type: 'error';
  code: ServiceErrorCode;
  message: string;
  retryable: boolean;
}

/**
 * Everything the executor needs to reach the panel and the model.
 *
 * `service/server.ts` implements this over its downlink ring and the live
 * adapter. Obligations the two panel tools rest on:
 *
 *   - `panelAvailable()` is true only while a call is live **and** a panel
 *     holds the lease. It is read once per panel tool, never cached here.
 *   - `emitToolCall(rec)` enqueues the §5.1 record on the ordered downlink.
 *   - `sendToolResult(callId, output)` is the one way an answer reaches both
 *     sides: it forwards the output to the adapter
 *     (`provider.sendToolResult`) and, **for a call it emitted a `tool_call`
 *     for**, also enqueues the `tool_result` record of §6. The `tool_result`
 *     route validates the panel's body before calling `acceptPanelResult` and
 *     rejects a `say` over `SAY_REJECT_CHARS`.
 *   - `emitToolError(record)` is **required, never optional**. It is the
 *     channel §5.4's `TOOL_TIMEOUT` record travels on. A transport that omits
 *     it does not compile: the executor calls it directly instead of hoping a
 *     transport notices `data.code` and infers the record.
 *   - `emitToolTranscript(text, callId)` enqueues one `transcript` record with
 *     `role: 'tool'` and `turnId: 'tool:' + callId`.
 */
export interface ToolTransport {
  /** A call is live and a panel holds the lease. */
  panelAvailable(): boolean;
  /** The §5.1 record, queued on the downlink. */
  emitToolCall(rec: ToolCallEvent): void;
  /** Forward to the adapter, and queue the `tool_result` record for a panel call. */
  sendToolResult(callId: string, output: ToolOutput): Promise<void>;
  /** One service-synthesized `[Tool]` line (§5.5). */
  emitToolTranscript(text: string, callId: string): void;
  /**
   * The `error` record a tool failure needs beside the `say` the model hears
   * (§5.4). Required: see the note above about the four-member transport.
   */
  emitToolError(record: ToolCallErrorEvent): void;
}

export interface ToolExecutorDeps {
  /** The wrapper in `service/host.ts`. */
  host: ServiceHost;
  transport: ToolTransport;
  /** The live adapter, for `cost`; `null` while no call is live. */
  provider: () => CallProvider | null;
  /** The active project directory, set by `attach`/`connect`. */
  directory: () => string | null;
  /**
   * What this call may reach. Every session tool resolves inside it; `directory`
   * is only the project the call started in, never an authorization of its own.
   */
  scope: () => CallScope;
  /** The call's scope epoch, stamped on a panel tool so a late one is void. */
  scopeEpoch?: () => number;
  /**
   * The window's position in this call, last received on a `scope` write. It is
   * stamped on a panel tool so a move decided before the person navigated is
   * refused even where the reach is unchanged. Omitting it stamps an invalid
   * position the panel refuses, never `0`.
   */
  navRevision?: () => number;
  /**
   * The live call's id, stamped on a panel tool as its incarnation.
   *
   * The provider's tool-call id is unique within one call, not across calls: a
   * fresh call may reuse it, so it cannot tell this window whether the record
   * it holds belongs to the call on screen. The service call id can.
   */
  callId?: () => string | null;
  /**
   * True while this executor still belongs to the live call it was built for.
   *
   * A host read can outlive the call that asked for it: a Hang up, a replaced
   * call, or a scope change. The scope epoch catches a boundary that moved; this
   * predicate catches a context replaced under the same executor, whose epoch
   * is frozen with the old call.
   */
  stillCurrent?: () => boolean;
  /**
   * The git worktree helpers, injectable so a test can make `add` succeed and
   * then move the boundary without touching a real repository. Production
   * leaves this unset and gets the functions in this file.
   */
  worktree?: {
    add: (directory: string, branch: string) => Promise<WorktreeResult>;
    remove: (directory: string, branch: string) => Promise<boolean>;
  };
  /**
   * The service's gate at the instant a panel tool is stranded.
   *
   * The frozen `ToolCallEvent.standby` carries the **current** gate — "the
   * service's current gate, so the panel knows what to change"
   * (`shared/protocol.ts:368`) — and the panel toggles it. Before this seam was
   * driven end to end, `standby` emitted the model's requested `on` instead, so
   * every "go quiet" turned the microphone back on.
   */
  gate?: () => { on: MicGate; deadline: number | null };
  /**
   * Where a host refusal's detail is written instead of spoken (G8). Optional:
   * production passes the service logger; a bare `createToolExecutor` gets the
   * process-wide one.
   */
  log?: ChamberVoiceLogger;
  /**
   * Milliseconds, injectable so the prompt budget can be driven by a fake
   * clock. Production leaves it out and gets `Date.now`.
   */
  now?: () => number;
}

export interface ToolExecutor {
  /** Runs one adapter `toolCall` to completion. Never rejects. */
  execute(call: { callId: string; name: ToolName; args: Record<string, unknown> }): Promise<void>;
  /** Takes a panel's answer. `unknown` means the call was never outstanding. */
  acceptPanelResult(callId: string, output: ToolOutput): Promise<'accepted' | 'unknown'>;
}

/** The `say` budget of §5.3: results are spoken, so they are short. */
export const SAY_MAX_CHARS = 400;

/** Above this the panel's answer is rejected by the route (§5.3) and clamped here. */
export const SAY_REJECT_CHARS = 500;

/** `data` is detail the model may read, not a transcript (§5.3). */
export const DATA_MAX_CHARS = 2_000;

/** How long a panel-executed tool waits before the service answers for it (§5.4). */
export const PANEL_TOOL_TIMEOUT_MS = LIMITS.panelToolTimeoutMs;

/** A retry is one deliberate utterance; a second within the minute is a loop (§5). */
export const RETRY_COOLDOWN_MS = 60_000;

/** The `data.code` that tells the transport to also queue a `TOOL_TIMEOUT` error. */
export const TOOL_TIMEOUT_CODE = 'TOOL_TIMEOUT';

/** The sentence §5.4 and §5.2 fix word for word. */
export const PANEL_MISSING_SAY =
  'No window is open, so I cannot move your screen. I can read it out instead.';

/**
 * The panel is open and did not answer. The old sentence — "The panel did not
 * answer." — was true and useless: the developer has never heard the word
 * "panel" and does not know what they lost. Each tool names its own loss in the
 * terms the developer sees. A panel that never answered may still have run the
 * action before its answer was lost, so nothing here claims the screen stayed
 * still or the microphone did not change.
 */
export function silentSay(name: ToolName): string {
  if (name === 'show') {
    return 'The window did not answer, so I cannot tell whether your screen moved. I will not try again.';
  }
  if (name === 'standby') {
    return 'The window did not answer, so I cannot tell whether the microphone changed.';
  }
  return 'The window did not respond, so that did not happen.';
}

/** Kept for callers that only need the generic sentence. */
export const PANEL_SILENT_SAY = silentSay('turn');

// --- the prompt budget ----------------------------------------------------

/**
 * A sliding hour. The host's own limit is 60 prompts an hour shared with every
 * other extension (`server/lib/guests/service-host-api.js`), so this stays
 * under it and leaves room for a human using the app by hand.
 */
export const PROMPT_WINDOW_MS = 3_600_000;

/** Prompt-spending calls this service allows itself per window. */
export const PROMPT_BUDGET_TOTAL = 45;

/** Of those, the slots only `start_work` may use. */
export const PROMPT_BUDGET_START = 15;

/**
 * A model response has no id on the wire (the adapter emits `toolCall` with a
 * `callId` only), so "one response" is approximated as a short burst: three
 * prompt-spending calls inside this window are one turn. A batch of `tell`s
 * cannot empty the hour.
 */
export const PROMPT_BATCH_WINDOW_MS = 2_000;

/** Prompt-spending calls allowed inside one burst. */
export const PROMPT_BATCH_MAX = 3;

/** How many answered `callId`s are remembered for duplicate refusal. */
const ANSWERED_MEMORY = 200;

/** Worktrees live where this repository already keeps them. */
const WORKTREE_DIR = '.worktrees';

interface Outstanding {
  callId: string;
  name: ToolName;
  startedAt: number;
  /** The scope epoch this decision was made under. */
  epoch: number;
  /** The service call this decision belongs to. */
  incarnation: string;
  timer: ReturnType<typeof setTimeout>;
}

/** Which tools change something outside this process (rather than only read). */
const ACTION_TOOLS: ReadonlySet<ToolName> = new Set<ToolName>([
  'start_work',
  'tell',
  'answer',
  'permission',
  'turn',
]);

/**
 * What one tool call has done on the far side, carried past the scope check.
 *
 * A stale read is content and can be dropped. A stale action cannot: once the
 * host was called, "I left that out" is a false claim that nothing happened and
 * an invitation to send it again. This is per call, so concurrent tool calls
 * cannot overwrite each other's history.
 */
interface EffectTrace {
  /** A host mutation was issued; its outcome may not be known. */
  dispatched: boolean;
  /** The tool has already phrased its own stale outcome (pending cleanup). */
  settled: boolean;
  /**
   * The host's own reply proved the action changed nothing. Known, not
   * uncertain: a stale settlement must say what happened instead of asking the
   * model to treat a refusal as a maybe.
   */
  nonAction?: 'already-answered' | 'nothing-running';
}

export function createToolExecutor(deps: ToolExecutorDeps): ToolExecutor {
  const exec = new Executor(deps);
  return {
    execute: (call) => exec.execute(call),
    acceptPanelResult: (callId, output) => exec.acceptPanelResult(callId, output),
  };
}

class Executor implements ToolExecutor {
  private readonly deps: ToolExecutorDeps;
  /** Panel calls waiting on an answer, by `callId`. */
  private readonly outstanding = new Map<string, Outstanding>();
  /** Recently answered `callId`s, so a second result is refused rather than forwarded. */
  private readonly answered = new Set<string>();
  private readonly answeredOrder: string[] = [];
  /** Last successful retry per session, for the cooldown. */
  private readonly lastRetryAt = new Map<string, number>();
  /** Prompt-spending calls inside the current hour, oldest first. */
  private readonly spent: Array<{ at: number; start: boolean }> = [];
  /** The current burst of prompt-spending calls (see `PROMPT_BATCH_WINDOW_MS`). */
  private batchStartedAt = 0;
  private batchCount = 0;
  private readonly now: () => number;
  private readonly log: ChamberVoiceLogger;
  private readonly worktree: NonNullable<ToolExecutorDeps['worktree']>;

  constructor(deps: ToolExecutorDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? getLogger();
    this.worktree = deps.worktree ?? { add: addWorktree, remove: removeWorktree };
    // A `turn-started` event is the proof a retry worked. Without it the
    // cooldown and the `lastEvent` check both still say "failed" and, a minute
    // later, `turn` would re-send the prompt of a session that is running.
    supervision.onTurnStarted((id) => this.lastRetryAt.delete(id));
  }

  async execute(call: { callId: string; name: ToolName; args: Record<string, unknown> }): Promise<void> {
    const callId = typeof call?.callId === 'string' ? call.callId : '';
    const args = isRecord(call?.args) ? call.args : {};
    const name = call?.name;

    if (!callId) return;
    // One answer per call. A re-delivered toolCall is ignored, not run twice.
    if (this.outstanding.has(callId) || this.answered.has(callId)) return;

    const known = typeof name === 'string' && (TOOL_NAMES as readonly string[]).includes(name);
    const tool = known ? (name as ToolName) : null;
    const startedAt = this.now();

    if (!tool) {
      await this.answer(
        { callId, name: (typeof name === 'string' ? name : 'unknown') as ToolName, args, startedAt },
        fail(`I do not have a tool called ${typeof name === 'string' ? clip(name, 40) : 'that'}.`),
      );
      return;
    }

    this.transcript(`[Tool] Calling: ${formatCall(tool, args)}`, callId);

    // Argument shape is checked here, before any tool runs. A call the
    // declarations would not allow is answered in the same one spoken line its
    // own path used to say, and no host call, worktree or panel record follows.
    const problem = argumentProblem(tool, args);
    if (problem) {
      await this.answer({ callId, name: tool, args, startedAt }, fail(problem));
      return;
    }

    // The boundary this tool was dispatched under. A host call can finish
    // after the window moved it, so the epoch is checked once more before any
    // result reaches the model or the panel.
    const epoch = this.deps.scopeEpoch?.() ?? 0;
    const effect: EffectTrace = { dispatched: false, settled: false };

    let output: ToolOutput | null;
    try {
      output = await this.run(tool, callId, args, epoch, effect);
    } catch (error) {
      // A refusal this file did not anticipate is still an answer.
      output = fail(failureSentence(error));
    }
    // The boundary may have moved while the host was answering. What the model
    // hears now depends on what actually happened, not on the tool's name.
    if (output && !this.current(epoch) && !effect.settled) {
      output = staleSettlement(tool, output, effect);
    }
    if (output) await this.answer({ callId, name: tool, args, startedAt }, output);
  }

  async acceptPanelResult(callId: string, output: ToolOutput): Promise<'accepted' | 'unknown'> {
    const entry = this.outstanding.get(callId);
    if (!entry) return 'unknown';
    // Only the two panel-executed tools may be settled here. A result that
    // names anything else did not come from this service's dispatch, and is
    // left to the timer rather than allowed to claim a verdict.
    if (entry.name !== 'show' && entry.name !== 'standby') return 'unknown';

    this.outstanding.delete(callId);
    clearTimeout(entry.timer);
    // A panel result for `show` or `standby` describes something that has
    // already happened: the screen moved, or the microphone changed. The
    // boundary moving while the answer was in flight does not undo it, and
    // refusing it would either lose the only answer the model will get or
    // claim a move that did happen did not. Content reads never run in the
    // panel, so no out-of-bound content can arrive through this door.
    const incarnationChanged =
      this.deps.callId !== undefined && (this.deps.callId() ?? '') !== entry.incarnation;
    if (incarnationChanged || (this.deps.stillCurrent !== undefined && !this.deps.stillCurrent())) {
      this.markAnswered(callId);
      return 'unknown';
    }
    this.markAnswered(callId);

    const epochMoved =
      this.deps.scopeEpoch !== undefined && this.deps.scopeEpoch() !== entry.epoch;
    let answer: ToolOutput;
    if (entry.name === 'show' && epochMoved) {
      // The move may have happened, and saying it did not would be false. The
      // name it moved to is no longer this call's to repeat: the boundary that
      // made it reachable is gone. Report the fact, not the detail.
      answer = output.ok
        ? ok('The screen moved before the window changed what this call can reach. I will not repeat where.')
        : fail('The window changed what this call can reach before I could confirm the screen.');
    } else {
      answer = coercePanelOutput(output);
    }
    await this.send(entry.callId, answer);
    this.transcript(doneLine(entry.name, answer, this.now() - entry.startedAt), entry.callId);
    return 'accepted';
  }

  /**
   * A `show` that is still outstanding when the boundary moves is not answered
   * here: the window holds the record, and its result is the truthful one. If
   * the record never ran, the window says so; if it ran, it says what happened.
   */

  /** The one dispatcher. Returns `null` when the panel owes the answer. */
  private async run(
    tool: ToolName,
    callId: string,
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput | null> {
    switch (tool) {
      case 'start_work':
        return this.startWork(args, epoch, effect);
      case 'tell':
        return this.tell(args, epoch, effect);
      case 'answer':
        return this.answerQuestion(args, epoch, effect);
      case 'permission':
        return this.permission(args, epoch, effect);
      case 'turn':
        return this.turn(args, epoch, effect);
      case 'read_reply':
        return this.readReply(args, epoch);
      case 'show':
        return this.show(callId, args, this.now());
      case 'cost':
        return this.cost();
      case 'standby':
        return this.standby(callId, args, this.now());
    }
  }

  // --- the eight that run here ---------------------------------------------

  /**
   * `start_work` → `host.sessions.start`.
   *
   * `sessions.start` has no worktree field (`service-host.d.ts:110-127`), so
   * the worktree is the service's own work: `.worktrees/<name>` and a branch of
   * the same name, the convention this repository already uses. A project that
   * is not a git checkout is not refused — the session starts in the root and
   * the developer is told so in the same breath.
   */
  private async startWork(
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    const task = asString(args.task);

    // A new session is a new thing outside the one session this call may
    // reach. Starting it from session scope would be the call widening itself,
    // so it is refused and the person is told which choice would allow it.
    const scope = this.deps.scope();
    if (scope.mode === 'session') {
      return fail(
        'This call is scoped to the session you have open, so I cannot start a new one. Choose Project or Workspace in the window if you want me to start work.',
      );
    }

    const directory = this.deps.directory() ?? scope.directory;
    if (!directory) return fail('No project is open, so there is nowhere to start work.');

    // The last point before a possible side effect. Worktree creation and the
    // host start both need the boundary this call still holds; if the window
    // moved it, nothing is created.
    if (!this.current(epoch)) return staleNotAttempted();

    // Before any worktree exists: a refused start that had already made one
    // would leave the next attempt blaming a worktree nobody asked for.
    const refusal = this.promptRefusal('start_work');
    if (refusal) return fail(refusal);

    const askedWorktree = asString(args.worktree);
    let target = directory;
    let worktree: string | null = null;
    let note = '';

    if (askedWorktree) {
      const branch = sanitizeBranchName(askedWorktree);
      const made = await this.worktree.add(directory, branch);
      if (made.kind === 'bad-name') {
        return fail(`"${clip(branch, 40)}" is not a worktree name I can use; try something like fix-auth.`);
      }
      if (made.kind === 'dir-exists') {
        return fail(`There is already a worktree folder called "${branch}".`);
      }
      if (made.kind === 'branch-exists') {
        return fail(`There is already a branch called "${branch}", so I did not make a second one.`);
      }
      if (made.kind === 'not-repo') {
        note = ' This project is not a git checkout, so it started in the root instead.';
      } else if (made.kind === 'failed') {
        return fail(`I could not make the worktree: ${made.message}`);
      } else {
        worktree = branch;
        target = made.directory;
      }
    }

    const title = worktree ? `Voice: ${worktree}` : `Voice: ${clip(task, 40)}`;
    // `addWorktree` is a real await; the window can narrow while git runs. No
    // session is started on a boundary the call no longer holds.
    //
    // A worktree that already exists is preserved, never removed here. It was
    // made for a project this call may no longer reach; deleting it, and
    // force-deleting its branch, is an owner decision, not a settlement. The
    // sentence says what is pending without naming the caller's content.
    if (!this.current(epoch)) {
      if (!worktree) return staleNotAttempted();
      effect.settled = true;
      return fail(
        'The window changed what this call can reach, so I did not start the session. The worktree I had just made is still on disk and needs cleaning up.',
      );
    }
    this.spendPrompt('start_work');
    // The last point before the side effect. Nothing awaits between here and
    // the host call, but the check is what makes that ordering a guarantee.
    if (!this.current(epoch)) return staleNotAttempted();
    effect.dispatched = true;
    try {
      const started = await this.deps.host.sessions.start({ prompt: task, directory: target, title });
      // The host's reply is the truth about where it started. Speaking the
      // local `target` would let the service claim a worktree the session is
      // not in while the roster records the real directory — the worst pair.
      const actual =
        typeof started.directory === 'string' && started.directory !== '' ? started.directory : target;
      const session = supervision.register({
        id: started.sessionId,
        title: worktree ?? clip(task, 60),
        directory: actual,
      });
      const asked = worktree ? `worktree ${worktree}` : 'the project root';
      const moved = actual !== target ? ` It is not in the ${asked} you asked for.` : '';
      const where = actual === target ? asked : clip(actual, 120);
      return ok(`Started "${clip(task, 60)}" in ${where}.${moved}${note}`, {
        session: session.title,
        worktree,
        directory: session.directory,
      });
    } catch (error) {
      const reason = this.hostFailure(error, 'I could not start that session.');
      if (!worktree) return fail(reason);
      // If the boundary moved while the host was answering, neither the
      // session's outcome nor the worktree is ours to settle under the new
      // scope. Preserve the worktree and say only that cleanup is pending.
      if (!this.current(epoch)) {
        effect.settled = true;
        return fail(
          'The window changed what this call can reach while I was starting that session, so I cannot confirm whether it started. The worktree I had just made is still on disk and needs cleaning up.',
        );
      }
      // Cleanup is still inside the boundary that allowed the worktree. A git
      // refusal must not become an exception that hides the pending folder.
      const cleaned = await this.worktree.remove(directory, worktree).catch(() => false);
      return fail(
        cleaned
          ? `${reason} I removed the worktree "${worktree}" and its branch, so nothing was left behind.`
          : `${reason} The worktree "${worktree}" is still on disk; remove it before trying again.`,
      );
    }
  }

  /** `tell` → `host.sessions.send`. One behaviour: it goes out now. */
  private async tell(
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    const reference = asString(args.session);

    const resolved = supervision.resolve(reference, this.deps.scope());
    const refusal = resolutionFailure(resolved, reference);
    if (refusal) return refusal;

    const message = asString(args.message);

    const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;
    if (!this.current(epoch)) return staleNotAttempted();
    const refusalBudget = this.takePromptSlot('tell');
    if (refusalBudget) return fail(refusalBudget);
    effect.dispatched = true;
    try {
      await this.deps.host.sessions.send(session.id, message);
      return ok(`Sent to "${session.title}".`, { session: session.title });
    } catch (error) {
      return fail(this.hostFailure(error, `OpenChamber would not take a message for "${session.title}".`));
    }
  }

  /**
   * `answer` → `sessions.answerForm`, or `sessions.send` when the session is
   * showing a page (the host cannot answer a page — `GUEST_SERVICES.md:201`).
   *
   * The question, its field keys and its option values are known here because
   * the `question-asked` event carried them; the developer's spoken answers are
   * positional, one per question, in the order they were read out.
   */
  private async answerQuestion(
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    const reference = asString(args.session);

    const resolved = supervision.resolve(reference, this.deps.scope());
    const refusal = resolutionFailure(resolved, reference);
    if (refusal) return refusal;
    const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;

    const answers = asStringArray(args.answers);
    const note = asString(args.note);
    const pending = session.pendingForm;

    if (!pending) {
      return fail(`"${session.title}" is not waiting on anything now; it may have been answered in the app.`);
    }

    if (pending.kind === 'page') {
      const words = note || answers.join('; ');
      if (!words) return fail(`"${session.title}" is showing a page; tell me what to send instead.`);
      return this.sendInstead(session, words, epoch, effect);
    }

    if (note && answers.length === 0) {
      if (!this.current(epoch)) return staleNotAttempted();
      effect.dispatched = true;
      try {
        await this.deps.host.sessions.answerForm(session.id, pending.id, null, note);
        supervision.clearPending(session.id);
        return ok(`Dismissed the question for "${session.title}" with your note.`, {
          session: session.title,
        });
      } catch (error) {
        return fail(this.hostFailure(error, `I could not dismiss that question for "${session.title}".`));
      }
    }

    if (answers.length === 0) {
      const count = pending.fields.filter((field) => isAsked(field, {})).length;
      const what = count === 1 ? 'one question' : `${count} questions`;
      return fail(`"${session.title}" is waiting on ${what}; tell me your answer.`);
    }

    const values: Record<string, string | number | boolean | string[]> = {};
    let answered = 0;
    let rejected: string | null = null;

    pending.fields.forEach((field, index) => {
      const raw = answers[index];
      if (raw === undefined || raw === '') return;
      // The SDK drops a value sent for a field whose `when` conditions do not
      // hold (`session-events.d.ts:99-105`). Asking for one deadlocks a form
      // the developer can never answer by voice.
      if (!isAsked(field, values)) return;
      // A link cannot be answered from a service, so it is never demanded.
      if (field.type === 'external') return;
      const mapped = mapAnswer(field, raw);
      if (!mapped.ok) {
        rejected = rejected ?? mapped.refusal;
        return;
      }
      values[field.key] = mapped.value;
      answered += 1;
    });

    if (rejected) return fail(rejected);

    const missing = pending.fields.find(
      (field) =>
        field.required && field.type !== 'external' && isAsked(field, values) && !(field.key in values),
    );
    if (missing) {
      return fail(`It still needs an answer for "${clip(missing.title, 60)}".`);
    }

    if (!this.current(epoch)) return staleNotAttempted();
    effect.dispatched = true;
    try {
      await this.deps.host.sessions.answerForm(session.id, pending.id, values);
      supervision.clearPending(session.id);
      const counted = answered === 1 ? 'question' : 'questions';
      return ok(`Answered ${answered} ${counted} for "${session.title}"; it is continuing.`, {
        session: session.title,
        answered,
      });
    } catch (error) {
      return fail(this.hostFailure(error, `I could not answer "${session.title}".`));
    }
  }

  /** `permission` → `host.sessions.answerPermission`, once only. */
  private async permission(
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    const reference = asString(args.session);

    const resolved = supervision.resolve(reference, this.deps.scope());
    const refusal = resolutionFailure(resolved, reference);
    if (refusal) return refusal;
    const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;

    const decision = asString(args.decision).toLowerCase();

    const pending = session.pendingPermission;
    if (!pending) {
      return fail(`"${session.title}" is not asking for anything; it may have been answered elsewhere.`);
    }

    const reason = asString(args.reason);
    if (!this.current(epoch)) return staleNotAttempted();
    effect.dispatched = true;
    try {
      await this.deps.host.sessions.answerPermission(
        session.id,
        pending.requestId,
        decision === 'allow' ? { decision: 'allow' } : { decision: 'deny', ...(reason ? { message: reason } : {}) },
      );
      supervision.clearPending(session.id);
      const what = clip(pending.action, 60);
      return ok(
        decision === 'allow' ? `Allowed once: ${what} in "${session.title}".` : `Denied ${what} in "${session.title}".`,
        { session: session.title, decision },
      );
    } catch (error) {
      if (isNotFound(error)) {
        // The host refused: the decision was already taken, so this call
        // changed nothing. A boundary that moves before the answer is phrased
        // must not turn that into an unknown.
        effect.nonAction = 'already-answered';
        return fail('Someone already answered that one.');
      }
      return fail(this.hostFailure(error, `I could not answer that permission for "${session.title}".`));
    }
  }

  /** `turn` → `sessions.stop` / `sessions.retry`, guarded by the last event. */
  private async turn(
    args: Record<string, unknown>,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    const reference = asString(args.session);

    const resolved = supervision.resolve(reference, this.deps.scope());
    const refusal = resolutionFailure(resolved, reference);
    if (refusal) return refusal;
    const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;

    const action = asString(args.action).toLowerCase();
    if (action === 'stop') {
      if (!this.current(epoch)) return staleNotAttempted();
      effect.dispatched = true;
      try {
        const stopped = await this.deps.host.sessions.stop(session.id);
        // A host that found nothing running has done nothing, and said so.
        if (!stopped.stopped) effect.nonAction = 'nothing-running';
        return ok(stopped.stopped ? `Stopped "${session.title}".` : `Nothing was running in "${session.title}".`, {
          session: session.title,
        });
      } catch (error) {
        return fail(this.hostFailure(error, `I could not stop "${session.title}".`));
      }
    }

    if (action !== 'retry') return fail('Say stop or retry.');

    if (session.lastEvent !== 'turn-failed') {
      return fail(`The last run in "${session.title}" did not fail, so there is nothing to retry.`);
    }
    if (session.activity === 'busy') {
      return fail(`"${session.title}" is running now, so there is nothing to retry.`);
    }
    const last = this.lastRetryAt.get(session.id) ?? 0;
    if (this.now() - last < RETRY_COOLDOWN_MS) {
      return fail('I already retried that one; give it a moment.');
    }

    if (!this.current(epoch)) return staleNotAttempted();
    const refusalBudget = this.takePromptSlot('turn');
    if (refusalBudget) return fail(refusalBudget);
    effect.dispatched = true;
    try {
      await this.deps.host.sessions.retry(session.id);
      this.lastRetryAt.set(session.id, this.now());
      return ok(`Retrying "${session.title}".`, { session: session.title });
    } catch (error) {
      return fail(this.hostFailure(error, `I could not retry "${session.title}".`));
    }
  }

  /** `read_reply` → `host.sessions.lastReply`, or the open session when unnamed. */
  private async readReply(args: Record<string, unknown>, epoch: number): Promise<ToolOutput> {
    const reference = asString(args.session);
    if (asString(args.purpose).toLowerCase() === 'activity') {
      return this.readActivity(reference, epoch);
    }
    if (reference === '') return this.readOwnSession();

    const resolved = supervision.resolve(reference, this.deps.scope());
    const refusal = resolutionFailure(resolved, reference);
    if (refusal) return refusal;
    const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;

    try {
      const answer = await this.deps.host.sessions.lastReply(session.id);
      if (answer.reply === null || answer.reply.trim() === '') {
        // The host has no answer to give, which is not proof the session never
        // answered. Say only what is known: no answer is available here.
        return ok(`I do not have an answer from "${session.title}".`, { session: session.title });
      }
      const truncated = answer.reply.length > SAY_MAX_CHARS;
      return ok(clip(answer.reply, SAY_MAX_CHARS), { session: session.title, truncated });
    } catch (error) {
      if (isNotGranted(error)) return fail('I am not allowed to read replies on this installation.');
      return fail(this.hostFailure(error, `I could not read "${session.title}"'s reply.`));
    }
  }

  /**
   * `read_reply` with an explicit activity purpose: what the service was last
   * told a session is doing, never a reply body.
   *
   * A named session resolves inside the call's scope exactly as a reply read
   * does. With no name, Session scope reports the one confirmed id (asking the
   * host about that id alone when the roster is cold), and Project or Workspace
   * reports the scoped roster. The roster read is synchronous, so there is no
   * host await to race; the one host path re-checks the boundary afterwards.
   *
   * Idle sessions are not active. An empty roster is unknown, never "none":
   * the push stream is not a replayable log, and no list call exists.
   */
  private async readActivity(reference: string, epoch: number): Promise<ToolOutput> {
    if (!this.current(epoch)) return staleScopeFailure();
    const scope = this.deps.scope();

    if (reference !== '') {
      const resolved = supervision.resolve(reference, scope);
      // An activity answer never speaks a folder or a path, so an ambiguous
      // name is separated the same way the overview separates it: by a short
      // id, not by where the session runs.
      const refusal = resolutionFailure(resolved, reference, activityLabel);
      if (refusal) return refusal;
      const session = (resolved as { kind: 'one'; session: SupervisionSession }).session;
      const label = activityLabel(session, supervision.roster(scope));
      const status = spokenStatus(session.activity);
      return ok(`The last I was told: ${label} is ${status}.`, {
        session: session.title,
        status,
      });
    }

    if (scope.mode === 'session') {
      if (scope.sessionId === null || scope.sessionId === '') {
        return fail(
          'Say which session you mean. This window has no session open, and this call can reach no session until it has one.',
        );
      }

      const sessionId = scope.sessionId;
      const known = supervision.get(sessionId);
      if (known) {
        const label = activityLabel(known, [known]);
        const status = spokenStatus(known.activity);
        return ok(`The last I was told: ${label} is ${status}.`, {
          session: known.title,
          status,
        });
      }

      // A cold roster is not proof of idleness. The confirmed id may be asked
      // of the host once; no neighbour and no reply is read.
      const atEpoch = this.deps.scopeEpoch?.() ?? null;
      const stillMine = (): boolean => {
        if (this.deps.stillCurrent !== undefined && !this.deps.stillCurrent()) return false;
        if (atEpoch !== null && (this.deps.scopeEpoch?.() ?? atEpoch) !== atEpoch) return false;
        const now = this.deps.scope();
        return now.mode === 'session' && now.sessionId === sessionId;
      };
      let activity: string;
      try {
        const answer = await this.deps.host.sessions.status(sessionId);
        activity = answer.status;
      } catch (error) {
        if (isNotGranted(error)) return fail('I am not allowed to read sessions on this installation.');
        return fail(this.hostFailure(error, 'I could not read the session this window has open.'));
      }
      if (!stillMine()) {
        return fail('The window changed before I could read it, so I did not read that session.');
      }
      const status = spokenStatus(activity);
      return ok(`This session is ${status}.`, { session: 'this session', status });
    }

    if (scope.mode === 'project' && (scope.directory === null || scope.directory === '')) {
      return fail('No project is open, so I cannot tell you what is active.');
    }

    const roster = supervision.roster(scope);
    if (roster.length === 0) {
      return ok('I have not been told of any sessions here, so I cannot tell you whether any are active.');
    }

    const active = roster.filter((session) => isActiveActivity(session.activity));
    const where = scope.mode === 'project' ? 'in this project' : 'across the workspace';
    if (active.length === 0) {
      return ok(
        roster.length === 1
          ? `The last I was told of 1 session ${where}: it is not working or blocked.`
          : `The last I was told of ${roster.length} sessions ${where}: none of them are working or blocked.`,
        { active: 0 },
      );
    }

    const prefix = `The last I was told of ${active.length} ${
      active.length === 1 ? 'session' : 'sessions'
    } ${where} working or blocked: `;
    const entries = active.map(
      (session) => `${activityLabel(session, roster)} is ${spokenStatus(session.activity)}`,
    );
    const shown: string[] = [];
    for (const entry of entries) {
      const candidate = [...shown, entry];
      const remaining = entries.length - candidate.length;
      const tail = remaining > 0 ? `, and ${remaining} more` : '';
      if (prefix.length + joinSpoken(candidate).length + tail.length + 1 > SAY_MAX_CHARS) break;
      shown.push(entry);
    }
    if (shown.length === 0) shown.push(entries[0]);
    const remainder = entries.length - shown.length;
    const tail = remainder > 0 ? `, and ${remainder} more` : '';
    return ok(`${prefix}${joinSpoken(shown)}${tail}.`, { active: active.length });
  }

  /**
   * `read_reply` with no name: the one session this call is attached to.
   *
   * Identity is the confirmed scope id, never a title: a title is a label the
   * roster may not have after a restart. A cold roster is read straight from
   * the host for that one id — no roster poll, no widening, no neighbour.
   *
   * The boundary is re-checked after the host answers, because a read can
   * outlive the window it was asked in. Refusing is the only safe answer then:
   * the content belongs to a session this call may no longer reach.
   */
  private async readOwnSession(): Promise<ToolOutput> {
    const scope = this.deps.scope();
    if (scope.mode !== 'session' || scope.sessionId === null || scope.sessionId === '') {
      // A session-scoped call with no session reaches nothing. Saying it
      // reaches "this workspace" would claim access the scope does not give.
      if (scope.mode === 'session') {
        return fail(
          'Say which session you mean. This window has no session open, and this call can reach no session until it has one.',
        );
      }
      const reach = scope.mode === 'project' ? 'this project' : 'this workspace';
      return fail(
        `Say which session you mean. With no name I can only read the session this window has open, and this call can reach ${reach}.`,
      );
    }

    const sessionId = scope.sessionId;
    const epoch = this.deps.scopeEpoch?.() ?? null;
    const stillMine = (): boolean => {
      if (this.deps.stillCurrent !== undefined && !this.deps.stillCurrent()) return false;
      if (epoch !== null && (this.deps.scopeEpoch?.() ?? epoch) !== epoch) return false;
      const now = this.deps.scope();
      return now.mode === 'session' && now.sessionId === sessionId;
    };

    const known = supervision.get(sessionId);
    const label: string | null = known?.title ?? null;
    let activity: string = known?.activity ?? 'unknown';
    let reply: string | null = known?.lastReply ?? null;
    let replyAt: number | null = known?.lastReplyAt ?? null;

    // A cache with no answer is not evidence the session never answered: after
    // a restart the roster may hold only `session-created` or `turn-started`,
    // while the host still has the earlier reply. Ask the host for the one
    // confirmed id, and never for anything else.
    //
    // The host reply carries no time. A time is spoken only when the event
    // itself supplied both the same answer and its `at`; a host-only answer is
    // not dated rather than dated by receipt.
    if (reply === null || reply.trim() === '') {
      try {
        const status = await this.deps.host.sessions.status(sessionId);
        const last = await this.deps.host.sessions.lastReply(sessionId);
        activity = status.status;
        reply = last.reply;
        replyAt = null;
      } catch (error) {
        if (isNotGranted(error)) return fail('I am not allowed to read sessions on this installation.');
        return fail(this.hostFailure(error, 'I could not read the session this window has open.'));
      }
    }

    // The window may have moved while the host was answering.
    if (!stillMine()) {
      return fail('The window changed before I could read it, so I did not read that session.');
    }

    const name = label === null ? 'This session' : `"${label}"`;
    const status = spokenStatus(activity);
    if (reply === null || reply.trim() === '') {
      return ok(`${name} is ${status}. I do not have an answer from it.`, {
        session: label ?? 'this session',
        status,
      });
    }

    const truncated = reply.length > SAY_MAX_CHARS;
    const when = replyAt === null ? '' : `, ${spokenWhen(replyAt, this.now())}`;
    return ok(`${name} is ${status}. Its last answer${when}: ${clip(reply, SAY_MAX_CHARS)}`, {
      session: label ?? 'this session',
      status,
      ...(replyAt === null ? {} : { at: replyAt }),
      truncated,
    });
  }

  /**
   * `cost` — what the live call has cost, and nothing it cannot stand behind.
   *
   * The three adapters report three different things under the same field
   * (`service/providers/types.ts` `CallUsage.costUsd`):
   *
   *   - `gemini-live` computes an estimate from published list prices
   *     (`gemini.ts:1036`, `estimateCost` at `1324`), so the figure is real
   *     once it has tokens. Before that, it is unknown, not free.
   *   - `openai-realtime` returns `costUsd: 0` unconditionally
   *     (`openai.ts:724-732`): the provider does not price the call at all.
   *   - `composed` reports the ASR and TTS legs only; its own comment forbids
   *     presenting that as the call's cost (`composed/index.ts`, usageSnapshot).
   *
   * A zero with a non-zero duration is therefore never spoken as "nothing".
   * The coding sessions' cost has no host call in this SDK
   * (`service-host.d.ts:174-267` has no session list), so that half is said
   * once instead of invented.
   */
  private async cost(): Promise<ToolOutput> {
    const provider = this.deps.provider();
    if (!provider) return ok('No call is running, so there is nothing to cost here.');

    const usage = provider.getUsage();
    const minutes = Math.max(0, Math.round(usage.durationMs / 60_000));
    const over = `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    const tail = 'I cannot see the coding sessions from here.';
    const data: Record<string, JsonValue> = {
      costUsd: usage.costUsd,
      minutes,
      totalTokens: usage.totalTokens,
      priced: provider.id !== 'openai-realtime',
    };

    if (provider.id === 'openai-realtime') {
      return ok(
        `This call has run ${over}. This provider does not price the call, so I cannot tell you what it has cost. ${tail}`,
        data,
      );
    }

    if (provider.id === 'composed') {
      const speech =
        usage.costUsd > 0
          ? `The only figure I have is speech, about ${spokenMoney(usage.costUsd)}`
          : 'I have no speech price yet';
      return ok(
        `This call has run ${over}. ${speech}; the language model's tokens are not priced here. ${tail}`,
        data,
      );
    }

    if (usage.costUsd > 0) {
      return ok(`This call is ${spokenMoney(usage.costUsd)} over ${over}. ${tail}`, data);
    }
    return ok(`This call has run ${over}, and I do not have a price for it yet. ${tail}`, data);
  }

  // --- the two that need the panel -----------------------------------------

  /**
   * `show` — §5.2, step for step.
   *
   * The service resolves the spoken name; the panel only calls
   * `host.openSession(resolved.sessionId)`. No lease, no session, or an
   * ambiguous name is answered here, and then **no** `tool_call` is emitted:
   * a record the panel cannot act on is noise the model would have to explain.
   */
  private async show(callId: string, args: Record<string, unknown>, startedAt: number): Promise<ToolOutput | null> {
    const reference = asString(args.session);

    const resolved = supervision.resolve(reference, this.deps.scope());
    if (resolved.kind === 'none') {
      return fail(`I cannot find a session called "${clip(reference, 60)}".`);
    }
    if (resolved.kind === 'ambiguous') {
      return fail(`I can see ${nameList(resolved.candidates)}. Which one?`);
    }

    if (!this.panelIsThere()) return fail(PANEL_MISSING_SAY);

    const session = resolved.session;
    this.strand(callId, 'show', startedAt, {
      type: 'tool_call',
      callId,
      name: 'show',
      args,
      executor: 'panel',
      resolved: { sessionId: session.id, title: session.title },
    });
    return null;
  }

  /**
   * `standby` — the microphone gate. The panel closes the mic; the service only
   * records the gate and keeps the call open (§7.5).
   *
   * The record's frozen `standby` field (`shared/protocol.ts:368`) is the gate
   * the service holds **now**, not the gate the model asked for: the panel owns
   * the gate and the request itself already travels in `args`. Building the
   * record from `args.on` made the panel invert a request it had honoured —
   * the D1 seam bug this wave fixed.
   */
  private async standby(callId: string, args: Record<string, unknown>, startedAt: number): Promise<ToolOutput | null> {
    const on = args.on === true;

    const rawMinutes = args.minutes;
    let deadline: number | null = null;
    if (on && rawMinutes !== undefined && rawMinutes !== null) {
      const minutes = asNumber(rawMinutes);
      deadline = this.now() + minutes * 60_000;
    }

    if (!this.panelIsThere()) {
      return fail('No window is open, so I cannot close the microphone.');
    }

    // The frozen wire shape (`shared/protocol.ts:368`) is the gate the service
    // holds now, not the gate the model asked for: the panel toggles it. The
    // model's request lives in `args`, which the panel reads for `minutes`.
    const current = this.deps.gate?.() ?? { on: 'open' as MicGate, deadline: null };
    this.strand(callId, 'standby', startedAt, {
      type: 'tool_call',
      callId,
      name: 'standby',
      args,
      executor: 'panel',
      resolved: null,
      standby: {
        on: current.on === 'standby',
        deadline: current.on === 'standby' ? current.deadline : null,
      },
    });
    return null;
  }

  // --- shared plumbing -----------------------------------------------------

  /** Emits the `tool_call`, then arms the §5.4 timer. */
  private strand(
    callId: string,
    name: ToolName,
    startedAt: number,
    record: Omit<ToolCallEvent, 'callIncarnation' | 'scopeEpoch' | 'navRevision'>,
  ): void {
    const timer = setTimeout(() => {
      void this.expire(callId);
    }, PANEL_TOOL_TIMEOUT_MS);
    // The service holds the event loop for the call; a timer that outlives a
    // disconnect must not keep a shutting-down process alive.
    if (typeof timer.unref === 'function') timer.unref();

    // The epoch travels with the decision: a panel that has moved to a newer
    // boundary ignores this record instead of acting on the old one.
    const epoch = this.deps.scopeEpoch?.() ?? 1;
    // The position travels too. It is the window's own counter at the moment
    // this decision was made; the panel refuses a move stamped before it
    // navigated, which the epoch cannot express when the reach is unchanged.
    // A missing dependency must not become position 0: zero is a valid
    // position and would authorize a move nobody vouched for. Stamp an
    // impossible one instead, which the panel always refuses.
    const navRevision = this.deps.navRevision?.() ?? -1;
    // The incarnation, not the provider's tool id, tells the window which call
    // this decision belongs to. A redial keeps the same provider tool id
    // space, so the id alone could open a session in the replacement call.
    const callIncarnation = this.deps.callId?.() ?? '';
    const full: ToolCallEvent = {
      ...record,
      scopeEpoch: epoch,
      navRevision,
      callIncarnation,
    };
    this.outstanding.set(callId, {
      callId,
      name,
      startedAt,
      epoch,
      incarnation: callIncarnation,
      timer,
    });
    try {
      this.deps.transport.emitToolCall(full);
    } catch {
      // A transport that cannot queue has already lost the panel; the timer
      // still answers, so the model is never left waiting.
    }
  }

  /** The panel never answered: answer the model, say so on the wire, free the call. */
  private async expire(callId: string): Promise<void> {
    const entry = this.outstanding.get(callId);
    if (!entry) return;

    this.outstanding.delete(callId);
    this.markAnswered(callId);

    const say = silentSay(entry.name);
    const output: ToolOutput = { ok: false, say, data: { code: TOOL_TIMEOUT_CODE } };
    await this.send(entry.callId, output);
    // The record the panel renders. Emitted explicitly, through the required
    // member, so a transport cannot lose it by not looking at `data.code`.
    this.errorRecord({ type: 'error', code: 'TOOL_TIMEOUT', message: say, retryable: true });
    this.transcript(doneLine(entry.name, output, this.now() - entry.startedAt), entry.callId);
  }

  /** The §5.4 `error` record. A transport that refuses must not cost the answer. */
  private errorRecord(record: ToolCallErrorEvent): void {
    try {
      this.deps.transport.emitToolError(record);
    } catch {
      // The downlink is gone; the model already has the `say`.
    }
  }

  /**
   * Claims one prompt from the hour's allowance, or says how long the wait is.
   *
   * Two bounds, because they catch different failures:
   *
   *   - **The hour.** The host shares 60 prompts an hour across every extension
   *     (`server/lib/guests/service-host-api.js`), so this service takes 45 and
   *     keeps 15 of them for `start_work` alone — a run of `tell`s cannot
   *     starve the one tool that starts an agent.
   *   - **The burst.** At most `PROMPT_BATCH_MAX` prompt-spending calls per
   *     model response. A batch of `tell`s is one turn, and one turn must not
   *     empty the hour.
   *
   * `answer`, `permission`, `read_reply`, `show`, `cost` and `standby`
   * never call this: `answerForm`/`answerPermission` cost the host zero prompts
   * (`service-host-api.js`, `mayPrompt` is read only on start/send/retry).
   */
  private takePromptSlot(tool: 'start_work' | 'tell' | 'turn'): string | null {
    const refusal = this.promptRefusal(tool);
    if (refusal) return refusal;
    this.spendPrompt(tool);
    return null;
  }

  /** The bounds, without spending: `start_work` checks before it makes a worktree. */
  private promptRefusal(tool: 'start_work' | 'tell' | 'turn'): string | null {
    const now = this.now();

    if (now - this.batchStartedAt > PROMPT_BATCH_WINDOW_MS) {
      this.batchStartedAt = now;
      this.batchCount = 0;
    }
    if (this.batchCount >= PROMPT_BATCH_MAX) {
      return `I have already sent ${PROMPT_BATCH_MAX} things in this turn. Let me hear the answer, then ask me again.`;
    }

    while (this.spent.length > 0 && now - this.spent[0].at >= PROMPT_WINDOW_MS) this.spent.shift();

    if (tool === 'start_work') {
      const starts = this.spent.filter((entry) => entry.start);
      if (starts.length >= PROMPT_BUDGET_START) {
        const wait = starts[0].at + PROMPT_WINDOW_MS - now;
        return `I have started ${PROMPT_BUDGET_START} agents this hour, which is my limit. I can start another in ${spokenWait(wait)}.`;
      }
    }

    if (this.spent.length >= PROMPT_BUDGET_TOTAL) {
      const wait = this.spent[0].at + PROMPT_WINDOW_MS - now;
      return `I have used all ${PROMPT_BUDGET_TOTAL} of my prompts for this hour. I can send again in ${spokenWait(wait)}.`;
    }

    return null;
  }

  /** Commits the slot, once the call is certain to reach the host. */
  private spendPrompt(tool: 'start_work' | 'tell' | 'turn'): void {
    this.spent.push({ at: this.now(), start: tool === 'start_work' });
    this.batchCount += 1;
  }

  /** Answers the model for a service tool: result, transcript line, nothing else. */
  private async answer(
    call: { callId: string; name: ToolName; args: Record<string, unknown>; startedAt: number },
    output: ToolOutput,
  ): Promise<void> {
    const clamped = clampOutput(output);
    this.markAnswered(call.callId);
    await this.send(call.callId, clamped);
    this.transcript(doneLine(call.name, clamped, this.now() - call.startedAt), call.callId);
  }

  private async send(callId: string, output: ToolOutput): Promise<void> {
    try {
      await this.deps.transport.sendToolResult(callId, output);
    } catch {
      // The adapter is gone; the call is over anyway. Nothing to retry into.
    }
  }

  private transcript(text: string, callId: string): void {
    try {
      this.deps.transport.emitToolTranscript(text, callId);
    } catch {
      // A downlink that refuses a transcript must not cost the tool its result.
    }
  }

  /**
   * True while the boundary this tool was dispatched under still stands.
   *
   * Two things end it: the window moved the scope (epoch moves), or the call
   * that asked was replaced or hung up (this executor no longer owns a live
   * context). Both must be checked *after* the await, because a host read can
   * resolve into a call that no longer exists.
   */
  private current(epoch: number): boolean {
    if ((this.deps.scopeEpoch?.() ?? 0) !== epoch) return false;
    if (!(this.deps.stillCurrent?.() ?? true)) return false;
    return true;
  }

  private panelIsThere(): boolean {
    try {
      return this.deps.transport.panelAvailable() === true;
    } catch {
      return false;
    }
  }

  private markAnswered(callId: string): void {
    if (this.answered.has(callId)) return;
    this.answered.add(callId);
    this.answeredOrder.push(callId);
    while (this.answeredOrder.length > ANSWERED_MEMORY) {
      const oldest = this.answeredOrder.shift();
      if (oldest) this.answered.delete(oldest);
    }
  }

  /** `sessions.send` for a session showing a page the host cannot answer. */
  private async sendInstead(
    session: SupervisionSession,
    words: string,
    epoch: number,
    effect: EffectTrace,
  ): Promise<ToolOutput> {
    if (!this.current(epoch)) return staleNotAttempted();
    effect.dispatched = true;
    try {
      await this.deps.host.sessions.send(session.id, words);
      supervision.clearPending(session.id);
      return ok('It was showing a page, so I sent your words to it instead.', { session: session.title });
    } catch (error) {
      return fail(this.hostFailure(error, `I could not send that to "${session.title}".`));
    }
  }

  /**
   * A host refusal, said once, without a stack trace and without a secret.
   *
   * G8: the host names its own calls in its refusals — "OpenChamber answered
   * `sessions.start` with an unexpected shape" — and the developer has never
   * heard of a method on a route. So the sentence they hear is `fallback`, and
   * the host's own detail goes to the log beside the code and status, where an
   * operator can still read it. Nothing is dropped; only the audience changes.
   */
  private hostFailure(error: unknown, fallback: string): string {
    const code = errorCode(error);
    const status = statusOf(error);
    const message = errorMessage(error);

    if (message !== '') {
      this.log.warn('tool.host_failure', { code, status, message });
    }

    // The real host codes (`server/lib/guests/service-host-api.js`): a spent
    // budget is 429 `TOO_MANY_PROMPTS`; a switched-off integration is
    // `DISABLED`. Neither `PAUSED` nor `FORBIDDEN` exists on this surface.
    if (code === 'TOO_MANY_PROMPTS' || status === 429) {
      return 'OpenChamber is limiting prompts right now: it allows sixty an hour across every extension. Try again in a few minutes.';
    }
    if (code === 'RATE_LIMITED') {
      return 'OpenChamber is rate limiting that call. Try again in a few seconds.';
    }
    if (code === 'DISABLED') {
      return 'Sending prompts is turned off for ChamberVoice in OpenChamber right now.';
    }
    if (code === 'NOT_GRANTED' || code === 'DENIED') {
      return 'ChamberVoice is not allowed to do that on this installation.';
    }
    if (code === 'NO_MODEL' || code === 'no-model') {
      return 'No model is chosen for that session, so OpenChamber would not start it.';
    }
    return fallback;
  }
}

// --- arguments, results, and the words they become ------------------------

function ok(say: string, data?: Record<string, JsonValue>): ToolOutput {
  const output: ToolOutput = { ok: true, say: clip(say, SAY_MAX_CHARS) };
  if (data) output.data = data;
  return output;
}

function fail(say: string): ToolOutput {
  return { ok: false, say: clip(say, SAY_MAX_CHARS) };
}

/**
 * The answer for a read whose result arrived after the boundary that allowed it
 * was gone. It says what happened without repeating the stale content, so the
 * model can retry under the scope it now holds.
 */
function staleScopeFailure(): ToolOutput {
  return fail('The window changed what this call can reach, so I left that out.');
}

/** An action the boundary moved before anything reached the host. */
function staleNotAttempted(): ToolOutput {
  return fail('The window changed what this call can reach, so I did not do that.');
}

/**
 * What the model hears when an action's result outlived its boundary.
 *
 * The three cases are not interchangeable. A read is content and is dropped. An
 * action the host already executed is not a failure: reporting one would invite
 * a second send. An action dispatched without a confirmed reply is neither a
 * success nor a safe retry. None of these sentences repeats what the tool was
 * about, so stale content cannot reach the provider.
 */
function staleSettlement(tool: ToolName, output: ToolOutput, effect: EffectTrace): ToolOutput {
  if (!ACTION_TOOLS.has(tool)) return staleScopeFailure();
  if (!effect.dispatched) return staleNotAttempted();
  // The host answered, and its answer was that nothing was done. That is a
  // fact, not an unknown: the model hears the non-action and is not invited to
  // repeat it. No title, argument or content travels with it.
  if (effect.nonAction === 'already-answered') {
    return fail(
      'The window changed what this call can reach. That permission was already answered, so I did not answer it.',
    );
  }
  if (effect.nonAction === 'nothing-running') {
    return fail(
      'The window changed what this call can reach. Nothing was running, so I did not stop anything.',
    );
  }
  if (output.ok) {
    return ok('That went through before the window changed what this call can reach. I will not repeat its details.');
  }
  return fail(
    'I sent that just as the window changed what this call can reach, so I cannot confirm whether the host acted on it.',
  );
}

/**
 * Defensive bounds on any result this file produces: a spoken line never
 * exceeds the §5.3 budget, and `data` never exceeds its serialized one.
 */
function clampOutput(output: ToolOutput): ToolOutput {
  const say = clip(typeof output.say === 'string' ? output.say : '', SAY_MAX_CHARS);
  const clamped: ToolOutput = { ok: output.ok === true, say };
  if (output.data && typeof output.data === 'object') {
    const serialized = safeJson(output.data);
    if (serialized.length <= DATA_MAX_CHARS) {
      clamped.data = output.data;
    } else {
      clamped.data = { truncated: true };
    }
  }
  return clamped;
}

/**
 * A panel's answer, made safe to forward. C1 validates a `tool_result` against
 * §5.3 before it reaches here; this is the second bound, so a transport that
 * skipped a check cannot put a 4 000-character `say` into the model's context
 * or a missing field into the adapter.
 */
function coercePanelOutput(output: ToolOutput): ToolOutput {
  const record: Record<string, unknown> = isRecord(output) ? output : {};
  const said = typeof record.say === 'string' ? record.say.trim() : '';
  const say = said !== '' ? clip(said, SAY_MAX_CHARS) : 'The window answered without saying anything.';
  const coerced: ToolOutput = { ok: record.ok === true, say };
  if (isRecord(record.data)) {
    const serialized = safeJson(record.data);
    coerced.data = serialized.length <= DATA_MAX_CHARS ? (record.data as Record<string, JsonValue>) : { truncated: true };
  }
  return coerced;
}

/**
 * What the declaration promises, checked before the tool runs.
 *
 * These are the sentences the per-tool paths already speak, in one place: a
 * model that omits a required field, invents an enum value or sends `answers`
 * and `note` together hears the same short line it would have heard later, and
 * nothing reaches the host first.
 */
function argumentProblem(tool: ToolName, args: Record<string, unknown>): string | null {
  const has = (key: string): boolean => asString(args[key]) !== '';
  switch (tool) {
    case 'start_work':
      return has('task') ? null : 'Tell me what the agent should do.';
    case 'tell':
      if (!has('session')) return 'Which session should I tell?';
      return has('message') ? null : 'Tell me what to say to it.';
    case 'answer': {
      if (!has('session')) return 'Which session is waiting?';
      if (asStringArray(args.answers).length > 0 && asString(args.note) !== '') {
        return 'Send the answers or a note, not both.';
      }
      return null;
    }
    case 'permission': {
      if (!has('session')) return 'Which session is asking?';
      const decision = asString(args.decision).toLowerCase();
      if (decision === 'always' || decision === 'always allow' || decision === 'permanent') {
        return 'Only a click in OpenChamber makes that permanent; I can allow it this once.';
      }
      return decision === 'allow' || decision === 'deny' ? null : 'Say allow or deny.';
    }
    case 'turn': {
      if (!has('session')) return 'Which session?';
      const action = asString(args.action).toLowerCase();
      return action === 'stop' || action === 'retry' ? null : 'Say stop or retry.';
    }
    case 'read_reply': {
      const raw = args.purpose;
      // A present purpose that is not a string is not the default reply: it is
      // a shape the declaration does not allow, so it is refused like any other
      // unknown purpose. `undefined` and `null` mean the optional field was
      // simply left out.
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        return 'Say reply or activity.';
      }
      const purpose = asString(raw).toLowerCase();
      return purpose === '' || purpose === 'reply' || purpose === 'activity'
        ? null
        : 'Say reply or activity.';
    }
    case 'show':
      return has('session') ? null : 'Which session should I show?';
    case 'cost':
      return null;
    case 'standby': {
      if (typeof args.on !== 'boolean') return 'Say whether to go quiet or to listen again.';
      if (args.on && args.minutes !== undefined && args.minutes !== null) {
        const minutes = asNumber(args.minutes);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
          return 'I can stay quiet for between one and one hundred and eighty minutes.';
        }
      }
      return null;
    }
  }
}

function resolutionFailure(
  resolved: Resolution,
  reference: string,
  labeler: (session: SupervisionSession, peers: SupervisionSession[]) => string = sessionLabel,
): ToolOutput | null {
  if (resolved.kind === 'one') return null;
  if (resolved.kind === 'none') {
    return fail(`I cannot find a session called "${clip(reference, 60)}".`);
  }
  return fail(`I can see ${nameList(resolved.candidates, labeler)}. Which one?`);
}

function nameList(
  candidates: SupervisionSession[],
  labeler: (session: SupervisionSession, peers: SupervisionSession[]) => string = sessionLabel,
): string {
  const labels = candidates.map((session) => labeler(session, candidates));
  const shown = labels.slice(0, 3);
  const rest = labels.length - shown.length;
  const more = rest > 0 ? `, and ${rest} more` : '';
  if (shown.length <= 1) return shown[0] ?? 'nothing';
  if (shown.length === 2) return `${shown[0]} or ${shown[1]}${more}`;
  return `${shown[0]}, ${shown[1]} or ${shown[2]}${more}`;
}

/** Working or blocked. Idle and an unknown state are not activity. */
function isActiveActivity(activity: string): boolean {
  return activity === 'busy' || activity === 'waiting-question' || activity === 'waiting-permission';
}

/**
 * A name for an activity answer. Two sessions with the same title are told
 * apart by a short id, never by a folder: an activity answer carries no path
 * or directory segment.
 */
function activityLabel(session: SupervisionSession, peers: SupervisionSession[]): string {
  const normal = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');
  const sameTitle = peers.filter((peer) => normal(peer.title) === normal(session.title));
  if (sameTitle.length <= 1) return `"${session.title}"`;
  const compact = session.id.replace(/[^A-Za-z0-9]/g, '');
  return `"${session.title}" ending ${compact.slice(-4) || session.id.slice(-4)}`;
}

/** A spoken list: "a", "a and b", "a, b and c". */
function joinSpoken(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * What the roster or the host calls an activity, as a statement about what the
 * session is doing now — never about what its task means or whether it
 * succeeded.
 *
 * `idle` is not "done": a turn can end in failure, and a session can be idle
 * before it starts. The host's bare `waiting` does not say what it waits on, so
 * it is not widened into "waiting on you"; only the event-derived states name
 * their cause.
 */
function spokenStatus(activity: string): string {
  if (activity === 'busy') return 'working';
  if (activity === 'waiting-question') return 'waiting on a question';
  if (activity === 'waiting-permission') return 'waiting on a permission';
  if (activity === 'waiting') return 'waiting';
  if (activity === 'idle') return 'not running a turn';
  return 'in an unknown state';
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A real event time, spoken with the day it belongs to. A reply from an
 * earlier day is never made to sound like one from today, and nothing is
 * inferred when the event carried no time.
 */
function spokenWhen(at: number, now: number): string {
  const then = new Date(at);
  const clock = `${String(then.getHours()).padStart(2, '0')}:${String(then.getMinutes()).padStart(2, '0')}`;
  const today = new Date(now);
  const sameDay = (left: Date, right: Date): boolean =>
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate();
  if (sameDay(then, today)) return `at ${clock}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(then, yesterday)) return `yesterday at ${clock}`;
  const month = MONTH_NAMES[then.getMonth()] ?? '';
  if (then.getFullYear() === today.getFullYear()) return `on ${then.getDate()} ${month} at ${clock}`;
  return `on ${then.getDate()} ${month} ${then.getFullYear()} at ${clock}`;
}

/** The `[Tool] Calling: show(session="auth fix")` line of §5.5. */
function formatCall(name: string, args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') {
      parts.push(`${key}="${clip(value, 40)}"`);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      parts.push(`${key}=${String(value)}`);
    } else {
      parts.push(`${key}=${clip(safeJson(value), 40)}`);
    }
  }
  const joined = parts.join(', ');
  return `${name}(${joined.length > 120 ? `${joined.slice(0, 119)}…` : joined})`;
}

/** The `[Tool] show done: … (38ms)` line of §5.5. */
function doneLine(name: string, output: ToolOutput, durationMs: number): string {
  const verdict = output.ok ? 'done' : 'failed';
  return `[Tool] ${name} ${verdict}: ${clip(output.say, 200)} (${Math.max(0, Math.round(durationMs))}ms)`;
}

// --- worktrees ------------------------------------------------------------

const run = promisify(execFile);

export type WorktreeResult =
  | { kind: 'made'; directory: string }
  | { kind: 'dir-exists' }
  | { kind: 'branch-exists' }
  | { kind: 'bad-name' }
  | { kind: 'not-repo' }
  | { kind: 'failed'; message: string };

/**
 * `.worktrees/<branch>` on its own branch, or a reason it did not happen. The
 * arguments are fixed: this never runs a shell, and the branch name has already
 * been sanitized to `[A-Za-z0-9._-]` and 80 characters.
 *
 * `sanitizeBranchName` keeps `.` and `..` on purpose (a branch may contain
 * dots), so they are refused here, before `existsSync`: `path.join(dir,
 * '.worktrees', '..')` is the project root itself, and "there is already a
 * worktree called \"..\"" was a nonsense sentence about a directory nobody
 * asked for.
 *
 * A directory and a branch are different collisions with different fixes, so
 * they are detected separately and named with the right noun.
 */
async function addWorktree(directory: string, branch: string): Promise<WorktreeResult> {
  if (branch === '' || branch === '.' || branch === '..') return { kind: 'bad-name' };

  const target = path.join(directory, WORKTREE_DIR, branch);

  const probe = await git(['-C', directory, 'rev-parse', '--is-inside-work-tree']);
  if (!probe.ok || !probe.stdout.trim().startsWith('true')) return { kind: 'not-repo' };
  if (existsSync(target)) return { kind: 'dir-exists' };
  if (await branchExists(directory, branch)) return { kind: 'branch-exists' };

  const made = await git(['-C', directory, 'worktree', 'add', target, '-b', branch]);
  if (made.ok) return { kind: 'made', directory: target };

  // Git is the authority on which half collided; ask it rather than parse its
  // sentence, and keep its own words for the refusal.
  if (await branchExists(directory, branch)) return { kind: 'branch-exists' };
  if (existsSync(target) || /already exists/i.test(made.message)) return { kind: 'dir-exists' };
  return { kind: 'failed', message: made.message || 'git refused without saying why' };
}

/**
 * Undoes what `addWorktree` just made. Used only when `sessions.start` fails:
 * a worktree nobody started in must not outlive the refusal, or the next
 * attempt blames it. Returns true only when both halves are gone.
 */
async function removeWorktree(directory: string, branch: string): Promise<boolean> {
  const target = path.join(directory, WORKTREE_DIR, branch);
  await git(['-C', directory, 'worktree', 'remove', '--force', target]);
  await git(['-C', directory, 'worktree', 'prune']);
  await git(['-C', directory, 'branch', '-D', branch]);
  return !existsSync(target) && !(await branchExists(directory, branch));
}

async function branchExists(directory: string, branch: string): Promise<boolean> {
  const found = await git(['-C', directory, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  return found.ok && found.stdout.trim() !== '';
}

/**
 * Git's own reason, not the shell's wrapper. `execFile` rejects with an error
 * whose `message` is `Command failed: git -C …`, which is a stack trace to a
 * developer and no help at all; `stderr` carries the one line worth saying
 * ("fatal: a branch named 'x' already exists").
 */
async function git(args: string[]): Promise<{ ok: boolean; stdout: string; message: string }> {
  try {
    const { stdout } = await run('git', args, { timeout: 15_000, windowsHide: true });
    return { ok: true, stdout: String(stdout), message: '' };
  } catch (error) {
    const stderr = isRecord(error) && typeof error.stderr === 'string' ? error.stderr : '';
    return { ok: false, stdout: '', message: gitReason(stderr) || errorMessage(error) };
  }
}

/**
 * The one line a developer needs out of git: its `fatal:`/`error:` line, not
 * the progress line above it ("Preparing worktree …") and not the shell's
 * `Command failed: git -C …` wrapper.
 */
function gitReason(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.find((line) => /^(fatal|error):/i.test(line)) ?? lines[0] ?? '';
}

// --- small helpers --------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : typeof entry === 'number' ? String(entry) : ''))
    .filter((entry) => entry !== '');
}

/**
 * Whether the SDK will ask this field at all, given the answers so far.
 *
 * `GuestFormField.when` lists conditions on **earlier** fields' answers; a
 * field whose conditions do not all hold is not asked, and a value sent for it
 * is dropped (`session-events.d.ts:99-105`). Treating such a field as required
 * was a deadlock: the form never offered it, so no answer could satisfy it.
 */
function isAsked(field: GuestFormField, values: Record<string, string | number | boolean | string[]>): boolean {
  const conditions = field.when;
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  return conditions.every((condition) => {
    if (!(condition.key in values)) return false;
    const actual = values[condition.key];
    const holds = Array.isArray(actual)
      ? actual.includes(String(condition.value))
      : actual === condition.value;
    return condition.op === 'eq' ? holds : !holds;
  });
}

type MappedAnswer =
  | { ok: true; value: string | number | boolean | string[] }
  | { ok: false; refusal: string };

/**
 * One spoken answer, as the form's own field declares it.
 *
 * Three rules, each a defect this replaced:
 *
 *   - **Every value of a multiselect is carried.** The old code sent
 *     `[value]`, so "bug and docs" answered one label and the result claimed
 *     both.
 *   - **A value outside a fixed set is refused, not forwarded.** A provider's
 *     `answerForm` would drop it silently, and the session would wait on a
 *     question the developer believed they had answered.
 *   - **Nothing is coerced into a shape the field did not ask for.** A number
 *     that is not a number, or a boolean that is neither yes nor no, is refused
 *     with the field's name rather than sent as `NaN`/`false`.
 */
function mapAnswer(field: GuestFormField, raw: string): MappedAnswer {
  const text = raw.trim();
  const choices = field.options ?? [];
  const title = clip(field.title, 60);

  if (field.type === 'multiselect') {
    const whole = matchChoice(choices, text);
    const tokens = whole !== null ? [text] : splitMulti(text);
    const picked: string[] = [];
    for (const token of tokens) {
      const option = matchChoice(choices, token);
      if (option !== null) {
        if (!picked.includes(option)) picked.push(option);
        continue;
      }
      if (field.custom === true) {
        if (!picked.includes(token)) picked.push(token);
        continue;
      }
      return {
        ok: false,
        refusal: `"${clip(token, 40)}" is not one of the choices for "${title}": ${choiceList(choices)}.`,
      };
    }
    if (picked.length === 0) {
      return { ok: false, refusal: `"${title}" needs at least one of: ${choiceList(choices)}.` };
    }
    return { ok: true, value: picked };
  }

  if (field.type === 'boolean') {
    if (/^(yes|true|yep|sure|ok|allow)$/i.test(text)) return { ok: true, value: true };
    if (/^(no|false|nope|deny)$/i.test(text)) return { ok: true, value: false };
    return { ok: false, refusal: `"${title}" is a yes or no answer, and "${clip(text, 40)}" is neither.` };
  }

  if (field.type === 'number' || field.type === 'integer') {
    const parsed = Number(text);
    if (text === '' || !Number.isFinite(parsed)) {
      return { ok: false, refusal: `"${title}" needs a number, and "${clip(text, 40)}" is not one.` };
    }
    if (field.type === 'integer' && !Number.isInteger(parsed)) {
      return { ok: false, refusal: `"${title}" needs a whole number, and "${clip(text, 40)}" is not one.` };
    }
    return { ok: true, value: parsed };
  }

  // A fixed set is a contract: `custom` is the field's own statement that it
  // also takes values of its own (`session-events.d.ts:100`).
  if (choices.length > 0 && field.custom !== true) {
    const option = matchChoice(choices, text);
    if (option === null) {
      return {
        ok: false,
        refusal: `"${clip(text, 40)}" is not one of the choices for "${title}": ${choiceList(choices)}.`,
      };
    }
    return { ok: true, value: option };
  }

  return { ok: true, value: text };
}

/** An option value by its value or its label, case-insensitively. */
function matchChoice(choices: Array<{ value: string; label: string }>, raw: string): string | null {
  const needle = raw.trim().toLowerCase();
  if (needle === '') return null;
  const option = choices.find(
    (candidate) => candidate.value.toLowerCase() === needle || candidate.label.trim().toLowerCase() === needle,
  );
  return option ? option.value : null;
}

/** "bug, docs or tests" — the choices, bounded for speech. */
function choiceList(choices: Array<{ label: string }>): string {
  const labels = choices.slice(0, 6).map((option) => clip(option.label, 30));
  if (labels.length === 0) return 'no choices are listed';
  const rest = choices.length - labels.length;
  const joined =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`;
  return rest > 0 ? `${joined}, and ${rest} more` : joined;
}

/** "bug and docs" / "bug, docs" / "bug + docs" — every value they said. */
function splitMulti(raw: string): string[] {
  return raw
    .split(/\s*(?:,|;|&|\+|\band\b)\s*/i)
    .map((token) => token.trim())
    .filter((token) => token !== '');
}

function spokenMoney(usd: number): string {
  if (usd >= 1) {
    const dollars = Math.round(usd * 100) / 100;
    return `${dollars.toFixed(2)} dollars`;
  }
  const cents = Math.max(1, Math.round(usd * 100));
  return `${cents} ${cents === 1 ? 'cent' : 'cents'}`;
}

function errorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === 'string') return error.code;
  return '';
}

function errorMessage(error: unknown): string {
  if (isRecord(error)) {
    if (typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim();
    if (typeof error.stderr === 'string' && error.stderr.trim() !== '') return firstLine(error.stderr);
  }
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

function failureSentence(error: unknown): string {
  const message = errorMessage(error);
  return message ? `That did not work: ${clip(message, 200)}` : 'That did not work, and I do not know why.';
}

function isNotFound(error: unknown): boolean {
  const code = errorCode(error);
  if (code === 'NOT_FOUND' || code === '404') return true;
  const status = isRecord(error) && typeof error.status === 'number' ? error.status : 0;
  return status === 404;
}

function isNotGranted(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'NOT_GRANTED';
}

function statusOf(error: unknown): number {
  return isRecord(error) && typeof error.status === 'number' ? error.status : 0;
}

/** "47 minutes", "1 minute", "less than a minute" — what the developer waits. */
function spokenWait(ms: number): string {
  const minutes = Math.ceil(Math.max(0, ms) / 60_000);
  if (minutes <= 0) return 'less than a minute';
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
}

function safeJson(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' ? serialized : '';
  } catch {
    return '';
  }
}

function clip(value: string, max: number): string {
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}
