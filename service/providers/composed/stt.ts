/**
 * Speech in, for the composed provider.
 *
 * Two engines sit behind one `SttEngine` contract:
 *
 *   - `FishRealtimeStt` — Fish Audio's realtime ASR socket. It is the one
 *     that gives turn detection (`user_turn_taken`, `user_backchannel`,
 *     `eager_end_of_turn`) and therefore the one the composed pipeline wants.
 *   - `OpenAiCompatibleStt` — any OpenAI-compatible `/audio/transcriptions`
 *     endpoint. That endpoint is not streaming: this engine cuts the mic
 *     stream into segments at silence and posts each segment as multipart,
 *     emitting one final transcript per segment. It has no interim results
 *     and no turn detection of its own, so it is a fallback, not a peer.
 *
 * Both buffer the first `prerollMs` (300 ms) of audio before the first frame
 * reaches the vendor, so a short opening word ("yes", "no") is not clipped by
 * an energy gate that only wakes up after the word has already started.
 *
 * Contract facts come from R3 §2.3 (Fish) and are UNVERIFIED here: this
 * worktree has no key, so nothing in this file has been run against the live
 * service.
 */
import { WebSocket } from 'ws';
import type { RawData } from 'ws';

import { CallProviderError } from '../types.js';
import { assertEndpoint, redactEndpoint, redactMessage } from './endpoint.js';
import { decodeMessagePack, encodeMessagePack, type MessagePackValue } from './msgpack.js';

/** One recognizer event, in the vocabulary the orchestrator understands. */
export type SttEvent =
  | {
      type: 'transcript';
      text: string;
      final: boolean;
      timestamp: number;
      /**
       * Which spoken utterance this text belongs to, stable across its draft,
       * eager and committed frames. The orchestrator deduplicates on it, so a
       * late `committed` cannot answer words an eager turn already answered.
       */
      utteranceId?: number;
      /** Fish says whether the speaker is addressing the agent; missing means yes. */
      userTurn?: boolean;
      turnKind?: 'user' | 'backchannel' | 'other';
      turnIndex?: number;
    }
  | { type: 'speech-start' }
  | { type: 'user-turn-taken'; turnIndex?: number }
  | { type: 'backchannel'; turnIndex?: number }
  | { type: 'eager-end-of-turn'; text: string; utteranceId?: number }
  | { type: 'turn-resumed'; utteranceId?: number }
  | { type: 'error'; error: Error; retryable: boolean }
  /**
   * The recognizer is gone and could not be brought back inside its bounded
   * reconnect window. Unlike `error`, this is not "something failed once"; it is
   * "this leg of the call cannot continue", and the orchestrator ends the call.
   */
  | { type: 'unrecoverable'; error: Error }
  | { type: 'closed'; code: number; reason: string };

export type SttState = 'closed' | 'connecting' | 'ready';

export interface SttOptions {
  apiKey: string;
  model: string;
  /** Full socket URL for Fish, or the API root for OpenAI-compatible. */
  baseUrl?: string;
  /** Mono PCM16 rate the orchestrator feeds. */
  sampleRate: number;
  /** Audio held before the first vendor frame; 300 ms by default. */
  prerollMs?: number;
  /**
   * The call's turn detection mode. It decides whether this engine asks Fish
   * for eager end-of-turn guesses and whether anything commits the buffer.
   */
  turnDetection?: 'server' | 'server-asr' | 'client' | 'none';
  /**
   * `turnDetection.eager`: ask the server for early end-of-turn guesses. When
   * false, the guess is neither requested on the wire nor acted on when it
   * arrives. Defaults to true, which is what `server`/`server-asr` were doing
   * before the flag was read.
   */
  eager?: boolean;
  onEvent: (event: SttEvent) => void;
  onState?: (state: SttState) => void;
}

export interface SttEngine {
  start(): Promise<void>;
  /** PCM16 base64, mono, `options.sampleRate`. */
  pushAudio(pcmBase64: string): void;
  /** Commit whatever is buffered now (push-to-talk release, operator stop). */
  finalize(): void;
  /**
   * Tell the recognizer whether the agent is talking. Fish uses it to keep
   * "mm-hm" from committing as a user turn; the batch fallback cannot.
   */
  setAgentSpeaking(speaking: boolean): void;
  close(): void;
}

export type SttEngineFactory = (options: SttOptions) => SttEngine;

export type SttConfig = {
  provider: 'fish' | 'openai-compatible';
  model: string;
  apiKey: string;
  baseUrl?: string;
};

const FISH_REALTIME_URL = 'wss://api.fish.audio/v1/asr/realtime';
const OPENAI_BASE_URL = 'https://api.openai.com/v1';

/**
 * The bounded reconnect window for the realtime ASR socket.
 *
 * 250 ms, 500, 1 s, 2 s, 2 s ≈ 5.75 s of trying. Long enough to ride out a
 * dropped Wi-Fi frame or a load balancer recycling a node, short enough that a
 * call whose recognizer is really gone ends instead of hanging deaf.
 */
const RECONNECT_ATTEMPTS = 5;
const RECONNECT_BASE_MS = 250;
const RECONNECT_MAX_DELAY_MS = 2_000;
/**
 * How long a socket that has opened may take to reach the vendor's session
 * frame before the attempt counts as failed.
 *
 * Fish sends `session_started` right after `config`, so this is slack, not a
 * policy. It exists because `open` alone is no longer success: without a bound,
 * a socket that opens and then goes quiet would hold `connect()` forever.
 */
const READY_TIMEOUT_MS = 3_000;
/**
 * How long a socket has to stay usable before the reconnect window is forgiven.
 *
 * A socket that owns a session for a while and then dies is a working
 * connection that broke; a socket that greets and immediately closes is a
 * failed attempt. Without this, a vendor in a restart loop reset the counter on
 * every cycle and the window never closed: eleven connections in three
 * seconds, no error, no `closed`, and a call that still called itself live.
 */
const USABLE_DWELL_MS = 2_000;

/** Builds the engine the config names, or the injected one in a proof harness. */
export function createSttEngine(
  config: SttConfig,
  options: Omit<SttOptions, 'apiKey' | 'model' | 'baseUrl'>,
  factory?: SttEngineFactory,
): SttEngine {
  const full: SttOptions = {
    ...options,
    apiKey: config.apiKey,
    model: config.model,
    baseUrl: config.baseUrl,
  };
  if (factory) return factory(full);
  if (config.provider === 'fish') return new FishRealtimeStt(full);
  return new OpenAiCompatibleStt(full);
}

/**
 * Fish realtime ASR over one WebSocket.
 *
 * Message shapes are R3 §2.3. Every frame both ways is one MessagePack map
 * with a `type` key; text frames are refused by the server. The socket is
 * opened per call (Fish caps a session at 3 600 s, which matches the
 * provider's `maxSessionMs`) and closed with `audio_done`.
 */
export class FishRealtimeStt implements SttEngine {
  private readonly options: SttOptions;
  private socket: WebSocket | null = null;
  private state: SttState = 'closed';
  private readonly prerollTargetBytes: number;
  private preroll: Uint8Array[] = [];
  private prerollBytes = 0;
  private prerollFlushed = false;
  private agentSpeaking = false;
  private keepalive: NodeJS.Timeout | null = null;
  /** Eager end-of-turn guesses are useful only where a turn may start early. */
  private readonly eager: boolean;
  /**
   * Utterance ids are minted here, monotonically, and never taken from Fish's
   * `turn_index`. Vendor indices restart per socket and are not unique within
   * one (a per-slot index repeats), and the orchestrator deduplicates on this
   * value — so adopting the vendor's number dropped real questions.
   *
   * The counter deliberately survives a reconnect: a new socket restarts the
   * vendor's indices at 1, and the ids already in `answeredUtterances` must not
   * collide with the new socket's first utterance.
   */
  private utteranceSeq = 0;
  /** The utterance whose frames are arriving; `null` between utterances. */
  private pendingUtterance: number | null = null;
  /** The last utterance whose end the server declared, for `turn_resumed`. */
  private lastUtterance: number | null = null;

  private started = false;
  private everReady = false;
  private userClosed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  /**
   * A reconnect is in progress: per-attempt failures are expected and are not
   * reported. One `unrecoverable` comes out if the window closes.
   */
  private silent = false;
  /**
   * The window is closed for good — either the recognizer gave up, or the call
   * did. It is its own state so the end does not depend on a `close()` event
   * arriving after the timer that already decided to give up.
   */
  private terminal = false;
  /** When the live socket became usable, for the dwell rule above. */
  private usableAt: number | null = null;

  constructor(options: SttOptions) {
    this.options = options;
    const prerollMs = options.prerollMs ?? 300;
    this.prerollTargetBytes = Math.round((prerollMs / 1000) * options.sampleRate * 2);
    const mode = options.turnDetection ?? 'server-asr';
    // The configured flag decides, not just the mode: `server-asr` with
    // `eager: false` must neither ask for early guesses nor act on one.
    const serverDetects = mode === 'server' || mode === 'server-asr';
    this.eager = serverDetects && options.eager !== false;
  }

  async start(): Promise<void> {
    if (this.state === 'ready') return;
    if (!this.options.apiKey) {
      throw new CallProviderError('Fish realtime ASR needs an API key.', {
        code: 'MISSING_KEY',
        provider: 'composed',
      });
    }
    this.started = true;
    this.userClosed = false;
    this.terminal = false;
    this.usableAt = null;
    this.reconnectAttempt = 0;
    await this.open();
  }

  /**
   * One socket, resolved when Fish is ready for audio.
   *
   * The first attempt is `start()`, and its failure rejects so `connect()` fails
   * visibly. Every later attempt is a reconnect: its failure schedules the next
   * one, and only the exhausted window is reported.
   *
   * A socket is a success only once the vendor says it is ready for audio
   * (`session_started`, or `configured`), never when TCP merely opened.
   * Resetting the window in `open` is what let a socket that opened and died
   * reset the counter on every cycle — eleven connections in three seconds, no
   * error, no `closed`, and a call that reported itself connected while the
   * user heard silence.
   */
  private async open(): Promise<void> {
    if (this.terminal) {
      throw new CallProviderError('The speech recognizer has given up for this call.', {
        code: 'UPSTREAM_UNAVAILABLE',
        provider: 'composed',
      });
    }
    this.setState('connecting');
    // A user-supplied socket URL carries the API key in its header, so it is
    // validated (wss, no embedded credentials) before the socket is opened.
    const url = assertEndpoint(this.options.baseUrl ?? FISH_REALTIME_URL, {
      label: 'The speech-to-text URL',
      kind: 'websocket',
    });

    await new Promise<void>((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(url, {
          headers: {
            Authorization: `Bearer ${this.options.apiKey}`,
            model: this.options.model,
          },
        });
      } catch (error) {
        this.setState('closed');
        reject(
          new CallProviderError(
            redactEndpoint(
              `The speech-to-text socket could not be opened: ${error instanceof Error ? error.message : String(error)}`,
            ),
            { code: 'INVALID_CONFIG', provider: 'composed' },
          ),
        );
        return;
      }
      this.socket = socket;
      let settled = false;
      /** This socket reached the vendor's session frame: only then is it a success. */
      let usable = false;
      let readyTimer: NodeJS.Timeout | null = null;

      const clearReadyTimer = (): void => {
        if (readyTimer !== null) {
          clearTimeout(readyTimer);
          readyTimer = null;
        }
      };

      const settle = (error?: Error): void => {
        clearReadyTimer();
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };

      /**
       * The window's one success signal. Everything that makes the socket
       * usable for audio hangs off here, so `open` cannot do it by accident.
       */
      const becomeUsable = (): void => {
        if (usable || this.socket !== socket) return;
        usable = true;
        this.everReady = true;
        this.usableAt = Date.now();
        this.silent = false;
        this.setState('ready');
        // Audio buffered while the socket was down belongs to this socket: it
        // is flushed here and never replayed to a socket that has died.
        this.flushPreroll();
        // The server forgot the agent-speaking flag with the old socket; if the
        // agent is still talking it has to be told again or the user's next
        // words are classified as a backchannel.
        if (this.agentSpeaking) this.send({ type: 'agent_speaking', speaking: true });
        this.clearKeepalive();
        this.keepalive = setInterval(() => this.send({ type: 'keepalive' }), 20_000);
        this.keepalive.unref?.();
        settle();
      };

      socket.on('open', () => {
        // `close()` may have won the race after the TCP connect; the socket
        // object is no longer ours and must not arm a timer or send a config.
        if (this.socket !== socket) {
          socket.terminate();
          return;
        }
        this.sendConfig();
        // `config` is on the wire; the session is not confirmed yet, so the
        // socket is still only a candidate.
        readyTimer = setTimeout(() => {
          readyTimer = null;
          if (usable || this.socket !== socket) return;
          socket.terminate();
          settle(
            new CallProviderError('Fish realtime ASR opened but never reached its session frame.', {
              code: 'UPSTREAM_UNAVAILABLE',
              provider: 'composed',
              retryable: true,
            }),
          );
        }, READY_TIMEOUT_MS);
        readyTimer.unref?.();
      });

      socket.on('message', (data: RawData, isBinary: boolean) => {
        if (!isBinary) {
          this.emitError(new Error('Fish ASR answered with a text frame; the contract is binary MessagePack.'), false);
          return;
        }
        try {
          this.handleServerMessage(decodeMessagePack(toUint8(data)), socket, becomeUsable);
        } catch (error) {
          this.emitError(toError(error, 'Fish ASR sent a frame this client could not decode.'), false);
        }
      });

      socket.on('unexpected-response', (_request, response) => {
        const status = response.statusCode ?? 0;
        if (this.socket === socket) this.socket = null;
        this.setState('closed');
        settle(statusError(status));
      });

      socket.on('error', (error: Error) => {
        const detail = redactEndpoint(error.message);
        this.emitError(new Error(detail), true);
        settle(
          new CallProviderError(`Fish realtime ASR socket failed: ${detail}`, {
            code: 'UPSTREAM_UNAVAILABLE',
            provider: 'composed',
            retryable: true,
            cause: error,
          }),
        );
      });

      socket.on('close', (code: number, reason: Buffer) => {
        this.clearKeepalive();
        clearReadyTimer();
        const text = reason.toString('utf8');
        const ours = this.socket === socket;
        if (ours) this.socket = null;

        if (!usable) {
          // The socket never reached the vendor's session frame, so this is a
          // failed attempt. The in-flight `open()` rejection is the one place
          // that schedules the next attempt; scheduling here as well is what
          // raced the retry and reset the window.
          this.setState('closed');
          if (this.userClosed) {
            // Our own `close()` ended the attempt. `connect()` is not failing —
            // it is being cancelled — so it resolves and the orchestrator's own
            // `closing` guard takes it from here instead of reporting an error.
            settle();
            return;
          }
          settle(
            new CallProviderError(`Fish realtime ASR closed before it was ready (${code}${text ? `: ${text}` : ''}).`, {
              code: closeCodeToErrorCode(code),
              provider: 'composed',
              retryable: code !== 4400,
            }),
          );
          if (!this.everReady && ours) {
            // The first attempt failed: `connect()` is about to reject, so the
            // event is what tells the orchestrator why. A later attempt is
            // reported once, by `giveUp`, when the window closes.
            this.options.onEvent({ type: 'closed', code, reason: text });
          }
          return;
        }

        this.setState('closed');
        // A socket we already replaced is not ours to retry.
        if (!ours) return;
        if (this.userClosed || this.terminal) return;
        // Forgive the window only for a socket that held its session for a
        // while. A vendor that greets and drops on every connection is a
        // failing vendor, and each of those cycles has to spend an attempt or
        // the window never closes.
        const dwell = this.usableAt === null ? 0 : Date.now() - this.usableAt;
        this.usableAt = null;
        if (dwell >= USABLE_DWELL_MS) this.reconnectAttempt = 0;
        // Audio from now on belongs to the next socket. Leaving this true is
        // what made gap audio report as sent, bill as heard, and reach nothing.
        this.prerollFlushed = false;
        // A working socket died. Reconnect inside the bounded window instead of
        // leaving the call deaf; only the exhausted window is reported.
        this.scheduleReconnect(code, text);
      });
    });
  }

  pushAudio(pcmBase64: string): void {
    if (this.userClosed) return;
    const frame = new Uint8Array(Buffer.from(pcmBase64, 'base64'));
    if (this.state !== 'ready') {
      // Opening or reconnecting: hold the audio instead of dropping it, up to a
      // 2 s cap, so a short gap does not swallow the user's sentence. The
      // orchestrator keeps feeding this engine while it is coming back; it
      // refuses audio only once the leg is genuinely gone.
      this.preroll.push(frame);
      this.prerollBytes += frame.length;
      this.trimPreroll();
      return;
    }
    if (!this.prerollFlushed) {
      this.preroll.push(frame);
      this.prerollBytes += frame.length;
      if (this.prerollBytes >= this.prerollTargetBytes) this.flushPreroll();
      return;
    }
    this.sendAudioFrame(frame);
  }

  /**
   * Commit whatever is buffered now.
   *
   * `finalize` is a frame this client sends for the `client`/`none` detection
   * modes. It is UNVERIFIED on Fish's realtime wire: R3 §2.3 does not list it
   * and this worktree has no key to try it. The orchestrator therefore arms an
   * acknowledgement timer and surfaces one `error` if no committed transcript
   * follows, instead of waiting forever for a frame the server may ignore.
   */
  finalize(): void {
    if (this.state !== 'ready') return;
    this.flushPreroll();
    this.send({ type: 'finalize' });
  }

  setAgentSpeaking(speaking: boolean): void {
    if (this.agentSpeaking === speaking) return;
    this.agentSpeaking = speaking;
    this.send({ type: 'agent_speaking', speaking });
  }

  close(): void {
    this.clearKeepalive();
    this.clearReconnect();
    this.userClosed = true;
    this.terminal = true;
    this.usableAt = null;
    // Audio buffered for a socket that will not exist is not owed to anyone.
    this.preroll = [];
    this.prerollBytes = 0;
    this.prerollFlushed = false;
    const socket = this.socket;
    this.socket = null;
    this.setState('closed');
    if (!socket) return;
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(encodeMessagePack({ type: 'audio_done' }));
        socket.close(1000, 'call closed');
      } catch {
        socket.terminate();
      }
    } else {
      socket.terminate();
    }
  }

  private sendConfig(): void {
    const context: MessagePackValue = { history: [], terms: [] };
    this.send({
      type: 'config',
      audio: { format: 'pcm_s16le', sample_rate: this.options.sampleRate, channels: 1 },
      // Fish's `auto` is the only wire mode whose events this client
      // understands (UNVERIFIED vendor fact, R3 §2.3), so it is what we ask
      // for; the call's configured mode decides what the orchestrator does
      // with those events — `client`/`none` commit through `finalize()` and do
      // not start turns from an eager guess, which `eager` already switches
      // off here.
      turn_detection: { mode: 'auto', eager: this.eager },
      results: { drafts: true, vad_events: true },
      context,
    });
  }

  /**
   * The id of the utterance currently being transcribed.
   *
   * It is minted here rather than taken from Fish's `turn_index`: a per-socket
   * or per-slot index repeats, and the orchestrator deduplicates on this value,
   * so adopting the vendor's number made a second question look like the first
   * one and dropped it. `turn_index` stays metadata on the transcript event.
   */
  private currentUtteranceId(): number {
    if (this.pendingUtterance === null) {
      this.utteranceSeq += 1;
      this.pendingUtterance = this.utteranceSeq;
    }
    return this.pendingUtterance;
  }

  /**
   * The id a `committed` frame belongs to.
   *
   * Right after an eager guess the utterance is still open for its commit, so
   * the last declared utterance is reused. After a commit, both are cleared, so
   * the next commit mints a new one even when the vendor repeats `turn_index`.
   */
  private committedUtteranceId(): number {
    const id = this.pendingUtterance ?? this.lastUtterance ?? this.currentUtteranceId();
    this.pendingUtterance = id;
    return id;
  }

  /** `turn_resumed` re-opens the utterance the eager guess ended, unchanged. */
  private resumeUtteranceId(): number {
    if (this.pendingUtterance === null) {
      if (this.lastUtterance !== null) this.pendingUtterance = this.lastUtterance;
      else return this.currentUtteranceId();
    }
    return this.pendingUtterance;
  }

  private flushPreroll(): void {
    if (this.prerollFlushed) return;
    this.prerollFlushed = true;
    const frames = this.preroll;
    this.preroll = [];
    this.prerollBytes = 0;
    for (const frame of frames) this.sendAudioFrame(frame);
  }

  /** Keeps the reconnect buffer bounded: the newest 2 s of audio win. */
  private trimPreroll(): void {
    const cap = this.options.sampleRate * 2 * 2;
    while (this.prerollBytes > cap && this.preroll.length > 0) {
      const dropped = this.preroll.shift();
      this.prerollBytes -= dropped?.length ?? 0;
    }
  }

  /**
   * Retries the socket inside a bounded window with exponential backoff.
   *
   * Nothing is reported per attempt: a two-second Wi-Fi gap is not an incident,
   * and an `error` per retry would spam the panel. Per-attempt errors are
   * suppressed by `silent`; the outcome is either one recovered socket or one
   * `unrecoverable`.
   */
  private scheduleReconnect(code: number, reason: string): void {
    if (!this.started || this.userClosed) return;
    if (this.reconnectTimer !== null) return;
    if (!retryableClose(code)) {
      this.giveUp(
        new CallProviderError(
          `Fish realtime ASR closed (${code}${reason ? `: ${reason}` : ''}) and will not be retried.`,
          { code: 'UPSTREAM_UNAVAILABLE', provider: 'composed', retryable: true },
        ),
      );
      return;
    }
    if (this.reconnectAttempt >= RECONNECT_ATTEMPTS) {
      this.giveUp(
        new CallProviderError(`Fish realtime ASR did not come back after ${RECONNECT_ATTEMPTS} attempts.`, {
          code: 'UPSTREAM_UNAVAILABLE',
          provider: 'composed',
          retryable: true,
        }),
      );
      return;
    }

    this.reconnectAttempt += 1;
    this.silent = true;
    this.setState('connecting');
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** (this.reconnectAttempt - 1), RECONNECT_MAX_DELAY_MS);
    const timer = setTimeout(() => {
      if (this.reconnectTimer !== timer) return;
      this.reconnectTimer = null;
      void this.open().catch(() => {
        // `open()` cleaned up and its rejection is the one place the next
        // attempt is scheduled; a socket that fails before 'close' has no
        // handler of its own, so the attempt itself is the retry trigger too.
        if (!this.userClosed && !this.terminal) this.scheduleReconnect(1006, 'reconnect attempt failed');
      });
    }, delay);
    timer.unref?.();
    this.reconnectTimer = timer;
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.silent = false;
  }

  /** The bounded window closed: the orchestrator gets one terminal event. */
  private giveUp(error: CallProviderError): void {
    if (this.terminal) return;
    // The terminal state is recorded before anything is emitted or closed, so a
    // `close` event that arrives afterwards cannot schedule another attempt.
    this.terminal = true;
    this.usableAt = null;
    this.clearReconnect();
    const socket = this.socket;
    this.socket = null;
    this.preroll = [];
    this.prerollBytes = 0;
    this.prerollFlushed = false;
    if (socket) {
      try {
        socket.terminate();
      } catch {
        // Already gone.
      }
    }
    this.setState('closed');
    this.options.onEvent({ type: 'unrecoverable', error });
  }

  private sendAudioFrame(frame: Uint8Array): void {
    this.send({ type: 'audio', data: frame });
  }

  private send(message: MessagePackValue): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(encodeMessagePack(message));
    } catch (error) {
      this.emitError(toError(error, 'Fish ASR frame could not be sent.'), true);
    }
  }

  private handleServerMessage(
    message: MessagePackValue,
    source: WebSocket,
    onUsable: () => void,
  ): void {
    if (!isRecord(message) || typeof message.type !== 'string') return;
    if (source !== this.socket) return;
    // Any frame from this socket proves the session exists: the vendor is
    // talking to us. A socket that only ever opened proves nothing, which is why
    // the window is not reset there.
    onUsable();
    const now = Date.now();
    switch (message.type) {
      case 'session_started':
      case 'configured':
        // The vendor's explicit ready frames. Harmless here: `onUsable` has
        // already made the socket usable and flushed its preroll.
        this.setState('ready');
        this.flushPreroll();
        return;
      case 'speech_start':
        this.options.onEvent({ type: 'speech-start' });
        return;
      case 'user_turn_taken':
        this.options.onEvent({ type: 'user-turn-taken', turnIndex: numberOf(message.turn_index) });
        return;
      case 'user_backchannel':
        this.options.onEvent({ type: 'backchannel', turnIndex: numberOf(message.turn_index) });
        return;
      case 'eager_end_of_turn': {
        // `turnDetection.eager: false` means the guess is neither requested on
        // the wire nor acted on. Dropping the frame here is the behavioural half
        // of the flag; `sendConfig` is the wire half.
        if (!this.eager) return;
        const utteranceId = this.currentUtteranceId();
        this.options.onEvent({
          type: 'eager-end-of-turn',
          text: stringOf(message.text),
          utteranceId,
        });
        // The guess ended this utterance: a draft that follows is new words.
        // `turn_resumed` or a `committed` frame re-opens it, which is what keeps
        // a resumed or committed guess on the id the orchestrator is answering.
        this.lastUtterance = utteranceId;
        this.pendingUtterance = null;
        return;
      }
      case 'turn_resumed':
        // The utterance is still the same one, so it keeps its id.
        this.options.onEvent({ type: 'turn-resumed', utteranceId: this.resumeUtteranceId() });
        return;
      case 'draft':
        this.options.onEvent({
          type: 'transcript',
          text: stringOf(message.text),
          final: false,
          timestamp: now,
          utteranceId: this.currentUtteranceId(),
        });
        return;
      case 'committed': {
        const userTurn = message.user_turn === undefined ? true : message.user_turn === true;
        const kind = stringOf(message.turn_kind);
        const turnKind = kind === 'backchannel' || kind === 'other' ? kind : 'user';
        const utteranceId = this.committedUtteranceId();
        this.options.onEvent({
          type: 'transcript',
          text: stringOf(message.text),
          final: true,
          timestamp: now,
          utteranceId,
          userTurn,
          turnKind,
          turnIndex: numberOf(message.turn_index),
        });
        this.pendingUtterance = null;
        this.lastUtterance = null;
        return;
      }
      case 'error':
        this.emitError(new Error(stringOf(message.message) || 'Fish ASR reported an error.'), message.code !== 'invalid_config');
        return;
      case 'session_done':
        return;
      default:
        // Unknown events are forward compatibility, not failures.
        return;
    }
  }

  private setState(state: SttState): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onState?.(state);
  }

  private clearKeepalive(): void {
    if (this.keepalive) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  private emitError(error: Error, retryable: boolean): void {
    // A retryable failure while a reconnect is in flight is expected; the
    // window's outcome is reported once, by `giveUp` or by the reconnected
    // socket, not once per attempt.
    if (this.silent && retryable) return;
    // Every message that leaves this engine is redacted: an upstream error can
    // quote the socket URL, and the URL is where a pasted key would be.
    this.options.onEvent({
      type: 'error',
      error: new Error(redactMessage(error.message)),
      retryable,
    });
  }
}

/**
 * Any OpenAI-compatible `/audio/transcriptions` endpoint, adapted to a stream.
 *
 * There is no streaming transcription in that contract, so this engine is an
 * energy-gated segmenter: it holds 300 ms of pre-roll, starts a segment on
 * speech, ends it after 700 ms of silence (or 30 s), and posts the segment as
 * a WAV file. One final transcript comes back per segment. No interim text is
 * invented: a draft event the vendor did not send would be a lie to the panel.
 */
export class OpenAiCompatibleStt implements SttEngine {
  private readonly options: SttOptions;
  private readonly sampleRate: number;
  private readonly baseUrl: string;
  private readonly prerollTargetBytes: number;
  private readonly silenceMs = 700;
  private readonly maxSegmentBytes: number;
  private readonly minSegmentBytes: number;
  private preroll: Buffer[] = [];
  private prerollBytes = 0;
  private segment: Buffer[] = [];
  private segmentBytes = 0;
  private speechActive = false;
  private silentMs = 0;
  private inflight = new Set<AbortController>();
  private closed = false;
  private utteranceSeq = 0;

  constructor(options: SttOptions) {
    this.options = options;
    this.sampleRate = options.sampleRate;
    this.baseUrl = assertEndpoint(options.baseUrl ?? OPENAI_BASE_URL, {
      label: 'The speech-to-text base URL',
      kind: 'http',
    }).replace(/\/+$/, '');
    this.prerollTargetBytes = Math.round(((options.prerollMs ?? 300) / 1000) * options.sampleRate * 2);
    this.maxSegmentBytes = options.sampleRate * 2 * 30;
    this.minSegmentBytes = options.sampleRate * 2 * 0.1;
  }

  async start(): Promise<void> {
    if (!this.options.apiKey) {
      throw new CallProviderError('OpenAI-compatible speech-to-text needs an API key.', {
        code: 'MISSING_KEY',
        provider: 'composed',
      });
    }
    if (!this.options.model) {
      throw new CallProviderError('OpenAI-compatible speech-to-text needs a model id.', {
        code: 'INVALID_CONFIG',
        provider: 'composed',
      });
    }
    this.options.onState?.('ready');
  }

  pushAudio(pcmBase64: string): void {
    if (this.closed) return;
    const frame = Buffer.from(pcmBase64, 'base64');
    if (frame.length === 0) return;

    if (!this.speechActive) {
      this.preroll.push(frame);
      this.prerollBytes += frame.length;
      this.trimPreroll();
      if (rms16(frame) >= 350) {
        this.speechActive = true;
        this.silentMs = 0;
        this.segment = this.preroll;
        this.segmentBytes = this.prerollBytes;
        this.preroll = [];
        this.prerollBytes = 0;
        this.options.onEvent({ type: 'speech-start' });
      }
      return;
    }

    this.segment.push(frame);
    this.segmentBytes += frame.length;
    if (rms16(frame) < 350) {
      this.silentMs += (frame.length / (this.sampleRate * 2)) * 1000;
    } else {
      this.silentMs = 0;
    }
    if (this.silentMs >= this.silenceMs || this.segmentBytes >= this.maxSegmentBytes) {
      this.endSegment();
    }
  }

  finalize(): void {
    this.endSegment();
  }

  /**
   * The batch endpoint has no agent-speaking state to report. This is a
   * deliberate no-op, not an omission: the fallback cannot do barge-in.
   */
  setAgentSpeaking(_speaking: boolean): void {}

  close(): void {
    this.closed = true;
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
    this.options.onState?.('closed');
  }

  private endSegment(): void {
    if (!this.speechActive) return;
    this.speechActive = false;
    this.silentMs = 0;
    const chunks = this.segment;
    const bytes = this.segmentBytes;
    this.segment = [];
    this.segmentBytes = 0;
    if (bytes < this.minSegmentBytes) return;
    void this.transcribe(Buffer.concat(chunks));
  }

  private trimPreroll(): void {
    while (this.prerollBytes > this.prerollTargetBytes && this.preroll.length > 0) {
      const dropped = this.preroll.shift();
      this.prerollBytes -= dropped?.length ?? 0;
    }
  }

  private async transcribe(pcm: Buffer): Promise<void> {
    const controller = new AbortController();
    this.inflight.add(controller);
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pcmToWav(pcm, this.sampleRate))], { type: 'audio/wav' }), 'segment.wav');
      form.append('model', this.options.model);
      form.append('response_format', 'json');

      const response = await fetch(`${this.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        body: form,
        signal: controller.signal,
        // A redirect would carry the Authorization header to another origin.
        redirect: 'error',
      });
      if (!response.ok) {
        throw new CallProviderError(`Transcription answered HTTP ${response.status}.`, {
          code: statusToErrorCode(response.status),
          provider: 'composed',
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
        });
      }
      const body: unknown = await response.json();
      const text = isRecord(body) && typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || this.closed) return;
      this.utteranceSeq += 1;
      this.options.onEvent({
        type: 'transcript',
        text,
        final: true,
        timestamp: Date.now(),
        utteranceId: this.utteranceSeq,
        userTurn: true,
        turnKind: 'user',
      });
    } catch (error) {
      if (this.closed || controller.signal.aborted) return;
      this.options.onEvent({
        type: 'error',
        error: toError(error, 'Transcription request failed.', true),
        retryable: true,
      });
    } finally {
      clearTimeout(timeout);
      this.inflight.delete(controller);
    }
  }
}

/** Root-mean-square of signed 16-bit little-endian samples, 0..32767. */
function rms16(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const sample = pcm.readInt16LE(index * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}

/** A 44-byte RIFF header around raw PCM16 mono. */
function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function statusToErrorCode(status: number): 'UNAUTHORIZED' | 'PAYMENT_REQUIRED' | 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' | 'UNKNOWN' {
  if (status === 401 || status === 403) return 'UNAUTHORIZED';
  if (status === 402) return 'PAYMENT_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'UPSTREAM_UNAVAILABLE';
  return 'UNKNOWN';
}

function statusError(status: number): CallProviderError {
  return new CallProviderError(`Fish realtime ASR refused the upgrade with HTTP ${status}.`, {
    code: statusToErrorCode(status),
    provider: 'composed',
    retryable: status === 429 || status >= 500,
    status,
  });
}

function closeCodeToErrorCode(
  code: number,
): 'SESSION_EXPIRED' | 'RATE_LIMITED' | 'UNAUTHORIZED' | 'UPSTREAM_UNAVAILABLE' | 'FRAME_TOO_LARGE' | 'UNKNOWN' {
  if (code === 4408) return 'SESSION_EXPIRED';
  if (code === 4413) return 'SESSION_EXPIRED';
  if (code === 4400) return 'UNKNOWN';
  if (code === 1009) return 'FRAME_TOO_LARGE';
  if (code === 1012 || code === 1006) return 'UPSTREAM_UNAVAILABLE';
  return 'UNKNOWN';
}

/** Close codes that mean "do not bother reconnecting". */
function retryableClose(code: number): boolean {
  // 4400 bad request, 4401 bad key, 4403 forbidden, 1009 frame too large.
  if (code === 4400 || code === 4401 || code === 4403 || code === 1009) return false;
  return true;
}

function toUint8(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toError(error: unknown, fallback: string, redact = false): Error {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : fallback;
  return new Error(redact ? redactEndpoint(message) : message);
}
