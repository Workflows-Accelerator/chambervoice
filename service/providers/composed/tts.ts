/**
 * Speech out, for the composed provider: Fish Audio's live TTS socket.
 *
 * One socket per assistant turn. The orchestrator opens it with
 * `startTurn(generation)`, appends clauses with `speak`, asks the server to
 * synthesize what it has with `flush`, and receives MessagePack `audio`
 * frames back. Every chunk leaves this file tagged with the generation the
 * socket was opened for; a chunk whose generation is no longer current is
 * dropped here as well as in the orchestrator, so no path can play superseded
 * audio.
 *
 * Barge-in honesty: Fish has no cancel. `stop` ends the session and the
 * server *drains* what it already generated; it does not recall audio in
 * flight (R3 §2.2). `stop()` therefore stops feeding text, tells the server
 * to finish, and lets the 3 s drain timer close the socket. Actual silence on
 * the panel comes from the orchestrator bumping the generation and clearing
 * its queue — not from this call.
 *
 * UNVERIFIED against a live Fish key in this worktree. Field names and frame
 * shapes are R3 §2.2.
 */
import { WebSocket } from 'ws';
import type { RawData } from 'ws';

import { CallProviderError } from '../types.js';
import { assertEndpoint, redactEndpoint } from './endpoint.js';
import { decodeMessagePack, encodeMessagePack, type MessagePackValue } from './msgpack.js';

export type TtsEvent =
  | { type: 'audio'; pcmBase64: string; sampleRate: number; generation: number }
  | { type: 'finish'; generation: number }
  | { type: 'error'; error: Error; retryable: boolean; generation: number }
  | { type: 'state'; state: 'closed' | 'connecting' | 'ready'; generation: number };

export interface TtsOptions {
  apiKey: string;
  model: string;
  voiceId?: string;
  /** Playback rate the panel expects; 24 kHz keeps its player unchanged. */
  sampleRate: number;
  latency: 'low' | 'balanced' | 'normal';
  /** Full socket URL; overridable for a proxy or a local fake. */
  websocketUrl?: string;
  onEvent: (event: TtsEvent) => void;
}

export interface TtsEngine {
  /** Opens a socket for `generation`. Any previous socket is discarded silently. */
  startTurn(generation: number): Promise<void>;
  /** Appends text verbatim to the session buffer. */
  speak(text: string): void;
  /** Asks the server to synthesize what is buffered; the session stays open. */
  flush(): void;
  /** Ends synthesis for this turn. Drains, does not promise instant silence. */
  stop(): void;
  close(): void;
}

export type TtsEngineFactory = (options: TtsOptions) => TtsEngine;

export type TtsConfig = {
  provider: 'fish' | 'openai';
  model: string;
  apiKey: string;
  voiceId?: string;
  latency?: 'low' | 'balanced' | 'normal';
};

const FISH_TTS_URL = 'wss://api.fish.audio/v1/tts/live';

export function createTtsEngine(
  config: TtsConfig,
  settings: { sampleRate: number; websocketUrl?: string; onEvent: (event: TtsEvent) => void },
  factory?: TtsEngineFactory,
): TtsEngine {
  if (config.provider !== 'fish') {
    throw new CallProviderError(
      `The composed provider implements Fish Audio synthesis; it was asked for "${config.provider}".`,
      { code: 'INVALID_CONFIG', provider: 'composed' },
    );
  }
  const options: TtsOptions = {
    apiKey: config.apiKey,
    model: config.model,
    voiceId: config.voiceId,
    sampleRate: settings.sampleRate,
    latency: config.latency ?? 'balanced',
    websocketUrl: settings.websocketUrl,
    onEvent: settings.onEvent,
  };
  if (factory) return factory(options);
  return new FishStreamingTts(options);
}

interface TurnSocket {
  generation: number;
  socket: WebSocket;
  /** Text/flush messages sent before the socket opened. */
  pending: MessagePackValue[];
  stopped: boolean;
  finished: boolean;
  drainTimer: NodeJS.Timeout | null;
}

/** Fish live TTS, one MessagePack frame per message, one socket per turn. */
export class FishStreamingTts implements TtsEngine {
  private readonly options: TtsOptions;
  private turn: TurnSocket | null = null;
  private closed = false;

  constructor(options: TtsOptions) {
    this.options = options;
  }

  startTurn(generation: number): Promise<void> {
    if (this.closed) {
      return Promise.reject(
        new CallProviderError('The TTS engine is closed.', { code: 'ABORTED', provider: 'composed' }),
      );
    }
    if (!this.options.apiKey) {
      return Promise.reject(
        new CallProviderError('Fish Audio TTS needs an API key.', { code: 'MISSING_KEY', provider: 'composed' }),
      );
    }

    const previous = this.turn;
    if (previous) {
      // A newer generation owns the output now; the old socket is torn down
      // without emitting `finish`, because its audio is no longer playable.
      previous.stopped = true;
      this.destroy(previous);
    }

    this.options.onEvent({ type: 'state', state: 'connecting', generation });
    let socketUrl: string;
    let socket: WebSocket;
    try {
      socketUrl = assertEndpoint(this.options.websocketUrl ?? FISH_TTS_URL, {
        label: 'The text-to-speech URL',
        kind: 'websocket',
      });
      socket = new WebSocket(socketUrl, {
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          model: this.options.model,
        },
      });
    } catch (error) {
      return Promise.reject(
        new CallProviderError(
          redactEndpoint(
            `The text-to-speech socket could not be opened: ${error instanceof Error ? error.message : String(error)}`,
          ),
          { code: 'INVALID_CONFIG', provider: 'composed' },
        ),
      );
    }
    const turn: TurnSocket = {
      generation,
      socket,
      pending: [],
      stopped: false,
      finished: false,
      drainTimer: null,
    };
    this.turn = turn;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };

      socket.on('open', () => {
        this.options.onEvent({ type: 'state', state: 'ready', generation });
        socket.send(encodeMessagePack(this.startMessage()));
        for (const message of turn.pending) socket.send(encodeMessagePack(message));
        turn.pending = [];
        settle();
      });

      socket.on('message', (data: RawData, isBinary: boolean) => {
        if (!isBinary) return; // Fish ignores text frames; so do we.
        try {
          this.handleServerMessage(turn, decodeMessagePack(toUint8(data)));
        } catch (error) {
          this.options.onEvent({
            type: 'error',
            error: error instanceof Error ? error : new Error(String(error)),
            retryable: false,
            generation,
          });
        }
      });

      socket.on('unexpected-response', (_request, response) => {
        const status = response.statusCode ?? 0;
        turn.stopped = true;
        this.options.onEvent({ type: 'state', state: 'closed', generation });
        settle(
          new CallProviderError(`Fish TTS refused the upgrade with HTTP ${status}.`, {
            code: statusToErrorCode(status),
            provider: 'composed',
            retryable: status === 429 || status >= 500,
            status,
          }),
        );
      });

      socket.on('error', (error: Error) => {
        const detail = redactEndpoint(error.message);
        this.options.onEvent({ type: 'error', error: new Error(detail), retryable: true, generation });
        settle(
          new CallProviderError(`Fish TTS socket failed: ${detail}`, {
            code: 'UPSTREAM_UNAVAILABLE',
            provider: 'composed',
            retryable: true,
            cause: error,
          }),
        );
      });

      socket.on('close', (code: number, reason: Buffer) => {
        if (turn.drainTimer) {
          clearTimeout(turn.drainTimer);
          turn.drainTimer = null;
        }
        this.options.onEvent({ type: 'state', state: 'closed', generation });
        settle(
          new CallProviderError(
            `Fish TTS closed before it was ready (${code}${reason.length > 0 ? `: ${reason.toString('utf8')}` : ''}).`,
            { code: 'UPSTREAM_UNAVAILABLE', provider: 'composed', retryable: true },
          ),
        );
        if (this.turn !== turn) return;
        if (!turn.finished && !turn.stopped) {
          this.options.onEvent({
            type: 'error',
            error: new Error(`Fish TTS closed unexpectedly (${code}).`),
            retryable: true,
            generation,
          });
        }
        this.turn = null;
      });
    });
  }

  speak(text: string): void {
    if (!text || this.closed) return;
    this.send({ type: 'text', text });
  }

  flush(): void {
    if (this.closed) return;
    this.send({ type: 'flush' });
  }

  stop(): void {
    const turn = this.turn;
    if (!turn || turn.stopped) return;
    const message: MessagePackValue = { type: 'stop' };
    if (turn.socket.readyState === WebSocket.OPEN) {
      this.sendNow(turn, message);
    } else if (turn.socket.readyState === WebSocket.CONNECTING) {
      // The text/flush queued before the socket opened still needs its stop,
      // or the server would wait forever for the end of the session.
      turn.pending.push(message);
    }
    turn.stopped = true;
    // Fish drains the buffer and answers `finish`; 3 s is the documented
    // session drain window plus slack. Not a silence promise, only a cleanup.
    turn.drainTimer = setTimeout(() => {
      turn.drainTimer = null;
      // The server did not answer `finish` in the drain window. Close the
      // turn anyway so the orchestrator does not stay "speaking" forever.
      if (this.turn === turn && !turn.finished) {
        turn.finished = true;
        this.options.onEvent({ type: 'finish', generation: turn.generation });
      }
      this.destroy(turn);
    }, 3000);
  }

  close(): void {
    this.closed = true;
    const turn = this.turn;
    this.turn = null;
    if (turn) {
      turn.stopped = true;
      this.destroy(turn);
    }
    this.options.onEvent({ type: 'state', state: 'closed', generation: turn?.generation ?? -1 });
  }

  private startMessage(): MessagePackValue {
    const request: MessagePackValue = {
      text: '',
      format: 'pcm',
      sample_rate: this.options.sampleRate,
      latency: this.options.latency,
      // Smaller chunks trade prosody for time-to-first-audio; these are the
      // voice defaults R3 §3.2 records, not measured here.
      chunk_length: 200,
      min_chunk_length: 100,
      normalize: true,
      condition_on_previous_chunks: true,
    };
    if (this.options.voiceId) request.reference_id = this.options.voiceId;
    return { type: 'start', request };
  }

  private send(message: MessagePackValue): void {
    const turn = this.turn;
    if (!turn || turn.stopped) return;
    if (turn.socket.readyState === WebSocket.OPEN) {
      this.sendNow(turn, message);
      return;
    }
    if (turn.socket.readyState === WebSocket.CONNECTING) {
      turn.pending.push(message);
    }
  }

  private sendNow(turn: TurnSocket, message: MessagePackValue): void {
    if (turn.socket.readyState !== WebSocket.OPEN) return;
    try {
      turn.socket.send(encodeMessagePack(message));
    } catch (error) {
      this.options.onEvent({
        type: 'error',
        error: error instanceof Error ? error : new Error(String(error)),
        retryable: false,
        generation: turn.generation,
      });
    }
  }

  private handleServerMessage(turn: TurnSocket, message: MessagePackValue): void {
    if (!isRecord(message) || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'audio': {
        // The generation gate. A chunk from a superseded socket never leaves
        // this method. `stopped` is deliberately not consulted: `stop` drains,
        // and audio the server already generated still has to play. Barge-in
        // is enforced one level up, where the generation was bumped first.
        if (this.turn !== turn || turn.generation < 0) return;
        const data = message.audio;
        if (!(data instanceof Uint8Array)) return;
        this.options.onEvent({
          type: 'audio',
          pcmBase64: Buffer.from(data).toString('base64'),
          sampleRate: this.options.sampleRate,
          generation: turn.generation,
        });
        return;
      }
      case 'finish': {
        turn.finished = true;
        if (this.turn === turn) {
          this.options.onEvent({ type: 'finish', generation: turn.generation });
          try {
            turn.socket.close(1000, 'turn complete');
          } catch {
            turn.socket.terminate();
          }
        }
        return;
      }
      case 'error': {
        const detail = typeof message.message === 'string' ? message.message : 'Fish TTS reported an error.';
        this.options.onEvent({
          type: 'error',
          error: new Error(detail),
          retryable: false,
          generation: turn.generation,
        });
        return;
      }
      default:
        return;
    }
  }

  private destroy(turn: TurnSocket): void {
    if (turn.drainTimer) {
      clearTimeout(turn.drainTimer);
      turn.drainTimer = null;
    }
    try {
      turn.socket.terminate();
    } catch {
      // Already gone.
    }
  }
}

function statusToErrorCode(status: number): 'UNAUTHORIZED' | 'PAYMENT_REQUIRED' | 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' | 'UNKNOWN' {
  if (status === 401 || status === 403) return 'UNAUTHORIZED';
  if (status === 402) return 'PAYMENT_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'UPSTREAM_UNAVAILABLE';
  return 'UNKNOWN';
}

function toUint8(data: RawData): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
