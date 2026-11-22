/**
 * The provider contract every call adapter implements.
 *
 * Frozen by design.md ("Interfaces", from R3 §4). The adapters in
 * `service/providers/*` are the only implementations; the service talks to
 * nothing else. Deliberately dependency-free: no imports, so a provider
 * bundle never drags in the host or the SDK.
 *
 * Naming note: R3 §4.1 called the system prompt `systemPrompt`; it is
 * `instructions` here, matching OpenChamber's `instructions.set` and the
 * panel's wording. Everything else keeps the R3 names.
 */

/** The one active call provider. Also the `active-provider` setting value. */
export type ProviderId = 'gemini-live' | 'openai-realtime' | 'composed';

/** Who produced a transcript line. */
export type CallRole = 'user' | 'assistant';

/**
 * `pcm16` is signed 16-bit little-endian mono. `channels` is fixed at 1 in
 * the type so a stereo value cannot be expressed.
 */
export interface CallInputAudioFormat {
  encoding: 'pcm16';
  sampleRate: number;
  channels: 1;
}

export interface CallOutputAudioFormat {
  encoding: 'pcm16';
  sampleRate: number;
}

/** How a turn ends. Server-side detection is the realtime providers'; `none` is push-to-talk. */
export interface CallTurnDetection {
  mode: 'server' | 'server-asr' | 'client' | 'none';
  /** Silence before a turn is committed, when the provider takes one. */
  silenceTimeoutMs?: number;
  /** Ask for an early end-of-turn guess (composed ASR only). */
  eager?: boolean;
}

/** One tool the model may call. Structurally the shape `service/tools.ts` already emits. */
export interface CallToolDeclaration {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, CallToolProperty>;
    required?: string[];
  };
}

export interface CallToolProperty {
  type: string;
  description: string;
  enum?: string[];
  properties?: Record<string, CallToolProperty>;
  items?: CallToolProperty;
}

export interface CallCapabilities {
  /** `realtime`: one socket, model in and out. `composed`: STT, then LLM, then TTS. */
  shape: 'realtime' | 'composed';
  /** The provider itself reports the user talking over the model. */
  nativeInterruption: boolean;
  /** Where barge-in comes from, so the service knows what to trust. */
  interruptionSignal: 'server-event' | 'asr-turn-taken' | 'client-vad';
  /** Roughly how long after speech starts the signal lands, when the provider says. */
  interruptionLatencyMs: number | null;
  turnDetection: 'server' | 'server-asr' | 'client' | 'none';
  /** Notices "mm-hm" during the model's own turn and does not end the turn for it. */
  backchannelDetection: boolean;
  ducking: boolean;
  inputAudio: CallInputAudioFormat;
  outputAudio: CallOutputAudioFormat;
  inputTranscription: 'native' | 'from-asr' | 'none';
  outputTranscription: 'native' | 'from-text' | 'none';
  toolCalling: boolean;
  /** The service may push a line the user did not ask for. */
  proactivePrompt: boolean;
  maxSessionMs: number;
  maxConcurrentSessions: number;
}

export interface CallConfig {
  provider: ProviderId;
  /** Supplied by the panel's setup sheet and held in the service's memory only. */
  apiKey: string;
  model: string;
  voice?: string;
  /** The system prompt for this call. */
  instructions: string;
  tools: CallToolDeclaration[];
  /** Defaults to `CallCapabilities.inputAudio` when omitted. */
  inputAudio?: CallInputAudioFormat;
  /** Defaults to `CallCapabilities.outputAudio` when omitted. */
  outputAudio?: CallOutputAudioFormat;
  /** Defaults to `CallCapabilities.turnDetection` when omitted. */
  turnDetection?: CallTurnDetection;
  /** Composed only: speech in. */
  asr?: {
    provider: 'fish' | 'openai-compatible';
    model: string;
    apiKey: string;
    baseUrl?: string;
  };
  /** Composed only: speech out. */
  tts?: {
    provider: 'fish' | 'openai';
    model: string;
    apiKey: string;
    voiceId?: string;
    latency?: 'low' | 'balanced' | 'normal';
  };
  /** Composed only: the model between them. */
  llm?: {
    baseUrl: string;
    model: string;
    apiKey: string;
    maxTokens?: number;
  };
  /** Rolled-up earlier conversation, when the session history was compacted. */
  compactedContext?: string;
  /**
   * Provider-specific reasoning budget; adapters that cannot express it ignore it.
   */
  thinking?: { enabled?: boolean; budgetTokens?: number };
}

export interface CallUsage {
  inputTextTokens: number;
  inputAudioTokens: number;
  outputTextTokens: number;
  outputAudioTokens: number;
  totalTokens: number;
  /** Estimated from published list prices; 0 when the provider bills nothing known. */
  costUsd: number;
  /** Wall time since the call connected. */
  durationMs: number;
  /** Composed only: what the sub-providers billed. */
  breakdown?: {
    asrSeconds?: number;
    ttsBytes?: number;
    llmPromptTokens?: number;
    llmCompletionTokens?: number;
  };
}

export interface CallEvents {
  ready: { provider: string; model: string; voice: string | null };
  audio: { pcmBase64: string; sampleRate: number; turnId: string };
  transcript: {
    role: CallRole | 'tool';
    text: string;
    turnId: string;
    final: boolean;
    timestamp: number;
  };
  toolCall: { callId: string; name: string; args: Record<string, unknown> };
  interrupted: { source: 'server' | 'provider'; atMs: number; turnId: string | null };
  turnComplete: { role: CallRole; turnId: string };
  usage: CallUsage;
  error: { message: string; code?: string; retryable: boolean };
  closed: { code: number; reason: string; willReconnect: boolean };
}

export interface CallProvider {
  readonly id: ProviderId;
  readonly capabilities: CallCapabilities;

  connect(): Promise<void>;
  close(reason?: string): Promise<void>;
  updateConfig(next: Partial<CallConfig>): void;

  /** Mic audio: PCM16 base64, mono, at `capabilities.inputAudio.sampleRate`. */
  sendAudio(pcmBase64: string): boolean;
  /** Proactive line (realtime) or a user turn typed into the call (composed). */
  sendText(text: string, opts?: { role?: CallRole; endTurn?: boolean }): boolean;
  sendToolResult(callId: string, output: Record<string, unknown>): boolean;
  /** Cancel the in-flight output. Return false when only the panel can stop playback. */
  interrupt(reason: 'user-speech' | 'operator'): void | false;
  /** Panel stopped this reply locally. Reconcile only its owned playout tail;
   * not an upstream cancel, and never an instruction about user input. */
  noteStoppedPlayback?(turnId: string): void;
  /**
   * Positive ownership of the identified reply (including an owned playback
   * tail), never an idle adapter. Confirmed Stop additionally requires the
   * service to still have the same unfinished reply; unknown is local-only.
   */
  ownsTurn?(turnId: string): boolean;
  /**
   * Optional: the panel reports how many milliseconds of this turn's audio it
   * actually played, so a barge-in truncates the provider transcript at the
   * point the user heard rather than at the point the socket received.
   */
  notePlayedAudio?(turnId: string, playedMs: number): void;

  getState(): 'closed' | 'connecting' | 'ready' | 'degraded';
  getUsage(): CallUsage;
  on<E extends keyof CallEvents>(event: E, fn: (payload: CallEvents[E]) => void): () => void;
}

/**
 * What went wrong, in terms the service can branch on. `retryable` says
 * whether the same call may be tried again as it stands.
 */
export type CallProviderErrorCode =
  | 'NOT_IMPLEMENTED'
  | 'INVALID_CONFIG'
  | 'MISSING_KEY'
  | 'UNAUTHORIZED'
  | 'PAYMENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'SESSION_LIMIT'
  | 'SESSION_EXPIRED'
  | 'AUDIO_FORMAT'
  | 'FRAME_TOO_LARGE'
  | 'TOOL_FAILED'
  | 'ABORTED'
  | 'UNKNOWN';

/** The one error every adapter throws, so the service never sees a bare string. */
export class CallProviderError extends Error {
  readonly code: CallProviderErrorCode;
  readonly provider: ProviderId;
  readonly retryable: boolean;
  /** The provider's own status when it gave one, so a log line is diagnosable. */
  readonly status: number | null;

  constructor(
    message: string,
    options: {
      code: CallProviderErrorCode;
      provider: ProviderId;
      retryable?: boolean;
      status?: number | null;
      cause?: unknown;
    },
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CallProviderError';
    this.code = options.code;
    this.provider = options.provider;
    this.retryable = options.retryable ?? false;
    this.status = options.status ?? null;
  }
}
