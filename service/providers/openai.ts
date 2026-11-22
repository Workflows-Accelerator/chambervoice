/**
 * OpenAI Realtime adapter — one socket, speech in, speech out.
 *
 * Protocol source: `.agents/run/oc-v2-revamp/explore/provider-openai-realtime.md`
 * (R2), written from the vendored `openai` 7.57.0 SDK source. Every field the
 * adapter sends or reads is VERIFIED there unless listed below.
 */
// UNVERIFIED (R2 §2.1): input transcription model `gpt-4o-mini-transcribe`.
//   The `audio.input.transcription` field is documented; that model id on a
//   realtime socket is not exercised. A rejected value arrives as an `error`
//   event: before `session.updated` it fails the connect as `INVALID_CONFIG`,
//   after `ready` the call continues (R2 §8).
// UNVERIFIED (R2 §2.2): `create_response` / `interrupt_response` defaults are
//   LIKELY. Both are sent explicitly, so the guessed default is never relied on.
// UNVERIFIED (R2 §1): session ceiling is 60 minutes (LIKELY). The registry
//   advertises 1_800_000 ms. No lifetime timer is installed here; the service
//   owns session rollover.
// UNVERIFIED (R2 §7.3): no price row for this model is checked anywhere, so
//   `costUsd` is always 0 rather than a guess. Token counts are still reported.
// UNVERIFIED (R2 §6.2): manual turn detection commits after a client-side
//   silence gap of `turnDetection.silenceTimeoutMs ?? 500` ms, because
//   `sendAudio()` carries no end-of-utterance signal. `commit` itself is
//   VERIFIED; the cadence is ours.
// UNVERIFIED (R2 §5): beta names `response.audio.*` /
//   `response.audio_transcript.*` are accepted defensively and normalised onto
//   the GA names. Only GA names are emitted.
// UNVERIFIED (R2 §4): `response.cancel` with nothing in flight answers with an
//   `error` event, so this adapter only cancels while a response is running.
// UNVERIFIED (R2 §2.1): `truncation: "auto"` and `max_output_tokens: "inf"`
//   are sent as documented; neither has been exercised against a live key.
// UNVERIFIED (R2 §6.3): `audio_end_ms` must be the audio the user actually
//   heard. The panel may report it through `notePlayedAudio`; when it does not,
//   the adapter falls back to the bytes received, which is an upper bound.
// UNVERIFIED (R2 §6.4): `response.create` is sent once, after the last
//   `function_call_output` of the batch. A grace timer unblocks the turn if a
//   tool output never arrives.
// UNVERIFIED (R2 §4, §8): every `session.update` is acknowledged with
//   `session.updated`. A rejection is now surfaced as a non-retryable
//   `INVALID_CONFIG` instead of waiting out the connect timeout.
// UNVERIFIED (R2 §5): every response ends with `response.done`. A bounded
//   watchdog seals a turn that never receives one instead of hanging.
// UNVERIFIED (R2 §5): `response.output_audio.delta.item_id` is always present.
//   When it is missing, truncation is skipped for that turn.
// UNVERIFIED (R2 §5): `response.created.response.id` is always present. When it
//   is missing, a local turn id is used and `response.cancel` may be rejected.
import { WebSocket } from 'ws';
import {
  CallProviderError,
  type CallCapabilities,
  type CallConfig,
  type CallEvents,
  type CallProvider,
  type CallToolDeclaration,
  type CallTurnDetection,
  type CallUsage,
  type ProviderId,
} from './types.js';
// `registry.ts` imports this module in wave C, so the import below is a cycle.
// Only the function binding is used, and only when a provider is built, which
// happens long after both modules have finished evaluating.
import { capabilitiesFor, type ProviderDeps } from './registry.js';

const PROVIDER_ID: ProviderId = 'openai-realtime';

/** VERIFIED (R2 §1): `wss://api.openai.com/v1/realtime?model=<id>`, bearer header, no beta header. */
const REALTIME_WS_BASE = 'wss://api.openai.com/v1/realtime';

/** VERIFIED (R2 §3): `audio/pcm` is PCM16 mono at 24 kHz only; any other rate is rejected. */
const PCM_RATE = 24_000;
const PCM_BYTES_PER_SECOND = PCM_RATE * 2;

/** VERIFIED (R2 §3): one `input_audio_buffer.append` may carry at most 15 MiB. */
const MAX_APPEND_BYTES = 15 * 1024 * 1024;

const CONNECT_TIMEOUT_MS = 15_000;
/** R2 §2.1: the SDK recommends `marin`; a voice cannot change once audio was produced. */
const DEFAULT_VOICE = 'marin';
const DEFAULT_SILENCE_MS = 500;
/** R2 §2.2 defaults, sent explicitly so the LIKELY defaults are never depended on. */
const DEFAULT_THRESHOLD = 0.5;
const DEFAULT_PREFIX_PADDING_MS = 300;
/** Bounded so a long tool loop cannot grow the queue without limit. */
const QUEUED_TEXT_LIMIT = 8;
/** R2 §5: `response.done` is expected for every response; this is the backstop. */
const RESPONSE_WATCHDOG_MS = 30_000;
/** Give every parallel tool output a chance to arrive before resuming the turn. */
const TOOL_RESULT_GRACE_MS = 2_000;
const SOCKET_OPEN = 1;

export type WireDialect = 'ga' | 'beta';

/**
 * The slice of `ws.WebSocket` this adapter uses. Structural, so the test seam
 * can supply a fake without pulling the real socket into a unit test.
 */
export interface RealtimeSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  /** `ws` is an EventEmitter; the adapter detaches its handlers in `close()`. */
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export type RealtimeSocketFactory = (
  url: string,
  options: { headers: Record<string, string>; perMessageDeflate: false },
) => RealtimeSocketLike;

/** Everything a factory may need beyond the config, plus a transport seam for tests. */
export interface OpenAIRealtimeDeps extends ProviderDeps {
  /**
   * Replaces the real WebSocket. Only tests use it; production leaves it unset
   * and the adapter builds `ws` itself with the bearer header.
   */
  createSocket?: RealtimeSocketFactory;
  /** Override the missing-`response.done` watchdog for a test or a short call. */
  responseWatchdogMs?: number;
}

/** One `session.update` frame. Exported so the frame can be asserted without a socket. */
export interface SessionUpdateFrame {
  type: 'session.update';
  session: Record<string, unknown>;
}

/** The assistant turn currently being streamed. */
interface AssistantTurn {
  /** `response.created.response.id`, or a local fallback when that event was missed. */
  id: string;
  /** The `message` item the audio belongs to, needed for `conversation.item.truncate`. */
  itemId: string | null;
  /**
   * PCM16 bytes received for this turn. This is the `audio_end_ms` fallback
   * when the panel has not reported how much it actually played.
   */
  audioBytes: number;
  transcript: string;
  transcriptSealed: boolean;
  /** True once barge-in was reported, so one interruption is emitted per turn. */
  interrupted: boolean;
}

interface FunctionCallBuffer {
  name: string;
  raw: string;
}

/** A proactive line waiting for the current turn to end, with its delivery options. */
interface QueuedLine {
  text: string;
  role: 'user' | 'assistant';
  endTurn: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function base64ByteLength(value: string): number {
  if (value.length === 0) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.floor((value.length * 3) / 4) - padding;
}

function isBase64(value: string): boolean {
  return value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function sameAudioFormat(
  a: { encoding: string; sampleRate: number; channels?: number },
  b: { encoding: string; sampleRate: number; channels?: number },
): boolean {
  return a.encoding === b.encoding && a.sampleRate === b.sampleRate && (a.channels ?? 1) === (b.channels ?? 1);
}

/**
 * GA and beta spell the same four server events differently (R2 §5, §10).
 * Returns the GA name for either spelling so exactly one handler runs.
 */
export function normalizeEventName(name: string): string {
  switch (name) {
    case 'response.audio.delta':
      return 'response.output_audio.delta';
    case 'response.audio.done':
      return 'response.output_audio.done';
    case 'response.audio_transcript.delta':
      return 'response.output_audio_transcript.delta';
    case 'response.audio_transcript.done':
      return 'response.output_audio_transcript.done';
    case 'response.text.delta':
      return 'response.output_text.delta';
    case 'response.text.done':
      return 'response.output_text.done';
    default:
      return name;
  }
}

/** Which interface version an event name proves the socket speaks, `null` when ambiguous. */
export function wireDialectOf(name: string): WireDialect | null {
  if (name === 'response.audio.delta' || name === 'response.audio.done') return 'beta';
  if (name.startsWith('response.audio_transcript.')) return 'beta';
  if (name.startsWith('response.text.')) return 'beta';
  if (name.startsWith('response.output_audio')) return 'ga';
  if (name.startsWith('response.output_text')) return 'ga';
  return null;
}

function toOpenAITools(tools: CallToolDeclaration[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: cloneJson(tool.parameters),
  }));
}

/**
 * R2 §2.2. `null` means the server must not detect turns; the adapter then
 * commits and asks for a response itself (manual mode).
 */
function toTurnDetection(
  turnDetection: CallTurnDetection | undefined,
  fallback: CallCapabilities['turnDetection'],
): Record<string, unknown> | null {
  const mode = turnDetection?.mode ?? fallback;
  if (mode === 'none' || mode === 'client') return null;
  return {
    type: 'server_vad',
    threshold: DEFAULT_THRESHOLD,
    prefix_padding_ms: DEFAULT_PREFIX_PADDING_MS,
    silence_duration_ms: turnDetection?.silenceTimeoutMs ?? DEFAULT_SILENCE_MS,
    create_response: true,
    interrupt_response: true,
  };
}

/**
 * The nested GA `session.update` body (R2 §2.1). The flat legacy schema is
 * never sent: mixing the two is the main integration trap.
 */
export function buildSessionUpdateFrame(config: CallConfig, capabilities: CallCapabilities): SessionUpdateFrame {
  const turnDetection = toTurnDetection(config.turnDetection, capabilities.turnDetection);
  const session: Record<string, unknown> = {
    type: 'realtime',
    output_modalities: ['audio'],
    instructions: config.instructions,
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: PCM_RATE },
        turn_detection: turnDetection,
        // Model id covered by the UNVERIFIED (R2 §2.1) note at the top of the file.
        transcription: { model: 'gpt-4o-mini-transcribe' },
      },
      output: {
        format: { type: 'audio/pcm', rate: PCM_RATE },
        voice: config.voice ?? DEFAULT_VOICE,
      },
    },
    tools: toOpenAITools(config.tools),
    tool_choice: 'auto',
    max_output_tokens: 'inf',
    truncation: 'auto',
  };
  return { type: 'session.update', session };
}

function emptyUsage(): CallUsage {
  return {
    inputTextTokens: 0,
    inputAudioTokens: 0,
    outputTextTokens: 0,
    outputAudioTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    durationMs: 0,
  };
}

interface MappedError {
  code: CallProviderError['code'];
  retryable: boolean;
  fatal: boolean;
}

/** R2 §8: map the provider's own code onto the service's vocabulary, keep the message. */
function mapProviderError(code: string | null, type: string | null): MappedError {
  const key = (code ?? type ?? '').toLowerCase();
  switch (key) {
    case 'invalid_api_key':
    case 'authentication_error':
      return { code: 'UNAUTHORIZED', retryable: false, fatal: true };
    case 'insufficient_quota':
    case 'billing_hard_limit_reached':
      return { code: 'PAYMENT_REQUIRED', retryable: false, fatal: true };
    case 'invalid_model':
    case 'model_not_found':
      return { code: 'INVALID_CONFIG', retryable: false, fatal: true };
    // R2 §8: an `invalid_request_error` is often recoverable once the call is
    // live (a bad truncate or an unknown tool call_id). Before `session.updated`
    // it means the configuration was refused, and the caller makes it fatal.
    case 'invalid_request_error':
    case 'invalid_value':
    case 'invalid_parameter':
      return { code: 'INVALID_CONFIG', retryable: false, fatal: false };
    case 'rate_limit_exceeded':
      return { code: 'RATE_LIMITED', retryable: true, fatal: false };
    case 'session_expired':
      return { code: 'SESSION_EXPIRED', retryable: false, fatal: true };
    case 'server_error':
    case 'internal_error':
      return { code: 'UPSTREAM_UNAVAILABLE', retryable: true, fatal: false };
    default:
      return { code: 'UNKNOWN', retryable: false, fatal: false };
  }
}

export class OpenAIRealtimeProvider implements CallProvider {
  readonly id: ProviderId = PROVIDER_ID;
  /** A per-instance copy: the registry's matrix is never handed out by reference. */
  capabilities: CallCapabilities;

  private config: CallConfig;
  private deps: OpenAIRealtimeDeps;
  private createSocket: RealtimeSocketFactory;
  private readonly responseWatchdogMs: number;

  private socket: RealtimeSocketLike | null = null;
  /** Detaches this adapter's handlers from the socket that owns them. */
  private socketDetach: (() => void) | null = null;
  private state: 'closed' | 'connecting' | 'ready' | 'degraded' = 'closed';
  private wire: WireDialect | null = null;
  private listeners = new Map<keyof CallEvents, Set<(payload: unknown) => void>>();

  private connectPromise: Promise<void> | null = null;
  private resolveConnect: (() => void) | null = null;
  private rejectConnect: ((error: Error) => void) | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private seedSent = false;
  private closedEmitted = false;
  private readyEmitted = false;

  private current: AssistantTurn | null = null;
  private turnCounter = 0;
  private functionCalls = new Map<string, FunctionCallBuffer>();
  private dispatchedCalls = new Set<string>();
  /** Turn ids whose assistant transcript was already sealed. */
  private sealedTurns = new Set<string>();
  /**
   * Turn ids that must never produce another audio/transcript event or a
   * `turnComplete`: an interrupted turn, or one the watchdog sealed.
   */
  private deadTurns = new Set<string>();
  /** Playback the panel reported, per turn id, in milliseconds. */
  private playedMsByTurn = new Map<string, number>();
  private queuedText: QueuedLine[] = [];
  private pendingResponseCreate = false;

  /** Tool call ids the current response expects an output for. */
  private turnToolCalls = new Set<string>();
  /** Tool outputs already written for the current response. */
  private turnToolResults = new Set<string>();
  /** True once `response.done` closed the response and its calls are known. */
  private turnSealed = false;
  private toolFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private responseWatchdog: ReturnType<typeof setTimeout> | null = null;
  private responseWatchdogTurnId: string | null = null;

  private manualTimer: ReturnType<typeof setTimeout> | null = null;
  private manualBytes = 0;

  private totals: CallUsage = emptyUsage();
  private connectedAt: number | null = null;
  private endedAt: number | null = null;
  private audioProduced = false;

  constructor(config: CallConfig, deps: OpenAIRealtimeDeps = {}) {
    this.config = config;
    this.deps = deps;
    this.capabilities = this.resolveCapabilities(capabilitiesFor(PROVIDER_ID));
    this.responseWatchdogMs = deps.responseWatchdogMs ?? RESPONSE_WATCHDOG_MS;
    this.createSocket =
      deps.createSocket ??
      ((url, options) => new WebSocket(url, options) as unknown as RealtimeSocketLike);
  }

  /**
   * A fresh matrix for this instance, with the interruption fields matching the
   * turn-detection mode actually negotiated. In manual mode the socket emits no
   * `speech_started`, so native barge-in is not available and must not be
   * advertised (`CallCapabilities` is the service's only source for that).
   */
  private resolveCapabilities(base: CallCapabilities): CallCapabilities {
    const mode = this.config.turnDetection?.mode ?? base.turnDetection;
    const manual = mode === 'none' || mode === 'client';
    return {
      ...base,
      inputAudio: { ...base.inputAudio },
      outputAudio: { ...base.outputAudio },
      turnDetection: mode,
      nativeInterruption: manual ? false : base.nativeInterruption,
      interruptionSignal: manual ? 'client-vad' : base.interruptionSignal,
      interruptionLatencyMs: manual ? null : base.interruptionLatencyMs,
    };
  }

  // ---------------------------------------------------------------- lifecycle

  async connect(): Promise<void> {
    if (this.state === 'ready') return;
    if (this.state === 'connecting' && this.connectPromise) return this.connectPromise;
    // A closed call starts over: never hand back the resolved promise of an
    // earlier socket, and never inherit its queue, usage, turns or seed state.
    this.connectPromise = null;
    this.resolveConnect = null;
    this.rejectConnect = null;

    this.validateConfig();
    // Only a valid config starts a call, so a failed validation leaves the
    // previous call's readings untouched.
    this.resetCallState();
    this.closedEmitted = false;
    this.readyEmitted = false;
    this.state = 'connecting';
    this.endedAt = null;

    const url = `${REALTIME_WS_BASE}?model=${encodeURIComponent(this.config.model)}`;

    // Never log the URL: the key travels in a header, but the model id and the
    // endpoint shape are not worth spilling into a bug report either.
    this.deps.log?.('openai-realtime connecting', { model: this.config.model });

    // Build the socket before the connect promise exists. A synchronous throw
    // then cannot leave a promise whose rejector nobody holds: `close()` in the
    // service's cleanup path would otherwise reject it unhandled.
    let socket: RealtimeSocketLike;
    try {
      socket = this.createSocket(url, {
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        perMessageDeflate: false,
      });
    } catch (error) {
      this.state = 'closed';
      this.connectPromise = null;
      throw new CallProviderError('The OpenAI Realtime socket could not be opened.', {
        code: 'UPSTREAM_UNAVAILABLE',
        provider: PROVIDER_ID,
        retryable: true,
        cause: error,
      });
    }

    this.socket = socket;
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.resolveConnect = resolve;
      this.rejectConnect = reject;
    });

    this.connectTimer = setTimeout(() => {
      this.failConnect(
        new CallProviderError('OpenAI Realtime did not reach session.updated in time.', {
          code: 'UPSTREAM_UNAVAILABLE',
          provider: PROVIDER_ID,
          retryable: true,
        }),
      );
      this.teardownSocket(1000, 'connect timeout');
    }, CONNECT_TIMEOUT_MS);

    // Every handler is bound to this socket. A late event from a previous
    // socket is ignored rather than applied to the current call.
    const onOpen = (): void => {
      if (this.socket !== socket) return;
      this.deps.log?.('openai-realtime socket open, waiting for session.created');
    };

    const onMessage = (data: unknown): void => {
      if (this.socket !== socket) return;
      const text =
        typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      this.handleRawMessage(text);
    };

    const onClose = (...args: unknown[]): void => {
      if (this.socket !== socket) return;
      const code = typeof args[0] === 'number' ? args[0] : 1006;
      const reason = Buffer.isBuffer(args[1]) ? args[1].toString('utf8') : String(args[1] ?? '');
      this.onSocketClose(code, reason);
    };

    const onError = (...args: unknown[]): void => {
      if (this.socket !== socket) return;
      const error = args[0] instanceof Error ? args[0] : new Error('OpenAI Realtime socket error');
      this.onSocketError(error);
    };

    socket.on('open', onOpen);
    socket.on('message', onMessage);
    socket.on('close', onClose);
    socket.on('error', onError);
    this.socketDetach = () => {
      socket.off?.('open', onOpen);
      socket.off?.('message', onMessage);
      socket.off?.('close', onClose);
      socket.off?.('error', onError);
    };

    return this.connectPromise;
  }

  async close(reason = 'client closed'): Promise<void> {
    this.clearTimers();
    this.state = 'closed';
    this.endedAt = Date.now();
    const socket = this.socket;
    this.socket = null;
    // Detach first: a real `ws` delivers `close` asynchronously, so without
    // this the handler would re-enter after `closed` was already emitted.
    this.socketDetach?.();
    this.socketDetach = null;
    if (socket) {
      try {
        socket.close(1000, reason.slice(0, 120));
      } catch (error) {
        this.deps.log?.('openai-realtime close failed', { detail: (error as Error).message });
      }
    }
    this.failConnect(
      new CallProviderError('The call was closed before it was ready.', {
        code: 'ABORTED',
        provider: PROVIDER_ID,
      }),
    );
    this.emitClosed(1000, reason, false);
  }

  updateConfig(next: Partial<CallConfig>): void {
    const refuse = (field: string, why: string): never => {
      throw new CallProviderError(`Cannot update ${field} on a live OpenAI Realtime session: ${why}`, {
        code: 'INVALID_CONFIG',
        provider: PROVIDER_ID,
      });
    };

    if (next.provider !== undefined && next.provider !== PROVIDER_ID) {
      refuse('provider', 'a provider swap needs a new call.');
    }
    if (next.apiKey !== undefined && next.apiKey !== this.config.apiKey) {
      refuse('apiKey', 'the key is bound to the socket that is already open.');
    }
    if (next.model !== undefined && next.model !== this.config.model) {
      // VERIFIED (R2 §2.1): the model is fixed by the socket URL query param.
      refuse('model', 'the model is fixed by the socket URL; reconnect instead.');
    }
    if (next.inputAudio !== undefined && !sameAudioFormat(next.inputAudio, this.config.inputAudio ?? this.capabilities.inputAudio)) {
      refuse('inputAudio', 'input format is negotiated at connect.');
    }
    if (next.outputAudio !== undefined && !sameAudioFormat(next.outputAudio, this.config.outputAudio ?? this.capabilities.outputAudio)) {
      refuse('outputAudio', 'output format is negotiated at connect.');
    }
    if (next.voice !== undefined && next.voice !== this.config.voice && this.audioProduced) {
      // VERIFIED (R2 §2.1): a voice may only change before the first audio response.
      refuse('voice', 'a voice cannot change after the first audio response.');
    }

    this.config = { ...this.config, ...next };
    // Turning server VAD off removes native barge-in; the matrix must say so.
    this.capabilities = this.resolveCapabilities(capabilitiesFor(PROVIDER_ID));
    if (this.state === 'ready' || this.state === 'degraded') this.sendSessionUpdate();
  }

  // -------------------------------------------------------------------- uplink

  sendAudio(pcmBase64: string): boolean {
    if (this.state !== 'ready' && this.state !== 'degraded') return false;
    if (!isBase64(pcmBase64)) {
      this.emit('error', {
        message: 'sendAudio expects base64 PCM16; the frame was rejected.',
        code: 'AUDIO_FORMAT',
        retryable: false,
      });
      return false;
    }
    const bytes = base64ByteLength(pcmBase64);
    if (bytes > MAX_APPEND_BYTES) {
      this.emit('error', {
        message: `sendAudio frame is ${bytes} bytes; the API accepts at most ${MAX_APPEND_BYTES}.`,
        code: 'FRAME_TOO_LARGE',
        retryable: false,
      });
      return false;
    }
    const sent = this.sendFrame({ type: 'input_audio_buffer.append', audio: pcmBase64 });
    if (sent && this.manualMode()) {
      this.manualBytes += bytes;
      this.scheduleManualCommit();
    }
    return sent;
  }

  sendText(text: string, opts: { role?: 'user' | 'assistant'; endTurn?: boolean } = {}): boolean {
    if (this.state !== 'ready' && this.state !== 'degraded') return false;
    const trimmed = text.trim();
    if (!trimmed) return false;

    if (this.current) {
      if (this.queuedText.length >= QUEUED_TEXT_LIMIT) {
        this.queuedText.shift();
        this.deps.log?.('openai-realtime text queue full, dropped the oldest line');
      }
      // Keep role and endTurn: a proactive line queued behind a response must
      // not reach the wire as a user utterance.
      this.queuedText.push({
        text: trimmed,
        role: opts.role ?? 'user',
        endTurn: opts.endTurn ?? true,
      });
      return true;
    }
    return this.sendTextNow(trimmed, opts.role ?? 'user', opts.endTurn ?? true);
  }

  sendToolResult(callId: string, output: Record<string, unknown>): boolean {
    if (this.state !== 'ready' && this.state !== 'degraded') return false;
    if (!callId) return false;
    // VERIFIED (R2 §6.4): one `function_call_output` per `call_id`, then a
    // single `response.create` once every expected output has been written.
    const created = this.sendFrame({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output ?? {}),
      },
    });
    if (!created) return false;
    this.turnToolResults.add(callId);
    this.maybeResumeAfterTools();
    return true;
  }

  interrupt(reason: 'user-speech' | 'operator'): void {
    this.clearManualTimer();
    if (this.state !== 'ready' && this.state !== 'degraded') return;

    const turn = this.current;
    if (!turn) {
      // No response in flight: a cancel would only earn an `error` event back.
      this.deps.log?.('openai-realtime interrupt with no response in flight, nothing to cancel', {
        reason,
      });
      return;
    }
    if (this.deadTurns.has(turn.id)) {
      // Already interrupted (server VAD or a previous stop): the response is
      // cancelled and every later frame for it is dropped. Seal is idempotent,
      // and it is the only final this turn gets: a cancelled response never
      // reaches `response.done`. `current` was already cleared by the provider
      // path that deadened it, but the turn object is still the panel's bubble.
      this.sealCancelledTurn(turn);
      this.deps.log?.('openai-realtime interrupt on an already interrupted turn', { reason, turnId: turn.id });
      this.current = null;
      return;
    }
    const playedMs = this.playedMsForTurn(turn);
    // VERIFIED (R2 §6.3): cancel first, then tell the server how much was heard.
    // The order matters: truncation before cancellation races the still-running
    // response and leaves the server's transcript out of sync.
    this.sendFrame({ type: 'response.cancel', response_id: turn.id });
    if (turn.itemId && playedMs > 0) {
      this.sendFrame({
        type: 'conversation.item.truncate',
        item_id: turn.itemId,
        content_index: 0,
        audio_end_ms: playedMs,
      });
    } else {
      this.deps.log?.('openai-realtime interrupt without audible audio, skipping truncate', {
        reason,
        playedMs,
      });
    }
    // The service's `handleInterrupt` owns the downlink echo for a
    // control-initiated stop (§4.5: one bump, one `interrupted`). Emitting here
    // too would bump twice for one Stop. Provider-initiated barge-in
    // (`onSpeechStarted`) still emits its own, because no control request
    // caused it.
    // Everything the server still streams for this response is the tail of a
    // sentence the user already stopped: drop it and never complete the turn.
    this.deadTurns.add(turn.id);
    // §13.2 G6: a cancelled response never reaches `response.done`, so this
    // empty final transcript is what tells the service the turn is over. It is
    // the same seal `gemini.ts endOpenTurns()` and composed's
    // `sealAssistantTranscript()` send, and it is what clears the service's
    // `assistantSpeaking` now that `handleInterrupt` no longer does it for every
    // provider.
    this.sealCancelledTurn(turn);
    this.clearResponseWatchdog();
    this.current = null;
  }

  /** Interrupting for `turnId` cannot cancel a different reply. */
  ownsTurn(turnId: string): boolean {
    return this.current === null || this.current.id === turnId;
  }

  /**
   * R2 §6.3. The panel reports how much audio it actually played; until it
   * does, the bytes received are an upper bound on what was heard.
   */
  notePlayedAudio(turnId: string, playedMs: number): void {
    if (!turnId || !Number.isFinite(playedMs)) return;
    const clamped = Math.max(0, Math.floor(playedMs));
    this.playedMsByTurn.set(turnId, Math.max(this.playedMsByTurn.get(turnId) ?? 0, clamped));
  }

  // ------------------------------------------------------------------ readings

  getState(): 'closed' | 'connecting' | 'ready' | 'degraded' {
    return this.state;
  }

  getUsage(): CallUsage {
    return {
      ...this.totals,
      costUsd: 0,
      durationMs:
        this.connectedAt === null ? 0 : Math.max(0, (this.endedAt ?? Date.now()) - this.connectedAt),
    };
  }

  on<E extends keyof CallEvents>(event: E, fn: (payload: CallEvents[E]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const listener = fn as (payload: unknown) => void;
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  // ------------------------------------------------------------------- inbound

  private handleRawMessage(text: string): void {
    // A closed call has no events: buffered frames and the tail of a response
    // that was streaming when the operator pressed stop are not this call's.
    if (this.state === 'closed') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      this.deps.log?.('openai-realtime unparsable frame', { detail: (error as Error).message });
      return;
    }
    const frame = asRecord(parsed);
    const rawName = asString(frame.type);
    if (!rawName) {
      this.deps.log?.('openai-realtime frame without type');
      return;
    }

    const dialect = wireDialectOf(rawName);
    if (dialect) this.observeDialect(dialect, rawName);

    const name = normalizeEventName(rawName);
    switch (name) {
      case 'session.created':
        this.onSessionCreated(frame);
        break;
      case 'session.updated':
        this.onSessionUpdated(frame);
        break;
      case 'input_audio_buffer.speech_started':
        this.onSpeechStarted(frame);
        break;
      case 'input_audio_buffer.speech_stopped':
        this.onSpeechStopped(frame);
        break;
      case 'input_audio_buffer.committed':
        this.deps.log?.('openai-realtime user turn committed', { itemId: asString(frame.item_id) });
        break;
      case 'input_audio_buffer.timeout_triggered':
        // Only fires when `idle_timeout_ms` is configured; this adapter does not.
        this.deps.log?.('openai-realtime input idle timeout');
        break;
      case 'conversation.item.added':
        break;
      case 'conversation.item.done':
        this.onConversationItemDone(frame);
        break;
      case 'conversation.item.input_audio_transcription.delta':
        this.onUserTranscriptDelta(frame);
        break;
      case 'conversation.item.input_audio_transcription.completed':
        this.onUserTranscriptDone(frame);
        break;
      case 'response.created':
        this.onResponseCreated(frame);
        break;
      case 'response.output_audio.delta':
        this.onAudioDelta(frame);
        break;
      case 'response.output_audio.done':
        break;
      case 'response.output_audio_transcript.delta':
        this.onAssistantTranscriptDelta(frame);
        break;
      case 'response.output_audio_transcript.done':
        this.onAssistantTranscriptDone(frame);
        break;
      case 'response.output_text.delta':
        this.onAssistantTranscriptDelta(frame, 'delta');
        break;
      case 'response.output_text.done':
        this.onAssistantTranscriptDone(frame, 'text');
        break;
      case 'response.function_call_arguments.delta':
        this.onFunctionArgumentsDelta(frame);
        break;
      case 'response.function_call_arguments.done':
        this.onFunctionArgumentsDone(frame);
        break;
      case 'response.output_item.done':
        this.onOutputItemDone(frame);
        break;
      case 'response.done':
        this.onResponseDone(frame);
        break;
      case 'rate_limits.updated':
        this.onRateLimits(frame);
        break;
      case 'error':
        this.onProviderError(frame);
        break;
      default:
        this.deps.log?.('openai-realtime unhandled event', { type: rawName });
        break;
    }
  }

  private observeDialect(dialect: WireDialect, eventName: string): void {
    if (this.wire === null) {
      this.wire = dialect;
      this.deps.log?.('openai-realtime wire dialect detected', { dialect, eventName });
      return;
    }
    if (this.wire !== dialect) {
      this.deps.log?.('openai-realtime wire dialect changed mid-session', {
        known: this.wire,
        seen: dialect,
        eventName,
      });
      this.wire = dialect;
    }
  }

  private onSessionCreated(frame: Record<string, unknown>): void {
    const session = asRecord(frame.session);
    const audio = asRecord(session.audio);
    const output = asRecord(audio.output);
    const voice = typeof output.voice === 'string' ? output.voice : null;
    const model = typeof session.model === 'string' ? session.model : this.config.model;
    this.deps.log?.('openai-realtime session.created', { model, voice, wire: this.wire ?? 'unknown' });
    if (model !== this.config.model) {
      this.deps.log?.('openai-realtime effective model differs from the requested one', {
        requested: this.config.model,
        effective: model,
      });
    }
    this.sendSessionUpdate();
  }

  private onSessionUpdated(_frame: Record<string, unknown>): void {
    this.state = 'ready';
    this.connectedAt = this.connectedAt ?? Date.now();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.seedCompactedContext();
    this.resolveConnect?.();
    this.resolveConnect = null;
    this.rejectConnect = null;
    // A later `session.update` acknowledgement is a config change, not a new
    // call: `ready` fires once per connection.
    if (this.readyEmitted) return;
    this.readyEmitted = true;
    this.emit('ready', {
      provider: PROVIDER_ID,
      model: this.config.model,
      voice: this.config.voice ?? DEFAULT_VOICE,
    });
  }

  private onSpeechStarted(frame: Record<string, unknown>): void {
    const turn = this.current;
    const itemId = asString(frame.item_id);
    if (turn && turn.audioBytes > 0 && !turn.interrupted) {
      turn.interrupted = true;
      // VERIFIED (R2 §6.3): with `interrupt_response: true` the server has
      // already cancelled the response. Stop playback now; do not wait for
      // `response.done`, which arrives later.
      this.emit('interrupted', { source: 'provider', atMs: Date.now(), turnId: turn.id });
      // The response is already cancelled: the rest of it is a dead tail.
      this.deadTurns.add(turn.id);
    }
    this.deps.log?.('openai-realtime speech started', { itemId, audioStartMs: asNumber(frame.audio_start_ms) });
  }

  private onSpeechStopped(frame: Record<string, unknown>): void {
    this.deps.log?.('openai-realtime speech stopped', {
      itemId: asString(frame.item_id),
      audioEndMs: asNumber(frame.audio_end_ms),
    });
  }

  private onConversationItemDone(frame: Record<string, unknown>): void {
    const item = asRecord(frame.item);
    if (item.type !== 'function_call') return;
    this.finishFunctionCall(
      asString(item.call_id),
      asString(item.name),
      asString(item.arguments) ?? '',
    );
  }

  private onUserTranscriptDelta(frame: Record<string, unknown>): void {
    const delta = asString(frame.delta);
    if (!delta) return;
    this.emit('transcript', {
      role: 'user',
      text: delta,
      turnId: asString(frame.item_id) ?? 'user-turn',
      final: false,
      timestamp: Date.now(),
    });
  }

  private onUserTranscriptDone(frame: Record<string, unknown>): void {
    const transcript = asString(frame.transcript) ?? '';
    if (!transcript) return;
    this.emit('transcript', {
      role: 'user',
      text: transcript,
      turnId: asString(frame.item_id) ?? 'user-turn',
      final: true,
      timestamp: Date.now(),
    });
  }

  /** A response whose turn was interrupted or watchdog-sealed must emit nothing more. */
  private isDeadResponse(responseId: string | null): boolean {
    if (responseId) return this.deadTurns.has(responseId);
    return this.current !== null && this.deadTurns.has(this.current.id);
  }

  private onResponseCreated(frame: Record<string, unknown>): void {
    const response = asRecord(frame.response);
    // A new response starts a new tool batch: nothing from the previous one is
    // still expected.
    this.clearToolFlush();
    this.turnToolCalls.clear();
    this.turnToolResults.clear();
    this.turnSealed = false;
    this.ensureTurn(asString(response.id));
    this.state = this.state === 'degraded' ? 'ready' : this.state;
  }

  private onAudioDelta(frame: Record<string, unknown>): void {
    const delta = asString(frame.delta);
    if (!delta) return;
    const responseId = asString(frame.response_id);
    if (this.isDeadResponse(responseId)) return;
    const turn = this.ensureTurn(responseId);
    const itemId = asString(frame.item_id);
    if (itemId) turn.itemId = itemId;
    turn.audioBytes += base64ByteLength(delta);
    this.audioProduced = true;
    // The output rate is what the provider actually sends; never the configured
    // wish, so a misconfigured call fails loudly instead of playing 1.5x fast.
    this.emit('audio', { pcmBase64: delta, sampleRate: PCM_RATE, turnId: turn.id });
  }

  private onAssistantTranscriptDelta(frame: Record<string, unknown>, field = 'delta'): void {
    const delta = asString(frame[field]);
    if (!delta) return;
    const responseId = asString(frame.response_id);
    if (this.isDeadResponse(responseId)) return;
    const turn = this.ensureTurn(responseId);
    turn.transcript += delta;
    this.emit('transcript', {
      role: 'assistant',
      text: delta,
      turnId: turn.id,
      final: false,
      timestamp: Date.now(),
    });
  }

  private onAssistantTranscriptDone(frame: Record<string, unknown>, field = 'transcript'): void {
    const text = asString(frame[field]);
    const responseId = asString(frame.response_id);
    if (this.isDeadResponse(responseId)) return;
    const turn = this.ensureTurn(responseId);
    const full = text && text.length >= turn.transcript.length ? text : turn.transcript;
    if (!full) return;
    this.emitFinalTranscript(turn, full);
  }

  private onFunctionArgumentsDelta(frame: Record<string, unknown>): void {
    const key = asString(frame.item_id) ?? asString(frame.call_id);
    if (!key) return;
    const buffer = this.functionCalls.get(key) ?? { name: '', raw: '' };
    buffer.raw += asString(frame.delta) ?? '';
    this.functionCalls.set(key, buffer);
  }

  private onFunctionArgumentsDone(frame: Record<string, unknown>): void {
    const itemId = asString(frame.item_id);
    const callId = asString(frame.call_id);
    const key = itemId ?? callId;
    const buffer = key ? this.functionCalls.get(key) : undefined;
    const raw = asString(frame.arguments) ?? buffer?.raw ?? '';
    this.finishFunctionCall(callId, asString(frame.name) ?? buffer?.name ?? null, raw);
    if (key) this.functionCalls.delete(key);
  }

  private onOutputItemDone(frame: Record<string, unknown>): void {
    const item = asRecord(frame.item);
    if (item.type !== 'function_call') return;
    // Fallback for a missed delta/done pair; `finishFunctionCall` dedupes by call_id.
    this.finishFunctionCall(
      asString(item.call_id),
      asString(item.name),
      asString(item.arguments) ?? '',
    );
  }

  private onResponseDone(frame: Record<string, unknown>): void {
    const response = asRecord(frame.response);
    const status = asString(response.status) ?? 'completed';
    const responseId = asString(response.id);
    this.clearResponseWatchdog();

    // A cancelled turn was already terminated by `interrupted`. Its usage is
    // still billed, but it must not produce audio, transcript or turnComplete.
    if (responseId && this.deadTurns.has(responseId)) {
      this.accumulateUsage(response.usage);
      this.emit('usage', this.getUsage());
      this.deps.log?.('openai-realtime response finished after interruption', {
        turnId: responseId,
        status,
      });
      if (this.current && this.current.id === responseId) this.current = null;
      this.flushAfterTurn();
      return;
    }

    const turn = this.ensureTurn(responseId);
    // `ensureTurn` may have armed a watchdog for the turn it just created;
    // this response is done, so there is nothing left to watch.
    this.clearResponseWatchdog();

    this.accumulateUsage(response.usage);
    this.sealAssistantTranscript(turn);

    const usage = this.getUsage();
    this.emit('usage', usage);
    this.emit('turnComplete', { role: 'assistant', turnId: turn.id });

    if (status !== 'completed') {
      this.deps.log?.('openai-realtime response finished without completion', {
        status,
        reason: asString(asRecord(response.status_details).reason),
      });
    }
    this.current = null;
    this.collectToolCalls(response);
    this.turnSealed = true;
    if (this.turnToolCalls.size > 0) {
      // Hold queued text until every tool output has resumed the model.
      this.armToolFlush();
      this.maybeResumeAfterTools();
      return;
    }
    this.flushAfterTurn();
  }

  /** `response.done.output` is the authoritative list of this response's tool calls. */
  private collectToolCalls(response: Record<string, unknown>): void {
    const output = Array.isArray(response.output) ? response.output : [];
    for (const entry of output) {
      const item = asRecord(entry);
      if (item.type !== 'function_call') continue;
      const callId = asString(item.call_id);
      if (callId) this.turnToolCalls.add(callId);
    }
  }

  private onRateLimits(frame: Record<string, unknown>): void {
    const limits = Array.isArray(frame.rate_limits) ? frame.rate_limits.map(asRecord) : [];
    const throttled = limits.some((limit) => {
      const remaining = limit.remaining;
      return typeof remaining === 'number' && remaining <= 0;
    });
    if (throttled) {
      this.emit('error', {
        message: 'OpenAI Realtime reported an exhausted rate limit.',
        code: 'RATE_LIMITED',
        retryable: true,
      });
      return;
    }
    this.deps.log?.('openai-realtime rate limits', {
      limits: limits.map((limit) => ({
        name: asString(limit.name),
        remaining: asNumber(limit.remaining),
        resetSeconds: asNumber(limit.reset_seconds),
      })),
    });
  }

  private onProviderError(frame: Record<string, unknown>): void {
    const error = asRecord(frame.error);
    const code = asString(error.code);
    const type = asString(error.type);
    const message = asString(error.message) ?? 'OpenAI Realtime reported an error.';
    const mapped = mapProviderError(code, type);
    this.deps.log?.('openai-realtime error event', { code, type, message });

    // Before `session.updated` there is no live call to degrade: the server
    // refused this configuration, so fail now instead of waiting out the
    // connect timeout and reporting a retryable network problem.
    if (this.state === 'connecting') {
      const failureCode = mapped.code === 'UNKNOWN' ? 'INVALID_CONFIG' : mapped.code;
      const retryable = mapped.code === 'UNKNOWN' ? false : mapped.retryable;
      this.emit('error', { message, code: failureCode, retryable });
      this.failConnect(
        new CallProviderError(message, {
          code: failureCode,
          provider: PROVIDER_ID,
          retryable,
        }),
      );
      this.teardownSocket(1008, 'provider rejected the session');
      return;
    }

    this.emit('error', { message, code: mapped.code, retryable: mapped.retryable });

    if (mapped.fatal) {
      this.failConnect(
        new CallProviderError(message, {
          code: mapped.code,
          provider: PROVIDER_ID,
          retryable: mapped.retryable,
        }),
      );
      this.teardownSocket(1008, 'fatal provider error');
      return;
    }
    if (this.state === 'ready') this.state = 'degraded';
  }

  // ----------------------------------------------------------------- internals

  private validateConfig(): void {
    if (this.config.provider !== PROVIDER_ID) {
      throw new CallProviderError(
        `The OpenAI Realtime adapter was given a ${this.config.provider} config.`,
        { code: 'INVALID_CONFIG', provider: PROVIDER_ID },
      );
    }
    if (!this.config.apiKey) {
      throw new CallProviderError('An OpenAI Realtime API key is required to connect.', {
        code: 'MISSING_KEY',
        provider: PROVIDER_ID,
      });
    }
    if (!this.config.model) {
      throw new CallProviderError('An OpenAI Realtime model id is required to connect.', {
        code: 'INVALID_CONFIG',
        provider: PROVIDER_ID,
      });
    }
    const input = this.config.inputAudio ?? this.capabilities.inputAudio;
    const output = this.config.outputAudio ?? this.capabilities.outputAudio;
    if (input.sampleRate !== PCM_RATE || input.encoding !== 'pcm16' || (input.channels ?? 1) !== 1) {
      throw new CallProviderError(
        `OpenAI Realtime input must be PCM16 mono ${PCM_RATE} Hz; got ${input.sampleRate} Hz.`,
        { code: 'AUDIO_FORMAT', provider: PROVIDER_ID },
      );
    }
    if (output.sampleRate !== PCM_RATE || output.encoding !== 'pcm16') {
      throw new CallProviderError(
        `OpenAI Realtime output is PCM16 ${PCM_RATE} Hz; got ${output.sampleRate} Hz.`,
        { code: 'AUDIO_FORMAT', provider: PROVIDER_ID },
      );
    }
    const mode = this.config.turnDetection?.mode ?? this.capabilities.turnDetection;
    if (mode !== 'server' && mode !== 'client' && mode !== 'none') {
      throw new CallProviderError(
        `OpenAI Realtime cannot run turn detection "${mode}"; use server, client or none.`,
        { code: 'INVALID_CONFIG', provider: PROVIDER_ID },
      );
    }
  }

  private manualMode(): boolean {
    const mode = this.config.turnDetection?.mode ?? this.capabilities.turnDetection;
    return mode === 'none' || mode === 'client';
  }

  private scheduleManualCommit(): void {
    this.clearManualTimer();
    const gap = this.config.turnDetection?.silenceTimeoutMs ?? DEFAULT_SILENCE_MS;
    this.manualTimer = setTimeout(() => {
      this.manualTimer = null;
      this.commitManualTurn();
    }, gap);
    (this.manualTimer as { unref?: () => void }).unref?.();
  }

  private commitManualTurn(): void {
    if (this.manualBytes === 0) return;
    this.manualBytes = 0;
    if (!this.sendFrame({ type: 'input_audio_buffer.commit' })) return;
    if (this.current) {
      this.pendingResponseCreate = true;
      return;
    }
    this.sendFrame({ type: 'response.create' });
  }

  private clearManualTimer(): void {
    if (this.manualTimer) {
      clearTimeout(this.manualTimer);
      this.manualTimer = null;
    }
  }

  private sendSessionUpdate(): void {
    this.sendFrame(buildSessionUpdateFrame(this.config, this.capabilities));
  }

  private seedCompactedContext(): void {
    const context = this.config.compactedContext?.trim();
    if (!context || this.seedSent) return;
    this.seedSent = true;
    // A system item is text-only input; it cannot carry assistant audio (R2 §4).
    this.sendFrame({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: context }],
      },
    });
  }

  private sendTextNow(text: string, role: 'user' | 'assistant', endTurn: boolean): boolean {
    const item =
      role === 'assistant'
        ? {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text }],
          }
        : {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text }],
          };
    if (!this.sendFrame({ type: 'conversation.item.create', item })) return false;
    if (endTurn) this.sendFrame({ type: 'response.create' });
    return true;
  }

  private flushAfterTurn(): void {
    if (this.pendingResponseCreate) {
      this.pendingResponseCreate = false;
      this.sendFrame({ type: 'response.create' });
      return;
    }
    const next = this.queuedText.shift();
    if (next !== undefined) this.sendTextNow(next.text, next.role, next.endTurn);
  }

  private ensureTurn(responseId: string | null): AssistantTurn {
    if (this.current && (!responseId || this.current.id === responseId)) return this.current;
    if (this.current && responseId && this.current.id !== responseId) {
      // A new response id without a `response.done` for the old one: seal and
      // end that turn instead of leaving the service waiting forever.
      const abandoned = this.current;
      if (this.deadTurns.has(abandoned.id)) {
        // Already terminated by `interrupted`: no transcript seal, no complete.
        this.current = null;
        this.clearResponseWatchdog();
      } else {
        this.sealAssistantTranscript(abandoned);
        this.deadTurns.add(abandoned.id);
        this.deps.log?.('openai-realtime response replaced without response.done', {
          turnId: abandoned.id,
          next: responseId,
        });
        this.emit('turnComplete', { role: 'assistant', turnId: abandoned.id });
        this.current = null;
        this.clearResponseWatchdog();
      }
    }
    this.turnCounter += 1;
    this.current = {
      id: responseId ?? `openai-turn-${this.turnCounter}`,
      itemId: null,
      audioBytes: 0,
      transcript: '',
      transcriptSealed: false,
      interrupted: false,
    };
    // R2 §5 promises `response.done` for every response; do not trust it.
    this.armResponseWatchdog(this.current.id);
    return this.current;
  }

  private playedMsForTurn(turn: AssistantTurn): number {
    const receivedMs = Math.floor((turn.audioBytes / PCM_BYTES_PER_SECOND) * 1000);
    const reported = this.playedMsByTurn.get(turn.id);
    if (reported === undefined) return receivedMs;
    return Math.min(reported, receivedMs);
  }

  private armResponseWatchdog(turnId: string): void {
    this.clearResponseWatchdog();
    this.responseWatchdogTurnId = turnId;
    this.responseWatchdog = setTimeout(() => {
      this.responseWatchdog = null;
      const id = this.responseWatchdogTurnId;
      this.responseWatchdogTurnId = null;
      if (!id || this.state === 'closed') return;
      const turn = this.current;
      if (!turn || turn.id !== id) return;
      this.deadTurns.add(turn.id);
      this.sealAssistantTranscript(turn);
      this.deps.log?.('openai-realtime response watchdog fired', {
        turnId: turn.id,
        afterMs: this.responseWatchdogMs,
      });
      this.emit('error', {
        message: `OpenAI Realtime did not finish response ${turn.id} within ${this.responseWatchdogMs} ms; the turn was sealed.`,
        code: 'UPSTREAM_UNAVAILABLE',
        retryable: true,
      });
      this.emit('turnComplete', { role: 'assistant', turnId: turn.id });
      this.current = null;
      this.flushAfterTurn();
    }, this.responseWatchdogMs);
    (this.responseWatchdog as { unref?: () => void }).unref?.();
  }

  private clearResponseWatchdog(): void {
    if (this.responseWatchdog) {
      clearTimeout(this.responseWatchdog);
      this.responseWatchdog = null;
    }
    this.responseWatchdogTurnId = null;
  }

  /** Send the single `response.create` once every expected tool output is in. */
  private maybeResumeAfterTools(): void {
    if (this.turnToolCalls.size === 0) {
      // No tool batch is known (a lone result with no dispatch): keep the
      // standalone shape the contract has always had.
      this.turnToolResults.clear();
      this.sendFrame({ type: 'response.create' });
      return;
    }
    if (!this.turnSealed) return;
    for (const callId of this.turnToolCalls) {
      if (!this.turnToolResults.has(callId)) return;
    }
    this.resumeAfterTools();
  }

  private resumeAfterTools(): void {
    this.clearToolFlush();
    this.turnToolCalls.clear();
    this.turnToolResults.clear();
    this.turnSealed = false;
    this.sendFrame({ type: 'response.create' });
  }

  private armToolFlush(): void {
    if (this.toolFlushTimer) return;
    this.toolFlushTimer = setTimeout(() => {
      this.toolFlushTimer = null;
      if (this.turnToolResults.size === 0) {
        this.deps.log?.('openai-realtime tool resume skipped, no result was sent', {
          expected: [...this.turnToolCalls],
        });
        return;
      }
      this.deps.log?.('openai-realtime tool resume flushed with outputs outstanding', {
        expected: [...this.turnToolCalls],
        received: [...this.turnToolResults],
      });
      this.resumeAfterTools();
    }, TOOL_RESULT_GRACE_MS);
    (this.toolFlushTimer as { unref?: () => void }).unref?.();
  }

  private clearToolFlush(): void {
    if (this.toolFlushTimer) {
      clearTimeout(this.toolFlushTimer);
      this.toolFlushTimer = null;
    }
  }

  /**
   * Everything that belongs to one call. `connect()` runs this so a reused
   * provider starts exactly like a new instance: no queue, no history, no
   * usage, no turn ids, no tool accumulators.
   */
  private resetCallState(): void {
    this.clearTimers();
    this.wire = null;
    this.seedSent = false;
    this.current = null;
    this.turnCounter = 0;
    this.functionCalls.clear();
    this.dispatchedCalls.clear();
    this.sealedTurns.clear();
    this.deadTurns.clear();
    this.playedMsByTurn.clear();
    this.queuedText = [];
    this.pendingResponseCreate = false;
    this.turnToolCalls.clear();
    this.turnToolResults.clear();
    this.turnSealed = false;
    this.manualBytes = 0;
    this.totals = emptyUsage();
    this.connectedAt = null;
    this.endedAt = null;
    this.audioProduced = false;
  }

  private sealAssistantTranscript(turn: AssistantTurn): void {
    this.emitFinalTranscript(turn, turn.transcript);
  }

  /**
   * The seal for a turn this adapter cancelled.
   *
   * It carries no text on purpose: the partials were already streamed, and a
   * final that repeated them would double the line on a surface that appends.
   * Unlike `emitFinalTranscript` it must emit even when nothing was transcribed
   * (a turn cancelled after audio but before text), because the empty final is
   * the only event that says "this turn is over" to `service/server.ts`.
   */
  private sealCancelledTurn(turn: AssistantTurn): void {
    if (this.sealedTurns.has(turn.id)) return;
    this.sealedTurns.add(turn.id);
    turn.transcriptSealed = true;
    this.emit('transcript', {
      role: 'assistant',
      text: '',
      turnId: turn.id,
      final: true,
      timestamp: Date.now(),
    });
  }

  /**
   * One `final` transcript per turn id, whatever ordering the done/response
   * events arrive in — a panel that appends would otherwise duplicate the line.
   */
  private emitFinalTranscript(turn: AssistantTurn, text: string): void {
    if (!text || this.sealedTurns.has(turn.id)) return;
    this.sealedTurns.add(turn.id);
    turn.transcript = text;
    turn.transcriptSealed = true;
    this.emit('transcript', {
      role: 'assistant',
      text,
      turnId: turn.id,
      final: true,
      timestamp: Date.now(),
    });
  }

  private finishFunctionCall(callId: string | null, name: string | null, rawArguments: string): void {
    if (!callId || this.dispatchedCalls.has(callId)) return;
    this.dispatchedCalls.add(callId);
    // Expected output for the current response; one `response.create` follows
    // once every id in the set has been answered.
    this.turnToolCalls.add(callId);
    let args: Record<string, unknown> = {};
    if (rawArguments) {
      try {
        const parsed: unknown = JSON.parse(rawArguments);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('arguments are not a JSON object');
        }
        args = parsed as Record<string, unknown>;
      } catch (error) {
        // R2 §2.4: a parse failure is a tool error to report back, not a
        // dropped call. The service answers with a tool-result error string.
        this.emit('error', {
          message: `ChamberVoice could not read the request for ${name ?? 'that request'}.`,
          code: 'TOOL_FAILED',
          retryable: false,
        });
        args = { _parseError: true, _raw: rawArguments };
        this.deps.log?.('openai-realtime tool arguments unparsable', {
          callId,
          detail: (error as Error).message,
        });
      }
    }
    this.emit('toolCall', {
      callId,
      name: name ?? '',
      args,
    });
  }

  private accumulateUsage(raw: unknown): void {
    const usage = asRecord(raw);
    if (Object.keys(usage).length === 0) return;
    const input = asRecord(usage.input_token_details);
    const output = asRecord(usage.output_token_details);
    // R2 §7.1: every response re-sends the whole context and is billed for its
    // own full input, so summing per-response numbers is the call total.
    // `cached_tokens` is a subset of `input_tokens`, never additive.
    this.totals.inputTextTokens += asNumber(input.text_tokens);
    this.totals.inputAudioTokens += asNumber(input.audio_tokens);
    this.totals.outputTextTokens += asNumber(output.text_tokens);
    this.totals.outputAudioTokens += asNumber(output.audio_tokens);
    const reportedTotal = asNumber(usage.total_tokens);
    this.totals.totalTokens +=
      reportedTotal > 0
        ? reportedTotal
        : asNumber(usage.input_tokens) + asNumber(usage.output_tokens);
  }

  private sendFrame(frame: unknown): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      this.deps.log?.('openai-realtime send skipped, socket not open');
      return false;
    }
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (error) {
      this.deps.log?.('openai-realtime send failed', { detail: (error as Error).message });
      return false;
    }
  }

  private failConnect(error: CallProviderError): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    const reject = this.rejectConnect;
    this.rejectConnect = null;
    this.resolveConnect = null;
    this.connectPromise = null;
    reject?.(error);
  }

  private teardownSocket(code: number, reason: string): void {
    const socket = this.socket;
    this.socket = null;
    this.state = 'closed';
    this.endedAt = Date.now();
    this.clearTimers();
    this.socketDetach?.();
    this.socketDetach = null;
    if (!socket) {
      this.emitClosed(code, reason, false);
      return;
    }
    try {
      socket.close(code, reason.slice(0, 120));
    } catch (error) {
      this.deps.log?.('openai-realtime socket close failed', { detail: (error as Error).message });
    }
    this.emitClosed(code, reason, false);
  }

  private onSocketClose(code: number, reason: string): void {
    this.clearTimers();
    const wasReady = this.state === 'ready' || this.state === 'degraded';
    this.state = 'closed';
    this.endedAt = Date.now();
    this.socket = null;
    this.socketDetach = null;
    // The adapter never reconnects on its own: a dropped socket loses the
    // conversation, and reseeding history is a service decision (R2 §1).
    this.failConnect(
      new CallProviderError(`OpenAI Realtime closed the socket (${code}${reason ? `: ${reason}` : ''}).`, {
        code: wasReady ? 'SESSION_EXPIRED' : 'UPSTREAM_UNAVAILABLE',
        provider: PROVIDER_ID,
        retryable: !wasReady,
      }),
    );
    this.emitClosed(code, reason, false);
  }

  private onSocketError(error: Error): void {
    this.deps.log?.('openai-realtime socket error', { detail: error.message });
    this.emit('error', {
      message: error.message,
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
    });
    this.failConnect(
      new CallProviderError(error.message, {
        code: 'UPSTREAM_UNAVAILABLE',
        provider: PROVIDER_ID,
        retryable: true,
        cause: error,
      }),
    );
  }

  private emitClosed(code: number, reason: string, willReconnect: boolean): void {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.emit('closed', { code, reason, willReconnect });
  }

  private clearTimers(): void {
    this.clearManualTimer();
    this.clearResponseWatchdog();
    this.clearToolFlush();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private emit<E extends keyof CallEvents>(event: E, payload: CallEvents[E]): void {
    // No event of any kind may follow `closed`, whatever path tries to emit it.
    if (this.closedEmitted && event !== 'closed') return;
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        (listener as (value: CallEvents[E]) => void)(payload);
      } catch (error) {
        this.deps.log?.('openai-realtime listener threw', {
          event,
          detail: (error as Error).message,
        });
      }
    }
  }
}

/**
 * The registry's factory for `openai-realtime`. Config is validated on
 * `connect()`, not here, so building a provider is always side-effect free —
 * the service can construct one before a key exists and surface `MISSING_KEY`
 * at the moment it tries to call.
 */
export function createOpenAIRealtimeProvider(
  config: CallConfig,
  deps: OpenAIRealtimeDeps = {},
): CallProvider {
  return new OpenAIRealtimeProvider(config, deps);
}
