/**
 * The wire protocol between the service worker and the panel worker, v2.
 *
 * Transcribed from `.agents/run/oc-v2-revamp/explore/panel-service-contract.md`,
 * which is FROZEN for wave C. Every type below is that document's code block,
 * field for field and name for name, with the section it comes from in the
 * comment above it. Where the document is silent, this file is silent: a shape
 * or a field that is not in the document is not here.
 *
 * This module imports nothing at runtime — only `import type` from the two
 * frozen adapter files — so the panel bundle never drags in Node, the host or
 * the SDK. Its runtime values (`PROTOCOL_VERSION`, `PROVIDER_IDS`,
 * `PROVIDER_LABELS`, `LIMITS`) are plain constants with no dependency of their
 * own. `JsonValue` is declared locally because `service/providers/types.ts`
 * must stay dependency-free and `panel/` cannot import SDK types that the
 * service bundle also pulls.
 *
 * Authority order when this file and another document disagree:
 *   1. `service/providers/types.ts`, `service/providers/registry.ts`
 *   2. `panel-service-contract.md`, and within it §13 (manager rulings) over §1–§12
 *   3. `design.md`
 */

import type {
  CallCapabilities,
  CallProviderErrorCode,
  CallUsage,
  ProviderId,
} from '../service/providers/types.js';
import type { ToolName } from '../service/tools.js';

/**
 * The service's full provider id union, re-exported for the panel's copy tables:
 * a hidden provider (`composed`) still needs a label if the service reports one.
 * The panel's own menu is `PROVIDER_IDS` below, which is narrower.
 */
export type { ProviderId };

/** §3. Version `2` on the wire: `v: 2` in every body. */
export const PROTOCOL_VERSION = 2 as const;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** §3. Who said a line. `assistant` is what the old panel called `model`. */
export type PanelRole = 'user' | 'assistant' | 'tool';

/**
 * §13 R3. The panel's own provider list, as a value.
 *
 * `panel/**` must never import `service/providers/registry.ts` or any adapter:
 * once C1 wires the factories, `registry.ts` reaches `gemini.ts`, `openai.ts`
 * and `composed/*`, each of which imports `ws`, and the panel bundle is an IIFE
 * built with `--packages=external`, so it would ship `require("ws")` into a
 * sandboxed frame. This list is the panel's only legal source.
 *
 * Only the two providers the owner ships are listed. The composed Fish stack
 * and the Grok path stay in the service's id union but are not offered here
 * until they are merged and verified; a hidden provider has no menu row, no
 * key field and no route from this window.
 */
export const PROVIDER_IDS = ['gemini-live', 'openai-realtime'] as const;

export type PanelProviderId = (typeof PROVIDER_IDS)[number];

/**
 * §8.1 labels, in one place so the panel's key field and the service's setup
 * card name a provider the same way. The service's union includes the unlisted
 * `composed` id, so its label lives here even though no panel menu shows it.
 */
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  'gemini-live': 'Gemini',
  'openai-realtime': 'OpenAI',
  composed: 'Composed',
};

/* Compile-time only, erased: the panel's list cannot drift from the service's id union. */
type Assert<T extends true> = T;
type PanelListMatchesProviderId = Assert<PanelProviderId extends ProviderId ? true : false>;
/* Compile-time only, erased: a third listed id would make the length 3 and fail here. */
type PanelListHasTwoIds = Assert<(typeof PROVIDER_IDS)['length'] extends 2 ? true : false>;

/** §3. The three things the panel is allowed to choose (§10 rule S4). */
export interface PanelConfig {
  provider: ProviderId;
  model: string;
  voice: string | null;
}

/**
 * What one call may reach. Scope is chosen per call, in the window: a call
 * starts in `session` mode for the coding session that window has open, and
 * `project`/`workspace` are explicit user choices.
 *
 * - `session`: exactly `sessionId`. A null id means "no session is open", which
 *   is no access, not a wildcard. `directory` is the session's project when the
 *   host named one.
 * - `project`: sessions whose project is exactly `directory`. A project scope
 *   without a directory is invalid.
 * - `workspace`: every session in the workspace. Only a user action in the
 *   window may select this.
 *
 * An id or a folder name identifies a session; it never widens this boundary.
 */
export type CallScopeMode = 'session' | 'project' | 'workspace';

export interface CallScope {
  mode: CallScopeMode;
  sessionId: string | null;
  directory: string | null;
}

/**
 * The explicit handshake an up-to-date panel presents on `attach` and
 * `connect`.
 *
 * A scope value alone is not a capability: a cached 2.1.0 panel also sends
 * `scope`, yet it predates the ordering and confirmation rules this service
 * enforces. The literal is the protocol revision, not a version string —
 * `package.json` stays 2.1.0 and two panels can report the same version.
 * Missing or different means "this window cannot state the boundary it
 * confirmed"; the service refuses it before creating a context, a provider or
 * an owner without a reload.
 */
export const SCOPE_CONFIRMATION_CAPABILITY = 'scope-confirmation.v1' as const;

export type ScopeConfirmationCapability = typeof SCOPE_CONFIRMATION_CAPABILITY;

/**
 * The tool-outcome revision this build implements.
 *
 * The two halves of a call disagree silently across this revision: an older
 * service answers a `show` the panel already moved as "your screen did not
 * move" when the boundary changes, and an older panel acts on a tool record
 * from an earlier call because it has no call incarnation to compare. Both
 * answers are HTTP 200, so version text cannot detect the mismatch.
 *
 * Required on the confirmed `attach` and `connect` actions and advertised on
 * `/health`. Missing or different is `PANEL_UPDATE_REQUIRED` in both
 * directions: the service refuses a stale window before creating a context,
 * and the window refuses a stale service before attaching or uploading a key.
 */
export const TOOL_SETTLEMENT_CAPABILITY = 'tool-settlement.v1' as const;

export type ToolSettlementCapability = typeof TOOL_SETTLEMENT_CAPABILITY;

/**
 * The position-repair revision this build implements.
 *
 * A window can lose a scope write and its repair read, or lose only the
 * acknowledgement of one that the service applied (including a narrowing). Its
 * earlier repair told the service where the window was by re-sending a whole
 * boundary; if the window's cached boundary was broader than the one the
 * service actually enforced, that repair widened access the person had already
 * given up. This revision moves the position alone: the request names no
 * boundary, and the service answers with the boundary it enforces, atomically.
 *
 * `v2` also separates doubt from position. The `v1` literal was first
 * advertised by a window that cleared its uncertainty whenever a reply's
 * position merely equalled the one it showed, even though a lost write could
 * still land afterwards. A later window fixed that but kept the literal, so
 * `v1` cannot prove which behaviour a cached peer has. A `v2` window settles
 * only on an acknowledgement that covers the uncertain intent, and both
 * directions refuse a `v1` peer rather than guess.
 *
 * Required on the confirmed `attach` and `connect` actions and advertised on
 * `/health`. A panel without it still repairs by re-sending a scope, so the two
 * halves disagree silently across this revision: the service refuses a window
 * that cannot state it, and the window refuses a service that cannot answer it.
 */
export const POSITION_REPAIR_CAPABILITY = 'position-repair.v2' as const;

export type PositionRepairCapability = typeof POSITION_REPAIR_CAPABILITY;

/**
 * The speech-stop revision this build implements.
 *
 * An automatic Stop (the panel's own voice activity) may cut only a reply whose
 * identity the panel can prove independently of that voice activity. A reply
 * the player already holds can still be the answer to quieter speech the VAD
 * never detected: the two are causally indistinguishable from the panel's side.
 * This revision therefore removes the guess. The panel issues no automatic
 * Stop; a reply is cut automatically only when the provider itself names the
 * turn it interrupted (`interrupted {source:'provider', turnId}`), and an
 * explicit Stop names its call and reply on every attempt. Without a reply
 * identity it stops only local playback. Revision 1 retried unnamed controls;
 * revision 2 allowed unbounded retries and dispatched against idle adapters;
 * revision 3 could split new input or leave a stopped playback estimate active;
 * revision 4 peers could silently dial a fallback for a deferred selection;
 * revision 5 panels could dial another supported provider after restore failed;
 * revision 6 peers did not bind the model or fence an incomplete Save.
 *
 * An older panel resolves its VAD edge into an untargeted `user-speech`
 * control, and an older service resolves that control from whatever turn is
 * generating when it lands. On a slow transport that is the answer to the
 * utterance that caused the Stop. The two halves disagree silently, and the
 * mismatch answers 200. So this literal is required on the confirmed handshake
 * and advertised on `/health`; each half refuses the other with
 * `PANEL_UPDATE_REQUIRED` rather than fall back to the unsafe call.
 */
export const SAFE_SPEECH_STOP_CAPABILITY = 'safe-speech-stop.v7' as const;

export type SafeSpeechStopCapability = typeof SAFE_SPEECH_STOP_CAPABILITY;

export const SCOPE_MODES: readonly CallScopeMode[] = ['session', 'project', 'workspace'];

/** The call scope a window with no host session gets: voice works, tools see nothing. */
export function defaultSessionScope(directory: string | null = null): CallScope {
  return { mode: 'session', sessionId: null, directory };
}

/** True when two scopes describe the same boundary. */
export function sameScope(a: CallScope, b: CallScope): boolean {
  return a.mode === b.mode && a.sessionId === b.sessionId && a.directory === b.directory;
}

/**
 * Validate a scope from the wire. Unknown fields are ignored; the returned
 * scope is normalised (project/workspace carry no session id, strings trim).
 */
export function validateCallScope(
  value: unknown,
): { ok: true; scope: CallScope } | { ok: false; field: string; message: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, field: 'scope', message: '`scope` must be an object.' };
  }
  const record = value as Record<string, unknown>;
  const mode = record.mode;
  if (mode !== 'session' && mode !== 'project' && mode !== 'workspace') {
    return { ok: false, field: 'scope.mode', message: '`scope.mode` must be session, project or workspace.' };
  }
  const rawSession = record.sessionId;
  if (rawSession !== null && rawSession !== undefined && typeof rawSession !== 'string') {
    return { ok: false, field: 'scope.sessionId', message: '`scope.sessionId` must be a string or null.' };
  }
  const rawDirectory = record.directory;
  if (rawDirectory !== null && rawDirectory !== undefined && typeof rawDirectory !== 'string') {
    return { ok: false, field: 'scope.directory', message: '`scope.directory` must be a string or null.' };
  }
  const sessionId = typeof rawSession === 'string' ? rawSession.trim() : null;
  if (sessionId !== null && (sessionId.length === 0 || sessionId.length > 256)) {
    return { ok: false, field: 'scope.sessionId', message: '`scope.sessionId` must be 1–256 characters or null.' };
  }
  const directory = typeof rawDirectory === 'string' ? rawDirectory.trim() : null;
  if (directory !== null && directory.length > 4096) {
    return { ok: false, field: 'scope.directory', message: '`scope.directory` is too long.' };
  }
  if (mode === 'project' && (directory === null || directory.length === 0)) {
    return { ok: false, field: 'scope.directory', message: 'Project scope needs a project directory.' };
  }
  if (mode === 'workspace') {
    return { ok: true, scope: { mode, sessionId: null, directory } };
  }
  if (mode === 'project') {
    return { ok: true, scope: { mode, sessionId: null, directory } };
  }
  return { ok: true, scope: { mode, sessionId, directory } };
}

/** §3. `idle` is the service's own phase; the adapters start at `connecting`. */
export type CallPhase = 'idle' | 'connecting' | 'ready' | 'degraded' | 'closed';

export type MicGate = 'open' | 'muted' | 'standby';

/** §3. */
export interface CallState {
  phase: CallPhase;
  /** Minted by the service on every connect; every uplink chunk must carry it. */
  callId: string | null;
  provider: ProviderId | null;
  model: string | null;
  voice: string | null;
  /** The authoritative playback generation (§6). 0 while idle, 1 when the call is ready. */
  generation: number;
  startedAt: number | null;
  micGate: MicGate;
  /** Epoch ms the standby window closes, or null for "until an event". */
  standbyDeadline: number | null;
}

/** §3. Secret presence only. Never a value, never a prefix, never a length. */
export interface KeyPresence {
  'gemini-live': boolean;
  'openai-realtime': boolean;
  composed: boolean;
}

/**
 * §3, amended by §13 R6. A `number` shape, not a literal one: the documented
 * values live once, in `LIMITS`, and a test may spread them and override one
 * field without a cast.
 */
export interface Limits {
  /** Uplink cadence, in milliseconds of audio per POST (§7.1). */
  uplinkChunkMs: number;
  /**
   * Retained downlink audio, in playback milliseconds, before drop-oldest
   * (§7.4). This is a retention budget, not a startup delay: the first chunk is
   * scheduled the moment it reaches the panel. Four seconds is what lets one
   * poll, one render, or one slow consumer fall behind by seconds and still
   * replay every chunk instead of losing the oldest ones.
   */
  downlinkQueueMs: number;
  /**
   * Absolute memory ceiling for retained downlink audio (§7.4), independent of
   * `downlinkQueueMs`. It is four seconds at the highest output rate an adapter
   * may declare (48 000 Hz PCM16 mono: 4 × 48 000 × 2 = 384 000 bytes). At the
   * usual 24 000 Hz the duration budget binds first and this one is slack; it
   * exists so a higher declared rate cannot multiply the memory held per call.
   */
  downlinkQueueBytes: number;
  /** How long the service waits for a panel-executed tool (§5.4). */
  panelToolTimeoutMs: number;
  /** Ceiling on `GET /audio/events?timeout` (§4.4). */
  pollWaitMaxMs: number;
  /**
   * Record budget for `since` replay (§4.4). Audio is capped at this count.
   * Control records count toward it too, but only records the reader has
   * already read and that are history (a transcript, a usage figure, a tool
   * result, a notice) are evicted to make room. State and unread records are
   * kept, so the ring may briefly exceed this count rather than destroy reply
   * speech or a state transition.
   */
  eventRingSize: number;
  /** A panel with no poll for this long loses the lease (§4.5). */
  panelLeaseTtlMs: number;
  /** Absolute body cap for `/control`; `/audio/input` has its own (§4.3). */
  controlBodyMaxBytes: number;
}

/** §13 R6. The documented limits, unchanged except the two downlink audio bounds. */
export const LIMITS: Limits = {
  uplinkChunkMs: 200,
  downlinkQueueMs: 4_000,
  downlinkQueueBytes: 384_000,
  panelToolTimeoutMs: 4_000,
  pollWaitMaxMs: 5_000,
  eventRingSize: 200,
  panelLeaseTtlMs: 10_000,
  controlBodyMaxBytes: 65_536,
};

/** §3. Codes the service may put in an `error` record or an error body. */
export type ServiceErrorCode =
  | CallProviderErrorCode // the 14 from service/providers/types.ts:190-204
  | 'TOOL_TIMEOUT'
  | 'TOOL_UNKNOWN_CALL'
  | 'TOOL_OUTPUT_INVALID'
  | 'CONFIG_FIELD_REFUSED'
  | 'CONFIG_LOCKED'
  | 'CALL_BUSY'
  | 'PANEL_UPDATE_REQUIRED'
  | 'NO_CALL'
  | 'SUPERSEDED'
  | 'BAD_REQUEST' // 400: malformed JSON, a bad query, a bad panelId, minutes out of range, bad text (§13 R1)
  | 'NOT_FOUND' // 404: the catch-all route
  | 'INTERNAL' // 500 anywhere
  | 'UNAUTHENTICATED' // 401: bearer missing or wrong
  | 'SERVICE_UNAVAILABLE'; // the service itself cannot answer

/** §3. What the panel renders for any failure. `message` is safe to show verbatim. */
export interface PanelError {
  code: ServiceErrorCode;
  message: string;
  retryable: boolean;
  at: number;
}

/**
 * §3. The only body shape a non-200 reply may carry — 400, 401, 402, 404, 409,
 * 413, 429, 500 and 503 alike. The 404 catch-all and every 500 are
 * `ErrorResponse`; the old `{ error: 'Not found' }` body is gone (§13 R1).
 */
export interface ErrorResponse {
  ok: false;
  v: typeof PROTOCOL_VERSION;
  code: ServiceErrorCode;
  message: string;
  retryable: boolean;
  /** Present when one config field caused it. */
  field?: string;
}

/**
 * §13 R12. Every route's success-or-error union. A service route signature is
 * `Promise<ApiResult<StatusResponse>>`, `Promise<ApiResult<DownlinkBatch>>`,
 * `Promise<ApiResult<ControlResponse>>` and so on — no handler casts a success
 * body into an error body.
 */
export type ApiResult<T> = T | ErrorResponse;

/**
 * §4.1 `GET /health`. Host readiness poll: does not touch the provider, read
 * settings, or allocate.
 *
 * Status codes: `200` | `401` | `500`.
 */
export interface HealthResponse {
  /** Unacknowledged instance setup write; no key material. */
  pendingSave?: 'config' | 'key';
  ok: true;
  v: typeof PROTOCOL_VERSION;
  service: 'chambervoice';
  version: string; // package.json version
  phase: CallPhase; // the call's phase, cheap to read
  /** §13 R4: the stored config's provider, or null when none is chosen. Read, never dialled. */
  provider: ProviderId | null;
  uptimeMs: number;
  /**
   * The scope-enforcement revision this build implements.
   *
   * A panel reads this before it attaches. A service that predates per-call
   * scope answers `/health` with every other field and without this one; its
   * `attach` would then move a lease and its `connect` would allocate, neither
   * of which the panel could constrain. Version text and the presence of
   * `scope` are not proof: a historical service reports a version and a cached
   * 2.1.0 panel already sends a scope. Only this literal proves the service
   * enforces the boundary the panel states and settles the writes it makes.
   */
  scopeConfirmation: ScopeConfirmationCapability;
  /**
   * The tool-outcome revision this build implements. A panel reads it with
   * `scopeConfirmation`, before attach, and refuses a service that cannot
   * settle a dispatched `show` or `standby` truthfully.
   */
  toolSettlement: ToolSettlementCapability;
  /**
   * The position-repair revision this build implements. A panel reads it with
   * the other two before attach and refuses an older revision: `v1` also names
   * a window that settled an uncertain write from the reply's position alone,
   * so the literal cannot prove the peer's behaviour.
   */
  positionRepair: PositionRepairCapability;
  /**
   * The speech-stop revision this build implements. A panel reads it with the
   * other proofs before attach and refuses a service that would resolve an
   * untargeted voice Stop from whatever is generating when the request lands.
   */
  safeSpeechStop: SafeSpeechStopCapability;
}

/**
 * §4.2 `GET /status`. The one state read the panel performs on open, and the
 * shape a `statusSection` poll may render. Side effects: none — it does not
 * renew the panel lease (§4.5).
 *
 * Status codes: `200` | `401` | `500`.
 */
export interface StatusResponse {
  ok: true;
  v: typeof PROTOCOL_VERSION;
  now: number;
  service: { version: string; startedAt: number };
  call: CallState;
  /** What this window's call may reach. Rendering only; enforcement is in the service. */
  scope: CallScope;
  /** The service's epoch for `scope`; a panel tool stamped with an older one is void. */
  scopeEpoch: number;
  /**
   * The newest scope write this window's call has processed, by the window's own
   * numbering (`intent`), or 0 when none. A value at least as high as the newest
   * intent the window sent proves that write was processed — applied, or
   * superseded by a newer one — because an older arrival is ignored by the
   * service. It is the fact that settles a write whose reply was lost, which
   * neither the scope value nor an epoch bump can prove.
   */
  scopeIntent: number;
  /**
   * §13 R5, which supersedes §4.2's "null while idle: read from the registry at
   * connect time". The registry is read here, from the stored config, before any
   * call: this is `capabilitiesFor(config.provider)`, so it is non-null whenever
   * a provider is configured and null only when none is. A null means "choose a
   * provider before a call can start", never "connect first".
   */
  capabilities: CallCapabilities | null;
  config: PanelConfig;
  keys: KeyPresence;
  /** Pass as `since` on the first /audio/events call. */
  cursor: number;
  usage: CallUsage | null;
  lastError: PanelError | null;
  panel: { lease: boolean; leaseHeldBy: string | null };
  limits: Limits;
}

/**
 * §4.3 `POST /audio/input`. Uplink audio; one purpose, carry PCM16 up.
 *
 * Status codes: `200` (`accepted` true or false — a rejected chunk is not an
 * HTTP error the panel should retry), `400` `AUDIO_FORMAT` /
 * `FRAME_TOO_LARGE` / malformed JSON, `401`, `413` body over 40 960 bytes,
 * `409` `NO_CALL`, `503` `SERVICE_UNAVAILABLE`.
 */
export interface AudioInputRequest {
  v: typeof PROTOCOL_VERSION;
  callId: string; // from CallState.callId; a mismatch is refused as reason:'stale'
  seq: number; // 0-based, +1 per accepted POST, per call (§7.2)
  sampleRate: number; // must equal capabilities.inputAudio.sampleRate
  samples: number; // PCM16 samples in this body; equals bytes/2
  pcmBase64: string; // signed 16-bit little-endian mono, base64
  /** true on the last chunk of a call: the service flushes, then ignores further input. */
  final?: boolean;
}

/** §4.3. The reply never carries events (§7.4). */
export interface AudioInputResponse {
  ok: true;
  v: typeof PROTOCOL_VERSION;
  accepted: boolean;
  /** Why not, when `accepted` is false. */
  reason?: 'duplicate' | 'stale' | 'not-ready' | 'final-seen';
  /** Accepted but `n` sequence numbers were never seen (§7.3). */
  gap?: number;
  forwarded: boolean; // reached provider.sendAudio()
}

/**
 * §4.4 `GET /audio/events`. The single downlink stream.
 *
 * Query: `since` (integer >= 0, default 0), `wait` (`true`|`false`, default
 * `true`), `timeout` (milliseconds, default 1 500, clamped to
 * 1…`limits.pollWaitMaxMs`).
 *
 * Status codes: `200` | `400` (bad query) | `401` | `409` `SUPERSEDED` (a
 * newer panel holds the lease) | `500`.
 */
export interface DownlinkBatch {
  ok: true;
  v: typeof PROTOCOL_VERSION;
  now: number;
  /** Send this back as `since` next time. Monotone: total events ever enqueued. */
  cursor: number;
  /** Ordered by enqueue time. Audio and the `interrupted` that kills it stay in order. */
  events: ServiceEvent[];
  /** True when `since` fell out of the retained ring: the panel must reset playback (§7.4). */
  truncated: boolean;
  /**
   * Reply-audio records **this reader** can never receive: evicted while its own
   * `since` was below them. A reader at or past the eviction watermark is told
   * `0`, so a lossless call never reports a loss.
   *
   * `null` means speech was lost but the exact count is not known — a deliberate
   * teardown, or a backlog longer than the service is willing to remember. The
   * panel must say "some" rather than invent a number (§7.4).
   */
  dropped: number | null;
  call: CallState;
}

/**
 * §4.5 `POST /control`. One route, a discriminated union. Body cap 65 536 bytes.
 *
 * Per-action status codes: `200` on success; `400` for a bad field (`attach`
 * `panelId` must be 1–64 of `[A-Za-z0-9_-]`, `config` `CONFIG_FIELD_REFUSED`,
 * `connect` `MISSING_KEY` / `INVALID_CONFIG` / `NOT_IMPLEMENTED`, `standby`
 * `minutes` outside 1…180, `tool_result` `TOOL_OUTPUT_INVALID`, `text` empty
 * or over 4 000 characters); `attach` and `connect` without a matching
 * `scopeConfirmation`, `toolSettlement` or `scope` are refused
 * `PANEL_UPDATE_REQUIRED` with no context created; their confirmed forms
 * further require `positionRepair` and `safeSpeechStop`; `409` `CONFIG_LOCKED` /
 * `CALL_BUSY` / `NO_CALL` / `TOOL_UNKNOWN_CALL` / `SUPERSEDED`; `401`; `503`
 * `UPSTREAM_UNAVAILABLE` / `SERVICE_UNAVAILABLE`.
 */
export interface AttachPayload {
  panelId: string;
  appVersion: string;
  directory: string | null;
  /**
   * The scope this window will use for its next call. Required: a panel
   * that cannot state one is refused `PANEL_UPDATE_REQUIRED` and told to
   * reload. There is no fallback to `directory`, which would grant Project
   * to a window that never chose it.
   */
  scope: CallScope;
  /**
   * The protocol revision this window can obey. Required for the same
   * reason as `scope`, and checked first: a panel that only knows how to
   * send a scope still lacks the confirmation ordering this service
   * enforces. Missing or different is `PANEL_UPDATE_REQUIRED`.
   */
  scopeConfirmation: ScopeConfirmationCapability;
  /**
   * The tool-outcome revision this window can obey. Required: a window that
   * cannot state it may act on a tool record from a call that has been
   * replaced. Missing or different is `PANEL_UPDATE_REQUIRED`.
   */
  toolSettlement: ToolSettlementCapability;
  /**
   * The position-repair revision this window can obey. Required on the
   * confirmed action only: `v1` also names a window that settled an uncertain
   * write from the reply's position alone, which can outlive the choice it
   * replaced. Missing or different on that action is `PANEL_UPDATE_REQUIRED`,
   * before any context, provider or owner exists.
   */
  positionRepair?: PositionRepairCapability;
  /**
   * The speech-stop revision this window obeys. Required on the confirmed
   * action only: a window without it still resolves a voice-activity edge into
   * an untargeted control, which the service cannot aim safely. Missing or
   * different on that action is `PANEL_UPDATE_REQUIRED`, before any context,
   * provider or owner exists.
   */
  safeSpeechStop?: SafeSpeechStopCapability;
}

export interface ConnectPayload {
  /** Refuse rather than dial a different saved selection. */
  provider?: ProviderId;
  model?: string;
  voice?: string | null;
  directory: string | null;
  scope: CallScope;
  scopeConfirmation: ScopeConfirmationCapability;
  toolSettlement: ToolSettlementCapability;
  /** Required on `connect-confirmed`; see `AttachPayload.positionRepair`. */
  positionRepair?: PositionRepairCapability;
  /** Required on `connect-confirmed`; see `AttachPayload.safeSpeechStop`. */
  safeSpeechStop?: SafeSpeechStopCapability;
}

export type ControlRequest =
  | { v: 2; action: 'attach'; payload: AttachPayload }
  /*
   * The action a panel that has proved this service enforces scope sends.
   *
   * It is deliberately not `attach`: a service that predates scope enforcement
   * ignores unknown *payload fields*, so it would accept a capability-tagged
   * `attach` as the legacy handshake and transfer its lease before any check
   * could happen. A service that predates this action refuses it as an unknown
   * action (`400 BAD_REQUEST`) before its handler can take a lease, create a
   * context, allocate a provider or adopt a caller. That is what makes the
   * refusal atomic against a service swap between the panel's read-only proof
   * and this request. The new service accepts `attach` too, for the
   * historical-panel refusal; a panel must never fall back from this action to
   * the legacy one.
   */
  | { v: 2; action: 'attach-confirmed'; payload: AttachPayload }
  /*
   * §10 S4, amended: the provider, model and voice stay in `PanelConfig`; the
   * provider's key rides beside them so one call can set both. It is never
   * echoed, never stored by the service beyond the memory of the running
   * process, and never read back from the host's Settings.
   */
  | { v: 2; action: 'config'; payload: PanelConfig & { apiKey?: string; persist?: true } }
  | { v: 2; action: 'config-persisted'; payload: { receipt: string } }
  | { v: 2; action: 'connect'; payload: ConnectPayload }
  /** `connect`'s compatibility-gated action; see `attach-confirmed`. */
  | { v: 2; action: 'connect-confirmed'; payload: ConnectPayload }
  /*
   * A user's per-call scope choice. The panel sends it before a call or while
   * one is live; the service enforces the new boundary from that point on.
   *
   * `intent` orders this window's choices: a write whose intent is older than
   * one already applied is ignored, so two requests that reach the service in
   * the opposite order from the one they were made in cannot move access back
   * to the choice the person already replaced. Required: a live write without a
   * usable ordering number is refused before the boundary changes.
   */
  | {
      v: 2;
      action: 'scope';
      /**
       * `navRevision` is this window's position: a counter it increments on
       * every local navigation and boundary choice. It is not authorization
       * (the scope is), and not order (the intent is); it is the causal
       * marker that lets the panel refuse a move it requested before the
       * person moved the window. Required: a record stamped without one is
       * never acted on.
       */
      payload: { scope: CallScope; callId?: string; intent: number; navRevision: number };
    }
  /*
   * A position repair, not a boundary choice.
   *
   * A window that lost a write and its repair read (or only the write's
   * acknowledgement) must not guess which boundary the service enforces. This
   * action moves the position alone: it accepts no scope, reads none from the
   * request, and answers with the boundary the service enforces right now. It
   * cannot widen access, cannot replay a refused choice, and cannot overwrite a
   * newer human choice because it never touches the scope or its ordering.
   *
   * `callId` binds it to the call the window holds. A late repair from a
   * replaced call is refused `409 NO_CALL` instead of reshaping the replacement.
   */
  | {
      v: 2;
      action: 'position';
      payload: { navRevision: number; callId?: string };
    }
  /*
   * §13.2 G1: the controls that act on one call may name it. A late control
   * from a replaced call is answered `409 NO_CALL` instead of landing in the
   * call the window holds now. Optional, because an older panel never sent it.
   */
  | { v: 2; action: 'disconnect'; payload: { callId?: string } }
  /*
   * `turnId` is the reply the panel's player was holding when it stopped: the
   * one reply it could name. A service that receives it must not cancel a
   * different reply the provider has already started — the Stop never named
   * that one, and cancelling it would silence speech the user did not cut.
   * A confirmed v2 panel never sends an unnamed operator Stop; the optional
   * fields also describe legacy, unconfirmed controls.
   *
   * `generation` is the panel's playback floor at the Stop. A named Stop does
   * not raise that floor; sending it lets a service that is behind (an earlier
   * echo was lost) adopt the panel's floor instead of leaving the panel ahead
   * and retrying forever.
   */
  | {
      v: 2;
      action: 'interrupt';
      payload: { reason: 'user-speech' | 'operator'; callId?: string; turnId?: string; generation?: number };
    }
  | { v: 2; action: 'mute'; payload: { muted: boolean; callId?: string } }
  | { v: 2; action: 'standby'; payload: { on: boolean; minutes?: number; callId?: string } }
  | { v: 2; action: 'tool_result'; payload: { callId: string; output: ToolOutput } }
  | { v: 2; action: 'text'; payload: { text: string; callId?: string } };

export interface AttachResponseBody {
  ok: true;
  v: 2;
  panelId: string;
  call: CallState;
  scope: CallScope;
  capabilities: CallCapabilities | null;
  config: PanelConfig;
  keys: KeyPresence;
  cursor: number;
  limits: Limits;
}

/*
 * §13.2 G1 (audio). `captureInUse` is true when another live call already had
 * the microphone open, so this call was created muted: one device must not
 * feed two projects without the person saying so. The panel uses it to say
 * why the microphone starts muted; the mute control is the opt-in.
 */
export interface ConnectResponseBody {
  ok: true;
  v: 2;
  call: CallState;
  scope: CallScope;
  /** Monotone per call; a panel tool from an older epoch is ignored. */
  scopeEpoch: number;
  capabilities: CallCapabilities;
  captureInUse: boolean;
}

/** §4.5. One variant per action, each carrying `action` as its discriminator. */
export type ControlResponse =
  | (AttachResponseBody & { action: 'attach' })
  | (AttachResponseBody & { action: 'attach-confirmed' })
  | { ok: true; v: 2; action: 'config'; config: PanelConfig; appliedToLive: boolean; receipt?: string }
  | { ok: true; v: 2; action: 'config-persisted' }
  | (ConnectResponseBody & { action: 'connect' })
  | (ConnectResponseBody & { action: 'connect-confirmed' })
  | {
      ok: true;
      v: 2;
      action: 'scope';
      scope: CallScope;
      scopeEpoch: number;
      /** The newest intent this call has processed; see `StatusResponse.scopeIntent`. */
      scopeIntent: number;
      /** The position this call now stamps on its decisions. */
      navRevision: number;
      callId: string | null;
    }
  | {
      ok: true;
      v: 2;
      action: 'position';
      /** The boundary the service enforces now; the window paints this. */
      scope: CallScope;
      scopeEpoch: number;
      /** The newest human scope intent the service applied; unchanged here. */
      scopeIntent: number;
      /** The position the service now stamps; never lowered by a repair. */
      navRevision: number;
      callId: string | null;
    }
  | { ok: true; v: 2; action: 'disconnect'; call: CallState }
  | { ok: true; v: 2; action: 'interrupt'; generation: number; adapterNotified?: boolean }
  /*
   * §13.1 F5: both replies report the gate the action produced, typed `MicGate`,
   * not the two-member union §4.5 wrote — that union could not express mute while
   * in standby, or standby released while muted. The action sets the gate and the
   * reply reports it; the latest action wins: `mute` clears any standby deadline,
   * `standby{on:true}` from a muted gate reports `'standby'`, and
   * `standby{on:false}` restores `'open'`. The panel renders whatever comes back.
   */
  | { ok: true; v: 2; action: 'mute'; micGate: MicGate }
  | {
      ok: true;
      v: 2;
      action: 'standby';
      micGate: MicGate;
      deadline: number | null;
    }
  | { ok: true; v: 2; action: 'tool_result'; accepted: boolean }
  | { ok: true; v: 2; action: 'text'; accepted: boolean };

/**
 * §5.1 `tool_call` record (service → panel).
 *
 * The adapter only emits `{callId, name, args}` (`types.ts:157`). The service
 * strands a `toolCall` whose name is `show` or `standby` until it has done
 * whatever resolution that tool needs, then emits this record. A `show` whose
 * phrase names no session is not emitted at all (§5.2).
 */
export interface ToolCallEvent {
  type: 'tool_call';
  callId: string;
  /**
   * The service call this decision belongs to, distinct from the provider's
   * tool-call id. A provider may reuse a tool id in a fresh call; the panel
   * compares this against the call it holds before any host side effect, so a
   * record stranded in an earlier call cannot open a session or change the
   * microphone of its replacement.
   */
  callIncarnation: string;
  name: ToolName;
  /** Exactly the adapter's args (types.ts:157). The panel must not re-derive meaning from them. */
  args: Record<string, unknown>;
  executor: 'service' | 'panel';
  /**
   * `show` only: the session the model's phrase named, because `host.openSession(id)` takes an id
   * and the panel must not re-resolve. `null` on `standby`, which names no session.
   */
  resolved: { sessionId: string; title: string } | null;
  /** Only on `standby`: the service's current gate, so the panel knows what to change. */
  standby?: { on: boolean; deadline: number | null };
  /**
   * The scope epoch this decision was stranded in. The panel ignores a record
   * whose epoch is older than the scope it holds, so a narrowing that lands
   * between dispatch and delivery cannot be acted on.
   */
  scopeEpoch?: number;
  /**
   * The window's own position in the call when the service decided this
   * record. The panel carries a counter incremented on every local navigation
   * and boundary choice and sends it with the `scope` write; the service keeps
   * the newest one and stamps it here.
   *
   * This answers a different question from `scopeEpoch`: not "what may this
   * call read" but "is this move still the one the person asked for". A
   * `show` is current only under the revision the window holds now — an older
   * one was decided before the person moved, even where the reach is
   * identical (project and workspace scope), and a missing one proves nothing.
   * The panel refuses rather than moving the screen.
   */
  navRevision: number;
}

/**
 * §5.3 `ToolOutput` — what the panel sends back. Validation, in order, each
 * failure a `400 TOOL_OUTPUT_INVALID` with `field`: `ok` is boolean; `say` is a
 * string of 0…500 characters after whitespace collapse; `data` serializes to
 * <= 2 000 characters; no value matches the shape of a configured secret.
 */
export interface ToolOutput {
  ok: boolean;
  /** The one spoken line the model reads. <= 400 chars; the service truncates and rejects > 500. */
  say: string;
  /** Optional structured detail the model may read; <= 2 000 chars serialized. */
  data?: Record<string, JsonValue>;
}

/**
 * §6. The downlink. Mapping from the frozen adapter events
 * (`types.ts:147-163`) is one-to-one and lossless except where §6 marks it.
 *
 * The union is exhaustive and closed: any field not in it cannot travel
 * (§10 rule S2). Control records are never dropped by the downlink queue
 * (§7.4); only `audio` is.
 */
export type ServiceEvent =
  | {
      type: 'audio';
      gen: number;
      seq: number;
      turnId: string;
      pcmBase64: string;
      sampleRate: number;
    }
  | {
      type: 'transcript';
      role: PanelRole;
      text: string;
      turnId: string;
      final: boolean;
      timestamp: number;
    }
  | ToolCallEvent // §5.1
  | {
      type: 'tool_result';
      callId: string;
      name: ToolName;
      ok: boolean;
      say: string;
      durationMs: number;
    }
  | {
      type: 'interrupted';
      gen: number;
      source: 'server' | 'provider' | 'panel';
      turnId: string | null;
      atMs: number;
    }
  | { type: 'turn_complete'; role: PanelRole; turnId: string }
  | { type: 'usage'; usage: CallUsage }
  | { type: 'call_state'; call: CallState }
  | { type: 'scope'; scope: CallScope; scopeEpoch: number; scopeIntent: number; callId: string }
  | { type: 'microphone'; gate: MicGate; deadline: number | null }
  | { type: 'error'; code: ServiceErrorCode; message: string; retryable: boolean }
  | { type: 'notice'; level: 'info' | 'warn'; text: string };
