/**
 * The model between speech in and speech out.
 *
 * `OpenAiChatLlm` talks the OpenAI chat-completions wire format, streaming,
 * with the tool declarations the realtime adapters get. It is deliberately a
 * plain `fetch` client: the composed provider is assembled from three HTTP/WS
 * services and the project has no vendor SDK for any of them.
 *
 * Two behaviours matter to the orchestrator:
 *
 *   - a turn is abortable (`LlmTurn.abort`) and has a hard timeout, so a
 *     barge-in can stop paying for tokens immediately;
 *   - tool calls are returned as data, not executed. The orchestrator emits
 *     them, waits for `sendToolResult`, and continues the conversation.
 *
 * Token counts are reported only when the server includes a `usage` chunk, and
 * the request asks for one (`stream_options.include_usage`): the reference
 * endpoint sends no usage for a streaming request otherwise, and a stream of
 * zeros reads as a measurement when it is an absence. An aborted request
 * reports whatever the server had already sent and nothing invented, so a
 * barge-in is not billed as free.
 */
import { CallProviderError } from '../types.js';
import type { CallProviderErrorCode, CallToolDeclaration } from '../types.js';
import { assertEndpoint, redactEndpoint, redactSecrets } from './endpoint.js';

/** One message in the conversation history. Structurally the chat-completions shape. */
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /** Assistant messages only: the calls this message announced. */
  toolCalls?: LlmToolCall[];
  /** Tool messages only: which call this answers. */
  toolCallId?: string;
  /** Tool messages only: the function name, for servers that require it. */
  name?: string;
}

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LlmTurnResult {
  text: string;
  toolCalls: LlmToolCall[];
  usage: LlmUsage;
  finishReason: string | null;
}

/**
 * A request that failed after the server had already reported something. The
 * orchestrator still bills the turn for it: an aborted request cost prompt
 * tokens even though no answer arrived.
 */
export class LlmStreamError extends CallProviderError {
  readonly usage: LlmUsage;

  constructor(
    message: string,
    options: {
      code: CallProviderErrorCode;
      retryable?: boolean;
      status?: number | null;
      cause?: unknown;
    },
    usage: LlmUsage,
  ) {
    super(message, { ...options, provider: 'composed' });
    this.name = 'LlmStreamError';
    this.usage = usage;
  }
}

/** The usage a failed request already accumulated, or `null` when it knows none. */
export function usageOfError(error: unknown): LlmUsage | null {
  return error instanceof LlmStreamError ? error.usage : null;
}

export interface LlmTurnInput {
  messages: LlmMessage[];
  tools: CallToolDeclaration[];
  onTextDelta: (text: string) => void;
}

export interface LlmTurn {
  /** Resolves with the full turn, rejects with `CallProviderError` on abort or failure. */
  readonly done: Promise<LlmTurnResult>;
  abort(): void;
}

export interface LlmEngine {
  startTurn(input: LlmTurnInput): LlmTurn;
}

export type LlmEngineFactory = (options: LlmOptions) => LlmEngine;

export interface LlmOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  /** Wall-clock ceiling for one request; 60 s by default. */
  timeoutMs?: number;
}

export type LlmConfig = {
  baseUrl: string;
  model: string;
  apiKey: string;
  maxTokens?: number;
};

export function createLlmEngine(config: LlmConfig, factory?: LlmEngineFactory): LlmEngine {
  const options: LlmOptions = {
    // Checked before any request and before a proof double can stand in for
    // the real client: an unacceptable base URL is a configuration failure,
    // not something to discover on the first token.
    baseUrl: assertEndpoint(config.baseUrl, { label: 'The chat model base URL', kind: 'http' }),
    apiKey: config.apiKey,
    model: config.model,
    maxTokens: config.maxTokens,
  };
  if (factory) return factory(options);
  return new OpenAiChatLlm(options);
}

/** One streaming chat-completions request, with tool calling. */
export class OpenAiChatLlm implements LlmEngine {
  private readonly options: LlmOptions;

  constructor(options: LlmOptions) {
    // `createLlmEngine` validates too; a direct construction in a test or a
    // future caller gets the same refusal rather than an unvalidated URL.
    this.options = {
      ...options,
      baseUrl: assertEndpoint(options.baseUrl, { label: 'The chat model base URL', kind: 'http' }),
    };
  }

  startTurn(input: LlmTurnInput): LlmTurn {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = this.options.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const done = (async (): Promise<LlmTurnResult> => {
      try {
        return await this.run(input, controller.signal, () => timedOut);
      } finally {
        clearTimeout(timer);
      }
    })();

    return {
      done,
      abort: () => controller.abort(),
    };
  }

  private async run(
    input: LlmTurnInput,
    signal: AbortSignal,
    timedOut: () => boolean,
  ): Promise<LlmTurnResult> {
    const url = `${this.options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const body: Record<string, unknown> = {
      model: this.options.model,
      messages: input.messages.map(toWireMessage),
      stream: true,
      // Without this the reference endpoint sends no `usage` chunk and every
      // turn would report zero tokens as if that were the measurement.
      stream_options: { include_usage: true },
    };
    if (this.options.maxTokens !== undefined) body.max_tokens = this.options.maxTokens;
    if (input.tools.length > 0) {
      body.tools = input.tools.map((tool) => ({ type: 'function', function: tool }));
      body.tool_choice = 'auto';
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
        // A redirect would carry the Authorization header to another origin.
        redirect: 'error',
      });
    } catch (error) {
      throw this.transportError(error, signal, timedOut, { promptTokens: 0, completionTokens: 0 });
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new CallProviderError(
        // The body is not quoted. A gateway that reflects the request's
        // `Authorization` header would put the bearer key into an `error` the
        // panel renders and the service logs, so only a short machine code is
        // kept — never free text.
        redactSecrets(`Chat completion answered HTTP ${response.status}${upstreamCode(detail)}`),
        {
          code: statusToErrorCode(response.status),
          provider: 'composed',
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
        },
      );
    }
    if (!response.body) {
      throw new CallProviderError('Chat completion returned no body to stream.', {
        code: 'UPSTREAM_UNAVAILABLE',
        provider: 'composed',
        retryable: true,
        status: response.status,
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let text = '';
    let finishReason: string | null = null;
    let usage: LlmUsage = { promptTokens: 0, completionTokens: 0 };
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let newline = pending.indexOf('\n');
        while (newline >= 0) {
          const line = pending.slice(0, newline).replace(/\r$/, '');
          pending = pending.slice(newline + 1);
          newline = pending.indexOf('\n');
          const chunk = parseDataLine(line);
          if (chunk === 'done') continue;
          if (chunk === 'ignore') continue;

          if (chunk.usage) {
            usage = {
              promptTokens: numberOrZero(chunk.usage.prompt_tokens),
              completionTokens: numberOrZero(chunk.usage.completion_tokens),
            };
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (!delta) continue;
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            text += delta.content;
            input.onTextDelta(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const part of delta.tool_calls) {
              const index = typeof part.index === 'number' ? part.index : 0;
              const current = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
              if (typeof part.id === 'string' && part.id) current.id = part.id;
              if (typeof part.function?.name === 'string' && part.function.name) current.name += part.function.name;
              if (typeof part.function?.arguments === 'string') current.arguments += part.function.arguments;
              toolCalls.set(index, current);
            }
          }
        }
      }
    } catch (error) {
      throw this.transportError(error, signal, timedOut, usage);
    } finally {
      reader.releaseLock();
    }

    return {
      text,
      toolCalls: [...toolCalls.entries()]
        .sort(([left], [right]) => left - right)
        .map(([index, call]) => ({
          id: call.id || `call-${index}`,
          name: call.name,
          args: parseArguments(call.arguments),
        }))
        .filter((call) => call.name.length > 0),
      usage,
      finishReason,
    };
  }

  private transportError(
    error: unknown,
    signal: AbortSignal,
    timedOut: () => boolean,
    usage: LlmUsage,
  ): CallProviderError {
    if (error instanceof CallProviderError) return error;
    if (signal.aborted) {
      if (timedOut()) {
        return new LlmStreamError(
          'Chat completion exceeded its time limit.',
          {
            code: 'UPSTREAM_UNAVAILABLE',
            retryable: true,
            cause: error,
          },
          usage,
        );
      }
      return new LlmStreamError(
        'Chat completion was aborted.',
        {
          code: 'ABORTED',
          retryable: false,
          cause: error,
        },
        usage,
      );
    }
    return new LlmStreamError(
      // `fetch` quotes the URL in some of its failures, so the text is
      // redacted before it can reach an event or a log.
      redactSecrets(
        redactEndpoint(`Chat completion failed: ${error instanceof Error ? error.message : String(error)}`),
      ),
      {
        code: 'UPSTREAM_UNAVAILABLE',
        retryable: true,
        cause: error,
      },
      usage,
    );
  }
}

interface WireToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface ChatChunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: WireToolCallDelta[] };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** `ignore` for a comment or unrelated SSE line, `done` for `[DONE]`. */
function parseDataLine(line: string): ChatChunk | 'ignore' | 'done' {
  if (!line.startsWith('data:')) return 'ignore';
  const payload = line.slice(5).trim();
  if (!payload) return 'ignore';
  if (payload === '[DONE]') return 'done';
  try {
    const value: unknown = JSON.parse(payload);
    if (typeof value === 'object' && value !== null) return value as ChatChunk;
  } catch {
    // A malformed chunk is skipped; the stream may still finish cleanly.
  }
  return 'ignore';
}

function toWireMessage(message: LlmMessage): Record<string, unknown> {
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) },
      })),
    };
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId ?? '',
      name: message.name ?? '',
      content: message.content ?? '',
    };
  }
  return { role: message.role, content: message.content ?? '' };
}

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return { value };
  } catch {
    return { raw };
  }
}

function statusToErrorCode(
  status: number,
): 'UNAUTHORIZED' | 'PAYMENT_REQUIRED' | 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE' | 'INVALID_CONFIG' | 'UNKNOWN' {
  if (status === 401 || status === 403) return 'UNAUTHORIZED';
  if (status === 402) return 'PAYMENT_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 400 || status === 404 || status === 422) return 'INVALID_CONFIG';
  if (status >= 500) return 'UPSTREAM_UNAVAILABLE';
  return 'UNKNOWN';
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The only part of an upstream error body that may appear in a message: a short
 * machine code such as `invalid_api_key`. Free text, a reflected header and a
 * request dump all stay out, because any of them can carry the bearer key.
 */
function upstreamCode(body: string): string {
  if (!body.trim()) return '';
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null) return '';
    const error = (parsed as { error?: unknown }).error;
    const code =
      typeof error === 'string'
        ? error
        : typeof error === 'object' && error !== null
          ? ((error as { code?: unknown; type?: unknown }).code ?? (error as { type?: unknown }).type)
          : undefined;
    if (typeof code !== 'string') return '';
    const safe = redactSecrets(code).trim();
    // A human sentence is not a code, and a code is not where a key hides.
    if (safe.length === 0 || safe.length > 64 || /\s/.test(safe)) return '';
    return ` (${safe})`;
  } catch {
    return '';
  }
}
