/**
 * The service's control listener: six routes, one downlink, one call.
 *
 * Frozen source of truth: `.agents/run/oc-v2-revamp/explore/panel-service-contract.md`
 * (§13 wins over §1–§12). What changed from the 1.x server, and why:
 *
 *   - No CORS `*` and no WebSocket upgrade. The only caller is the host's
 *     `serviceRequest` proxy, not a browser origin (§1.1 rows 1, 10).
 *   - `GET /audio/events` is the **only** consumer of the downlink. The old
 *     server spliced the same queue from both `/audio/input` and
 *     `/audio/events`, so each caller got a random half of the audio (§7.4).
 *   - `POST /audio/input` answers a five-field ack and never an event.
 *   - Audio, transcripts, tool calls, barge-in, usage and errors all travel in
 *     one ordered ring with a `since` cursor, because two channels have no
 *     ordering against each other (§6, D-A).
 *   - Every `audio` record carries the service's playback generation, and every
 *     `interrupted` bumps it once (§6.1, D-C).
 *   - The tool log, the memory roster, the taskboard proxy and the phone page's
 *     actions are gone: the service owns its own host wrapper, and the panel
 *     owns its own storage. The board is not part of this surface any more.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';

import {
  LIMITS,
  POSITION_REPAIR_CAPABILITY,
  PROTOCOL_VERSION,
  PROVIDER_LABELS,
  SAFE_SPEECH_STOP_CAPABILITY,
  SCOPE_CONFIRMATION_CAPABILITY,
  TOOL_SETTLEMENT_CAPABILITY,
  defaultSessionScope,
  sameScope,
  validateCallScope,
  type AttachResponseBody,
  type AudioInputResponse,
  type CallScope,
  type CallState,
  type ConnectResponseBody,
  type ControlRequest,
  type ControlResponse,
  type DownlinkBatch,
  type ErrorResponse,
  type HealthResponse,
  type KeyPresence,
  type Limits,
  type MicGate,
  type PanelConfig,
  type PanelError,
  type PanelRole,
  type ServiceErrorCode,
  type ServiceEvent,
  type StatusResponse,
  type ToolCallEvent,
  type ToolOutput,
} from '../shared/protocol.js';
import { DEFAULT_GEMINI_MODEL } from '../shared/model.js';
import { readSessionEventRequest, type GuestSessionEventRequest } from '@openchamber/sdk';

import { announcements, type Announcement } from './announcements.js';
import { ServiceConfig } from './config.js';
import { Host } from './host.js';
import { getLogger, type ChamberVoiceLogger } from './logger.js';
import {
  LISTED_PROVIDER_IDS,
  capabilitiesFor,
  createProvider,
  isListedProviderId,
} from './providers/registry.js';
import {
  CallProviderError,
  type CallCapabilities,
  type CallConfig,
  type CallProvider,
  type CallProviderErrorCode,
  type CallUsage,
  type ProviderId,
} from './providers/types.js';
import { scopeCoversTarget, supervision } from './supervision.js';
import type { ScopeTarget } from './supervision.js';
import { buildSystemPrompt } from './tools-prompt.js';
import { TOOL_DECLARATIONS, type ToolName } from './tools.js';

/** Largest accepted `/audio/input` body: 200 ms at 24 kHz is ~12.8 KiB of base64 (§4.3). */
export const AUDIO_BODY_MAX_BYTES = 40_960;
/** Largest accepted `/control` body (§4.5). */
export const CONTROL_BODY_MAX_BYTES = 65_536;
/** Largest accepted `/session-events` body: identifiers only, but generous. */
export const SESSION_EVENT_BODY_MAX_BYTES = 65_536;

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/;
const VOICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;
const PANEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

const CALL_PHASES_ACTIVE: ReadonlySet<CallState['phase']> = new Set(['connecting', 'ready', 'degraded']);

/** Most calls one service will run at once. */
const MAX_CONCURRENT_CALLS = 4;

/**
 * Control records that are history once the reader has read them. Everything
 * else (`call_state`, `microphone`, `interrupted`, `error`) is state a panel
 * still needs after the fact, so the record cap drops these first and never
 * drops an unread control record at all.
 */
const HISTORY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'transcript',
  'turn_complete',
  'usage',
  'tool_result',
  'notice',
]);

/**
 * How many lost audio cursors the service remembers for an exact `dropped`.
 * Past this the backlog is longer than the reader has been away, and the honest
 * answer is `null` ("some") rather than a number nobody kept.
 */
const LOST_AUDIO_HISTORY_MAX = 4_096;

/** Used only when neither the record nor its adapter declares a sample rate. */
const DEFAULT_OUTPUT_SAMPLE_RATE = 24_000;

/**
 * How long a live call may keep its adapter after its window stopped being seen.
 *
 * `pagehide` cannot be trusted to end a call: the host's service proxy is
 * asynchronous, `Session.dispose()` never disconnects, and a crashed or killed
 * tab sends nothing at all. Without a server-side bound an orphaned call holds
 * an adapter (and one of the four call slots) until the vendor ends the session.
 *
 * Presence renews on every request the window makes, and a live window polls
 * `/audio/events` continuously — muted or in standby, it still polls. So only a
 * window that genuinely stopped refreshing for this long loses its call. The
 * value is deliberately generous: a throttled background tab, or a laptop
 * suspended for a few minutes, must not have its call killed. The vendor's own
 * `maxSessionMs` is a second, independent bound.
 */
const ORPHAN_CALL_TTL_MS = 10 * 60_000;

/** How often the bound is enforced. Cheap: it only compares `now()` values. */
const ORPHAN_SWEEP_INTERVAL_MS = 60_000;

/**
 * How long a closed context is kept for the window that earned it.
 *
 * A closed context is the terminal notification: the window reads `closed` from
 * its own downlink and tears its side down. Keeping it is required; keeping it
 * forever is not. After this long, and only once its window is no longer
 * present, the context is released. The window id stays usable — the next
 * request from it gets a fresh idle context.
 */
const CLOSED_CALL_RETENTION_MS = 10 * 60_000;

/**
 * The owner key for a request that named no window.
 *
 * An unidentified caller keeps exactly the single-call behaviour it had
 * before: it may open one call and control that call. It is a named bucket,
 * never "whoever is active", so it can never reach an identified window's
 * call. Two unidentified clients share the bucket; the panel always names
 * itself, so this is the legacy/curl path.
 */
const ANONYMOUS_OWNER = '';

function idleCall(): CallState {
  return {
    phase: 'idle',
    callId: null,
    provider: null,
    model: null,
    voice: null,
    generation: 0,
    startedAt: null,
    micGate: 'open',
    standbyDeadline: null,
  };
}

/**
 * One call. Everything on it was a singleton before a second window could
 * connect, and every field here is something one window must not share with
 * another: its adapter, its uplink cursor, its ring and cursor, its usage,
 * its failure, its gate, its standby timer, its project, the config it was
 * started with, and its tool executor.
 *
 * `id` is the call id the adapter and the panel know. `call.callId` becomes
 * `null` when the call ends (the wire contract says so), so routing uses `id`,
 * which survives that.
 */
class CallContext {
  readonly id: string;
  /** The window that started this call; `''` for the legacy anonymous caller. */
  readonly owner: string;
  call: CallState;
  provider: CallProvider | null = null;
  uplink: UplinkState | null = null;
  audioSeq = 0;
  usage: CallUsage | null = null;
  lastError: PanelError | null = null;
  /**
   * The directory this call names. It is the project scope's directory, the
   * session's project in session scope, or the window's directory in workspace
   * scope. It is a target, never an authorization: the scope below decides what
   * the call may reach.
   */
  directory: string | null;
  /** What this call may reach. Mutable only by the window's own `scope` action. */
  scope: CallScope;
  /** Bumped on every scope change; a panel tool from an older epoch is void. */
  scopeEpoch = 1;
  /**
   * The newest scope choice this window has had applied, by the window's own
   * ordering. A write that names an older one arrived late and must not move
   * access backwards; a write that names none is treated as current.
   */
  scopeIntent = 0;
  /**
   * The window's position in this call: the counter it sends with every
   * boundary write, incremented when the person navigates. Stamped on each
   * panel decision so a `show` requested before the person moved cannot move
   * the screen after they did, even where the reach is unchanged.
   */
  navRevision = 0;
  /** The config this call started with; a live update replaces it. */
  config: PanelConfig;
  executor: ServiceToolExecutor | null = null;
  assistantSpeaking = false;
  /**
   * The assistant reply id this call's provider last named for the turn in
   * flight, or `null` between turns.
   *
   * `handleInterrupt` reads it *before* asking the adapter to stop: a panel can
   * press Stop before it has received a single chunk of the reply being cut, so
   * the panel has no id to remember, and a generation bump alone cannot tell the
   * stopped reply's late tail from the next reply. The adapter cannot supply it
   * either — OpenAI and composed clear their own turn synchronously inside
   * `interrupt()`. Stamping it on the `interrupted` record is what lets a late
   * chunk for that reply be dropped without guessing at, and hiding, the next
   * one.
   *
   * It is per call and never crosses a call boundary: a fresh adapter restarts
   * its own turn counter.
   */
  activeAssistantTurnId: string | null = null;
  // Confirmed operator Stops permanently fence a reply for this call, just as
  // the player does. Remember the result even if the HTTP acknowledgement is lost.
  confirmedStops: Map<string, boolean> | null = null;

  readonly events: RingEntry[] = [];
  cursor = 0;
  audioBytesInRing = 0;
  audioMsInRing = 0;
  /**
   * The highest `since` this call's own window has presented. A panel's `since`
   * is its acknowledgement that it read everything below that cursor, which is
   * the only proof the service has that an audio record still needs replaying.
   * Evicting an already-acknowledged record is free; evicting one above this is
   * a real loss and is the only thing `dropped` counts.
   */
  readAck = 0;
  /**
   * Cursors of audio records removed while above `readAck`: speech this reader
   * can never replay. Sorted ascending. Entries the reader's `since` has passed
   * are pruned on the next read; while the list stays empty and `lostUnknown` is
   * false, nothing was lost.
   */
  lostAudio: number[] = [];
  /**
   * True when the exact count can no longer be stated: a deliberate teardown
   * abandoned records this reader never read, or the backlog outgrew
   * `LOST_AUDIO_HISTORY_MAX`. Reported as `dropped: null`, never as a guess.
   */
  lostUnknown = false;
  highestDroppedCursor = 0;
  parkedPolls: ParkedPoll[] = [];
  standbyTimer: NodeJS.Timeout | null = null;
  /**
   * When its owner was last seen. Presence only; it never decides which call a
   * request reaches. Replaces the lease as the thing that expires.
   */
  lastSeenAt: number | null = null;
  /** When this context's call ended, for the retention bound; `null` while it never closed. */
  closedAt: number | null = null;
  /**
   * The call began muted because another live call had the microphone open, and
   * the panel already said so at connect. The first gate open is therefore not
   * news; the service stays quiet instead of repeating the panel's line.
   */
  heldCaptureAtStart = false;
  /** Panel tools this call put on the wire (R8). */
  readonly panelToolCalls = new Map<string, { name: ToolName; startedAt: number }>();

  constructor(
    id: string,
    owner: string,
    scope: CallScope,
    directory: string | null,
    config: PanelConfig,
  ) {
    this.id = id;
    this.owner = owner;
    this.scope = scope;
    this.directory = directory;
    this.config = config;
    this.call = idleCall();
  }
}

/**
 * §13.2 G1: every panel request names the window that sent it. Supersede is by
 * identity, never by arrival order, because the one-shot 409 hit whichever
 * request came first after a second attach — including the fresh panel's own.
 *
 * §13.2 G13 moved the carrier to the query string (`?panel=<id>`): the host's
 * `service-request` envelope has no headers field, so this header is only a
 * fallback for a host that can carry one.
 */
export const PANEL_HEADER = 'x-chambervoice-panel';

/**
 * The controls that act on one call, and therefore accept `payload.callId`.
 * `tool_result` is not here: its `callId` names the *tool* call, not the voice
 * call, and the executor owns that id space.
 */
const NAMED_CALL_ACTIONS: ReadonlySet<string> = new Set([
  'disconnect',
  'interrupt',
  'mute',
  'standby',
  'text',
  // A scope write names the call it moves: a late one from a replaced call
  // must not reshape the boundary of whatever this window runs now.
  'scope',
  // A position repair belongs to one call's revision counter; a late one from a
  // replaced call must not restamp the replacement.
  'position',
]);

/* ------------------------------------------------------------------------- *
 * The tool executor seam.
 *
 * `service/tool-executor.ts` (wave C3) owns the runner. These declarations are
 * structural and local on purpose: this file calls the factory, it never
 * imports the executor's types, so the two modules stay independent.
 * ------------------------------------------------------------------------- */

/** One tool the adapter asked to run. */
export interface ServiceToolCall {
  callId: string;
  name: ToolName;
  args: Record<string, unknown>;
}

/** An `error` record, as the adapter-facing event union declares it. */
export type ServiceToolError = Extract<ServiceEvent, { type: 'error' }>;

/**
 * The five members the executor is given.
 *
 * `emitToolError` is the fifth: a failure the model has to hear cannot travel
 * through `say` alone, and the executor has no other channel for it. It is a
 * real enqueue, never a no-op — a silent transport is a call that looks alive
 * while a tool has died.
 */
export interface ServiceToolTransport {
  panelAvailable(): boolean;
  emitToolCall(rec: ToolCallEvent): void;
  sendToolResult(callId: string, output: ToolOutput): Promise<void>;
  emitToolTranscript(text: string, callId: string): void;
  emitToolError(record: ServiceToolError): void;
}

/** What the service needs from the executor. */
export interface ServiceToolExecutor {
  /** Runs the tool to completion. Never rejects; the answer travels through the transport. */
  execute(call: ServiceToolCall): Promise<void>;
  /** `unknown` means the callId was never outstanding, or was already answered. */
  acceptPanelResult(callId: string, output: ToolOutput): Promise<'accepted' | 'unknown'>;
}

/** The factory `service/tool-executor.ts` exports. */
export type ToolExecutorFactory = (deps: {
  host: Host;
  transport: ServiceToolTransport;
  provider: () => CallProvider | null;
  directory: () => string | null;
  /** What this call may reach; the boundary every session tool resolves in. */
  scope: () => CallScope;
  /** The scope epoch, stamped on a panel tool so a late one is void. */
  scopeEpoch?: () => number;
  /** The window's position, stamped so a move it has left is stale. */
  navRevision?: () => number;
  /** The call id, stamped so the panel can tell this call from its replacement. */
  callId?: () => string | null;
  /**
   * True while this executor still owns a live call. A host read can resolve
   * after Hang up or after the window replaced its call; the frozen epoch
   * cannot see a replacement, so the context does.
   */
  stillCurrent?: () => boolean;
  /** The live gate, so a panel `standby` record carries what to change (G13). */
  gate?: () => { on: 'open' | 'muted' | 'standby'; deadline: number | null };
  /** Where a host refusal's detail is written, never spoken (G8). */
  log?: ChamberVoiceLogger;
}) => ServiceToolExecutor;

/** Everything the server needs to exist. */
export interface ServiceServerOptions {
  config: ServiceConfig;
  host: Host;
  log?: ChamberVoiceLogger;
  /** The executor factory. Absent only in a build that has no runner. */
  createToolExecutor?: ToolExecutorFactory;
  /**
   * The provider factory. Only a test supplies one: a failed `connect` needs an
   * adapter that fails on demand, and no real adapter will do that offline.
   */
  createProvider?: typeof createProvider;
  /** Injected clock, for tests. */
  now?: () => number;
}

interface RingEntry {
  cursor: number;
  event: ServiceEvent;
  /** Decoded PCM bytes for an `audio` record; 0 for everything else. */
  bytes: number;
  /** Playback milliseconds for an `audio` record, at its own rate; 0 otherwise. */
  ms: number;
}

interface ParkedPoll {
  since: number;
  timer: NodeJS.Timeout;
  resolve: (value: DownlinkBatch) => void;
}

interface UplinkState {
  callId: string;
  /** Highest accepted `seq`; -1 before the first chunk. */
  lastAccepted: number;
  /** The last 64 accepted numbers, for duplicate detection (§7.3). */
  seen: Set<number>;
  finalSeen: boolean;
  /** True once any chunk reached `provider.sendAudio()`. Locks the voice (§4.5). */
  audioForwarded: boolean;
}

interface ReadBodyOk {
  ok: true;
  text: string;
}
interface ReadBodyTooLarge {
  ok: false;
  tooLarge: true;
}
interface ReadBodyFailed {
  ok: false;
  tooLarge: false;
}
type ReadBodyResult = ReadBodyOk | ReadBodyTooLarge | ReadBodyFailed;

/**
 * A failed `connect`, one status per code, from §8.1 (§13.2 G2). The panel
 * branches on `code` and never on the status; the status is for the host's
 * proxy and for every client that is not this panel.
 */
const CONNECT_STATUS: Readonly<Record<CallProviderErrorCode, number>> = {
  NOT_IMPLEMENTED: 400,
  INVALID_CONFIG: 400,
  MISSING_KEY: 400,
  UNAUTHORIZED: 401,
  PAYMENT_REQUIRED: 402,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 503,
  SESSION_LIMIT: 429,
  SESSION_EXPIRED: 409,
  AUDIO_FORMAT: 400,
  FRAME_TOO_LARGE: 413,
  /** Mid-call only in §8.1; 503 is the honest status if one ever reaches here. */
  TOOL_FAILED: 503,
  /** Mid-call only in §8.1. */
  ABORTED: 409,
  UNKNOWN: 500,
};

/** Codes an adapter may name that are already `ServiceErrorCode`s (§13 R7). */
const SERVICE_ERROR_CODES: ReadonlySet<string> = new Set<ServiceErrorCode>([
  'NOT_IMPLEMENTED', 'INVALID_CONFIG', 'MISSING_KEY', 'UNAUTHORIZED', 'PAYMENT_REQUIRED',
  'RATE_LIMITED', 'UPSTREAM_UNAVAILABLE', 'SESSION_LIMIT', 'SESSION_EXPIRED', 'AUDIO_FORMAT',
  'FRAME_TOO_LARGE', 'TOOL_FAILED', 'ABORTED', 'UNKNOWN', 'TOOL_TIMEOUT', 'TOOL_UNKNOWN_CALL',
  'TOOL_OUTPUT_INVALID', 'CONFIG_FIELD_REFUSED', 'CONFIG_LOCKED', 'CALL_BUSY', 'NO_CALL',
  'SUPERSEDED', 'BAD_REQUEST', 'NOT_FOUND', 'INTERNAL', 'UNAUTHENTICATED', 'SERVICE_UNAVAILABLE',
]);

export class ChamberVoiceServiceServer {
  private readonly config: ServiceConfig;
  private readonly host: Host;
  private readonly log: ChamberVoiceLogger;
  private readonly now: () => number;
  /** `createToolExecutor`, or null in a build with no runner. One per call. */
  private readonly createExecutor: ToolExecutorFactory | null;
  /** `createProvider`, or the test's stand-in for it. */
  private readonly buildProvider: typeof createProvider;

  private httpServer: http.Server | null = null;
  /** The orphan-call bound's clock (`sweepOrphans`); cleared by `stop()`. */
  private orphanTimer: NodeJS.Timeout | null = null;
  private readonly startedAt: number;

  /** The three fields the panel may choose, seeded before a panel attaches. */
  private panelConfig: PanelConfig;
  /** Cached secret presence; refreshed on attach and every config push. */
  private keys: KeyPresence = { 'gemini-live': false, 'openai-realtime': false, composed: false };
  /**
   * The provider keys the panel entered, held in memory for this process only.
   * No key is read from host Settings (the integration rows are gone) and none
   * is written anywhere; a restart asks the panel again.
   */
  private readonly panelKeys: Record<ProviderId, string | null> = {
    'gemini-live': null,
    'openai-realtime': null,
    composed: null,
  };
  /** Every non-empty secret value, for the tool-output guard (§5.3, S1). */
  private secretValues: string[] = [];
  // Settings and their durable namespace are instance-wide, unlike calls.
  // A frame disappearing cannot turn an unacknowledged Save into a restore.
  private pendingSave: { receipt: string; needsKey: boolean } | null = null;

  /** Every call, keyed by the id the adapter knows. */
  private readonly calls = new Map<string, CallContext>();
  /** The call each window owns. `''` belongs to the unidentified legacy caller. */
  private readonly byOwner = new Map<string, CallContext>();
  /** The project each window's `attach` named; never written onto a call. */
  private readonly panelDirectories = new Map<string, string>();
  /**
   * Panel presence: when each window was last seen. Presence drives `show` and
   * `standby` availability. It never refuses, ends or rewrites another window's
   * call (§4.5).
   */
  private readonly presence = new Map<string, number>();
  private lastPresenceOwner: string | null = null;
  /**
   * The call that owns the process's one announcer sink. The first live call
   * keeps it; a second connect never steals the voice, and the sink moves on
   * only when that call ends.
   */
  /**
   * Setup-card worker state. Host calls are asynchronous, so without ordering a
   * slow clear could settle after a newer "key missing" message and wipe the
   * card. One worker applies them one at a time, always ending on the newest.
   * `undefined` means nothing is pending; the message itself is `string | null`.
   */
  private setupCardDesired: string | null | undefined = undefined;
  private setupCardInFlight = false;
  /** Set by `stop()`: the worker applies nothing to the host after shutdown. */
  private setupCardStopped = false;

  /**
   * Unknown-session events already logged (§13.2 G14): the host retries a
   * delivery, and a retry must not become a second line. Bounded, because the
   * identifiers come off the wire.
   */
  private readonly unknownSessionEvents = new Set<string>();

  /* ----------------------------------------------------------------------- *
   * The single-call view
   *
   * Before a second window could connect, these were the server's fields. They
   * are now one `CallContext`'s fields, and these accessors name the call a
   * caller that identifies no window would see (`legacyContext`). They exist
   * because that caller is a real contract: `curl`, a restored page that lost
   * its id, and the fake-call fixture in `test/helpers/service.js` all speak it.
   *
   * They never pick between two owners: with two calls and no anonymous one,
   * the view is idle and empty. A read of a neighbour's call through them is
   * impossible by construction, not by convention.
   * ----------------------------------------------------------------------- */

  get call(): CallState {
    return this.legacyContext()?.call ?? idleCall();
  }

  set call(value: CallState) {
    this.anonymousContext().call = value;
  }

  get provider(): CallProvider | null {
    return this.legacyContext()?.provider ?? null;
  }

  set provider(value: CallProvider | null) {
    this.anonymousContext().provider = value;
  }

  get uplink(): UplinkState | null {
    return this.legacyContext()?.uplink ?? null;
  }

  set uplink(value: UplinkState | null) {
    this.anonymousContext().uplink = value;
  }

  get events(): RingEntry[] {
    return this.legacyContext()?.events ?? [];
  }

  get cursor(): number {
    return this.legacyContext()?.cursor ?? 0;
  }

  set cursor(value: number) {
    this.anonymousContext().cursor = value;
  }

  get usage(): CallUsage | null {
    return this.legacyContext()?.usage ?? null;
  }

  set usage(value: CallUsage | null) {
    this.anonymousContext().usage = value;
  }

  get lastError(): PanelError | null {
    return this.legacyContext()?.lastError ?? null;
  }

  set lastError(value: PanelError | null) {
    this.anonymousContext().lastError = value;
  }

  get audioSeq(): number {
    return this.legacyContext()?.audioSeq ?? 0;
  }

  set audioSeq(value: number) {
    this.anonymousContext().audioSeq = value;
  }

  get assistantSpeaking(): boolean {
    return this.legacyContext()?.assistantSpeaking ?? false;
  }

  set assistantSpeaking(value: boolean) {
    this.anonymousContext().assistantSpeaking = value;
  }

  get parkedPolls(): ParkedPoll[] {
    return this.legacyContext()?.parkedPolls ?? [];
  }

  get highestDroppedCursor(): number {
    return this.legacyContext()?.highestDroppedCursor ?? 0;
  }

  set highestDroppedCursor(value: number) {
    this.anonymousContext().highestDroppedCursor = value;
  }

  /** The legacy view of presence: whoever the single-call caller is. */
  get lease(): { panelId: string; lastSeenAt: number } | null {
    const owner = this.legacyContext()?.owner ?? null;
    if (owner === null || owner === ANONYMOUS_OWNER || !this.isPresent(owner)) return null;
    return { panelId: owner, lastSeenAt: this.now() };
  }

  /**
   * The anonymous call, created on demand. Production reaches this state by
   * `connect`ing without a window name; the fixture in `test/helpers/service.js`
   * stands in for the completed connect. `id` is the call id the adapter knows,
   * so an uplink body can name it.
   */
  anonymousContext(id = 'call-legacy'): CallContext {
    const existing = this.byOwner.get(ANONYMOUS_OWNER);
    if (existing) return existing;
    const ctx = new CallContext(id, ANONYMOUS_OWNER, defaultSessionScope(), null, {
      ...this.panelConfig,
    });
    this.calls.set(id, ctx);
    this.byOwner.set(ANONYMOUS_OWNER, ctx);
    return ctx;
  }

  /** Drops the compatibility call so a fixture can install a fresh one. */
  resetAnonymousContext(): void {
    const ctx = this.byOwner.get(ANONYMOUS_OWNER);
    if (ctx) this.discardContext(ctx);
  }

  constructor(options: ServiceServerOptions) {
    this.config = options.config;
    this.host = options.host;
    this.log = options.log ?? getLogger();
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.panelConfig = {
      provider: 'gemini-live',
      model: DEFAULT_GEMINI_MODEL,
      voice: null,
    };
    this.buildProvider = options.createProvider ?? createProvider;
    this.createExecutor = options.createToolExecutor ?? null;
  }

  /* ----------------------------------------------------------------------- *
   * Lifecycle
   * ----------------------------------------------------------------------- */

  /** Binds the host-chosen loopback port and resolves with the port actually held. */
  public start(): Promise<number> {
    if (this.orphanTimer === null) {
      // `pagehide` is not a reliable end for a call (§5.5), so the service keeps
      // its own clock. Unref'd: a service in a test process must not keep the
      // event loop alive on its own.
      this.orphanTimer = setInterval(() => this.sweepOrphans(), ORPHAN_SWEEP_INTERVAL_MS);
      this.orphanTimer.unref?.();
    }
    return new Promise((resolve, reject) => {
      this.httpServer = http.createServer((req, res) => {
        void this.handle(req, res);
      });
      this.httpServer.on('error', reject);
      this.httpServer.listen(this.config.port, '127.0.0.1', () => {
        const address = this.httpServer?.address();
        const actual = typeof address === 'object' && address ? address.port : this.config.port;
        this.config.port = actual;
        this.log.info('service.listening', { port: actual, version: this.config.version });
        resolve(actual);
      });
    });
  }

  /** Closes the listener, the call and every timer. Safe twice. */
  public async stop(): Promise<void> {
    if (this.orphanTimer !== null) {
      clearInterval(this.orphanTimer);
      this.orphanTimer = null;
    }
    // The badge worker is fire-and-forget: mark it stopped and drop whatever it
    // had queued before closing anything, so nothing new reaches the host. An
    // already-dispatched host call is not awaited; its continuation sees this
    // flag and applies nothing further.
    this.setupCardStopped = true;
    this.setupCardDesired = undefined;
    for (const ctx of this.calls.values()) {
      this.clearStandbyTimer(ctx);
      this.rejectParkedPolls(ctx);
    }
    const providers = [...this.calls.values()]
      .map((ctx) => ctx.provider)
      .filter((provider): provider is CallProvider => provider !== null);
    for (const ctx of this.calls.values()) ctx.provider = null;
    // The announcer must die with the calls. Left bound, its queue outlives
    // this listener and the next `bind` — the next call — speaks a line that
    // belonged to this one (P5, §13.2 G6).
    announcements.clear();
    announcements.bind(null);
    this.unknownSessionEvents.clear();
    for (const ctx of this.calls.values()) ctx.assistantSpeaking = false;
    await Promise.all(providers.map((provider) => provider.close('service-shutdown').catch(() => undefined)));
    this.calls.clear();
    this.byOwner.clear();
    this.panelDirectories.clear();
    this.presence.clear();
    this.lastPresenceOwner = null;
    await new Promise<void>((resolve) => {
      if (!this.httpServer) {
        resolve();
        return;
      }
      this.httpServer.close(() => resolve());
      this.httpServer = null;
    });
  }

  /* ----------------------------------------------------------------------- *
   * HTTP
   * ----------------------------------------------------------------------- */

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      this.fail(res, 400, 'BAD_REQUEST', 'The request URL could not be parsed.');
      return;
    }

    if (!this.authenticate(req)) {
      this.fail(res, 401, 'UNAUTHENTICATED', 'ChamberVoice could not confirm this request. Reload the window and try again.');
      return;
    }

    try {
      if (url.pathname === '/health' && req.method === 'GET') {
        this.sendJson(res, 200, this.health());
        return;
      }
      if (url.pathname === '/status' && req.method === 'GET') {
        this.sendJson(res, 200, this.status(req, url));
        return;
      }
      if (url.pathname === '/audio/input' && req.method === 'POST') {
        await this.handleAudioInput(req, res, url);
        return;
      }
      if (url.pathname === '/audio/events' && req.method === 'GET') {
        await this.handleAudioEvents(req, res, url);
        return;
      }
      if (url.pathname === '/control' && req.method === 'POST') {
        await this.handleControl(req, res, url);
        return;
      }
      if (url.pathname === '/logs' && req.method === 'GET') {
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 2000);
        this.sendJson(res, 200, {
          status: 'ok',
          file: this.log.getFilePath(),
          enabled: this.log.isEnabled(),
          files: this.log.listFiles(),
          lines: this.log.tail(limit),
        });
        return;
      }
      if (url.pathname === '/session-events' && req.method === 'POST') {
        await this.handleSessionEvent(req, res);
        return;
      }
      this.fail(res, 404, 'NOT_FOUND', 'ChamberVoice does not handle that request.');
    } catch (error) {
      this.log.error('http.unhandled', { path: url.pathname, message: messageOf(error) });
      if (!res.headersSent) this.fail(res, 500, 'INTERNAL', 'ChamberVoice could not answer that request. Try again.');
    }
  }

  /** Bearer on every route. No CORS, no unauthenticated preflight. */
  private authenticate(req: http.IncomingMessage): boolean {
    if (!this.config.token) return false;
    return req.headers['authorization'] === `Bearer ${this.config.token}`;
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    });
    res.end(text);
  }

  private fail(
    res: http.ServerResponse,
    status: number,
    code: ServiceErrorCode,
    message: string,
    extra: { field?: string; retryable?: boolean } = {},
  ): void {
    const body: ErrorResponse = {
      ok: false,
      v: PROTOCOL_VERSION,
      code,
      message: this.redactSecrets(message),
      retryable: extra.retryable ?? false,
      ...(extra.field === undefined ? {} : { field: extra.field }),
    };
    this.sendJson(res, status, body);
  }

  /**
   * §10 S1, defence in depth. The adapters scrub the shapes they know
   * (`gemini.ts` rewrites `key=…`), but every panel-facing message crosses this
   * seam, so any configured value it knows is replaced here too — raw and
   * URL-encoded — before the message reaches a reply, `lastError` or the
   * downlink. Without this, one adapter that echoes a key in a thrown message
   * puts it in the browser and in `/status`.
   */
  private redactSecrets(text: string): string {
    let out = text;
    for (const secret of this.secretValues) {
      if (secret.length === 0) continue;
      out = out.split(secret).join('[redacted]');
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) out = out.split(encoded).join('[redacted]');
    }
    return out;
  }

  /**
   * Reads a body with a per-route cap but never throws at the caller.
   * `tooLarge` is decided from `Content-Length` when present, so an oversized
   * upload is refused before a byte is buffered.
   */
  private readBody(req: http.IncomingMessage, maxBytes: number): Promise<ReadBodyResult> {
    return new Promise((resolve) => {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        resolve({ ok: false, tooLarge: true });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const finish = (value: ReadBodyResult): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          finish({ ok: false, tooLarge: true });
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => finish({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
      req.on('error', () => finish({ ok: false, tooLarge: false }));
      req.on('aborted', () => finish({ ok: false, tooLarge: false }));
    });
  }

  /* ----------------------------------------------------------------------- *
   * Routes
   * ----------------------------------------------------------------------- */

  /** §4.1. Cheap, key-free, no provider contact, no settings read. */
  private health(): HealthResponse {
    const phases = [...this.calls.values()].map((ctx) => ctx.call.phase);
    // One process can now hold several calls. Health answers the one question a
    // readiness reader has: is voice usable here? Any ready call means yes.
    const phase: CallState['phase'] =
      phases.includes('ready') || phases.includes('degraded')
        ? 'ready'
        : phases.includes('connecting')
          ? 'connecting'
          : 'idle';
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      service: 'chambervoice',
      version: this.config.version,
      phase,
      provider: this.panelConfig.provider,
      ...(this.pendingSave ? { pendingSave: this.pendingSave.needsKey ? 'key' as const : 'config' as const } : {}),
      uptimeMs: Math.max(0, this.now() - this.startedAt),
      // The panel's read-only proof before attach. A service without these
      // literals is too old to enforce the scope the panel would state or to
      // settle a dispatched panel tool truthfully.
      scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
      toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
      // A service without this one would repair a refused position by applying
      // a whole boundary, which may be wider than what it enforces now.
      positionRepair: POSITION_REPAIR_CAPABILITY,
      // A service without this one resolves an untargeted voice Stop from
      // whatever turn is generating when the request lands, which can be the
      // answer to the utterance that caused it.
      safeSpeechStop: SAFE_SPEECH_STOP_CAPABILITY,
    };
  }

  /**
   * §4.2. One state read; no side effects, and it does not renew presence.
   *
   * Caller-scoped: a window hears about its own call, never a neighbour's.
   * A request that names no window keeps the old single-call view, because
   * curl and the one-window fixtures still use it — documented, never guessed
   * between two owners.
   */
  private status(req: http.IncomingMessage, url: URL): StatusResponse {
    const caller = this.callerOf(req, url);
    this.expirePresence();
    const ctx = this.contextFor(caller);
    // The anonymous compatibility call has no presence of its own: it is the
    // view, not a window. Fall back to whichever window was seen last.
    const presenceOwner =
      caller ?? (ctx !== null && ctx.owner !== ANONYMOUS_OWNER ? ctx.owner : this.lastPresenceOwner);
    const present =
      presenceOwner !== null &&
      presenceOwner !== ANONYMOUS_OWNER &&
      this.presence.has(presenceOwner);
    // A live call reports the config it was started with; the global seed may
    // already describe the next call.
    const config = ctx?.config ?? this.panelConfig;
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      now: this.now(),
      service: { version: this.config.version, startedAt: this.startedAt },
      call: ctx?.call ?? idleCall(),
      // The window's boundary, not a hint: a panel paints it from here and
      // never assumes the default after a refresh.
      scope: ctx?.scope ?? defaultSessionScope(),
      scopeEpoch: ctx?.scopeEpoch ?? 0,
      scopeIntent: ctx?.scopeIntent ?? 0,
      // §13 R5: non-null whenever a provider is configured, which is always:
      // `PanelConfig.provider` is a `ProviderId`, never null.
      capabilities: capabilitiesFor(config.provider),
      config,
      keys: this.keys,
      cursor: ctx?.cursor ?? 0,
      usage: ctx?.usage ?? ctx?.provider?.getUsage() ?? null,
      lastError: ctx?.lastError ?? null,
      panel: {
        lease: present,
        leaseHeldBy: present ? presenceOwner : null,
      },
      limits: this.limits(),
    };
  }

  private limits(): Limits {
    return { ...LIMITS };
  }

  /** §4.3. Uplink audio: one purpose, one ack, never an event. */
  private async handleAudioInput(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    const body = await this.readBody(req, AUDIO_BODY_MAX_BYTES);
    if (!body.ok) {
      if (body.tooLarge) {
        // §13 F2: an oversized audio body is `FRAME_TOO_LARGE`, not `BAD_REQUEST`.
        // The rest of the body is drained by `readBody`, not destroyed: killing
        // the socket here would truncate the 413 before the panel could read it.
        this.fail(res, 413, 'FRAME_TOO_LARGE', 'That audio chunk is larger than 40 KiB.');
        return;
      }
      this.fail(res, 400, 'BAD_REQUEST', 'The audio body could not be read.');
      return;
    }

    let request: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(body.text);
      if (!isRecord(parsed)) throw new Error('not an object');
      request = parsed;
    } catch {
      this.fail(res, 400, 'BAD_REQUEST', 'The audio body is not a JSON object.');
      return;
    }

    // §13.2 G1: the caller names its window; the body names its call. Both must
    // agree before a chunk reaches an adapter, or one window would push audio
    // into another's call.
    const caller = this.callerOf(req, url);
    this.touch(caller);

    const reply = this.acceptAudio(request, caller);
    if (!reply.ok) {
      this.fail(res, reply.status, reply.code, reply.message);
      return;
    }
    this.sendJson(res, 200, reply.body);
  }

  /**
   * The uplink validation matrix of §7.3, in order: version, call id, size,
   * sample rate, base64 shape, then `seq`. A refused chunk is never forwarded.
   *
   * The call is found by the id in the body and then checked against the
   * caller: a valid id owned by another window is `NO_CALL` for this one, not a
   * way into its adapter.
   */
  private acceptAudio(
    request: Record<string, unknown>,
    caller: string | null,
  ):
    | { ok: true; body: AudioInputResponse }
    | { ok: false; status: number; code: ServiceErrorCode; message: string } {
    if (request.v !== PROTOCOL_VERSION) {
      return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'Unsupported protocol version.' };
    }
    const callId = request.callId;
    if (typeof callId !== 'string' || callId.length === 0) {
      return { ok: false, status: 400, code: 'AUDIO_FORMAT', message: '`callId` is required.' };
    }
    if (this.liveCallCount() === 0) {
      return { ok: false, status: 409, code: 'NO_CALL', message: 'There is no call to receive audio.' };
    }
    const ctx = this.calls.get(callId) ?? null;
    if (!ctx) return { ok: true, body: this.accepted(false, 'stale') };
    const owner = caller ?? ANONYMOUS_OWNER;
    if (ctx.owner !== owner) {
      // The id exists, but it belongs to another window. For this caller there
      // is no such call.
      return { ok: false, status: 409, code: 'NO_CALL', message: 'There is no call to receive audio.' };
    }
    if (!ctx.provider || ctx.call.phase === 'idle' || ctx.call.phase === 'closed') {
      return { ok: false, status: 409, code: 'NO_CALL', message: 'There is no call to receive audio.' };
    }
    if (!ctx.uplink || ctx.uplink.callId !== callId) {
      return { ok: true, body: this.accepted(false, 'stale') };
    }
    if (ctx.uplink.finalSeen) {
      return { ok: true, body: this.accepted(false, 'final-seen') };
    }
    if (ctx.call.micGate !== 'open') {
      // §13 R14 + F4: the gate is the service's too, and `not-ready` covers it.
      return { ok: true, body: this.accepted(false, 'not-ready') };
    }
    if (ctx.call.phase !== 'ready' && ctx.call.phase !== 'degraded') {
      return { ok: true, body: this.accepted(false, 'not-ready') };
    }

    const sampleRate = request.sampleRate;
    const samples = request.samples;
    const pcmBase64 = request.pcmBase64;
    const seq = request.seq;
    if (typeof sampleRate !== 'number' || typeof samples !== 'number' || typeof pcmBase64 !== 'string' || typeof seq !== 'number') {
      return { ok: false, status: 400, code: 'AUDIO_FORMAT', message: '`sampleRate`, `samples`, `seq` and `pcmBase64` are required.' };
    }
    const expectedRate = ctx.provider.capabilities.inputAudio.sampleRate;
    if (sampleRate !== expectedRate) {
      return {
        ok: false,
        status: 400,
        code: 'AUDIO_FORMAT',
        message: `Audio must arrive at ${expectedRate} Hz for ${ctx.call.provider ?? 'this provider'}.`,
      };
    }
    if (!Number.isInteger(samples) || samples < 0) {
      return { ok: false, status: 400, code: 'AUDIO_FORMAT', message: '`samples` must be a non-negative integer.' };
    }
    const decoded = decodePcm(pcmBase64);
    if (!decoded || decoded.length !== samples * 2 || decoded.length % 2 !== 0) {
      return { ok: false, status: 400, code: 'AUDIO_FORMAT', message: '`pcmBase64` must be PCM16 mono and match `samples`.' };
    }
    if (!Number.isInteger(seq) || seq < 0) {
      return { ok: false, status: 400, code: 'BAD_REQUEST', message: '`seq` must be a non-negative integer.' };
    }
    if (request.final !== undefined && typeof request.final !== 'boolean') {
      return { ok: false, status: 400, code: 'BAD_REQUEST', message: '`final` must be a boolean.' };
    }

    const uplink = ctx.uplink;
    if (seq <= uplink.lastAccepted) {
      const reason = uplink.seen.has(seq) ? 'duplicate' : 'stale';
      return { ok: true, body: this.accepted(false, reason) };
    }

    const gap = seq > uplink.lastAccepted + 1 ? seq - uplink.lastAccepted - 1 : 0;
    uplink.lastAccepted = seq;
    uplink.seen.add(seq);
    if (uplink.seen.size > 64) {
      const oldest = seq - 64;
      for (const seen of uplink.seen) {
        if (seen < oldest) uplink.seen.delete(seen);
      }
    }

    const forwarded = ctx.provider.sendAudio(pcmBase64);
    if (forwarded) uplink.audioForwarded = true;
    if (request.final === true) uplink.finalSeen = true;

    if (gap > 0) {
      this.log.warn('audio.gap', { callId, gap });
      // The microphone's own chunks, named as such: the reply-audio gap uses
      // its own sentence, so a user (and a log) can tell "my words did not
      // reach the model" from "the answer's speech was lost on the way back".
      this.enqueue(ctx, {
        type: 'notice',
        level: 'warn',
        text: `Microphone audio gap: ${gap} chunk${gap === 1 ? '' : 's'} lost.`,
      });
    }
    return { ok: true, body: { ...this.accepted(true), gap: gap > 0 ? gap : undefined, forwarded } };
  }

  private accepted(accepted: boolean, reason?: AudioInputResponse['reason']): AudioInputResponse {
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      accepted,
      ...(reason ? { reason } : {}),
      forwarded: false,
    };
  }

  /** §4.4. The single downlink consumer: long-poll with an explicit cursor. */
  private async handleAudioEvents(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const since = this.parseSince(url.searchParams.get('since'));
    if (since === null) {
      this.fail(res, 400, 'BAD_REQUEST', '`since` must be a non-negative integer.');
      return;
    }
    const wait = this.parseWait(url.searchParams.get('wait'));
    if (wait === null) {
      this.fail(res, 400, 'BAD_REQUEST', '`wait` must be `true` or `false`.');
      return;
    }
    const timeout = this.parseTimeout(url.searchParams.get('timeout'));
    if (timeout === null) {
      this.fail(res, 400, 'BAD_REQUEST', '`timeout` must be an integer.');
      return;
    }

    const caller = this.callerOf(req, url);
    this.touch(caller);
    // A window this service has seen attach always gets a context to park on.
    // Without one the reply is the immediate empty batch, which a panel treats
    // as "poll again now" — a spin, not a wait. An id nobody attached with is
    // still refused a context, so a stranger cannot grow the map.
    const ctx =
      this.contextFor(caller) ??
      (caller !== null && this.panelDirectories.has(caller) ? this.createIdleContext(caller) : null);
    if (!ctx) {
      // No call to describe: an immediate empty batch, never another window's.
      this.sendJson(res, 200, this.idleBatch());
      return;
    }

    // The window's own cursor is an acknowledgement: it read everything below
    // `since`. Counting only above it keeps replayable data and stops a
    // caught-up reader from being told about audio it already heard. A cursor
    // past this call's end is not an acknowledgement of anything here.
    if (since <= ctx.cursor && since > ctx.readAck) ctx.readAck = since;

    if (!wait || this.hasNewer(ctx, since)) {
      this.sendJson(res, 200, this.buildBatch(ctx, since));
      return;
    }

    const answer = await this.parkPoll(ctx, since, timeout);
    this.sendJson(res, 200, answer);
  }

  private parseSince(raw: string | null): number | null {
    if (raw === null || raw === '') return 0;
    if (!/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  }

  private parseWait(raw: string | null): boolean | null {
    if (raw === null || raw === '') return true;
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
    return null;
  }

  private parseTimeout(raw: string | null): number | null {
    if (raw === null || raw === '') return 1500;
    if (!/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) return null;
    return Math.min(Math.max(value, 1), LIMITS.pollWaitMaxMs);
  }

  private hasNewer(ctx: CallContext, since: number): boolean {
    return ctx.cursor > since;
  }

  /** A batch for a caller with no call: no ring, no cursor, idle state. */
  private idleBatch(): DownlinkBatch {
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      now: this.now(),
      cursor: 0,
      events: [],
      truncated: false,
      dropped: 0,
      call: idleCall(),
    };
  }

  /** The batch, plus the two flags a panel needs to reset playback (§7.4). */
  private buildBatch(ctx: CallContext, since: number): DownlinkBatch {
    // §7.4 + the review's F3: `truncated` means "the panel's next expected
    // event is no longer replayable". Eviction is not audio-only: audio is
    // evicted when the ring is full, and a disconnect clears every record,
    // control ones included. So pointing at `events[0]` was wrong: the oldest
    // retained record is normally the connect `call_state` at cursor 1, which is
    // never dropped, and the documented trigger could never fire. The highest
    // evicted cursor says it exactly. A cursor above ours is a service restart:
    // also unreplayable.
    const truncated =
      since > ctx.cursor || (ctx.highestDroppedCursor > 0 && since < ctx.highestDroppedCursor);
    const events = ctx.events.filter((entry) => entry.cursor > since).map((entry) => entry.event);
    // `dropped` is "reply-audio records this reader can never receive", derived
    // from the cursors that were evicted above its own `since` (§7.4). It is not
    // a counter consumed by a read: building a batch twice for the same cursor
    // — a retried poll whose reply was lost — reports the same number, and a
    // reader at or past the watermark always hears 0.
    const dropped = this.lossFor(ctx, since);
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      now: this.now(),
      cursor: ctx.cursor,
      events,
      truncated,
      dropped,
      call: ctx.call,
    };
  }

  /**
   * Reply-audio loss above `since`, and the pruning that keeps the record of it
   * bounded.
   *
   * Only entries **above** the reader's cursor are loss: everything below has
   * been delivered, whatever the service's acknowledgement lag says. A reader
   * that has caught up empties the list, which also clears `lostUnknown`: it is
   * past every hole, so the next one starts from a known state.
   */
  private lossFor(ctx: CallContext, since: number): number | null {
    if (ctx.highestDroppedCursor === 0 || since >= ctx.highestDroppedCursor) {
      if (ctx.lostAudio.length > 0) ctx.lostAudio.length = 0;
      ctx.lostUnknown = false;
      return 0;
    }
    if (ctx.lostUnknown) return null;
    let kept = 0;
    for (const cursor of ctx.lostAudio) {
      if (cursor > since) ctx.lostAudio[kept++] = cursor;
    }
    ctx.lostAudio.length = kept;
    return kept;
  }

  private parkPoll(ctx: CallContext, since: number, timeoutMs: number): Promise<DownlinkBatch> {
    return new Promise((resolve) => {
      const entry: ParkedPoll = {
        since,
        timer: setTimeout(() => {
          ctx.parkedPolls = ctx.parkedPolls.filter((candidate) => candidate !== entry);
          resolve(this.buildBatch(ctx, since));
        }, timeoutMs),
        resolve,
      };
      entry.timer.unref?.();
      ctx.parkedPolls.push(entry);
    });
  }

  private wakePollers(ctx: CallContext): void {
    if (ctx.parkedPolls.length === 0) return;
    const parked = ctx.parkedPolls;
    ctx.parkedPolls = [];
    for (const entry of parked) {
      clearTimeout(entry.timer);
      entry.resolve(this.buildBatch(ctx, entry.since));
    }
  }

  /** On shutdown nothing waits: each parked poll is answered with what it has. */
  private rejectParkedPolls(ctx: CallContext): void {
    if (ctx.parkedPolls.length === 0) return;
    const parked = ctx.parkedPolls;
    ctx.parkedPolls = [];
    for (const entry of parked) {
      clearTimeout(entry.timer);
      entry.resolve(this.buildBatch(ctx, entry.since));
    }
  }

  /* ----------------------------------------------------------------------- *
   * Control
   * ----------------------------------------------------------------------- */

  private async handleControl(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    const read = await this.readBody(req, CONTROL_BODY_MAX_BYTES);
    if (!read.ok) {
      if (read.tooLarge) {
        this.fail(res, 400, 'BAD_REQUEST', 'The control body is larger than 64 KiB.');
        return;
      }
      this.fail(res, 400, 'BAD_REQUEST', 'The control body could not be read.');
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(read.text);
    } catch {
      this.fail(res, 400, 'BAD_REQUEST', 'The control body is not JSON.');
      return;
    }
    if (!isRecord(body) || body.v !== PROTOCOL_VERSION || typeof body.action !== 'string') {
      this.fail(res, 400, 'BAD_REQUEST', 'A control body needs `v: 2` and an `action`.');
      return;
    }
    const action = body.action;
    const payload = isRecord(body.payload) ? body.payload : {};

    // §13.2 G13: the query string is the carrier, the header and `attach`'s
    // body are fallbacks, so a host that can carry a header still works.
    // Presence is noted for the caller; nothing here touches a call.
    const caller = this.callerOf(req, url, payload.panelId);
    this.touch(caller);
    const ctx = this.contextFor(caller);

    // §13.2 G1: a control that names a call reaches only that call. A late
    // control from a replaced call — a Stop that left the page before its
    // reconnect — is refused rather than landing in whatever this window runs
    // now. The id is optional because an older panel never sent one.
    if (NAMED_CALL_ACTIONS.has(action)) {
      const named = payload.callId;
      if (typeof named === 'string' && named.length > 0 && ctx?.id !== named) {
        this.fail(res, 409, 'NO_CALL', 'This window has no call by that id.');
        return;
      }
    }

    switch (action) {
      case 'attach':
        await this.handleAttach(res, payload, caller, 'attach');
        return;
      // A panel that proved this service enforces scope sends this action. A
      // historical service has no such case and refuses it before any state
      // change; here it is the same handshake, still gated on the capability.
      case 'attach-confirmed':
        await this.handleAttach(res, payload, caller, 'attach-confirmed');
        return;
      case 'config':
        await this.handleConfig(res, payload, caller);
        return;
      case 'config-persisted':
        if (!this.pendingSave || payload.receipt !== this.pendingSave.receipt) {
          this.fail(res, 409, 'CONFIG_FIELD_REFUSED', 'This Save is no longer current. Save Settings again.');
          return;
        }
        this.pendingSave = null;
        this.sendJson(res, 200, { ok: true, v: 2, action });
        return;
      case 'connect':
        await this.handleConnect(res, payload, caller, 'connect');
        return;
      case 'connect-confirmed':
        await this.handleConnect(res, payload, caller, 'connect-confirmed');
        return;
      case 'scope':
        this.handleScope(res, payload, ctx);
        return;
      case 'position':
        this.handlePosition(res, payload, ctx);
        return;
      case 'disconnect':
        await this.handleDisconnect(res, ctx);
        return;
      case 'interrupt':
        this.handleInterrupt(res, payload, ctx);
        return;
      case 'mute':
        this.handleMute(res, payload, ctx);
        return;
      case 'standby':
        this.handleStandby(res, payload, ctx);
        return;
      case 'tool_result':
        await this.handleToolResult(res, payload, ctx);
        return;
      case 'text':
        this.handleText(res, payload, ctx);
        return;
      default:
        this.fail(res, 400, 'BAD_REQUEST', `Unknown control action: ${action}`);
    }
  }

  /**
   * The explicit protocol revision an `attach` or `connect` must present.
   *
   * Version text cannot carry this: a cached 2.1.0 panel states a scope too, so
   * "has scope" would accept a window that cannot follow the confirmation
   * ordering. A missing or different literal is treated as "cannot state a
   * confirmed boundary" and gets the same reload response as a missing scope.
   * Checked before any context, provider, or owner is touched.
   */
  private hasScopeConfirmation(payload: Record<string, unknown>): boolean {
    return payload.scopeConfirmation === SCOPE_CONFIRMATION_CAPABILITY;
  }

  /**
   * The tool-outcome revision, checked at the same point as the scope
   * revision and before any context, provider or owner exists.
   *
   * A window built before this revision can hold an earlier call's panel
   * action and act on it in its replacement, and it reports a moved screen as
   * one that did not move. The mismatch answers 200, so only the literal is
   * proof; a payload field alone cannot promise it.
   */
  private hasToolSettlement(payload: Record<string, unknown>): boolean {
    return payload.toolSettlement === TOOL_SETTLEMENT_CAPABILITY;
  }

  /**
   * The position-repair revision, checked with the other two on the confirmed
   * handshake and before any context, provider or owner exists.
   *
   * `v1` also names a window that cleared its uncertainty when a reply's
   * position merely equalled its own, so a lost write could outlive the choice
   * it replaced. The service cannot tell which `v1` build a cached window is,
   * so it refuses the literal rather than trust an ambiguous peer.
   */
  private hasPositionRepair(payload: Record<string, unknown>): boolean {
    return payload.positionRepair === POSITION_REPAIR_CAPABILITY;
  }

  /**
   * The speech-stop revision, checked on the confirmed handshake with the
   * position repair and before any context, provider or owner exists.
   *
   * An older window still turns its voice-activity edge into an untargeted
   * `user-speech` control. Accepting it would let the service cancel whichever
   * turn is generating when that control lands, which on a slow transport is
   * the answer to the utterance that started the Stop.
   */
  private hasSafeSpeechStop(payload: Record<string, unknown>): boolean {
    return payload.safeSpeechStop === SAFE_SPEECH_STOP_CAPABILITY;
  }

  private scopeConfirmationRefusal(): { ok: false; code: ServiceErrorCode; field: string; message: string } {
    return {
      ok: false,
      code: 'PANEL_UPDATE_REQUIRED',
      field: 'scopeConfirmation',
      message: 'This ChamberVoice window is out of date. Reload it before making a call.',
    };
  }

  private toolSettlementRefusal(): { ok: false; code: ServiceErrorCode; field: string; message: string } {
    return {
      ok: false,
      code: 'PANEL_UPDATE_REQUIRED',
      field: 'toolSettlement',
      message: 'This ChamberVoice window is out of date. Reload it before making a call.',
    };
  }

  private positionRepairRefusal(): { ok: false; code: ServiceErrorCode; field: string; message: string } {
    return {
      ok: false,
      code: 'PANEL_UPDATE_REQUIRED',
      field: 'positionRepair',
      message: 'This ChamberVoice window is out of date. Reload it before making a call.',
    };
  }

  private safeSpeechStopRefusal(): { ok: false; code: ServiceErrorCode; field: string; message: string } {
    return {
      ok: false,
      code: 'PANEL_UPDATE_REQUIRED',
      field: 'safeSpeechStop',
      message: 'This ChamberVoice window is out of date. Reload it before making a call.',
    };
  }

  /**
   * A window's scope from a control body.
   *
   * `scope` is the handshake: the panel states the boundary it is showing, and
   * the service enforces exactly that. A body without one is a cached panel
   * built before per-call scope, or a client that never learned the contract.
   * The old meaning of `directory` was project-wide, which is wider than the
   * session default this service now enforces, and an older panel has no scope
   * bar to show it. So the body is refused with a reload instruction instead of
   * being given a boundary nobody chose. There is deliberately no fallback to a
   * remembered project and no "null directory means all sessions" branch.
   */
  private scopeFromPayload(
    payload: Record<string, unknown>,
  ): { ok: true; scope: CallScope } | { ok: false; code: ServiceErrorCode; field?: string; message: string } {
    if (payload.scope !== undefined) {
      const parsed = validateCallScope(payload.scope);
      return parsed.ok ? parsed : { ok: false, code: 'BAD_REQUEST', field: parsed.field, message: parsed.message };
    }
    return {
      ok: false,
      code: 'PANEL_UPDATE_REQUIRED',
      message: 'This ChamberVoice window is out of date. Reload it before making a call.',
    };
  }

  /**
   * The directory a call carries for a scope. In session scope this is the
   * roster's project for that id, then whatever the panel named; the scope's
   * session id still decides access even when no directory is known.
   */
  private directoryForScope(scope: CallScope): string | null {
    if (scope.mode === 'project') return scope.directory;
    if (scope.mode === 'session') {
      const found = scope.sessionId ? supervision.get(scope.sessionId) : null;
      return found?.directory ?? scope.directory ?? null;
    }
    return scope.directory ?? null;
  }

  private async handleAttach(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    caller: string | null,
    action: 'attach' | 'attach-confirmed' = 'attach',
  ): Promise<void> {
    const panelId = payload.panelId;
    if (typeof panelId !== 'string' || !PANEL_ID_PATTERN.test(panelId)) {
      this.fail(res, 400, 'BAD_REQUEST', '`panelId` must be 1–64 of A-Z, a-z, 0-9, `_` or `-`.', { field: 'panelId' });
      return;
    }
    if (payload.appVersion !== undefined && typeof payload.appVersion !== 'string') {
      this.fail(res, 400, 'BAD_REQUEST', '`appVersion` must be a string.', { field: 'appVersion' });
      return;
    }
    const directory = payload.directory;
    if (directory !== null && typeof directory !== 'string') {
      this.fail(res, 400, 'BAD_REQUEST', '`directory` must be a string or null.', { field: 'directory' });
      return;
    }

    const owner = caller ?? panelId;
    if (!this.hasScopeConfirmation(payload)) {
      const refusal = this.scopeConfirmationRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (!this.hasToolSettlement(payload)) {
      const refusal = this.toolSettlementRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (action === 'attach-confirmed' && !this.hasPositionRepair(payload)) {
      const refusal = this.positionRepairRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (action === 'attach-confirmed' && !this.hasSafeSpeechStop(payload)) {
      const refusal = this.safeSpeechStopRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    const parsed = this.scopeFromPayload(payload);
    if (!parsed.ok) {
      this.fail(res, 400, parsed.code, parsed.message, { field: parsed.field });
      return;
    }
    this.notePresence(owner);
    if (typeof directory === 'string' && directory.trim().length > 0) {
      // This window's project, kept for its own next call. An existing call's
      // directory is its own: a second window must not redirect its tools.
      this.panelDirectories.set(owner, directory.trim());
    }

    // Key presence is memory-only. A fresh process starts with none and the
    // panel's setup sheet is asked for one when a call needs it.
    this.refreshKeyState();

    const ctx = this.byOwner.get(owner) ?? this.createIdleContext(owner, parsed.scope);
    // Attach describes the window's next call. It may not silently widen a
    // call that is already live: that boundary changes only through `scope`.
    if (ctx.provider === null && ctx.call.phase === 'idle') {
      ctx.scope = parsed.scope;
      ctx.directory = this.directoryForScope(parsed.scope);
    }
    const config = ctx.config;
    const body: AttachResponseBody = {
      ok: true,
      v: 2,
      panelId,
      call: ctx.call,
      scope: ctx.scope,
      capabilities: capabilitiesFor(config.provider),
      config,
      keys: this.keys,
      cursor: ctx.cursor,
      limits: this.limits(),
    };
    // The reply echoes the action that was sent, so the panel's typed client can
    // narrow on the same discriminator it used for the request.
    this.sendJson(res, 200, action === 'attach-confirmed'
      ? { ...body, action }
      : { ...body, action: 'attach' });
  }

  /**
   * A window's own scope choice, before or during a call.
   *
   * This is the only way a live call's boundary moves. Attach and connect
   * describe the next call; neither rewrites a call that already exists. The
   * epoch goes up on every accepted change, so a panel tool stranded under the
   * old boundary is void rather than an instruction the window no longer holds.
   */
  private handleScope(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    const parsed = validateCallScope(payload.scope);
    if (!parsed.ok) {
      this.fail(res, 400, 'BAD_REQUEST', parsed.message, { field: parsed.field });
      return;
    }
    if (!ctx) {
      this.fail(res, 409, 'NO_CALL', 'This window has not attached yet.');
      return;
    }
    // A scope write without a usable ordering number cannot be settled against
    // an older write: it might land after the choice it replaced. The current
    // panel always sends one; a window that cannot is out of date and is
    // refused before its boundary changes.
    const intent =
      typeof payload.intent === 'number' && Number.isInteger(payload.intent) && payload.intent >= 0
        ? payload.intent
        : null;
    if (intent === null) {
      const refusal = this.scopeConfirmationRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: 'intent' });
      return;
    }
    // The position travels with the same write and the same ordering as the
    // boundary. A malformed value is refused; an absent one is not a position
    // of its own, so the service keeps the last one it accepted and every
    // record stays stamped with it. The panel then refuses those records —
    // missing never authorizes a move — without the write failing outright.
    let navRevision = ctx.navRevision;
    if (payload.navRevision !== undefined) {
      const parsedNav =
        typeof payload.navRevision === 'number' &&
        Number.isInteger(payload.navRevision) &&
        payload.navRevision >= 0
          ? payload.navRevision
          : null;
      if (parsedNav === null) {
        const refusal = this.scopeConfirmationRefusal();
        this.fail(res, 400, refusal.code, refusal.message, { field: 'navRevision' });
        return;
      }
      navRevision = parsedNav;
    }
    // A window's choices are ordered by its own intent number. Two requests can
    // reach this handler in the opposite order from the one they were made in;
    // applying the older one last would leave the call on a boundary the person
    // already replaced — a widening they had already narrowed, for instance.
    // An older intent is answered with what is enforced now, and changes nothing.
    if (intent < ctx.scopeIntent) {
      const stale: Extract<ControlResponse, { action: 'scope' }> = {
        ok: true,
        v: 2,
        action: 'scope',
        scope: ctx.scope,
        scopeEpoch: ctx.scopeEpoch,
        scopeIntent: ctx.scopeIntent,
        navRevision: ctx.navRevision,
        callId: ctx.call.callId,
      };
      this.sendJson(res, 200, stale);
      return;
    }
    ctx.scopeIntent = intent;
    // Only a write that passed the ordering check moves the position. A late
    // write answered above must not make an older decision look current. The
    // position is a high-water mark for the call, not this write's value: a
    // repair may already have raised it above a write that was delayed on the
    // wire, and accepting that write must not lower it again, or every record
    // the service stamps from now on would look older than the window's own.
    ctx.navRevision = Math.max(ctx.navRevision, navRevision);
    const changed = !sameScope(ctx.scope, parsed.scope);
    if (changed) {
      ctx.scope = parsed.scope;
      ctx.directory = this.directoryForScope(parsed.scope);
      ctx.scopeEpoch += 1;
      // A `show` the window already holds is answered by the window: its
      // result says whether the move ran. A record the window has not received
      // is refused by the panel on delivery, and says it did not run.
      // Queued news is re-routed under the new boundary: a line only a wider
      // scope could hear is held, not spoken late.
      announcements.retry();
      if (ctx.provider !== null && CALL_PHASES_ACTIVE.has(ctx.call.phase)) {
        this.enqueue(ctx, {
          type: 'scope',
          scope: ctx.scope,
          scopeEpoch: ctx.scopeEpoch,
          scopeIntent: ctx.scopeIntent,
          callId: ctx.id,
        });
      }
    }
    const response: Extract<ControlResponse, { action: 'scope' }> = {
      ok: true,
      v: 2,
      action: 'scope',
      scope: ctx.scope,
      scopeEpoch: ctx.scopeEpoch,
      scopeIntent: ctx.scopeIntent,
      navRevision: ctx.navRevision,
      callId: ctx.call.callId,
    };
    this.sendJson(res, 200, response);
  }

  /**
   * The position-only repair.
   *
   * A definite refusal settles the write that was refused, but the window may
   * still be ahead of the position this call stamps on its decisions. The older
   * repair re-sent the window's cached boundary as a scope write. That is only
   * correct while the cached boundary is still the enforced one: if the service
   * had applied a narrowing whose acknowledgement was lost, the replay widened
   * access the person had already given up, and a stale window could replay a
   * broader boundary as an ordinary choice.
   *
   * This handler touches nothing but `navRevision`. It takes nor derives any
   * boundary from the request, so it cannot widen, cannot undo an applied
   * narrowing and cannot replace a newer human choice; it only reports the
   * boundary, epoch and ordered intent the service already enforces, which the
   * window paints. It never lowers the position either: a repair that arrives
   * after a newer decision must not make that decision look stale. The read and
   * the write run without an `await`, so no scope write can interleave between
   * them.
   */
  private handlePosition(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    if (!ctx) {
      this.fail(res, 409, 'NO_CALL', 'This window has not attached yet.');
      return;
    }
    const navRevision = payload.navRevision;
    if (typeof navRevision !== 'number' || !Number.isInteger(navRevision) || navRevision < 0) {
      this.fail(res, 400, 'BAD_REQUEST', '`navRevision` must be a non-negative integer.', {
        field: 'navRevision',
      });
      return;
    }
    if (navRevision > ctx.navRevision) ctx.navRevision = navRevision;
    const response: Extract<ControlResponse, { action: 'position' }> = {
      ok: true,
      v: 2,
      action: 'position',
      scope: ctx.scope,
      scopeEpoch: ctx.scopeEpoch,
      scopeIntent: ctx.scopeIntent,
      navRevision: ctx.navRevision,
      callId: ctx.call.callId,
    };
    this.sendJson(res, 200, response);
  }

  /**
   * Best-effort setup card update. The saved config and the call result never
   * depend on the host badge, and a host that throws or never answers must not
   * hold the control response open.
   */
  private updateSetupCard(message: string | null): void {
    if (this.setupCardStopped) return;
    this.setupCardDesired = message;
    void this.flushSetupCard();
  }

  /**
   * One worker applies the requested card states in order, coalescing to the
   * newest. A clear already handed to a slow host cannot land after a later
   * missing-key message: the message is not sent until the clear has settled,
   * so the last state the host applies is always the last one requested. The
   * worker is never awaited by a control reply. Each failure logs a fixed line
   * with no payload, because a host error may carry the key it was handed.
   */
  private async flushSetupCard(): Promise<void> {
    if (this.setupCardStopped || this.setupCardInFlight) return;
    this.setupCardInFlight = true;
    try {
      for (;;) {
        if (this.setupCardStopped) {
          this.setupCardDesired = undefined;
          break;
        }
        const message = this.setupCardDesired;
        if (message === undefined) break;
        this.setupCardDesired = undefined;
        try {
          await this.host.needsConfiguration(message);
        } catch {
          // A failure after shutdown is the stop itself, not a badge failure.
          if (!this.setupCardStopped) {
            this.log.warn(message === null ? 'config.badge_clear_failed' : 'config.badge_update_failed');
          }
        }
      }
    } finally {
      this.setupCardInFlight = false;
    }
  }

  private async handleConfig(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    caller: string | null,
  ): Promise<void> {
    for (const key of Object.keys(payload)) {
      if (key !== 'provider' && key !== 'model' && key !== 'voice' && key !== 'apiKey' && !(key === 'persist' && payload.persist === true)) {
        this.fail(res, 400, 'CONFIG_FIELD_REFUSED', `\`${key}\` is not a setting ChamberVoice accepts here.`, { field: key });
        return;
      }
    }
    const provider = payload.provider;
    if (!isListedProviderId(provider)) {
      // §13 R2: an alias (`fish-audio`, `openai-compatible`) never crosses the
      // wire, and a hidden id (`composed`) has no route from the panel.
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', '`provider` must be gemini-live or openai-realtime.', { field: 'provider' });
      return;
    }
    const apiKey = payload.apiKey;
    if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey.length > 512 || /\s/.test(apiKey))) {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', '`apiKey` must be a single line of at most 512 characters.', { field: 'apiKey' });
      return;
    }
    const model = payload.model;
    if (typeof model !== 'string' || !MODEL_PATTERN.test(model)) {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', '`model` is not a valid model id.', { field: 'model' });
      return;
    }
    const voice = payload.voice;
    if (voice !== null && (typeof voice !== 'string' || !VOICE_PATTERN.test(voice))) {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', '`voice` must be a short name or null.', { field: 'voice' });
      return;
    }

    if (this.pendingSave && (payload.persist !== true || (this.pendingSave.needsKey && !apiKey))) {
      this.fail(res, 409, 'CONFIG_FIELD_REFUSED', 'Settings were not saved. Re-enter the key and save again.');
      return;
    }
    if (payload.persist === true) this.pendingSave = { receipt: randomUUID(), needsKey: !!apiKey };

    // A Save never rewrites a running call. The provider, model and voice of a
    // live call are its snapshot: changing them under an open adapter sends one
    // frame the model never agreed to, and with two calls it would be a
    // neighbour's settings landing in this one's session. The save seeds the
    // *next* call instead; `appliedToLive` is always false and says so.
    const ctx = this.contextFor(caller);
    const liveCtx =
      ctx !== null && ctx.provider !== null && CALL_PHASES_ACTIVE.has(ctx.call.phase) ? ctx : null;

    const next: PanelConfig = { provider, model, voice: voice ?? null };
    this.panelConfig = next;
    // A context with no live call has no snapshot to protect: its config is
    // simply what its next call will use.
    if (ctx && !liveCtx) ctx.config = next;

    if (typeof apiKey === 'string') {
      const trimmed = apiKey.trim();
      this.panelKeys[provider] = trimmed.length > 0 ? trimmed : null;
      this.refreshKeyState();
      // The setup card is the host's explanation of why a call cannot start.
      // Once a key is saved, that explanation is no longer true, so clear it
      // now rather than only after a successful connect (which a bad key never
      // reaches). The save itself already happened; a host badge failure must
      // not turn it into a 500, and a host that never answers must not hold the
      // reply. No exception payload, because a host error may carry the key it
      // was handed.
      if (trimmed.length > 0) {
        this.updateSetupCard(null);
      }
    }

    const response: ControlResponse = { ok: true, v: 2, action: 'config', config: next, appliedToLive: false,
      ...(this.pendingSave ? { receipt: this.pendingSave.receipt } : {}) };
    this.sendJson(res, 200, response);
  }

  private async handleConnect(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    caller: string | null,
    action: 'connect' | 'connect-confirmed' = 'connect',
  ): Promise<void> {
    // A direct connect is the same handshake as attach: a cached panel can skip
    // attach after a service restart, so this check is first, before a previous
    // context is discarded, a call is allocated, or an owner changes.
    if (!this.hasScopeConfirmation(payload)) {
      const refusal = this.scopeConfirmationRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (!this.hasToolSettlement(payload)) {
      const refusal = this.toolSettlementRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (action === 'connect-confirmed' && !this.hasPositionRepair(payload)) {
      const refusal = this.positionRepairRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    if (action === 'connect-confirmed' && !this.hasSafeSpeechStop(payload)) {
      const refusal = this.safeSpeechStopRefusal();
      this.fail(res, 400, refusal.code, refusal.message, { field: refusal.field });
      return;
    }
    // Config is the dial seed. Never interpret an unavailable requested id as
    // permission to use that seed, or discard a previous context on refusal.
    if (!isListedProviderId(this.panelConfig.provider) || payload.provider === 'composed') {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', 'Composed is unavailable in this release.', { field: 'provider' });
      return;
    }
    if (payload.provider !== undefined && payload.provider !== this.panelConfig.provider) {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', 'The selected provider differs from the configured provider. Save it again.', { field: 'provider' });
      return;
    }
    if (this.pendingSave || (payload.model !== undefined && payload.model !== this.panelConfig.model) ||
        (payload.voice !== undefined && payload.voice !== this.panelConfig.voice)) {
      this.fail(res, 400, 'CONFIG_FIELD_REFUSED', 'Settings changed or were not saved. Check Settings before calling.');
      return;
    }
    const directory = payload.directory;
    if (directory !== undefined && directory !== null && typeof directory !== 'string') {
      this.fail(res, 400, 'BAD_REQUEST', '`directory` must be a string or null.', { field: 'directory' });
      return;
    }
    const owner = caller ?? ANONYMOUS_OWNER;
    const parsed = this.scopeFromPayload(payload);
    if (!parsed.ok) {
      this.fail(res, 400, parsed.code, parsed.message, { field: parsed.field });
      return;
    }
    const previous = this.byOwner.get(owner) ?? null;
    // Only *this window's* live call refuses. Another window's call is not a
    // reason to refuse: that is the whole point of the change.
    if (previous && previous.provider !== null && CALL_PHASES_ACTIVE.has(previous.call.phase)) {
      this.fail(res, 409, 'CALL_BUSY', 'A call is already open. Disconnect it first.');
      return;
    }
    if (previous !== null) {
      // Whatever reply audio this window never read is about to be unreplayable
      // and can only be counted while the records still exist. Control records
      // are not carried over on purpose: the new call writes its own state,
      // transcript and error records, so an old `call_state` is superseded
      // rather than lost, and a reader that was drained at the boundary is not
      // told its next record vanished.
      for (const entry of previous.events) {
        if (entry.event.type === 'audio') this.noteUnreplayable(previous, entry);
      }
      this.discardContext(previous);
    }
    if (this.liveCallCount() >= MAX_CONCURRENT_CALLS) {
      this.fail(res, 409, 'CALL_BUSY', `ChamberVoice is already in ${MAX_CONCURRENT_CALLS} calls. End one first.`);
      return;
    }

    // The host captures the microphone per frame, and `microphone-open` carries
    // no device identity: one physical input and two inputs look the same to
    // every layer above the host. So a call that starts while another live call
    // has the microphone open begins muted. Silence is the only safe default;
    // the reply says why, and unmuting is the person's explicit choice. The gate
    // is the service's too, so a panel that keeps posting is refused at
    // `/audio/input` rather than reaching a second project.
    const captureInUse = this.liveCalls().some((ctx) => ctx.call.micGate === 'open');

    const callId = randomUUID();
    // The scope is this call's own: the panel named one, or its legacy
    // `directory` means project scope. A new call never inherits the previous
    // call's boundary — a window that widened once does not stay wide.
    const scope = parsed.scope;
    const project = this.directoryForScope(scope);
    // Snapshot the config: the global seed may move while this call runs, and a
    // neighbour's Save must not rewrite what this call is.
    const ctx = new CallContext(callId, owner, scope, project, { ...this.panelConfig });
    if (action === 'connect-confirmed') ctx.confirmedStops = new Map();
    if (previous !== null) {
      // A window's cursor keeps counting across its own calls. The panel holds
      // one `since` for its whole life; restarting at 0 on every reconnect
      // would make each new call look truncated to it. The loss bookkeeping
      // travels with it: what the previous call made unreplayable is still
      // unreplayable, and `dropped` must stay consistent with the watermark.
      ctx.cursor = previous.cursor;
      ctx.highestDroppedCursor = previous.highestDroppedCursor;
      ctx.readAck = previous.readAck;
      ctx.lostAudio = [...previous.lostAudio];
      ctx.lostUnknown = previous.lostUnknown;
    }
    this.calls.set(callId, ctx);
    this.byOwner.set(owner, ctx);
    this.notePresence(owner);

    this.refreshKeyState();
    const providerId = ctx.config.provider;
    if (!this.panelKeys[providerId]) {
      const message = `No ${PROVIDER_LABELS[providerId]} key is set. Open Settings and add one to start the call.`;
      // The card is the host's way of explaining setup; the panel's setup
      // sheet is where the key is entered. Cleared once a call connects.
      this.updateSetupCard(message);
      await this.failConnect(res, {
        code: 'MISSING_KEY',
        message,
        retryable: false,
      }, ctx);
      return;
    }

    let callConfig: CallConfig;
    try {
      callConfig = this.buildCallConfig(providerId, ctx.config);
    } catch (error) {
      await this.failConnect(res, { code: 'INVALID_CONFIG', message: messageOf(error), retryable: false }, ctx);
      return;
    }

    let provider: CallProvider;
    try {
      provider = this.buildProvider(providerId, callConfig, {
        log: (message, detail) => this.log.info(message, detail),
      });
    } catch (error) {
      const code = error instanceof CallProviderError ? error.code : 'INVALID_CONFIG';
      await this.failConnect(res, { code, message: messageOf(error), retryable: false }, ctx);
      return;
    }

    // §13.2 G6 / R1: bound before `connect()` resolves and therefore before any
    // `sendText` can reach this provider. A second call does not steal the
    // voice from the first; see `bindAnnouncements`.
    this.bindAnnouncements();

    ctx.usage = null;
    ctx.lastError = null;
    ctx.audioSeq = 0;
    ctx.uplink = { callId, lastAccepted: -1, seen: new Set(), finalSeen: false, audioForwarded: false };
    ctx.call = {
      phase: 'connecting',
      callId,
      // §13 R7: the values the service asked for, never the adapter's echo.
      provider: providerId,
      model: callConfig.model,
      voice: callConfig.voice ?? null,
      generation: 1,
      startedAt: this.now(),
      micGate: captureInUse ? 'muted' : 'open',
      standbyDeadline: null,
    };
    ctx.heldCaptureAtStart = captureInUse;
    ctx.provider = provider;
    ctx.assistantSpeaking = false;
    ctx.executor = this.buildExecutor(ctx);
    this.attachProviderEvents(ctx, provider);
    this.emitCallState(ctx);

    try {
      await provider.connect();
    } catch (error) {
      ctx.provider = null;
      ctx.uplink = null;
      this.unbindAnnouncements();
      await provider.close('connect-failed').catch(() => undefined);
      const code = error instanceof CallProviderError ? error.code : 'UNKNOWN';
      ctx.call = { ...ctx.call, phase: 'idle', callId: null, generation: 0, startedAt: null };
      await this.failConnect(res, {
        code,
        message: messageOf(error),
        retryable: error instanceof CallProviderError ? error.retryable : false,
      }, ctx);
      return;
    }

    if (ctx.call.phase === 'connecting' && provider.getState() === 'ready') {
      ctx.call = { ...ctx.call, phase: 'ready' };
      this.emitCallState(ctx);
    }
    // The setup card has done its job once a call is live. The call is already
    // ready; a host that throws or never answers must not turn success into a
    // 500 or hold the connect reply.
    this.updateSetupCard(null);

    const body: ConnectResponseBody = {
      ok: true,
      v: 2,
      call: ctx.call,
      scope: ctx.scope,
      scopeEpoch: ctx.scopeEpoch,
      capabilities: provider.capabilities,
      captureInUse,
    };
    this.sendJson(res, 200, action === 'connect-confirmed'
      ? { ...body, action }
      : { ...body, action: 'connect' });
  }

  /** A failed connect: one `error` record, one `call_state`, and a typed error body. */
  private async failConnect(
    res: http.ServerResponse,
    failure: { code: CallProviderErrorCode; message: string; retryable: boolean },
    ctx: CallContext,
  ): Promise<void> {
    const at = this.now();
    const message = this.redactSecrets(failure.message);
    ctx.lastError = { code: failure.code, message, retryable: failure.retryable, at };
    this.enqueue(ctx, { type: 'error', code: failure.code, message, retryable: failure.retryable });
    this.emitCallState(ctx);
    const status = CONNECT_STATUS[failure.code] ?? 500;
    this.fail(res, status, failure.code, message, { retryable: failure.retryable });
  }

  private buildCallConfig(providerId: ProviderId, config: PanelConfig): CallConfig {
    const capabilities: CallCapabilities = capabilitiesFor(providerId);
    return {
      provider: providerId,
      apiKey: this.panelKeys[providerId] ?? '',
      model: config.model,
      ...(config.voice ? { voice: config.voice } : {}),
      instructions: buildSystemPrompt(),
      tools: TOOL_DECLARATIONS,
      inputAudio: capabilities.inputAudio,
      outputAudio: capabilities.outputAudio,
      turnDetection: { mode: capabilities.turnDetection },
    };
  }

  private async handleDisconnect(res: http.ServerResponse, ctx: CallContext | null): Promise<void> {
    const provider = ctx?.provider ?? null;
    if (!ctx || !provider) {
      this.fail(res, 409, 'NO_CALL', 'There is no call to disconnect.');
      return;
    }
    await this.closeCall(ctx, 'panel-disconnect');
    const response: ControlResponse = { ok: true, v: 2, action: 'disconnect', call: ctx.call };
    this.sendJson(res, 200, response);
  }

  /**
   * Ends one context's call and keeps the context, so its window can read the
   * `closed` state it earned.
   *
   * Dropping everything the provider already produced: nobody is left to play
   * it. Everything through `cursor` is now unreplayable, so the eviction
   * watermark advances with it: a panel parked with unread records across the
   * close must be told it lost them (`truncated`), while a drained panel
   * (`since === cursor`) still hears `false`.
   */
  private async closeCall(ctx: CallContext, reason: string): Promise<void> {
    const provider = ctx.provider;
    ctx.provider = null;
    ctx.uplink = null;
    ctx.activeAssistantTurnId = null;
    this.unbindAnnouncements();
    if (provider) {
      await provider.close(reason).catch((error: unknown) => {
        this.log.warn('call.close_failed', { message: messageOf(error) });
      });
    }
    // Everything the reader had not acknowledged is about to become
    // unreplayable, and how that is recorded depends on who ended the call.
    //
    //  - The panel hung up (`panel-disconnect`): the tail it never read is a
    //    discontinuity it chose, not speech lost on the way to it. The watermark
    //    rises so `truncated` stays honest, and the count becomes `null` — "some
    //    speech could not be replayed" — rather than a number that blames the
    //    user's own Hang up for lost audio.
    //  - Anything else (the window vanished, the provider died): the reader did
    //    not choose this, so every unread record is recorded and audio loss is
    //    counted exactly.
    //
    // A reader already at `cursor` missed nothing either way and is told 0.
    if (reason === 'panel-disconnect') {
      // `null` is a claim about *speech*. A tail made only of control records
      // (a transcript line the window had not read yet) is not reply audio, and
      // the new call writes its own state, so it must not be reported as
      // "some reply speech could not be replayed".
      if (
        ctx.events.some((entry) => entry.event.type === 'audio' && entry.cursor > ctx.readAck)
      ) {
        ctx.lostUnknown = true;
      }
      ctx.highestDroppedCursor = Math.max(ctx.highestDroppedCursor, ctx.cursor);
    } else {
      for (const entry of ctx.events) this.noteUnreplayable(ctx, entry);
    }
    ctx.events.length = 0;
    ctx.audioBytesInRing = 0;
    ctx.audioMsInRing = 0;
    ctx.call = { ...ctx.call, phase: 'closed', callId: null, standbyDeadline: null, micGate: 'open' };
    ctx.closedAt = this.now();
    this.clearStandbyTimer(ctx);
    this.emitCallState(ctx);
  }

  private handleInterrupt(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    const reason = payload.reason;
    if (reason !== 'user-speech' && reason !== 'operator') {
      this.fail(res, 400, 'BAD_REQUEST', '`reason` must be `user-speech` or `operator`.', { field: 'reason' });
      return;
    }
    if (!ctx?.provider || ctx.call.phase === 'idle' || ctx.call.phase === 'closed') {
      this.fail(res, 409, 'NO_CALL', 'There is no call to interrupt.');
      return;
    }
    const requestedTurnId =
      typeof payload.turnId === 'string' && payload.turnId.length > 0 ? payload.turnId : null;
    const requestedGeneration =
      typeof payload.generation === 'number' && Number.isSafeInteger(payload.generation) && payload.generation > 0
        ? payload.generation
        : null;
    // An automatic Stop (`user-speech`) must name the reply it cuts. A panel
    // whose own voice activity only crossed a threshold cannot prove which reply
    // the person is talking over; resolving that from the active turn cancels
    // the answer to the very utterance that triggered the Stop. A peer that
    // advertises `safe-speech-stop.v1` never sends this shape, and an older one
    // is refused at the handshake, so the only remaining caller is a bug. Refuse
    // it instead of falling back to the unsafe resolution.
    if (reason === 'user-speech' && requestedTurnId === null) {
      this.fail(res, 400, 'BAD_REQUEST', '`user-speech` must name the reply it interrupts.', { field: 'turnId' });
      return;
    }
    const receipts = reason === 'operator' ? ctx.confirmedStops : null;
    if (receipts && (!requestedTurnId || payload.callId !== ctx.id)) {
      this.fail(res, 400, 'BAD_REQUEST', 'A Stop must name its original call and reply.');
      return;
    }
    // A named Stop says exactly which reply the panel cut. The provider may
    // already have moved on: the panel holds A, the adapter is generating B,
    // and a blind `interrupt()` would cancel B — speech this Stop never named.
    // A confirmed Stop requires both an unfinished service turn and positive
    // adapter ownership now. An idle adapter may still have queued user input.
    if (requestedTurnId !== null) {
      if (receipts?.has(requestedTurnId)) {
        this.sendJson(res, 200, {
          ok: true, v: 2, action: 'interrupt', generation: ctx.call.generation,
          adapterNotified: receipts.get(requestedTurnId),
        });
        return;
      }
      const owns = receipts !== null
        ? ctx.activeAssistantTurnId === requestedTurnId && ctx.provider.ownsTurn?.(requestedTurnId) === true
        : (ctx.provider.ownsTurn?.(requestedTurnId) ?? (ctx.activeAssistantTurnId === null || ctx.activeAssistantTurnId === requestedTurnId));
      // Reserve before dispatch: an adapter can throw after sending. Never
      // dispatch again merely because completion could not be confirmed.
      receipts?.set(requestedTurnId, false);
      const adapterNotified = owns && ctx.provider.interrupt(reason) !== false;
      if (adapterNotified) receipts?.set(requestedTurnId, true);
      if (!owns && receipts) ctx.provider.noteStoppedPlayback?.(requestedTurnId);
      // A named Stop does not raise the floor: the id fences the reply it cut,
      // and a newer reply the panel has not received must still play. Adopt a
      // panel floor that is ahead (an earlier echo was lost) so the panel is
      // not left retrying a bump this handler would never echo.
      if (requestedGeneration !== null && requestedGeneration > ctx.call.generation) {
        ctx.call = { ...ctx.call, generation: requestedGeneration };
      }
      this.enqueue(ctx, {
        type: 'interrupted',
        gen: ctx.call.generation,
        source: 'panel',
        turnId: requestedTurnId,
        atMs: this.now(),
      });
      const response: ControlResponse = {
        ok: true,
        v: 2,
        action: 'interrupt',
        generation: ctx.call.generation,
        adapterNotified,
      };
      this.sendJson(res, 200, response);
      return;
    }
    // No reply was named (an older panel, or a Stop before any reply was
    // audible): read the identity before stopping. OpenAI and composed seal the
    // cancelled turn *inside* `interrupt()` (an empty final assistant
    // transcript), and that seal clears the field. Naming it on the record is
    // what lets that panel drop the stopped reply's late tail without guessing
    // at the next reply.
    const turnId = ctx.activeAssistantTurnId;
    ctx.provider.interrupt(reason);
    // No `assistantSpeaking = false` here. §13.2 G6: the flag is the model's
    // own turn, and only the provider that actually ended the turn can say it
    // ended. OpenAI and composed seal a cancelled turn with a final assistant
    // transcript, and the transcript listener above clears the flag on it.
    // Gemini keeps generating after a control Stop, so clearing here would
    // claim nobody is talking while its model still is - the announcer then
    // wrote a line into a live turn (measured 182-209 ms after the Stop).
    // `interrupted` must not clear it either: one Stop is one bump (§4.5, F4).
    this.bumpGeneration(ctx);
    if (requestedGeneration !== null && requestedGeneration > ctx.call.generation) {
      ctx.call = { ...ctx.call, generation: requestedGeneration };
    }
    this.enqueue(ctx, { type: 'interrupted', gen: ctx.call.generation, source: 'panel', turnId, atMs: this.now() });
    const response: ControlResponse = { ok: true, v: 2, action: 'interrupt', generation: ctx.call.generation };
    this.sendJson(res, 200, response);
  }

  private handleMute(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    const muted = payload.muted;
    if (typeof muted !== 'boolean') {
      this.fail(res, 400, 'BAD_REQUEST', '`muted` must be a boolean.', { field: 'muted' });
      return;
    }
    if (!ctx?.provider || ctx.call.phase === 'idle' || ctx.call.phase === 'closed') {
      // §13.2 G12: a request that arrives after the call closed is `NO_CALL`,
      // and mute must not move the gate of a call nobody has any more.
      this.fail(res, 409, 'NO_CALL', 'Mute needs an open call.');
      return;
    }
    const gate: MicGate = muted ? 'muted' : 'open';
    // §13.1 F5: the action sets the gate, the reply reports it. Mute clears any
    // standby deadline, which `setGate(gate, null)` does for both gate kinds.
    this.setGate(ctx, gate, null);
    const response: Extract<ControlResponse, { action: 'mute' }> = { ok: true, v: 2, action: 'mute', micGate: gate };
    this.sendJson(res, 200, response);
  }

  private handleStandby(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    const on = payload.on;
    if (typeof on !== 'boolean') {
      this.fail(res, 400, 'BAD_REQUEST', '`on` must be a boolean.', { field: 'on' });
      return;
    }
    let minutes: number | undefined;
    if (payload.minutes !== undefined) {
      const value = payload.minutes;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 180) {
        this.fail(res, 400, 'BAD_REQUEST', '`minutes` must be an integer from 1 to 180.', { field: 'minutes' });
        return;
      }
      minutes = value;
    }
    if (!ctx?.provider || ctx.call.phase === 'idle' || ctx.call.phase === 'closed') {
      this.fail(res, 409, 'NO_CALL', 'Standby needs an open call.');
      return;
    }
    // A panel action carries the call it was decided for. If that call has
    // been replaced, applying it here would change the microphone of a call
    // nobody asked about. `TOOL_UNKNOWN_CALL` is the silent refusal the panel
    // already knows how to read: the request belongs to a call it no longer
    // holds.
    const binding = payload.callId;
    if (binding !== undefined && binding !== ctx.call.callId) {
      this.fail(
        res,
        409,
        'TOOL_UNKNOWN_CALL',
        'That request belongs to a call that has ended.',
      );
      return;
    }
    if (on) {
      const deadline = minutes === undefined ? null : this.now() + minutes * 60_000;
      // F5: from a muted gate this settles on 'standby'. The deadline is
      // `null` when the panel named no minutes: standby until woken.
      this.setGate(ctx, 'standby', deadline, minutes);
      const response: Extract<ControlResponse, { action: 'standby' }> = { ok: true, v: 2, action: 'standby', micGate: 'standby', deadline };
      this.sendJson(res, 200, response);
      return;
    }
    // F5: standby{on:false} restores 'open' whatever the gate was.
    this.setGate(ctx, 'open', null);
    const response: Extract<ControlResponse, { action: 'standby' }> = { ok: true, v: 2, action: 'standby', micGate: 'open', deadline: null };
    this.sendJson(res, 200, response);
  }

  private async handleToolResult(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): Promise<void> {
    const callId = payload.callId;
    if (typeof callId !== 'string' || callId.length === 0) {
      this.fail(res, 400, 'TOOL_OUTPUT_INVALID', '`callId` is required.', { field: 'callId' });
      return;
    }
    const validated = validateToolOutput(payload.output, this.secretValues);
    if (!validated.ok) {
      this.fail(res, 400, 'TOOL_OUTPUT_INVALID', validated.message, { field: validated.field });
      return;
    }
    // §13 F3: 200 always means accepted; unknown or answered is a 409. The
    // executor owns the `unknown` verdict: one answer per call, and a second
    // body for the same id is a 409, never a second 200. A caller with no call
    // has no executor, so a neighbour's tool id falls through here too.
    const executor = ctx?.executor ?? null;
    if (!executor) {
      this.fail(res, 409, 'TOOL_UNKNOWN_CALL', 'That request has already been answered, or ChamberVoice is no longer waiting on it.');
      return;
    }
    let verdict: 'accepted' | 'unknown' = 'unknown';
    try {
      verdict = await executor.acceptPanelResult(callId, validated.output);
    } catch (error) {
      this.log.warn('tool.accept_failed', { callId, message: messageOf(error) });
      verdict = 'unknown';
    }
    if (verdict !== 'accepted') {
      this.fail(res, 409, 'TOOL_UNKNOWN_CALL', 'That request has already been answered, or ChamberVoice is no longer waiting on it.');
      return;
    }
    const response: ControlResponse = { ok: true, v: 2, action: 'tool_result', accepted: true };
    this.sendJson(res, 200, response);
  }

  private handleText(
    res: http.ServerResponse,
    payload: Record<string, unknown>,
    ctx: CallContext | null,
  ): void {
    const text = payload.text;
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > 4000) {
      this.fail(res, 400, 'BAD_REQUEST', '`text` must be 1–4000 characters.', { field: 'text' });
      return;
    }
    if (!ctx?.provider || ctx.call.phase === 'idle' || ctx.call.phase === 'closed') {
      this.fail(res, 409, 'NO_CALL', 'There is no call to send text to.');
      return;
    }
    const accepted = ctx.provider.sendText(text, { role: 'user', endTurn: true });
    const response: ControlResponse = { ok: true, v: 2, action: 'text', accepted };
    this.sendJson(res, 200, response);
  }

  /* ----------------------------------------------------------------------- *
   * Session events: the four types the manifest subscribes to.
   *
   * The host posts these to the service itself (`SESSION_EVENTS_PATH`, wire v1),
   * which is how standby wakes: §7.5 arms a wake on any of the four. This is
   * not one of the six panel routes and its reply is the host's `{ok}` shape,
   * not `ErrorResponse` — the host reads only `ok` and `error`.
   * ----------------------------------------------------------------------- */

  private async handleSessionEvent(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const read = await this.readBody(req, SESSION_EVENT_BODY_MAX_BYTES);
    if (!read.ok) {
      this.sendJson(res, 400, { ok: false, error: 'The session event body could not be read.' });
      return;
    }
    const request: GuestSessionEventRequest | null = readSessionEventRequest(read.text);
    if (!request) {
      this.sendJson(res, 400, { ok: false, error: 'Unsupported session event body.' });
      return;
    }
    const type = request.event.type;
    const sessionId = request.event.session.id;
    // §13.2 G14: an event naming a session this service has never been told
    // about folds to nothing. It is **never** a 4xx: the host treats any
    // non-200 from this route as a failed delivery, clears its whole queue and
    // backs off 30 s for every session event
    // (`web/server/lib/sessions/session-events.js:460`, `:405-409`), so one
    // stale event — a turn that ended across a service restart, when the
    // in-memory roster is empty — would black out standby wakes and
    // announcements. The check never stopped forgery either (the panel reaches
    // this route through the same unfiltered proxy), so the residual injection
    // surface is recorded as an upstream ask instead.
    if (type !== 'session-created' && type !== 'turn-started' && supervision.get(sessionId) === null) {
      this.logUnknownSessionEvent(type, sessionId);
      this.sendJson(res, 200, { ok: true });
      return;
    }
    // The roster folds every event; the four subscribed types can also wake a
    // call in standby (§7.5), and a non-null announcement is spoken.
    //
    // Everything from here on is inside one guard, because §13.2 G14 is a
    // promise about the *status code*, not about the collaborators: a throwing
    // roster, a throwing `sendText` on the unbound-announcer fallback, or any
    // future step in the fold would otherwise escape as a 500, and the host
    // treats any non-200 as a failed delivery for every session event. One
    // lost event is survivable; a 30 s blackout of standby wakes is not.
    try {
      const change = supervision.record(request);
      if (type === 'turn-finished' || type === 'turn-failed' || type === 'permission-asked' || type === 'question-asked') {
        this.wakeStandby({
          sessionId: change?.session.id ?? sessionId,
          directory: change?.session.directory ?? null,
        });
        this.log.info('session.event', { type, sessionId: request.event.session.id });
      }
      if (change?.announcement) {
        // `content` sits beside `event` on the wire, which is why the SDK reader
        // is the only thing allowed to parse the body (supervision.ts). With a
        // bound announcer this is null. Unbound (no call holds the voice yet),
        // the sentence goes to the one call whose scope covers the session, and
        // to no call when that is ambiguous.
        const owner = this.announcementOwner({
          sessionId: change.session.id,
          directory: change.session.directory,
        });
        owner?.provider?.sendText(change.announcement, { role: 'assistant' });
      }
    } catch (error) {
      this.log.error('session.event_failed', { type, sessionId, message: messageOf(error) });
    }
    this.sendJson(res, 200, { ok: true });
  }

  /**
   * One line per unknown session event, never one per host retry (§13.2 G14).
   *
   * The memory is a bounded FIFO, not a set that is emptied at the cap: an
   * emptied set forgets the whole recent history at once, so a retry of a line
   * that was logged a moment ago is logged again.
   */
  private logUnknownSessionEvent(type: string, sessionId: string): void {
    const key = `${type}:${sessionId}`;
    if (this.unknownSessionEvents.has(key)) return;
    if (this.unknownSessionEvents.size >= 200) {
      const oldest = this.unknownSessionEvents.values().next().value;
      if (oldest !== undefined) this.unknownSessionEvents.delete(oldest);
    }
    this.unknownSessionEvents.add(key);
    this.log.warn('session.event_unknown', { type, sessionId });
  }

  /* ----------------------------------------------------------------------- *
   * Provider events → ServiceEvent (§6)
   * ----------------------------------------------------------------------- */

  private attachProviderEvents(ctx: CallContext, provider: CallProvider): void {
    /** A replaced or closed call must never receive its old adapter's events. */
    const current = (): boolean => ctx.provider === provider && this.calls.get(ctx.id) === ctx;

    provider.on('ready', () => {
      if (!current()) return;
      if (ctx.call.phase === 'ready') return;
      ctx.call = { ...ctx.call, phase: 'ready' };
      this.emitCallState(ctx);
    });

    provider.on('audio', (event) => {
      if (!current()) return;
      ctx.assistantSpeaking = true;
      if (event.turnId) ctx.activeAssistantTurnId = event.turnId;
      ctx.audioSeq += 1;
      this.enqueue(ctx, {
        type: 'audio',
        gen: ctx.call.generation,
        seq: ctx.audioSeq,
        turnId: event.turnId,
        pcmBase64: event.pcmBase64,
        sampleRate: event.sampleRate,
      });
    });

    provider.on('transcript', (event) => {
      if (!current()) return;
      if (event.role === 'assistant') {
        ctx.assistantSpeaking = !event.final;
        // Only the empty seal means the reply is gone: every adapter sends it
        // when a turn ends or is cancelled. A non-empty final is the transcript
        // text completing, which OpenAI sends before `response.done`; the
        // reply is still in flight and a Stop in that window must still name it.
        if (event.final && event.text === '') ctx.activeAssistantTurnId = null;
        else if (event.turnId) ctx.activeAssistantTurnId = event.turnId;
      }
      this.enqueue(ctx, {
        type: 'transcript',
        role: panelRole(event.role),
        text: event.text,
        turnId: event.turnId,
        final: event.final,
        timestamp: event.timestamp,
      });
    });

    provider.on('toolCall', (event) => {
      if (!current()) return;
      void this.handleToolCall(ctx, event.callId, event.name, event.args);
    });

    provider.on('interrupted', (event) => {
      if (!current()) return;
      ctx.assistantSpeaking = false;
      // The provider-ended turn is gone; a Stop after it must not be attributed
      // to it.
      ctx.activeAssistantTurnId = null;
      this.bumpGeneration(ctx);
      this.enqueue(ctx, {
        type: 'interrupted',
        gen: ctx.call.generation,
        source: event.source,
        turnId: event.turnId ?? null,
        atMs: event.atMs,
      });
    });

    provider.on('turnComplete', (event) => {
      if (!current()) return;
      if (event.role === 'assistant') {
        ctx.assistantSpeaking = false;
        ctx.activeAssistantTurnId = null;
      }
      this.enqueue(ctx, { type: 'turn_complete', role: panelRole(event.role), turnId: event.turnId });
    });

    provider.on('usage', (usage) => {
      if (!current()) return;
      ctx.usage = usage;
      this.enqueue(ctx, { type: 'usage', usage });
    });

    provider.on('error', (event) => {
      if (!current()) return;
      const code = normaliseErrorCode(event.code);
      const at = this.now();
      const message = this.redactSecrets(event.message);
      ctx.lastError = { code, message, retryable: event.retryable, at };
      this.enqueue(ctx, { type: 'error', code, message, retryable: event.retryable });
      if (ctx.call.phase === 'ready') {
        ctx.call = { ...ctx.call, phase: 'degraded' };
        this.emitCallState(ctx);
      }
    });

    provider.on('closed', (event) => {
      if (!current()) return;
      // Nothing the adapter was generating can continue: a reconnect opens a new
      // socket and a terminal close ends the call.
      ctx.activeAssistantTurnId = null;
      ctx.call = { ...ctx.call, phase: 'closed', standbyDeadline: null };
      this.clearStandbyTimer(ctx);
      this.emitCallState(ctx);
      if (event.willReconnect) {
        this.enqueue(ctx, { type: 'notice', level: 'info', text: 'Reconnecting…' });
        return;
      }
      // Terminal: no adapter will emit again for this call.
      ctx.provider = null;
      ctx.uplink = null;
      ctx.assistantSpeaking = false;
      this.unbindAnnouncements();
      ctx.call = { ...ctx.call, callId: null };
      this.log.info('call.closed', { code: event.code, reason: event.reason });
    });
  }

  /**
   * §13.2 G6 + R1: the announcer is one process-wide queue, and one sink.
   *
   * With two calls the sink still has exactly one queue, but it is no longer
   * bolted to one call: `route` resolves each line from the session it is about
   * to the single live call whose project owns that session. A line nobody owns
   * is held, never spoken into a guess (§13.2 G1); a line already queued is not
   * cleared when a call ends, because the news is still the developer's.
   *
   * `isBusy` is the model's own turn, not a timer: "assistant output has
   * started and its turn is not over yet". It is updated from the provider's
   * events, not set by `handleInterrupt`, and each provider gets there its own
   * way:
   *
   * - a provider that cancels the turn seals it with a final assistant
   *   transcript, and that seal clears the flag — OpenAI on a control Stop
   *   (`openai.ts interrupt()`, empty text because a cancelled response never
   *   reaches `response.done`) and composed on its own `finishTurn()`, before
   *   `turn_complete` and before the playback tail;
   * - a provider whose model keeps generating is not sealed: Gemini's
   *   `interrupt()` leaves the model turn open, so the flag stays set and the
   *   line waits for the real `turnComplete`;
   * - `turn_complete` and a provider `interrupted` clear it too, which covers
   *   ordinary completion and provider-initiated barge-in.
   *
   * Binds the one announcer. It is a process-wide voice, but each line is
   * routed to the call that owns the session it is about, so a second call
   * never inherits the first one's news.
   *
   * Bound before `provider.connect()` and therefore before any `sendText` can
   * reach a provider (§13.2 G6 / R1).
   */
  private bindAnnouncements(): void {
    // Bound again on every connect: rebinding the same router is idempotent, and
    // a second service in the same process must not keep the first one's sink.
    announcements.bind({
      route: (announcement: Announcement): string | null =>
        this.announcementOwner(announcementTarget(announcement))?.id ?? null,
      speak: (text: string, announcement: Announcement): boolean | 'hold' => {
        const ctx = this.announcementOwner(announcementTarget(announcement));
        if (!ctx?.provider) return 'hold';
        return ctx.provider.sendText(text, { role: 'assistant' });
      },
      isBusy: (announcement: Announcement): boolean =>
        this.announcementOwner(announcementTarget(announcement))?.assistantSpeaking === true,
    });
  }

  /**
   * The one live call whose scope covers this session's news, or `null`.
   *
   * The rule is the same `scopeCoversTarget` the tools use, so a call cannot be
   * narrow for reading and broad for news: a session-scoped window hears only
   * its own session, a project-scoped one every session of that project, and a
   * workspace one everything. Zero matches and two matches both hold the line —
   * speaking into a guess is what lets one window's news appear in another's.
   *
   * The target — id and project — is captured when the news arrives, never read
   * back from the roster: a session archived while its line waits must not
   * become "belongs to no project" and fall to whichever call is left.
   */
  private announcementOwner(target: ScopeTarget): CallContext | null {
    const owners = this.liveCalls().filter((ctx) => scopeCoversTarget(ctx.scope, target));
    return owners.length === 1 ? (owners[0] ?? null) : null;
  }

  /** Every call a line could be spoken into right now. */
  private liveCalls(): CallContext[] {
    return [...this.calls.values()].filter(
      (ctx) => ctx.provider !== null && CALL_PHASES_ACTIVE.has(ctx.call.phase),
    );
  }

  /**
   * The voice outlives any one call: a line already queued is kept, never
   * cleared, and the next call gets a fresh look at it. Only when no call is
   * live does the announcer unbind, which is what lets `supervision` hand a
   * new sentence back to its caller again.
   */
  private unbindAnnouncements(): void {
    if (this.liveCallCount() > 0) {
      announcements.retry();
      return;
    }
    announcements.bind(null);
  }

  private bumpGeneration(ctx: CallContext): void {
    ctx.call = { ...ctx.call, generation: ctx.call.generation + 1 };
  }

  private emitCallState(ctx: CallContext): void {
    this.enqueue(ctx, { type: 'call_state', call: ctx.call });
  }

  /**
   * A gate change is its own `microphone` record. Phase changes travel as a
   * `call_state`; a generation bump does not — it travels as `interrupted{gen}`
   * (§4.5), which is the only record that carries a new floor.
   */
  private setGate(ctx: CallContext, gate: MicGate, deadline: number | null, minutes?: number): void {
    ctx.call = { ...ctx.call, micGate: gate, standbyDeadline: deadline };
    this.clearStandbyTimer(ctx);
    if (gate === 'standby' && minutes !== undefined) {
      ctx.standbyTimer = setTimeout(() => {
        ctx.standbyTimer = null;
        if (ctx.call.micGate !== 'standby') return;
        this.setGate(ctx, 'open', null);
        this.enqueue(ctx, { type: 'notice', level: 'info', text: 'Standby ended; listening again.' });
      }, minutes * 60_000);
      ctx.standbyTimer.unref?.();
    }
    this.enqueue(ctx, { type: 'microphone', gate, deadline });
    // Opening a gate while another live call already has one open can send the
    // same device into two projects. Nothing can be blocked without inventing a
    // device identity the host does not give, so the person is told what is
    // true: the other microphone is on, and a shared input reaches both calls.
    // A call that started muted was told at connect, so its first open is not a
    // second warning; a later open (mute, then unmute) is.
    const alreadySaid = gate === 'open' && ctx.heldCaptureAtStart;
    if (gate === 'open') ctx.heldCaptureAtStart = false;
    if (gate === 'open' && !alreadySaid && this.liveCalls().some((other) => other !== ctx && other.call.micGate === 'open')) {
      this.enqueue(ctx, {
        type: 'notice',
        level: 'warn',
        text: 'Another call has its microphone on. A shared input reaches both calls.',
      });
    }
  }

  private clearStandbyTimer(ctx: CallContext): void {
    if (ctx.standbyTimer) {
      clearTimeout(ctx.standbyTimer);
      ctx.standbyTimer = null;
    }
  }

  /**
   * Any of the four subscribed session events wakes a call in standby (§7.5).
   *
   * The wake follows the same rule as the announcement: the one live call whose
   * scope covers the session. Two calls covering it are ambiguous, and waking
   * either would be a guess about which microphone the news is for; no call
   * covering it means the news is not this window's. In both cases the calls
   * stay in standby and keep their own timer.
   */
  private wakeStandby(target: ScopeTarget): void {
    const owner = this.announcementOwner(target);
    if (!owner || owner.call.micGate !== 'standby') return;
    this.setGate(owner, 'open', null);
    this.enqueue(owner, { type: 'notice', level: 'info', text: 'Something happened in a session, so the microphone is listening again.' });
  }

  /* ----------------------------------------------------------------------- *
   * Downlink ring (§4.4, §7.4)
   * ----------------------------------------------------------------------- */

  private enqueue(ctx: CallContext, event: ServiceEvent): void {
    const bytes = event.type === 'audio' ? Math.floor((event.pcmBase64.length * 3) / 4) : 0;
    // Whole playback milliseconds at the record's own declared rate. Integer
    // rounding keeps a 200 ms record exactly 200 ms however many of them are
    // summed, so the duration budget is a number a test can assert. A record
    // that declares no usable rate is measured at the rate the call's adapter
    // says it is producing, never at zero: a zero would switch the duration
    // bound off and leave the byte ceiling to hold a stream nobody measured.
    const ms =
      event.type === 'audio' && bytes > 0
        ? Math.round((bytes / 2 / this.audioRateOf(ctx, event.sampleRate)) * 1000)
        : 0;
    ctx.cursor += 1;
    ctx.events.push({ cursor: ctx.cursor, event, bytes, ms });
    if (bytes > 0) ctx.audioBytesInRing += bytes;
    if (ms > 0) ctx.audioMsInRing += ms;
    this.trimRing(ctx);
    this.wakePollers(ctx);
  }

  /** The rate a record is measured at: its own, else the adapter's declared output. */
  private audioRateOf(ctx: CallContext, declared: number | undefined): number {
    if (typeof declared === 'number' && Number.isFinite(declared) && declared > 0) return declared;
    const fromAdapter = ctx.provider?.capabilities.outputAudio?.sampleRate;
    return typeof fromAdapter === 'number' && fromAdapter > 0 ? fromAdapter : DEFAULT_OUTPUT_SAMPLE_RATE;
  }

  /**
   * Keep reply audio inside three bounds, and never spend speech on a bound the
   * control records have already filled.
   *
   *  - **Duration** (`downlinkQueueMs`) and **bytes** (`downlinkQueueBytes`) are
   *    audio-only. When either is crossed, audio the reader already acknowledged
   *    goes first: it has been replayed, so dropping it costs nothing. Only when
   *    no acknowledged audio is left does the oldest *unread* record go, and
   *    that is the single case recorded as loss.
   *  - **Records** (`eventRingSize`) also counts the control traffic a long call
   *    accumulates. Because a control record the reader has read is history, not
   *    state, those are dropped first to make room. When the cap is filled by
   *    controls the reader has *not* read, the cap is exceeded rather than the
   *    newest speech destroyed: a transcript backlog must never cost a listener
   *    the answer (§7.4). Audio records are still capped among themselves.
   */
  private trimRing(ctx: CallContext): void {
    for (;;) {
      const audioOver =
        ctx.audioMsInRing > LIMITS.downlinkQueueMs || ctx.audioBytesInRing > LIMITS.downlinkQueueBytes;
      let index = -1;
      if (audioOver) {
        index = this.nextAudioEvictionIndex(ctx);
      } else if (ctx.events.length > LIMITS.eventRingSize) {
        index = this.nextHistoryEvictionIndex(ctx);
        if (index === -1 && this.audioRecordCount(ctx) > LIMITS.eventRingSize) {
          index = this.nextAudioEvictionIndex(ctx);
        }
      }
      if (index === -1) break;
      const [removed] = ctx.events.splice(index, 1);
      if (removed.event.type === 'audio') {
        ctx.audioBytesInRing -= removed.bytes;
        ctx.audioMsInRing -= removed.ms;
      }
      this.noteUnreplayable(ctx, removed);
    }
  }

  /** The oldest acknowledged audio, else the oldest audio at all, else -1. */
  private nextAudioEvictionIndex(ctx: CallContext): number {
    const acknowledged = ctx.events.findIndex(
      (entry) => entry.event.type === 'audio' && entry.cursor <= ctx.readAck,
    );
    if (acknowledged !== -1) return acknowledged;
    return ctx.events.findIndex((entry) => entry.event.type === 'audio');
  }

  /**
   * The oldest control record that is history the reader has already read: a
   * transcript line, a usage figure, a tool result, a notice, a turn marker.
   *
   * `call_state`, `microphone`, `interrupted` and `error` are state, not history:
   * they are kept even once read, and an unread control record is never dropped
   * at all — losing a state transition is worse than exceeding a record cap.
   */
  private nextHistoryEvictionIndex(ctx: CallContext): number {
    return ctx.events.findIndex(
      (entry) =>
        entry.cursor <= ctx.readAck && HISTORY_EVENT_TYPES.has(entry.event.type),
    );
  }

  private audioRecordCount(ctx: CallContext): number {
    let count = 0;
    for (const entry of ctx.events) if (entry.event.type === 'audio') count += 1;
    return count;
  }

  /**
   * Record that `entry` is now unreplayable for this call's reader.
   *
   * Free when the reader's `since` already passed it: that data was replayed.
   * Otherwise the watermark rises, so `truncated` answers honestly, and an audio
   * record also joins `lostAudio` so `dropped` is a count rather than a guess.
   * Past `LOST_AUDIO_HISTORY_MAX` the list is collapsed and the answer becomes
   * `null`: "some", not a fabricated number.
   */
  private noteUnreplayable(ctx: CallContext, entry: RingEntry): void {
    if (entry.cursor <= ctx.readAck) return;
    ctx.highestDroppedCursor = Math.max(ctx.highestDroppedCursor, entry.cursor);
    if (entry.event.type !== 'audio' || ctx.lostUnknown) return;
    ctx.lostAudio.push(entry.cursor);
    if (ctx.lostAudio.length > LOST_AUDIO_HISTORY_MAX) {
      ctx.lostAudio.length = 0;
      ctx.lostUnknown = true;
    }
  }

  /* ----------------------------------------------------------------------- *
   * Tools (§5)
   * ----------------------------------------------------------------------- */

  private async handleToolCall(
    ctx: CallContext,
    callId: string,
    rawName: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    if (!ctx.executor) {
      // No runner in this build: answer honestly rather than leave the model waiting.
      ctx.provider?.sendToolResult(callId, { ok: false, say: 'ChamberVoice cannot run that in this build.' });
      this.emitToolResult(ctx, callId, 'show', { ok: false, say: 'ChamberVoice cannot run that in this build.' }, this.now());
      return;
    }
    try {
      // The executor re-checks the name, runs the tool and answers the model;
      // a panel tool stays outstanding until its own timer or the panel's body.
      await ctx.executor.execute({ callId, name: rawName as ToolName, args });
    } catch (error) {
      this.log.warn('tool.execute_failed', { callId, name: rawName, message: messageOf(error) });
    }
  }

  /**
   * The transport's `sendToolResult`: the one answer path that reaches both
   * sides.
   *
   *  - the adapter is told, so the model can keep talking;
   *  - a `tool_result` record is queued **only** for a call whose `tool_call`
   *    this service emitted (R8: a service tool has no panel record, and
   *    repeating one invents log lines the panel never asked for);
   *  - `data.code === 'TOOL_TIMEOUT'` also queues `error{TOOL_TIMEOUT}` (§5.4),
   *    the only way the user hears that a panel tool died. The executor cannot
   *    emit it: `error` is not one of its transport members.
   */
  private async completeToolCall(ctx: CallContext, callId: string, output: ToolOutput): Promise<void> {
    ctx.provider?.sendToolResult(callId, output as unknown as Record<string, unknown>);
    const entry = ctx.panelToolCalls.get(callId);
    if (entry) {
      ctx.panelToolCalls.delete(callId);
      this.emitToolResult(ctx, callId, entry.name, output, entry.startedAt);
    }
    if (toolOutputCode(output) === 'TOOL_TIMEOUT') {
      this.enqueue(ctx, {
        type: 'error',
        code: 'TOOL_TIMEOUT',
        message: 'The window did not answer in time.',
        retryable: true,
      });
    }
  }

  private emitToolResult(
    ctx: CallContext,
    callId: string,
    name: ToolName,
    output: ToolOutput,
    startedAt: number,
  ): void {
    const durationMs = Math.max(0, this.now() - startedAt);
    this.enqueue(ctx, { type: 'tool_result', callId, name, ok: output.ok, say: output.say, durationMs });
  }

  private pushToolTranscript(ctx: CallContext, text: string, callId: string): void {
    this.enqueue(ctx, {
      type: 'transcript',
      role: 'tool',
      text,
      turnId: `tool:${callId}`,
      final: true,
      timestamp: this.now(),
    });
  }

  /* ----------------------------------------------------------------------- *
   * Calls, owners and presence
   * ----------------------------------------------------------------------- */

  /**
   * The window that sent this request, or `null` when it did not say (§13.2
   * G13).
   *
   * The carrier is the query string, because a panel cannot send a header at
   * all: the host's `service-request` envelope is `{method, path, query?,
   * body?}` with no headers field (`@openchamber/sdk` `dist/protocol.js:387-392`).
   * The header is still read, and `attach`'s own body is the last fallback, so a
   * host that can carry one keeps working. Whatever the source, an id that
   * fails `PANEL_ID_PATTERN` is treated as absent and never as a different
   * window: a value the service cannot trust must fail open (§13.2 G1), not
   * supersede a live panel by guess.
   */
  private callerOf(req: http.IncomingMessage, url: URL, bodyPanelId?: unknown): string | null {
    const raw = req.headers[PANEL_HEADER];
    const header = Array.isArray(raw) ? raw[0] : raw;
    const candidates = [url.searchParams.get('panel'), header, bodyPanelId];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && PANEL_ID_PATTERN.test(candidate)) return candidate;
    }
    return null;
  }

  private contextFor(caller: string | null): CallContext | null {
    if (caller !== null) return this.byOwner.get(caller) ?? null;
    return this.legacyContext();
  }

  /**
   * The context a window owns between `attach` and `connect`.
   *
   * It is idle: no provider, no call id, an empty ring. It exists so the
   * window has something to park a poll on and a state to read before its call
   * exists — and so `connect` can replace exactly one window's context instead
   * of the process's.
   *
   * Its scope is the one the window attached with. A context never inherits a
   * neighbour's boundary, and a remembered directory is not a scope: the panel
   * states the boundary, or it does not get one.
   */
  private createIdleContext(owner: string, scope?: CallScope): CallContext {
    const id = owner === ANONYMOUS_OWNER ? 'call-legacy' : randomUUID();
    const initial = scope ?? defaultSessionScope();
    const ctx = new CallContext(id, owner, initial, this.directoryForScope(initial), {
      ...this.panelConfig,
    });
    this.calls.set(id, ctx);
    this.byOwner.set(owner, ctx);
    return ctx;
  }

  /**
   * The compatibility view for a caller that names no window: the anonymous
   * call if one exists, otherwise the only call this process holds. It is
   * never a pick between two owners — with two calls it returns null.
   */
  private legacyContext(): CallContext | null {
    const anonymous = this.byOwner.get(ANONYMOUS_OWNER);
    if (anonymous) return anonymous;
    if (this.calls.size === 1) return [...this.calls.values()][0] ?? null;
    return null;
  }

  private liveCallCount(): number {
    let count = 0;
    for (const ctx of this.calls.values()) {
      if (ctx.provider !== null && CALL_PHASES_ACTIVE.has(ctx.call.phase)) count += 1;
    }
    return count;
  }

  /**
   * Notes who was seen. Presence drives `show` and `standby`, nothing else; it
   * never decides which call a request reaches.
   */
  private touch(caller: string | null): void {
    if (caller !== null) {
      this.notePresence(caller);
      return;
    }
    // An unidentified request renews whichever window it is speaking for: the
    // call's owner if that is a real window, otherwise the last one seen. The
    // anonymous bucket owns no presence.
    const owner = this.legacyContext()?.owner;
    if (owner) this.notePresence(owner);
    else if (this.lastPresenceOwner) this.notePresence(this.lastPresenceOwner);
  }

  private notePresence(owner: string): void {
    // The window speaking right now is present by definition, so the sweep that
    // runs first must not take its own context away before it is refreshed.
    this.expirePresence(owner);
    const at = this.now();
    this.presence.set(owner, at);
    this.lastPresenceOwner = owner;
    // The call this window owns, if any, is the clock the orphan sweep reads.
    const ctx = this.byOwner.get(owner);
    if (ctx) ctx.lastSeenAt = at;
  }

  private expirePresence(except: string | null = null): void {
    for (const [owner, at] of this.presence) {
      if (owner === except) continue;
      if (this.now() - at <= LIMITS.panelLeaseTtlMs) continue;
      this.presence.delete(owner);
      // A window that is gone takes its unused state with it. Neither a live
      // call nor a closed one is discarded here: presence is "is a window
      // open", a short TTL, and a running call belongs to its owner until
      // `sweepOrphans` says the owner is not coming back. A closed context is
      // the terminal notification and has its own, longer bound.
      const ctx = this.byOwner.get(owner);
      if (ctx && ctx.provider === null && ctx.call.phase === 'idle') {
        this.discardContext(ctx);
      }
    }
  }

  /**
   * The bounded end for a call whose window vanished.
   *
   * This is the cleanup `pagehide` cannot provide. It is safe for a healthy
   * call — muted, in standby, or merely quiet — because the panel's own downlink
   * poll renews `lastSeenAt`; only a call whose owner sent nothing for
   * `ORPHAN_CALL_TTL_MS` is ended, and ending it is what frees its adapter and
   * its slot in `MAX_CONCURRENT_CALLS`.
   *
   * The call is closed, not silently discarded: the context stays with a
   * `closed` state, so a window that does come back reads the truth and tears
   * its own side down instead of believing in a call the service no longer has.
   *
   * The unidentified compatibility call is exempt: it has no window to miss, so
   * there is no honest signal to expire it on.
   */
  public sweepOrphans(): void {
    const at = this.now();
    for (const ctx of [...this.calls.values()]) {
      if (ctx.provider === null || !CALL_PHASES_ACTIVE.has(ctx.call.phase)) {
        // A closed context is how its window reads the truth about a call that
        // ended. It is kept while the window is present, and for a bounded time
        // after the window leaves, so a gone window's state does not
        // accumulate for the life of the process.
        if (
          ctx.call.phase === 'closed' &&
          ctx.closedAt !== null &&
          at - ctx.closedAt > CLOSED_CALL_RETENTION_MS &&
          !this.isPresent(ctx.owner)
        ) {
          this.discardContext(ctx);
        }
        continue;
      }
      if (ctx.owner === ANONYMOUS_OWNER) continue;
      const seen = ctx.lastSeenAt ?? ctx.call.startedAt ?? at;
      if (at - seen <= ORPHAN_CALL_TTL_MS) continue;
      this.log.warn('call.orphaned', { callId: ctx.id, quietMs: at - seen });
      void this.closeCall(ctx, 'owner-unreachable');
    }
  }

  private isPresent(owner: string | null): boolean {
    if (owner === null) return false;
    this.expirePresence();
    return this.presence.has(owner);
  }

  private panelAvailable(ctx: CallContext): boolean {
    return this.isPresent(ctx.owner);
  }

  /** Drops a finished call before its owner starts another one. */
  private discardContext(ctx: CallContext): void {
    this.clearStandbyTimer(ctx);
    this.rejectParkedPolls(ctx);
    const provider = ctx.provider;
    ctx.provider = null;
    if (provider) void provider.close('replaced').catch(() => undefined);
    this.calls.delete(ctx.id);
    if (this.byOwner.get(ctx.owner) === ctx) this.byOwner.delete(ctx.owner);
    // Queued news is not this context's to drop: the announcer re-routes it, or
    // unbinds when no call is left and keeps it queued.
    this.unbindAnnouncements();
  }

  private buildExecutor(ctx: CallContext): ServiceToolExecutor | null {
    if (!this.createExecutor) return null;
    return this.createExecutor({
      host: this.host,
      transport: this.transportFor(ctx),
      provider: () => ctx.provider,
      directory: () => ctx.directory,
      scope: () => ctx.scope,
      scopeEpoch: () => ctx.scopeEpoch,
      navRevision: () => ctx.navRevision,
      // The panel must be able to tell this call from a replacement that reuses
      // the same provider tool id.
      callId: () => ctx.call.callId,
      // A result may resolve after Hang up or after this window's call was
      // replaced. The epoch is frozen with the context, so the replacement
      // itself has to be visible here.
      stillCurrent: () => ctx.provider !== null && this.calls.get(ctx.id) === ctx,
      gate: () => ({ on: ctx.call.micGate, deadline: ctx.call.standbyDeadline }),
      log: this.log,
    });
  }

  /** The transport the executor is given. Its five members are the whole contract. */
  private transportFor(ctx: CallContext): ServiceToolTransport {
    return {
      panelAvailable: () => this.panelAvailable(ctx),
      emitToolCall: (rec: ToolCallEvent): void => {
        ctx.panelToolCalls.set(rec.callId, { name: rec.name, startedAt: this.now() });
        this.enqueue(ctx, rec);
      },
      sendToolResult: (callId: string, output: ToolOutput): Promise<void> => this.completeToolCall(ctx, callId, output),
      emitToolTranscript: (text: string, callId: string): void => {
        this.pushToolTranscript(ctx, text, callId);
      },
      emitToolError: (record: ServiceToolError): void => {
        this.enqueue(ctx, record);
        if (record.code === 'TOOL_TIMEOUT' || record.code === 'TOOL_FAILED') {
          this.log.warn('tool.error', { code: record.code, message: record.message });
        }
      },
    };
  }

  /* ----------------------------------------------------------------------- *
   * Keys (§10 S1: held in memory, presence only leaves this method)
   * ----------------------------------------------------------------------- */

  /**
   * The one place key presence and redaction are derived: from the keys the
   * panel supplied in this process, never from host Settings. Presence is a
   * boolean; the values are held only so a provider that echoes one in an error
   * cannot put it in a reply or `/status`.
   */
  private refreshKeyState(): void {
    this.keys = {
      'gemini-live': this.panelKeys['gemini-live'] !== null,
      'openai-realtime': this.panelKeys['openai-realtime'] !== null,
      composed: false,
    };
    this.secretValues = LISTED_PROVIDER_IDS
      .map((id) => this.panelKeys[id] ?? '')
      .filter((value) => value.length >= 8);
  }

}

/* ------------------------------------------------------------------------- *
 * Helpers
 * ------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return String(error);
}

/** `'model'` from the 1.x panel is `'assistant'` on the wire (§1.4). */
function panelRole(role: string): PanelRole {
  if (role === 'user') return 'user';
  if (role === 'tool') return 'tool';
  return 'assistant';
}

/** §13 R7: an unknown or missing adapter code becomes `'UNKNOWN'`, never a leak. */
function normaliseErrorCode(code: string | undefined): ServiceErrorCode {
  if (typeof code === 'string' && SERVICE_ERROR_CODES.has(code)) return code as ServiceErrorCode;
  return 'UNKNOWN';
}

/** `output.data.code`, when a tool put one there (§5.4's timeout is the only user). */
function toolOutputCode(output: ToolOutput): string | null {
  const data = output.data;
  if (!isRecord(data)) return null;
  const code = (data as Record<string, unknown>).code;
  return typeof code === 'string' ? code : null;
}

function decodePcm(pcmBase64: string): Buffer | null {
  if (pcmBase64.length % 4 !== 0 || !BASE64_PATTERN.test(pcmBase64)) return null;
  try {
    return Buffer.from(pcmBase64, 'base64');
  } catch {
    return null;
  }
}

/* Secret presence and redaction live in `refreshKeyState`; the panel is the only source. */

interface ToolOutputValidation {
  ok: true;
  output: ToolOutput;
}
interface ToolOutputRejection {
  ok: false;
  field: string;
  message: string;
}

/**
 * §5.3, in order. `say` is collapsed and clipped to 400 characters; anything
 * over 500 is refused outright, as is a value that carries a configured secret.
 */
export function validateToolOutput(
  value: unknown,
  secrets: readonly string[] = [],
): ToolOutputValidation | ToolOutputRejection {
  if (!isRecord(value)) return { ok: false, field: 'output', message: '`output` must be an object.' };
  if (typeof value.ok !== 'boolean') return { ok: false, field: 'ok', message: '`ok` must be a boolean.' };
  if (typeof value.say !== 'string') return { ok: false, field: 'say', message: '`say` must be a string.' };
  const collapsed = value.say.replace(/\s+/g, ' ').trim();
  if (collapsed.length > 500) return { ok: false, field: 'say', message: '`say` must be at most 500 characters.' };
  let data: Record<string, unknown> | undefined;
  if (value.data !== undefined) {
    if (!isRecord(value.data)) return { ok: false, field: 'data', message: '`data` must be an object.' };
    if (JSON.stringify(value.data).length > 2000) {
      return { ok: false, field: 'data', message: '`data` must serialize to at most 2000 characters.' };
    }
    data = value.data;
  }
  for (const secret of secrets) {
    if (collapsed.includes(secret)) {
      return { ok: false, field: 'say', message: '`say` carries a configured secret.' };
    }
    if (data && JSON.stringify(data).includes(secret)) {
      return { ok: false, field: 'data', message: '`data` carries a configured secret.' };
    }
  }
  const output: ToolOutput = {
    ok: value.ok,
    say: collapsed.slice(0, 400),
    ...(data === undefined ? {} : { data: data as ToolOutput['data'] }),
  };
  return { ok: true, output };
}

/** A queued line's scope target: its session and the project captured with it. */
function announcementTarget(announcement: Announcement): ScopeTarget {
  return { sessionId: announcement.sessionId, directory: announcement.directory };
}
