/**
 * Gemini Live adapter.
 *
 * A port of the working 1.x `service/gemini-live.ts` onto the frozen
 * `CallProvider` contract. The protocol details carried over unchanged are the
 * ones that were verified live: the BidiGenerateContent path, the setup frame
 * (model, `responseModalities: ['AUDIO']`, `speechConfig`, both transcription
 * flags, `systemInstruction.parts[0].text`, `tools[0].functionDeclarations`),
 * the `realtimeInput.audio` frame with its `audio/pcm;rate=` MIME, the
 * `toolResponse.functionResponses[].response.output` shape, `clientContent`
 * for a pushed line, the 30 s ping and the 5 s reconnect.
 *
 * What was dropped because it belonged to the old server: prompt building
 * (`buildLiveSystemPrompt`), the taskboard tool set, the event bus, and the
 * external cost module (a small price table lives here instead, since this
 * adapter may not import anything but `ws`, node builtins, `./types.js` and
 * `./registry.js`).
 *
 * Audio rates are never written here as numbers: they come from
 * `capabilitiesFor('gemini-live')`, so the service and the adapter cannot
 * disagree about what a base64 chunk means.
 *
 * Event contract, stated once because three surfaces depend on it:
 *
 * - `closed` is emitted exactly once per call and always carries
 *   `willReconnect: false`. It is the only "the call is over" signal.
 * - A lost socket that will be retried is reported as a retryable `error` plus
 *   `getState() === 'degraded'`, never as `closed`.
 * - Reconnecting is bounded: after `MAX_RECONNECT_ATTEMPTS` failed attempts the
 *   call ends with a non-retryable `error` and the single terminal `closed`,
 *   so a permanently broken connection can never hang a call invisibly.
 */
import { WebSocket, type RawData } from 'ws';

import {
  CallProviderError,
  type CallCapabilities,
  type CallConfig,
  type CallEvents,
  type CallProvider,
  type CallProviderErrorCode,
  type CallRole,
  type CallToolDeclaration,
  type CallUsage,
} from './types.js';
import { capabilitiesFor, type ProviderDeps } from './registry.js';

const PROVIDER_ID = 'gemini-live' as const;

/** The default model, matching `shared/model.ts` (which this module may not import). */
const DEFAULT_MODEL = 'models/gemini-3.8-live';
/** The default prebuilt voice, as in the 1.x setup frame. */
const DEFAULT_VOICE = 'Puck';
const DEFAULT_API_HOST = 'generativelanguage.googleapis.com';
/** 1.x default reasoning budget when the toggle is on but no budget was saved. */
const DEFAULT_THINKING_BUDGET = 1024;

/** How long to wait before re-dialling after an unexpected close (1.x value). */
const RECONNECT_DELAY_MS = 5_000;
/**
 * Consecutive failed reconnects before the call is ended. The 1.x adapter
 * retried forever; a call that cannot be restored must say so instead of
 * sitting in `degraded` for the rest of the session.
 */
const MAX_RECONNECT_ATTEMPTS = 5;
/** Keepalive interval; Gemini Live closes an idle socket (1.x value). */
const PING_INTERVAL_MS = 30_000;
/** Quiet gap after a turn before a queued proactive line is sent (1.x value). */
const PROMPT_FLUSH_DELAY_MS = 300;
/** How long an intentional close waits for the peer before terminating. */
const CLOSE_GRACE_MS = 1_000;
/**
 * How many proactive lines may wait for a connection. A queue that grows
 * without bound would let a long outage replay a stale back catalogue at the
 * operator; the oldest lines are dropped first so the newest alert still lands.
 */
const MAX_QUEUED_PROMPTS = 16;

/**
 * Test and proxy seam, mirroring the `apiHost` option the 1.x adapter took from
 * its caller. Unset means the real endpoint. The value is ambient process state,
 * so `resolveApiHost` accepts only a bare `host[:port]` and only an exactly
 * loopback host (`localhost`, `127.0.0.1`, `[::1]`) may use cleartext `ws:`.
 */
const API_HOST_ENV = 'CHAMBERVOICE_GEMINI_API_HOST';

/**
 * Published list prices, copied from the 1.x `service/cost.ts` schedule.
 * UNVERIFIED against the vendor's pricing page from here: they are the numbers
 * this project already bills against, nothing more.
 */
const LIVE_PRICING = {
  inputTextPerMillion: 0.75,
  inputAudioPerMillion: 3.0,
  outputTextPerMillion: 4.5,
  outputAudioPerMillion: 12.0,
};

/**
 * The fields the setup frame fixes for the life of a socket. A change to any of
 * these while a socket exists cannot reach the model, so it is refused with a
 * non-fatal `INVALID_CONFIG` error instead of being applied or thrown.
 *
 * Deliberately absent:
 * - `apiKey` and `compactedContext` are read only when the next setup frame is
 *   built, so storing a new value now is enough and the next dial uses it.
 *   Refusing a rotated key here is what used to redial with the revoked key.
 */
const SETUP_BOUND_FIELDS = ['model', 'voice', 'instructions', 'tools', 'thinking'] as const;

/** One proactive line waiting for a connection that can carry it. */
interface QueuedPrompt {
  text: string;
  /** The call that asked for it; a line from a closed call is never replayed. */
  epoch: number;
}

/** Token accounting. */
interface UsageState {
  promptTokens: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  inputTextTokens: number;
  inputAudioTokens: number;
  outputTextTokens: number;
  outputAudioTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface GeminiSetupFrame {
  setup: {
    model: string;
    generationConfig: {
      responseModalities: string[];
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
      thinkingConfig?: { thinkingBudget: number };
    };
    inputAudioTranscription: Record<string, never>;
    outputAudioTranscription: Record<string, never>;
    systemInstruction: { parts: Array<{ text: string }> };
    tools?: Array<{ functionDeclarations: CallToolDeclaration[] }>;
  };
}

/** Builds the frame the adapter sends as the first message on an open socket. */
export function buildGeminiSetupFrame(config: CallConfig): GeminiSetupFrame {
  const frame: GeminiSetupFrame = {
    setup: {
      model: normalizeModel(config.model),
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceOf(config) },
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: composeSystemInstruction(config) }],
      },
    },
  };

  const thinking = thinkingBudget(config);
  if (thinking !== null) {
    frame.setup.generationConfig.thinkingConfig = { thinkingBudget: thinking };
  }

  if (config.tools.length > 0) {
    frame.setup.tools = [{ functionDeclarations: config.tools }];
  }

  return frame;
}

/**
 * `generationConfig.thinkingConfig.thinkingBudget`, as the 1.x setup frame sent
 * it whenever the panel toggle was on. `null` means the toggle is off or absent.
 */
function thinkingBudget(config: CallConfig): number | null {
  const thinking = config.thinking;
  if (!thinking || thinking.enabled !== true) return null;
  const budget = thinking.budgetTokens;
  return typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? budget : DEFAULT_THINKING_BUDGET;
}

/**
 * The one factory the registry imports.
 *
 * Throws `INVALID_CONFIG` when asked for a config that names another provider:
 * the capability matrix is read from the registry, so a mismatch would make
 * every rate and flag wrong.
 */
export function createGeminiProvider(config: CallConfig, deps: ProviderDeps = {}): CallProvider {
  if (config.provider !== PROVIDER_ID) {
    throw new CallProviderError(
      `The Gemini Live adapter was given a config for ${config.provider}.`,
      { code: 'INVALID_CONFIG', provider: PROVIDER_ID },
    );
  }
  return new GeminiLiveProvider(config, deps);
}

class GeminiLiveProvider implements CallProvider {
  readonly id = PROVIDER_ID;
  readonly capabilities: CallCapabilities;

  private config: CallConfig;
  private readonly deps: ProviderDeps;

  private socket: WebSocket | null = null;
  private state: 'closed' | 'connecting' | 'ready' | 'degraded' = 'closed';
  private setupSent = false;
  private shouldReconnect = true;
  private intentionalClose = false;
  /** Set when a failure cannot be fixed by dialling again (bad key, bad model). */
  private fatal = false;

  private connectPromise: Promise<void> | null = null;
  private pendingReject: ((error: CallProviderError) => void) | null = null;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private promptFlushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Consecutive failed dials since the last successful open. */
  private reconnectAttempts = 0;
  /** Set when the current socket already produced an error event. */
  private socketErrorReported = false;

  /** First successful open of this call, and when the call ended. */
  private connectedAt: number | null = null;
  private endedAt: number | null = null;
  /** Set once `closed` has been reported for this call, so it is emitted once. */
  private closeReported = false;

  /** True while the model is producing speech or transcription for the open turn. */
  private isModelResponding = false;
  /** Proactive lines held back for a turn to end, or for a socket to exist. */
  private queuedPrompts: QueuedPrompt[] = [];
  /** Bumped by `close()`: a line queued for an ended call is never replayed. */
  private callEpoch = 0;

  /** Turn identity for the streamed transcript fragments and audio chunks. */
  private modelTurnId: string | null = null;
  private userTurnId: string | null = null;
  private turnCounter = 0;

  private readonly listeners = new Map<keyof CallEvents, Set<(payload: unknown) => void>>();

  private usage: UsageState = {
    promptTokens: 0,
    candidatesTokens: 0,
    thoughtsTokens: 0,
    inputTextTokens: 0,
    inputAudioTokens: 0,
    outputTextTokens: 0,
    outputAudioTokens: 0,
    totalTokens: 0,
    costUsd: 0,
  };

  constructor(config: CallConfig, deps: ProviderDeps) {
    this.config = config;
    this.deps = deps;
    // A copy (with copied audio formats) so one adapter mutating its view
    // cannot corrupt every provider in the process.
    const capabilities = capabilitiesFor(PROVIDER_ID);
    this.capabilities = {
      ...capabilities,
      inputAudio: { ...capabilities.inputAudio },
      outputAudio: { ...capabilities.outputAudio },
    };
    const problem = audioFormatProblem(config, this.capabilities);
    if (problem) {
      throw new CallProviderError(problem, { code: 'AUDIO_FORMAT', provider: PROVIDER_ID });
    }
  }

  // ---------------------------------------------------------------- lifecycle

  connect(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;

    // A connect() after a finished call is a new call: the terminal event of
    // the previous one must not suppress this one's.
    if (this.state === 'closed') {
      this.closeReported = false;
      this.connectedAt = null;
      this.endedAt = null;
      this.reconnectAttempts = 0;
    }

    const apiKey = typeof this.config.apiKey === 'string' ? this.config.apiKey.trim() : '';
    if (apiKey.length === 0) {
      const missing = new CallProviderError("Gemini Live needs an API key from ChamberVoice's settings.", {
        code: 'MISSING_KEY',
        provider: PROVIDER_ID,
      });
      this.state = 'closed';
      this.emit('error', { message: missing.message, code: missing.code, retryable: false });
      return Promise.reject(missing);
    }

    let url: string;
    try {
      url = socketUrl(apiKey);
    } catch (error) {
      // A malformed `CHAMBERVOICE_GEMINI_API_HOST` is a configuration fault,
      // not a transient network one: report it and stay closed.
      const mapped = asProviderError(error);
      this.state = 'closed';
      this.emit('error', { message: mapped.message, code: mapped.code, retryable: false });
      return Promise.reject(mapped);
    }

    this.clearReconnectTimer();
    this.shouldReconnect = true;
    this.intentionalClose = false;
    this.fatal = false;
    this.state = 'connecting';
    this.deps.log?.('gemini connect', {
      model: normalizeModel(this.config.model),
      voice: voiceOf(this.config),
    });

    const attempt = this.openSocket(url);
    this.connectPromise = attempt;
    // The caller sees the rejection; this only clears the memo, so a later
    // `connect()` (or the reconnect timer) can try again.
    void attempt
      .catch(() => undefined)
      .then(() => {
        if (this.connectPromise === attempt) this.connectPromise = null;
      });

    return attempt;
  }

  async close(reason = 'client closed'): Promise<void> {
    this.shouldReconnect = false;
    this.intentionalClose = true;
    this.clearTimers();

    const socket = this.socket;
    this.socket = null;
    this.setupSent = false;
    this.isModelResponding = false;
    // A line queued for this call must not be spoken into the next one.
    this.queuedPrompts = [];
    this.callEpoch += 1;
    this.state = 'closed';
    this.endedAt = this.connectedAt === null ? null : (this.endedAt ?? Date.now());

    const reject = this.pendingReject;
    this.pendingReject = null;
    reject?.(
      new CallProviderError('The Gemini Live call was closed before it connected.', {
        code: 'ABORTED',
        provider: PROVIDER_ID,
      }),
    );

    if (socket) {
      try {
        socket.close(1000, truncateReason(reason));
      } catch (error) {
        this.deps.log?.('gemini socket close failed', { detail: errorMessage(error) });
      }
      const grace = setTimeout(() => {
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      }, CLOSE_GRACE_MS);
      grace.unref?.();
    }

    this.deps.log?.('gemini closed', { reason });
    // The user ended the call: this is the one terminal `closed`, whatever the
    // socket state was when it arrived.
    this.finishClosed({ code: 1000, reason, willReconnect: false });
  }

  private openSocket(url: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const succeed = (): void => {
        if (settled) return;
        settled = true;
        this.pendingReject = null;
        resolve();
      };
      const fail = (error: CallProviderError): void => {
        if (settled) return;
        settled = true;
        this.pendingReject = null;
        reject(error);
      };
      this.pendingReject = fail;

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch (error) {
        this.state = 'closed';
        const mapped = new CallProviderError(
          `Gemini Live could not open a socket: ${sanitize(errorMessage(error))}`,
          { code: 'INVALID_CONFIG', provider: PROVIDER_ID, cause: redacted(error) },
        );
        this.emit('error', { message: mapped.message, code: mapped.code, retryable: false });
        fail(mapped);
        return;
      }
      this.socket = socket;
      this.socketErrorReported = false;

      // Attached first: an unhandled `error` event on ws would crash the host.
      socket.on('error', (error: Error) => {
        if (this.socket !== socket) {
          // A late error from a socket `close()` already released: the call is
          // over and the surface must not see a connection error for it.
          return;
        }
        const mapped = mapSocketError(error);
        if (mapped.code === 'UNAUTHORIZED' || mapped.code === 'INVALID_CONFIG' || mapped.code === 'PAYMENT_REQUIRED') {
          this.fatal = true;
          // Fatal on its own would leave the adapter stuck in `connecting` if
          // the peer never sends a close frame; terminating runs the close
          // handler, which is the single place a call is ended.
          try {
            socket.terminate();
          } catch {
            /* already gone */
          }
          if (this.state === 'connecting') this.state = 'closed';
        }
        this.deps.log?.('gemini socket error', { code: mapped.code, status: mapped.status });
        this.socketErrorReported = true;
        this.emit('error', {
          message: mapped.message,
          code: mapped.code,
          retryable: mapped.retryable,
        });
        fail(mapped);
      });

      socket.on('open', () => {
        if (this.socket !== socket) {
          // A newer attempt (or close()) already owns the adapter.
          try {
            socket.close(1000, 'superseded');
          } catch {
            /* ignore */
          }
          return;
        }

        try {
          socket.send(JSON.stringify(buildGeminiSetupFrame(this.config)));
        } catch (error) {
          const mapped = new CallProviderError(
            `Gemini Live could not send the setup frame: ${sanitize(errorMessage(error))}`,
            { code: 'UPSTREAM_UNAVAILABLE', provider: PROVIDER_ID, retryable: true, cause: redacted(error) },
          );
          this.emit('error', { message: mapped.message, code: mapped.code, retryable: true });
          fail(mapped);
          return;
        }

        this.setupSent = true;
        this.state = 'ready';
        this.closeReported = false;
        this.reconnectAttempts = 0;
        this.connectedAt = this.connectedAt ?? Date.now();
        this.endedAt = null;
        this.startPing(socket);

        // `ready` means the setup frame is on the wire. Gemini answers with a
        // `setupComplete` frame, which the 1.x adapter never waited for; this
        // port keeps that behaviour rather than inventing an ack handshake.
        this.emit('ready', {
          provider: PROVIDER_ID,
          model: displayModel(this.config.model),
          voice: voiceOf(this.config),
        });
        this.deps.log?.('gemini ready', { model: displayModel(this.config.model) });
        succeed();
        // A line the service asked to say while the socket was down goes out
        // as soon as there is a socket that can carry it.
        this.flushQueuedPromptOnReady();
      });

      socket.on('message', (data: RawData) => {
        if (this.socket !== socket) return;
        const text = rawToText(data);
        let frame: unknown;
        try {
          frame = JSON.parse(text);
        } catch (error) {
          this.emit('error', {
            message: `Gemini Live sent a frame that is not JSON: ${sanitize(errorMessage(error))}`,
            code: 'UNKNOWN',
            retryable: false,
          });
          return;
        }
        if (frame && typeof frame === 'object') {
          this.handleServerFrame(frame as Record<string, unknown>);
        }
      });

      socket.on('close', (code: number, reason: Buffer) => {
        this.handleSocketClose(socket, code, reason);
      });
    });
  }

  private handleSocketClose(socket: WebSocket, code: number, reason: Buffer): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.setupSent = false;
    this.isModelResponding = false;
    this.clearTimers();

    const text = reason && reason.length > 0 ? reason.toString('utf8') : `socket closed (${code})`;

    if (this.intentionalClose) {
      // `close()` ended the call and emitted its one `closed`; nothing follows.
      this.state = 'closed';
      return;
    }

    const retryableKind = this.shouldReconnect && !this.fatal && code !== 1000 && code !== 1008;
    const exhausted = retryableKind && this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS;
    const willReconnect = retryableKind && !exhausted;
    this.deps.log?.('gemini socket closed', { code, willReconnect, exhausted });

    const reject = this.pendingReject;
    this.pendingReject = null;
    reject?.(
      new CallProviderError(`Gemini Live closed the socket before it was ready (code ${code}).`, {
        code: code === 1008 ? 'UNAUTHORIZED' : 'UPSTREAM_UNAVAILABLE',
        provider: PROVIDER_ID,
        retryable: willReconnect,
        status: null,
      }),
    );

    if (exhausted) {
      this.giveUp(`gave up after ${MAX_RECONNECT_ATTEMPTS} attempts`);
      return;
    }
    if (!willReconnect) {
      this.finishCall({ code, reason: text });
      return;
    }

    // An intermediate drop: `degraded` plus a retryable error is what a surface
    // observes. `closed` is reserved for the end of the call so a panel that
    // treats it as terminal is not killed by a five-second network blip.
    this.state = 'degraded';
    // One error per failed socket: the error handler may already have spoken.
    if (!this.socketErrorReported) {
      this.emit('error', {
        message: `Gemini Live lost the connection (code ${code}). Reconnecting.`,
        code: code === 1008 ? 'UNAUTHORIZED' : 'UPSTREAM_UNAVAILABLE',
        retryable: true,
      });
    }
    // The dropped socket cannot deliver another chunk for this turn, and this
    // adapter has no resumption. Seal it now so the next reply is a new reply:
    // keeping the open `model-N` id would label a fresh answer with the id of
    // the turn a Stop already cut off, and the panel's Stop gate would have to
    // choose between replaying the stopped tail and hiding the new answer.
    this.endOpenTurns();
    this.scheduleReconnect();
  }

  /** Emits the single terminal `closed` of this call, at most once. */
  private finishClosed(payload: CallEvents['closed']): void {
    if (this.closeReported) return;
    this.closeReported = true;
    this.state = 'closed';
    if (this.connectedAt !== null) this.endedAt = this.endedAt ?? Date.now();
    this.clearTimers();
    this.emit('closed', payload);
  }

  /** Ends the call: state closed, duration frozen, exactly one `closed`. */
  private finishCall(outcome: { code: number; reason: string }): void {
    this.shouldReconnect = false;
    this.clearTimers();
    this.deps.log?.('gemini call ended', { code: outcome.code, reason: outcome.reason });
    this.finishClosed({ code: outcome.code, reason: outcome.reason, willReconnect: false });
  }

  /** Ends the call because reconnecting cannot restore it. */
  private giveUp(reason: string): void {
    if (this.closeReported) return;
    this.deps.log?.('gemini reconnect gave up', { reason });
    this.emit('error', {
      message: `Gemini Live could not reconnect: ${reason}. The call has ended.`,
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: false,
    });
    this.finishCall({ code: 1011, reason });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || !this.shouldReconnect || this.intentionalClose) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.giveUp(`gave up after ${MAX_RECONNECT_ATTEMPTS} attempts`);
      return;
    }
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect || this.intentionalClose || this.state === 'ready') return;
      void this.connect().catch((error: unknown) => {
        // No socket was created, so no close handler will schedule the next
        // attempt: decide here, or the call stays `degraded` with no events.
        if (!this.shouldReconnect || this.intentionalClose) return;
        const retryable = error instanceof CallProviderError ? error.retryable : true;
        if (!retryable) {
          this.finishCall({
            code: 1011,
            reason: `reconnect failed: ${sanitize(errorMessage(error))}`,
          });
          return;
        }
        this.scheduleReconnect();
      });
    }, RECONNECT_DELAY_MS);
    this.reconnectTimer.unref?.();
  }

  private startPing(socket: WebSocket): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) {
        try {
          socket.ping();
        } catch {
          /* the close handler decides what happens next */
        }
      }
    }, PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  // -------------------------------------------------------------- outbound

  /**
   * Never throws: `CallProvider.updateConfig` returns `void`, so a refusal is
   * reported as a non-fatal `INVALID_CONFIG` error event and the field is left
   * alone. A caller that ignores the event still cannot lose a key or a call.
   */
  updateConfig(next: Partial<CallConfig>): void {
    if (!next || typeof next !== 'object') return;

    if (next.provider !== undefined && next.provider !== PROVIDER_ID) {
      this.refuse('INVALID_CONFIG', `${String(next.provider)} is not this adapter's provider.`);
      return;
    }

    if (next.inputAudio !== undefined || next.outputAudio !== undefined) {
      const problem = audioFormatProblem({ ...this.config, ...next }, this.capabilities);
      if (problem) {
        this.refuse('AUDIO_FORMAT', problem);
        return;
      }
    }

    const accepted: Partial<CallConfig> = { ...next };

    // Gemini Live binds these in the setup frame; there is no in-session edit
    // frame for any of them. `apiKey` and `compactedContext` are deliberately
    // not in the list: both are read when the next setup frame is built, so a
    // new value stored now is exactly right, and refusing a rotated key here is
    // what used to make the reconnect redial with the revoked one.
    if (this.state === 'ready' || this.state === 'connecting') {
      for (const field of SETUP_BOUND_FIELDS) {
        const value = next[field];
        if (value === undefined) continue;
        delete accepted[field];
        if (deepEqual(this.config[field], value)) continue;
        this.refuse(
          'INVALID_CONFIG',
          `Gemini Live binds ${field} at connect time; changing it needs a new call.`,
        );
      }
    }

    this.config = { ...this.config, ...accepted };
  }

  sendAudio(pcmBase64: string): boolean {
    if (!this.isOpen()) return false;
    if (typeof pcmBase64 !== 'string' || pcmBase64.length === 0) return false;

    const frame = {
      realtimeInput: {
        audio: {
          mimeType: `audio/pcm;rate=${this.capabilities.inputAudio.sampleRate}`,
          data: pcmBase64,
        },
      },
    };

    return this.sendFrame(frame);
  }

  sendText(text: string, opts?: { role?: CallRole; endTurn?: boolean }): boolean {
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (trimmed.length === 0) return false;
    // The call is over (or never started): refuse rather than queue a line a
    // later call would speak.
    if (this.state === 'closed') return false;

    const role = opts?.role === 'assistant' ? 'model' : 'user';
    const endTurn = opts?.endTurn ?? true;

    // 1.x behaviour: a line pushed while the socket is down is kept and spoken
    // after the next setup, and a line pushed during the model's own turn would
    // cut it off mid-sentence, so it waits for `turnComplete` too.
    if (!this.isOpen() || this.isModelResponding) {
      this.enqueuePrompt(trimmed);
      return true;
    }

    return this.dispatchClientContent(trimmed, role, endTurn);
  }

  sendToolResult(callId: string, output: Record<string, unknown>): boolean {
    if (!this.isOpen()) return false;
    if (typeof callId !== 'string' || callId.length === 0) return false;

    const frame = {
      toolResponse: {
        functionResponses: [
          {
            id: callId,
            response: { output },
          },
        ],
      },
    };

    return this.sendFrame(frame);
  }

  interrupt(reason: 'user-speech' | 'operator'): void {
    // A closed adapter has nothing to interrupt (and a fresh one must stay
    // silent); a degraded one does, because buffered audio may still be playing
    // in the panel and the operator stop has to reach it.
    if (this.state === 'closed') return;

    // §13.2 G6: Gemini Live has no client interrupt frame and the model keeps
    // generating after an operator Stop. Sealing the model turn here — an empty
    // final assistant transcript, the way `endOpenTurns()` does — told the
    // service nobody was talking while audio was still arriving, and the
    // announcer wrote a line into the live turn 182-209 ms after the Stop. So
    // only the user's turn is closed: the next utterance gets a fresh bubble,
    // the model keeps its id, and its real `turnComplete` seals it.
    this.sealUserTurn();
    this.clearPromptFlushTimer();
    // `isModelResponding` is deliberately left alone: while it is true a
    // proactive line is queued instead of being written over the model's
    // sentence (`sendText`), which is the queue this provider had before M1.
    this.deps.log?.('gemini interrupt', { reason, turnId: this.modelTurnId });

    // Nothing goes on the wire, deliberately: Gemini Live in automatic VAD has
    // no client interrupt frame, and the 1.x adapter sent none either. The
    // server stops generating when it hears the user (`interrupted` from the
    // server side). A control-initiated stop is echoed by the service itself
    // (§4.5, one bump and one `interrupted`); emitting here would make one Stop
    // bump twice and enqueue two records.
  }

  /** Interrupting for `turnId` cannot cancel a different reply. */
  ownsTurn(turnId: string): boolean {
    return this.modelTurnId === null || this.modelTurnId === turnId;
  }

  getState(): 'closed' | 'connecting' | 'ready' | 'degraded' {
    return this.state;
  }

  getUsage(): CallUsage {
    return {
      inputTextTokens: this.usage.inputTextTokens,
      inputAudioTokens: this.usage.inputAudioTokens,
      outputTextTokens: this.usage.outputTextTokens,
      outputAudioTokens: this.usage.outputAudioTokens,
      totalTokens: this.usage.totalTokens,
      costUsd: this.usage.costUsd,
      durationMs: this.connectedAt === null ? 0 : Math.max(0, (this.endedAt ?? Date.now()) - this.connectedAt),
    };
  }

  on<E extends keyof CallEvents>(event: E, fn: (payload: CallEvents[E]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const entry = fn as (payload: unknown) => void;
    set.add(entry);
    return () => {
      set?.delete(entry);
    };
  }

  // --------------------------------------------------------------- inbound

  private handleServerFrame(frame: Record<string, unknown>): void {
    const serverContent = frame.serverContent;
    if (serverContent && typeof serverContent === 'object') {
      this.handleServerContent(serverContent as Record<string, unknown>);
    }

    const toolCall = frame.toolCall;
    if (toolCall && typeof toolCall === 'object') {
      this.handleToolCall(toolCall as Record<string, unknown>);
    }

    const usage =
      firstObject(
        frame.usageMetadata,
        frame.usage_metadata,
        pick(serverContent, 'usageMetadata'),
        pick(serverContent, 'usage_metadata'),
        pick(pick(serverContent, 'modelTurn'), 'usageMetadata'),
        pick(pick(serverContent, 'modelTurn'), 'usage_metadata'),
      ) ?? null;

    if (usage) this.recordUsage(usage);
  }

  private handleServerContent(content: Record<string, unknown>): void {
    if (content.interrupted === true) {
      // The server says the turn is over. Seal it here, exactly as a local
      // interrupt does, so the audio and transcripts that keep arriving for the
      // cut-off sentence are not merged into the next utterance by turn id.
      const turnId = this.endOpenTurns();
      this.isModelResponding = false;
      this.clearPromptFlushTimer();
      this.emit('interrupted', {
        source: 'provider',
        atMs: Date.now(),
        turnId,
      });
    }

    const modelTurn = pick(content, 'modelTurn');
    const parts = Array.isArray(modelTurn?.parts) ? (modelTurn.parts as unknown[]) : [];

    for (const rawPart of parts) {
      const part = pick(rawPart);
      if (!part) continue;

      const inlineData = pick(part, 'inlineData');
      const data = typeof inlineData?.data === 'string' ? inlineData.data : '';
      if (data.length > 0) {
        this.isModelResponding = true;
        this.emit('audio', {
          pcmBase64: data,
          sampleRate: mimeRate(inlineData?.mimeType) ?? this.capabilities.outputAudio.sampleRate,
          turnId: this.currentModelTurnId(),
        });
      }

      if (typeof part.text === 'string' && part.text.length > 0) {
        this.isModelResponding = true;
        this.emit('transcript', {
          role: 'assistant',
          text: part.text,
          turnId: this.currentModelTurnId(),
          final: false,
          timestamp: Date.now(),
        });
      }
    }

    const outputTranscription = pick(content, 'outputTranscription');
    if (typeof outputTranscription?.text === 'string' && outputTranscription.text.length > 0) {
      this.isModelResponding = true;
      this.emit('transcript', {
        role: 'assistant',
        text: outputTranscription.text,
        turnId: this.currentModelTurnId(),
        final: false,
        timestamp: Date.now(),
      });
    }

    const inputTranscription = pick(content, 'inputTranscription');
    if (typeof inputTranscription?.text === 'string' && inputTranscription.text.length > 0) {
      this.emit('transcript', {
        role: 'user',
        text: inputTranscription.text,
        turnId: this.currentUserTurnId(),
        final: false,
        timestamp: Date.now(),
      });
    }

    // Fallback path for a model that reports the user turn instead of streaming it.
    const userTurn = pick(content, 'userTurn');
    if (Array.isArray(userTurn?.parts)) {
      for (const rawPart of userTurn.parts as unknown[]) {
        const text = pick(rawPart)?.text;
        if (typeof text === 'string' && text.length > 0) {
          this.emit('transcript', {
            role: 'user',
            text,
            turnId: this.currentUserTurnId(),
            final: false,
            timestamp: Date.now(),
          });
        }
      }
    }

    if (content.turnComplete === true) {
      const assistantTurnId = this.endOpenTurns();
      this.isModelResponding = false;
      if (assistantTurnId) {
        // The interface carries one role per completion; Gemini's flag closes
        // the model turn. A user-only turn is sealed by its final transcript.
        this.emit('turnComplete', { role: 'assistant', turnId: assistantTurnId });
      }
      this.schedulePromptFlush();
    }
  }

  private handleToolCall(toolCall: Record<string, unknown>): void {
    const calls = Array.isArray(toolCall.functionCalls) ? (toolCall.functionCalls as unknown[]) : [];
    for (const rawCall of calls) {
      const call = pick(rawCall);
      if (!call) continue;

      const name = typeof call.name === 'string' ? call.name : '';
      const callId = typeof call.id === 'string' ? call.id : '';
      if (name.length === 0 || callId.length === 0) {
        // Without an id the answer can never be matched to the call, so say so
        // instead of emitting a toolCall the service cannot answer.
        this.emit('error', {
          message: 'Gemini Live sent a function call without a name or id.',
          code: 'UNKNOWN',
          retryable: false,
        });
        continue;
      }

      this.emit('toolCall', {
        callId,
        name,
        args: pick(call.args) ?? {},
      });
    }
  }

  /**
   * Folds one `usageMetadata` report into the running totals.
   *
   * The two halves are billed differently and must be treated differently:
   *
   * - `promptTokenCount` is the context window (history + prompt + tools), so it
   *   is the same measurement repeated, never a delta. Each bucket keeps the
   *   largest value it has been told, which also means a provider that reports a
   *   smaller prompt on a later turn cannot make the displayed cost fall.
   * - `candidatesTokenCount` is what that turn produced, so it accumulates. The
   *   1.x tracker guessed "cumulative unless it shrank" and lost a turn whose
   *   count happened to be >= the running total (20 then 25 reported 25, not
   *   45). UNVERIFIED live: this assumes one report per turn, which is what the
   *   BidiGenerateContent usage frames seen so far are.
   *
   * A `*TokensDetails` array that names no modality this adapter can price is
   * treated as unreadable rather than as zero: pricing an unreadable million
   * plus a million at $0 is worse than leaving the last known cost standing.
   * The cost is monotonic for the same reason.
   */
  private recordUsage(metadata: Record<string, unknown>): void {
    const promptTokens = num(metadata.promptTokenCount ?? metadata.prompt_token_count);
    const candidates = num(
      metadata.candidatesTokenCount ??
        metadata.candidates_token_count ??
        metadata.responseTokenCount ??
        metadata.response_token_count,
    );
    const thoughts = num(metadata.thoughtsTokenCount ?? metadata.thoughts_token_count);

    const promptDetails = details(metadata.promptTokensDetails ?? metadata.prompt_tokens_details);
    let inputText = 0;
    let inputAudio = 0;
    let promptModalities = 0;
    for (const detail of promptDetails) {
      const modality = detail.modality.toUpperCase();
      if (modality === 'TEXT') {
        inputText += detail.count;
        promptModalities += detail.count;
      } else if (modality === 'AUDIO') {
        inputAudio += detail.count;
        promptModalities += detail.count;
      }
      // IMAGE/VIDEO have no field in `CallUsage`; they are not requested here.
    }
    if (promptModalities === 0) {
      // No readable modality list at all: fall back to the totals, exactly as
      // the 1.x tracker did when the details were absent.
      inputText = promptTokens;
      inputAudio = 0;
    }

    const candidateDetails = details(metadata.candidatesTokensDetails ?? metadata.candidates_tokens_details);
    let outputText = 0;
    let outputAudio = 0;
    let candidateModalities = 0;
    for (const detail of candidateDetails) {
      const modality = detail.modality.toUpperCase();
      if (modality === 'TEXT') {
        outputText += detail.count;
        candidateModalities += detail.count;
      } else if (modality === 'AUDIO') {
        outputAudio += detail.count;
        candidateModalities += detail.count;
      }
    }
    if (candidateModalities === 0) {
      // A live model reports its candidates as audio.
      outputAudio = candidates;
      outputText = 0;
    }

    this.usage.promptTokens = Math.max(this.usage.promptTokens, promptTokens);
    this.usage.inputTextTokens = Math.max(this.usage.inputTextTokens, inputText);
    this.usage.inputAudioTokens = Math.max(this.usage.inputAudioTokens, inputAudio);
    this.usage.candidatesTokens += candidates;
    this.usage.outputTextTokens += outputText;
    this.usage.outputAudioTokens += outputAudio;
    this.usage.thoughtsTokens = Math.max(this.usage.thoughtsTokens, thoughts);
    this.usage.totalTokens =
      this.usage.inputTextTokens +
      this.usage.inputAudioTokens +
      this.usage.outputTextTokens +
      this.usage.outputAudioTokens;
    // Never lower a reported cost: an operator reads this as money.
    this.usage.costUsd = Math.max(this.usage.costUsd, estimateCost(this.usage));

    this.emit('usage', this.getUsage());
  }

  // --------------------------------------------------------------- turn ids

  private currentModelTurnId(): string {
    if (!this.modelTurnId) {
      this.turnCounter += 1;
      this.modelTurnId = `model-${this.turnCounter}`;
    }
    return this.modelTurnId;
  }

  private currentUserTurnId(): string {
    if (!this.userTurnId) {
      this.turnCounter += 1;
      this.userTurnId = `user-${this.turnCounter}`;
    }
    return this.userTurnId;
  }

  /**
   * Closes the user's turn without touching the model's.
   *
   * A control Stop is a request to stop the room, not proof that the model
   * stopped: Gemini has no client interrupt frame. Sealing the assistant turn
   * would clear the service's `assistantSpeaking` while the model is still
   * generating. The user's bubble is closed so the next utterance cannot land
   * in the pre-Stop one; the model id stays set so its resumed output is one
   * turn, sealed by the real `turnComplete`.
   */
  private sealUserTurn(): void {
    const turnId = this.userTurnId;
    if (!turnId) return;
    this.emit('transcript', {
      role: 'user',
      text: '',
      turnId,
      final: true,
      timestamp: Date.now(),
    });
    this.userTurnId = null;
  }

  /**
   * Closes every open turn and returns the assistant turn id that was open.
   * The empty final transcript is the seal the 1.x panel expects: a surface
   * grows the turn with its id and stops on `final`. Clearing the ids is what
   * gives the next audio and transcript a fresh turn id, so a cut-off sentence
   * and the one after it cannot land in the same bubble.
   */
  private endOpenTurns(): string | null {
    const assistantTurnId = this.modelTurnId;
    const open: Array<[CallRole, string | null]> = [
      ['assistant', this.modelTurnId],
      ['user', this.userTurnId],
    ];
    for (const [role, turnId] of open) {
      if (!turnId) continue;
      this.emit('transcript', {
        role,
        text: '',
        turnId,
        final: true,
        timestamp: Date.now(),
      });
    }
    this.modelTurnId = null;
    this.userTurnId = null;
    return assistantTurnId;
  }

  // ------------------------------------------------------------ prompt queue

  /**
   * Holds a proactive line until a socket can carry it. 1.x queued the line in
   * `sendProactivePrompt` whenever the socket was not ready and flushed it right
   * after the setup frame; that is the flow `service/server.ts` relies on when
   * it queues an alert and then connects (cold standby).
   */
  private enqueuePrompt(text: string): void {
    const epoch = this.callEpoch;
    if (this.queuedPrompts.some((entry) => entry.epoch === epoch && entry.text === text)) return;
    if (this.queuedPrompts.length >= MAX_QUEUED_PROMPTS) {
      const dropped = this.queuedPrompts.shift();
      this.deps.log?.('gemini prompt queue full', { dropped: dropped?.text.length ?? 0 });
    }
    this.queuedPrompts.push({ text, epoch });
  }

  /** Sends the head of the queue once, right after a successful setup. */
  private flushQueuedPromptOnReady(): void {
    const next = this.takeQueuedPrompt();
    if (next !== null) this.dispatchClientContent(next, 'user', true);
    if (this.queuedPrompts.length > 0) this.schedulePromptFlush();
  }

  /** Removes and returns the next line that belongs to this call, or null. */
  private takeQueuedPrompt(): string | null {
    while (this.queuedPrompts.length > 0) {
      const entry = this.queuedPrompts.shift();
      if (!entry) break;
      // A line queued for a call that has since ended is never spoken.
      if (entry.epoch !== this.callEpoch) continue;
      return entry.text;
    }
    return null;
  }

  private dispatchClientContent(text: string, role: 'user' | 'model', endTurn: boolean): boolean {
    const frame = {
      clientContent: {
        turns: [{ role, parts: [{ text }] }],
        turnComplete: endTurn,
      },
    };
    return this.sendFrame(frame);
  }

  private schedulePromptFlush(): void {
    if (this.promptFlushTimer || this.queuedPrompts.length === 0) return;
    this.promptFlushTimer = setTimeout(() => {
      this.promptFlushTimer = null;
      if (this.isModelResponding) return;
      const next = this.takeQueuedPrompt();
      if (next !== null) this.dispatchClientContent(next, 'user', true);
      if (this.queuedPrompts.length > 0) this.schedulePromptFlush();
    }, PROMPT_FLUSH_DELAY_MS);
    this.promptFlushTimer.unref?.();
  }

  private clearPromptFlushTimer(): void {
    if (!this.promptFlushTimer) return;
    clearTimeout(this.promptFlushTimer);
    this.promptFlushTimer = null;
  }

  // -------------------------------------------------------------- internals

  private isOpen(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN && this.setupSent;
  }

  private sendFrame(frame: Record<string, unknown>): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch (error) {
      this.emit('error', {
        message: `Gemini Live could not send a frame: ${sanitize(errorMessage(error))}`,
        code: 'UPSTREAM_UNAVAILABLE',
        retryable: true,
      });
      return false;
    }
  }

  /** Records a refused change as a non-fatal error event; never throws. */
  private refuse(code: CallProviderErrorCode, message: string): void {
    this.deps.log?.('gemini config refused', { code, message });
    this.emit('error', { message, code, retryable: false });
  }

  private clearTimers(): void {
    this.stopPing();
    this.clearReconnectTimer();
    this.clearPromptFlushTimer();
  }

  private stopPing(): void {
    if (!this.pingTimer) return;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private emit<E extends keyof CallEvents>(event: E, payload: CallEvents[E]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (error) {
        // A surface bug must not tear down the socket.
        this.deps.log?.('gemini listener threw', { event, detail: errorMessage(error) });
      }
    }
  }
}

// ------------------------------------------------------------------ helpers

/**
 * The socket URL. Never logged: it carries the key in its query string.
 *
 * `CHAMBERVOICE_GEMINI_API_HOST` is ambient process state, so it is treated as
 * hostile input: only a bare `host` or `host:port` is accepted, and only an
 * exactly-looped-back host is allowed to downgrade to cleartext `ws:`.
 */
function socketUrl(apiKey: string): string {
  const { authority, protocol } = resolveApiHost(process.env[API_HOST_ENV] ?? '');
  return `${protocol}://${authority}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
}

/**
 * Parses the host override. Throws `INVALID_CONFIG` for anything that is not a
 * bare `host[:port]`: a scheme, path, query, fragment, credentials, whitespace
 * or a second colon. The value itself is never echoed into the error, so a
 * hostile value cannot ride an error message into a log.
 */
function resolveApiHost(raw: string): { authority: string; protocol: 'ws' | 'wss' } {
  const value = raw.trim();
  if (value.length === 0) return { authority: DEFAULT_API_HOST, protocol: 'wss' };

  const reject = (why: string): never => {
    throw new CallProviderError(
      `CHAMBERVOICE_GEMINI_API_HOST ${why}; use a bare host or host:port.`,
      { code: 'INVALID_CONFIG', provider: PROVIDER_ID },
    );
  };

  if (/[\s/?#@\\]/.test(value)) {
    reject('must not contain a scheme, path, credentials or whitespace');
  }

  let host = value;
  let port = '';
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0) reject('has an unterminated IPv6 literal');
    host = value.slice(0, end + 1);
    const rest = value.slice(end + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) reject('has trailing text after the IPv6 literal');
      port = rest.slice(1);
    }
  } else {
    const colon = value.indexOf(':');
    if (colon >= 0) {
      if (value.indexOf(':', colon + 1) >= 0) reject('has more than one colon');
      host = value.slice(0, colon);
      port = value.slice(colon + 1);
    }
  }

  if (host.length === 0) reject('has an empty host');
  if (port.length > 0) {
    if (!/^\d{1,5}$/.test(port)) reject('has a port that is not a number');
    const number = Number(port);
    if (number < 1 || number > 65_535) reject('has a port outside 1-65535');
  }

  if (host.startsWith('[')) {
    if (!/^\[[0-9a-fA-F:.]+\]$/.test(host)) reject('has a malformed IPv6 literal');
  } else if (!/^[A-Za-z0-9.-]+$/.test(host)) {
    reject('has characters that are not allowed in a host name');
  }

  return { authority: value, protocol: isLoopbackHost(host) ? 'ws' : 'wss' };
}

/** Exact loopback only: `localhost.evil.example` is not loopback. */
function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith('[') ? host : host.toLowerCase();
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '[::1]';
}

/** The audio-format mismatch, or null. Never throws: `updateConfig` reports it. */
function audioFormatProblem(config: CallConfig, declared: CallCapabilities): string | null {
  const input = config.inputAudio;
  if (input && (input.encoding !== declared.inputAudio.encoding || input.sampleRate !== declared.inputAudio.sampleRate)) {
    return `Gemini Live takes ${declared.inputAudio.sampleRate} Hz ${declared.inputAudio.encoding} mono; ChamberVoice has to resample before sending.`;
  }
  const output = config.outputAudio;
  if (output && (output.encoding !== declared.outputAudio.encoding || output.sampleRate !== declared.outputAudio.sampleRate)) {
    return `Gemini Live returns ${declared.outputAudio.sampleRate} Hz ${declared.outputAudio.encoding}; ChamberVoice has to resample after receiving it.`;
  }
  return null;
}

function normalizeModel(raw?: string | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length === 0) return DEFAULT_MODEL;
  return trimmed.startsWith('models/') ? trimmed : `models/${trimmed}`;
}

function displayModel(raw?: string | null): string {
  return normalizeModel(raw).replace(/^models\//, '');
}

function voiceOf(config: CallConfig): string {
  const voice = typeof config.voice === 'string' ? config.voice.trim() : '';
  return voice.length > 0 ? voice : DEFAULT_VOICE;
}

function composeSystemInstruction(config: CallConfig): string {
  const base = typeof config.instructions === 'string' ? config.instructions : '';
  const compacted = typeof config.compactedContext === 'string' ? config.compactedContext.trim() : '';
  if (compacted.length === 0) return base;
  return `${base}\n\n[Previous Conversation Summary & Compacted State]:\n${compacted}`;
}

function estimateCost(usage: UsageState): number {
  const price = LIVE_PRICING;
  const input =
    (usage.inputTextTokens / 1_000_000) * price.inputTextPerMillion +
    (usage.inputAudioTokens / 1_000_000) * price.inputAudioPerMillion;
  // Thoughts are billed as output text, as in the 1.x cost module.
  const output =
    ((usage.outputTextTokens + usage.thoughtsTokens) / 1_000_000) * price.outputTextPerMillion +
    (usage.outputAudioTokens / 1_000_000) * price.outputAudioPerMillion;
  return input + output;
}

function mapSocketError(error: Error): CallProviderError {
  const message = sanitize(errorMessage(error));
  const status = statusFromMessage(message);
  const nodeCode = (error as NodeJS.ErrnoException).code ?? '';

  if (status !== null) {
    if (status === 401 || status === 403) {
      return new CallProviderError(`Gemini Live rejected the API key (HTTP ${status}).`, {
        code: 'UNAUTHORIZED',
        provider: PROVIDER_ID,
        retryable: false,
        status,
        cause: redacted(error),
      });
    }
    if (status === 402) {
      return new CallProviderError(`Gemini Live refused the request for billing reasons (HTTP 402).`, {
        code: 'PAYMENT_REQUIRED',
        provider: PROVIDER_ID,
        retryable: false,
        status,
        cause: redacted(error),
      });
    }
    if (status === 429) {
      return new CallProviderError('Gemini Live rate-limited the session (HTTP 429).', {
        code: 'RATE_LIMITED',
        provider: PROVIDER_ID,
        retryable: true,
        status,
        cause: redacted(error),
      });
    }
    if (status === 400 || status === 404) {
      return new CallProviderError(`Gemini Live rejected the request shape (HTTP ${status}).`, {
        code: 'INVALID_CONFIG',
        provider: PROVIDER_ID,
        retryable: false,
        status,
        cause: redacted(error),
      });
    }
    if (status === 409) {
      return new CallProviderError('Gemini Live refused another concurrent session (HTTP 409).', {
        code: 'SESSION_LIMIT',
        provider: PROVIDER_ID,
        retryable: true,
        status,
        cause: redacted(error),
      });
    }
    return new CallProviderError(`Gemini Live is unavailable (HTTP ${status}).`, {
      code: 'UPSTREAM_UNAVAILABLE',
      provider: PROVIDER_ID,
      retryable: status >= 500,
      status,
      cause: redacted(error),
    });
  }

  if (nodeCode === 'ETIMEDOUT' || nodeCode === 'ECONNRESET' || nodeCode === 'EPIPE') {
    return new CallProviderError(`Gemini Live socket failed (${nodeCode}): ${message}`, {
      code: 'UPSTREAM_UNAVAILABLE',
      provider: PROVIDER_ID,
      retryable: true,
      cause: redacted(error),
    });
  }

  if (nodeCode.length > 0) {
    return new CallProviderError(`Gemini Live could not be reached (${nodeCode}): ${message}`, {
      code: 'UPSTREAM_UNAVAILABLE',
      provider: PROVIDER_ID,
      retryable: true,
      cause: redacted(error),
    });
  }

  return new CallProviderError(`Gemini Live socket error: ${message}`, {
    code: 'UPSTREAM_UNAVAILABLE',
    provider: PROVIDER_ID,
    retryable: true,
    cause: redacted(error),
  });
}

function statusFromMessage(message: string): number | null {
  const match = /Unexpected server response:\s*(\d{3})/i.exec(message);
  if (!match) return null;
  const status = Number(match[1]);
  return Number.isFinite(status) ? status : null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Belt and braces: no log line or event may carry the key that rode in on a URL. */
function sanitize(message: string): string {
  // Any `key=` form, not only `?key=`/`&key=`: a malformed authority can put the
  // key somewhere this adapter did not construct.
  return message.replace(/(key=)[^&\s"']+/gi, '$1[redacted]');
}

/**
 * A copy of an error that is safe to hand on: message and stack sanitised, so a
 * host that prints `err.cause` or `err.stack` cannot print the key the URL
 * carried. The original is never attached.
 */
function redacted(error: unknown): Error {
  const copy = new Error(sanitize(errorMessage(error)));
  if (error instanceof Error && typeof error.stack === 'string') {
    copy.stack = sanitize(error.stack);
  }
  return copy;
}

/** Wraps a non-provider error so callers always get the one error type. */
function asProviderError(error: unknown): CallProviderError {
  if (error instanceof CallProviderError) return error;
  return new CallProviderError(sanitize(errorMessage(error)), {
    code: 'INVALID_CONFIG',
    provider: PROVIDER_ID,
    cause: redacted(error),
  });
}

/** A close frame carries at most 123 bytes of reason, counted as UTF-8. */
function truncateReason(reason: string): string {
  if (Buffer.byteLength(reason, 'utf8') <= 120) return reason;
  let out = '';
  for (const char of reason) {
    if (Buffer.byteLength(out + char, 'utf8') > 120) break;
    out += char;
  }
  return out;
}

function rawToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return String(data);
}

function pick(value: unknown, key?: string): Record<string, unknown> | null {
  const target = key === undefined ? value : (value as Record<string, unknown> | undefined)?.[key];
  if (!target || typeof target !== 'object') return null;
  return target as Record<string, unknown>;
}

function firstObject(...values: unknown[]): Record<string, unknown> | null {
  for (const value of values) {
    const found = pick(value);
    if (found) return found;
  }
  return null;
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function details(value: unknown): Array<{ modality: string; count: number }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ modality: string; count: number }> = [];
  for (const raw of value) {
    const entry = pick(raw);
    if (!entry) continue;
    out.push({
      modality: typeof entry.modality === 'string' ? entry.modality : '',
      count: num(entry.tokenCount ?? entry.token_count),
    });
  }
  return out;
}

function mimeRate(mimeType: unknown): number | null {
  if (typeof mimeType !== 'string') return null;
  const match = /rate=(\d+)/.exec(mimeType);
  if (!match) return null;
  const rate = Number(match[1]);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

/**
 * Structural equality that does not depend on property order. `JSON.stringify`
 * called two semantically identical tool declaration arrays different when a
 * caller rebuilt them with the keys in another order, so an unchanged config
 * push was refused as if it were a change.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => deepEqual(value, b[index]));
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => deepEqual(left[key], right[key]));
}
