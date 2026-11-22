/**
 * Provider id → capability matrix → factory.
 *
 * The service validates a panel's `config` against `LISTED_PROVIDER_IDS`, reads
 * the matrix to decide what to expect from the call (audio rates, whether
 * barge-in is native, whether a backchannel ends a turn), and builds the
 * adapter with `createProvider`.
 *
 * The adapters are wave B (`gemini.ts`, `openai.ts`, `composed/**`). Until
 * they land, each id resolves to a stub that reports the real capability
 * matrix and throws `NOT_IMPLEMENTED` from `connect()`.
 */
import {
  CallProviderError,
  type CallCapabilities,
  type CallConfig,
  type CallEvents,
  type CallProvider,
  type CallUsage,
  type ProviderId,
} from './types.js';
import { createGeminiProvider } from './gemini.js';
import { createOpenAIRealtimeProvider } from './openai.js';
import { createComposedProvider } from './composed/index.js';

/** Every provider id the service can build, listed or not. */
export const PROVIDER_IDS = ['gemini-live', 'openai-realtime', 'composed'] as const;

/**
 * The ids the panel offers, and the only ids a `config` control may name.
 * `composed` (the Fish Audio stack) stays buildable but unlisted until an owner
 * decision says otherwise: it needs two vendor secrets and a base URL, which
 * the one-key setup sheet cannot carry. The Grok path is unlisted for the same
 * reason.
 */
export const LISTED_PROVIDER_IDS = ['gemini-live', 'openai-realtime'] as const;

/** The fallback before a panel has pushed its own config. */
export const DEFAULT_PROVIDER_ID: ProviderId = 'gemini-live';

/** True for any id the service can build, listed or not. */
export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

/** True only for the ids the panel may select. */
export function isListedProviderId(value: unknown): value is 'gemini-live' | 'openai-realtime' {
  return typeof value === 'string' && (LISTED_PROVIDER_IDS as readonly string[]).includes(value);
}

const REALTIME_CAPABILITIES: Omit<CallCapabilities, 'inputAudio'> = {
  shape: 'realtime',
  nativeInterruption: true,
  interruptionSignal: 'server-event',
  interruptionLatencyMs: 0,
  turnDetection: 'server',
  backchannelDetection: false,
  ducking: true,
  outputAudio: { encoding: 'pcm16', sampleRate: 24_000 },
  inputTranscription: 'native',
  outputTranscription: 'native',
  toolCalling: true,
  proactivePrompt: true,
  /** UNVERIFIED: the provider's own session ceiling, not measured here. */
  maxSessionMs: 900_000,
  /** Report-only: the service holds one call at a time. */
  maxConcurrentSessions: 1,
};

/**
 * R3 §4.2, verbatim. Values marked unverified carry no promise: a live smoke
 * test is what turns them into fact.
 */
export const PROVIDER_CAPABILITIES: Readonly<Record<ProviderId, CallCapabilities>> = {
  'gemini-live': {
    ...REALTIME_CAPABILITIES,
    inputAudio: { encoding: 'pcm16', sampleRate: 16_000, channels: 1 },
  },
  'openai-realtime': {
    ...REALTIME_CAPABILITIES,
    /** UNVERIFIED: R3 records 24 kHz as LIKELY; confirm with one live call. */
    inputAudio: { encoding: 'pcm16', sampleRate: 24_000, channels: 1 },
    /** UNVERIFIED: same as the input rate until a live call says otherwise. */
    maxSessionMs: 1_800_000,
  },
  composed: {
    shape: 'composed',
    nativeInterruption: false,
    interruptionSignal: 'asr-turn-taken',
    /** R3 estimates 200–1 000 ms; unmeasured, so no number is claimed. */
    interruptionLatencyMs: null,
    turnDetection: 'server-asr',
    backchannelDetection: true,
    ducking: true,
    inputAudio: { encoding: 'pcm16', sampleRate: 16_000, channels: 1 },
    outputAudio: { encoding: 'pcm16', sampleRate: 24_000 },
    inputTranscription: 'from-asr',
    outputTranscription: 'from-text',
    toolCalling: true,
    proactivePrompt: true,
    /** VERIFIED: Fish realtime ASR caps a session at 3 600 s; the TTS socket is reused. */
    maxSessionMs: 3_600_000,
    /** VERIFIED: a composed call holds two of a Starter account's five slots. */
    maxConcurrentSessions: 2,
  },
};

/** Everything a factory may need beyond the config itself. */
export interface ProviderDeps {
  /** Structured log sink; adapters never print to stdout themselves. */
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

export function capabilitiesFor(id: ProviderId): CallCapabilities {
  return PROVIDER_CAPABILITIES[id];
}

/**
 * Builds the adapter for `id`.
 *
 * Wave C wires the three factories here (§9 G10). The stub stays as the
 * `default` arm only: `ProviderId` is a closed union, so it is unreachable
 * from typed code, and a value that somehow arrives from untyped input gets
 * `NOT_IMPLEMENTED` instead of `undefined`.
 *
 * Import cycle note: `composed` and `openai` import `capabilitiesFor` from
 * this module. Both call it inside their factories, never at module scope, so
 * by the time a provider is built every binding is initialised. This module's
 * own top-level `PROVIDER_CAPABILITIES` is a plain object literal with no
 * dependency on the adapter modules, so a cycle cannot leave it `undefined`.
 */
export function createProvider(id: ProviderId, config: CallConfig, deps: ProviderDeps = {}): CallProvider {
  if (config.provider !== id) {
    throw new CallProviderError(`Config names ${config.provider} but the registry was asked for ${id}.`, {
      code: 'INVALID_CONFIG',
      provider: id,
    });
  }
  deps.log?.(`provider ${id} requested with model ${config.model}`);
  switch (id) {
    case 'gemini-live':
      return createGeminiProvider(config, deps);
    case 'openai-realtime':
      return createOpenAIRealtimeProvider(config, deps);
    case 'composed':
      return createComposedProvider(config, deps);
    default:
      return createStubProvider(id as ProviderId);
  }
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

function createStubProvider(id: ProviderId): CallProvider {
  const listeners = new Set<(payload: unknown) => void>();

  const provider: CallProvider = {
    id,
    capabilities: PROVIDER_CAPABILITIES[id],

    async connect(): Promise<void> {
      throw new CallProviderError(`The ${id} adapter is not implemented in this build.`, {
        code: 'NOT_IMPLEMENTED',
        provider: id,
      });
    },

    async close(_reason?: string): Promise<void> {
      listeners.clear();
    },

    updateConfig(_next: Partial<CallConfig>): void {},

    sendAudio(_pcmBase64: string): boolean {
      return false;
    },

    sendText(_text: string, _opts?: { role?: 'user' | 'assistant'; endTurn?: boolean }): boolean {
      return false;
    },

    sendToolResult(_callId: string, _output: Record<string, unknown>): boolean {
      return false;
    },

    interrupt(_reason: 'user-speech' | 'operator'): void {},

    getState(): 'closed' | 'connecting' | 'ready' | 'degraded' {
      return 'closed';
    },

    getUsage(): CallUsage {
      return emptyUsage();
    },

    on<E extends keyof CallEvents>(_event: E, fn: (payload: CallEvents[E]) => void): () => void {
      listeners.add(fn as (payload: unknown) => void);
      return () => {
        listeners.delete(fn as (payload: unknown) => void);
      };
    },
  };

  return provider;
}
