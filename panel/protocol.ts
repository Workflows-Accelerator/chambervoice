/**
 * The panel's typed client for the ChamberVoice service.
 *
 * `serviceRequest` is the frame's only network door: the host proxies it
 * (`sdk/API.md:166`) and injects the bearer itself. The panel therefore never
 * sees, reads or stores a token; it only names a method, a path and a body.
 *
 * Three rules this module exists to enforce, once, for every route:
 *
 *  - A non-200 reply is an `ErrorResponse` and nothing else (§13 R1). It is
 *    parsed into an `ApiError` that carries `code`, `message`, `retryable` and
 *    `field`, so callers branch on `code` and never on the HTTP status (§13 R9:
 *    `401 UNAUTHENTICATED` is fatal, `401 UNAUTHORIZED` is a connect failure).
 *  - A failure to reach the service at all is a `TransportError`, a different
 *    type on purpose: a transport failure may be retried, an `ApiError` may not.
 *  - Nothing here imports `service/**` at runtime. The only imports are types,
 *    plus the three constants `shared/protocol.ts` declares; that file has no
 *    runtime dependency of its own, so the panel bundle stays free of Node.
 */

import type {
  AudioInputRequest,
  AudioInputResponse,
  ControlRequest,
  ControlResponse,
  DownlinkBatch,
  ErrorResponse,
  HealthResponse,
  ServiceErrorCode,
  StatusResponse,
} from '../shared/protocol.js';

/** What `host.serviceRequest` answers: a status and a JSON body, never a stream. */
export interface HttpResult {
  status: number;
  body: string;
}

export interface HttpCall {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string>;
  body?: string;
}

/**
 * The transport seam. In the frame this is `host.serviceRequest`; in the test
 * harness it is a function over a stubbed host.
 */
export type Transport = (call: HttpCall) => Promise<HttpResult>;

/**
 * The service answered, and said no. `code` is the contract's own code: the
 * panel switches on it, never on `status` (§13 R9).
 */
export class ApiError extends Error {
  readonly code: ServiceErrorCode;
  readonly retryable: boolean;
  readonly field: string | undefined;
  readonly status: number;

  constructor(
    code: ServiceErrorCode,
    message: string,
    retryable: boolean,
    status: number,
    field?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryable = retryable;
    this.field = field;
    this.status = status;
  }
}

/**
 * The service was not reached: the host proxy failed (`REQUEST_FAILED`,
 * `SERVICE_FAILED`, `HOST_TIMEOUT`, ...) or answered with a body that is not
 * the contract. Distinct from `ApiError` because a retry can be right here.
 */
export class TransportError extends Error {
  /** The host's own code when it gave one, so a caller can tell a timeout apart. */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'TransportError';
    this.code = code;
  }
}

/** The codes `ErrorResponse.code` may hold, for a body that claims something else. */
function isServiceErrorCode(value: unknown): value is ServiceErrorCode {
  return typeof value === 'string' && value.length > 0;
}

function parseErrorBody(status: number, body: string): ApiError {
  let parsed: unknown;
  try {
    parsed = body ? JSON.parse(body) : null;
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === 'object') {
    const candidate = parsed as Partial<ErrorResponse> & { error?: unknown };
    if (isServiceErrorCode(candidate.code)) {
      return new ApiError(
        candidate.code,
        typeof candidate.message === 'string' ? candidate.message : '',
        candidate.retryable === true,
        status,
        typeof candidate.field === 'string' ? candidate.field : undefined,
      );
    }
    // A v1 body (`{error: 'Not found'}`) is not the contract. Report it as the
    // service's own fault instead of pretending the panel understands it.
    if (typeof candidate.error === 'string') {
      return new ApiError('INTERNAL', candidate.error, false, status);
    }
  }
  return new ApiError('INTERNAL', `ChamberVoice sent an unexpected answer (HTTP ${status}).`, false, status);
}

/** A 200 body that is not JSON is a broken service, not a broken call. */
function parseOkBody<T>(path: string, body: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new TransportError('BAD_RESPONSE', `The service sent an unreadable reply to ${path}.`);
  }
}

/**
 * The panel's view of the service. One method per contract route; the wrapper
 * does the envelope work so a caller never sees a status code.
 */
export class PanelApi {
  private readonly transport: Transport;
  /** §13.2 G13: this window's id, mirrored into the query of the three routes. */
  private panelId = '';

  constructor(transport: Transport) {
    this.transport = transport;
  }

  /**
   * §13.2 G13. The SDK's `service-request` envelope carries no headers
   * (`sdk/dist/protocol.js:387-392`), so identity travels as `query.panel`.
   * The service reads it as the caller id and supersedes by comparison.
   */
  setPanelId(panelId: string): void {
    this.panelId = panelId;
  }

  /** The identity query merged into a route's own query. */
  private identify(query?: Record<string, string>): Record<string, string> {
    return { ...(query ?? {}), panel: this.panelId };
  }

  private async call(call: HttpCall): Promise<HttpResult> {
    try {
      return await this.transport(call);
    } catch (err) {
      const code =
        typeof (err as { code?: unknown })?.code === 'string'
          ? ((err as { code: string }).code)
          : 'REQUEST_FAILED';
      const message = (err as { message?: string })?.message || 'The service did not answer.';
      throw new TransportError(code, message);
    }
  }

  private async request<T>(call: HttpCall): Promise<T> {
    const result = await this.call(call);
    if (result.status === 200) return parseOkBody<T>(call.path, result.body);
    throw parseErrorBody(result.status, result.body);
  }

  /**
   * §4.1. Readiness only: no provider, no settings, no allocation. Not used to
   * poll. The panel reads it once before attach as its scope-enforcement proof;
   * a 200 whose `scopeConfirmation` is absent or different is a service too old
   * to enforce a per-call boundary.
   */
  health(): Promise<HealthResponse> {
    return this.request({ method: 'GET', path: '/health' });
  }

  /**
   * §4.2. The one state read on open.
   *
   * Carries the window id: the service answers with *this* window's call, never
   * a neighbour's. The read itself renews nothing — presence is renewed by the
   * routes the panel actually uses continuously.
   */
  status(): Promise<StatusResponse> {
    return this.request({ method: 'GET', path: '/status', query: this.identify() });
  }

  /**
   * §4.4. The single downlink stream. One call at a time, always, and it is the
   * only route that consumes the queue.
   */
  events(since: number, timeoutMs: number): Promise<DownlinkBatch> {
    return this.request({
      method: 'GET',
      path: '/audio/events',
      query: this.identify({ since: String(since), wait: 'true', timeout: String(timeoutMs) }),
    });
  }

  /** §4.5. One route, nine actions; the reply's `action` narrows the type. */
  control<T extends ControlRequest>(request: T): Promise<Extract<ControlResponse, { action: T['action'] }>> {
    return this.request({
      method: 'POST',
      path: '/control',
      query: this.identify(),
      body: JSON.stringify(request),
    });
  }

  /** §4.3. Uplink audio. The reply never carries events (§7.4). */
  audioInput(request: AudioInputRequest): Promise<AudioInputResponse> {
    return this.request({
      method: 'POST',
      path: '/audio/input',
      query: this.identify(),
      body: JSON.stringify(request),
    });
  }
}
