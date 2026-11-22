/**
 * The service's only way back into OpenChamber.
 *
 * Thin wrapper over `createServiceHost({ env: process.env })`: same method
 * names, so there is no second vocabulary to learn, plus
 *
 *   - one place to turn the host's refusals into a typed `HostError`,
 *   - a shape check on every answer, so a host that returns nothing is an
 *     error rather than a silent `undefined` reaching the call state machine,
 *   - a single `close()` that makes every later call fail loudly.
 *
 * No password, no cookie, no session poll, no HTTP client of our own: the
 * SDK owns the callback, and OpenChamber decides each call from the catalog
 * at the moment it arrives.
 */
import { createServiceHost } from '@openchamber/sdk';
import type {
  JsonValue,
  ServiceAnswered,
  ServiceFormValues,
  ServiceHost,
  ServicePermissionAnswer,
  ServiceSessionReply,
  ServiceSessionSent,
  ServiceSessionStart,
  ServiceSessionStarted,
  ServiceSessionStatus,
  ServiceSessionStopped,
} from '@openchamber/sdk';

/** The service environment: the host fills it when it spawns us. */
export type ServiceHostEnv = Record<string, string | undefined>;

/** Codes this wrapper adds to the host's own. */
export type HostErrorCode = string;

/**
 * Every failure out of this module. `code` is the host's own code when it
 * gave one (`HOST_UNAVAILABLE`, `NOT_GRANTED`, `PAUSED`, …), or one of ours:
 * `HOST_CLOSED` after `close()`, `HOST_BAD_RESPONSE` for an answer that was
 * not the declared shape.
 */
export class HostError extends Error {
  readonly code: HostErrorCode;
  readonly status: number;

  constructor(message: string, code: HostErrorCode, status = 0, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'HostError';
    this.code = code;
    this.status = status;
  }
}

export interface ServiceSessions {
  start: (input: ServiceSessionStart) => Promise<ServiceSessionStarted>;
  send: (sessionId: string, prompt: string) => Promise<ServiceSessionSent>;
  /** Sends the session's last message again, for a turn that failed. */
  retry: (sessionId: string) => Promise<ServiceSessionSent>;
  status: (sessionId: string) => Promise<ServiceSessionStatus>;
  /** The agent's last answer, `null` before it gave one. Needs `sessionControl.content`. */
  lastReply: (sessionId: string) => Promise<ServiceSessionReply>;
  /** Stops the turn the session is running, as the stop button does. */
  stop: (sessionId: string) => Promise<ServiceSessionStopped>;
  answerPermission: (
    sessionId: string,
    requestId: string,
    answer: ServicePermissionAnswer,
  ) => Promise<ServiceAnswered>;
  answerForm: (
    sessionId: string,
    formId: string,
    values: ServiceFormValues | null,
    message?: string,
  ) => Promise<ServiceAnswered>;
}

export interface Host {
  sessions: ServiceSessions;
  /** Adds to what agents read under `directory`, or everywhere with `null`. Empty text removes it. */
  setInstructions: (directory: string | null, text: string) => Promise<{ saved: true }>;
  /** Pushes `data` to this extension's open frames, heard as `host.onServiceEvent`. */
  emit: (topic: string, data?: JsonValue) => Promise<{ delivered: true }>;
  /** Shows `message` on the extension's card until cleared with `null`. */
  needsConfiguration: (message: string | null) => Promise<{ saved: true }>;
  /** Makes every later call throw `HOST_CLOSED`. Safe twice. */
  close: () => void;
  readonly closed: boolean;
}

export interface HostOptions {
  /** Defaults to `process.env`. */
  env?: ServiceHostEnv;
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

/**
 * Builds the wrapper. It never throws: an environment without
 * `OPENCHAMBER_HOST_CALLBACK_URL`/`OPENCHAMBER_SERVICE_TOKEN` is fine until
 * the first call, which then answers `HOST_UNAVAILABLE`.
 */
export function createHost(options: HostOptions = {}): Host {
  const inner: ServiceHost = createServiceHost({ env: options.env ?? process.env });
  const log = options.log;
  let closed = false;

  const guard = (): void => {
    if (closed) {
      throw new HostError('The service host wrapper was closed.', 'HOST_CLOSED', 0);
    }
  };

  const call = async <T>(method: string, run: () => Promise<T>, expect: (value: unknown) => value is T): Promise<T> => {
    guard();
    let value: T;
    try {
      value = await run();
    } catch (error) {
      throw toHostError(method, error);
    }
    if (!expect(value)) {
      throw new HostError(`OpenChamber answered ${method} with an unexpected shape.`, 'HOST_BAD_RESPONSE', 0);
    }
    return value;
  };

  return {
    sessions: {
      start: (input) =>
        call(
          'sessions.start',
          () => inner.sessions.start(input),
          (value): value is ServiceSessionStarted => isRecord(value) && typeof value.sessionId === 'string',
        ),
      send: (sessionId, prompt) =>
        call(
          'sessions.send',
          () => inner.sessions.send(sessionId, prompt),
          (value): value is ServiceSessionSent => isRecord(value) && value.sent === true,
        ),
      retry: (sessionId) =>
        call(
          'sessions.retry',
          () => inner.sessions.retry(sessionId),
          (value): value is ServiceSessionSent => isRecord(value) && value.sent === true,
        ),
      status: (sessionId) =>
        call(
          'sessions.status',
          () => inner.sessions.status(sessionId),
          (value): value is ServiceSessionStatus =>
            isRecord(value) && (value.status === 'idle' || value.status === 'busy' || value.status === 'waiting'),
        ),
      lastReply: (sessionId) =>
        call(
          'sessions.lastReply',
          () => inner.sessions.lastReply(sessionId),
          (value): value is ServiceSessionReply =>
            isRecord(value) && (value.reply === null || typeof value.reply === 'string'),
        ),
      stop: (sessionId) =>
        call(
          'sessions.stop',
          () => inner.sessions.stop(sessionId),
          (value): value is ServiceSessionStopped => isRecord(value) && typeof value.stopped === 'boolean',
        ),
      answerPermission: (sessionId, requestId, answer) =>
        call(
          'sessions.answerPermission',
          () => inner.sessions.answerPermission(sessionId, requestId, answer),
          (value): value is ServiceAnswered => isRecord(value) && value.answered === true,
        ),
      answerForm: (sessionId, formId, values, message) =>
        call(
          'sessions.answerForm',
          () => inner.sessions.answerForm(sessionId, formId, values, message),
          (value): value is ServiceAnswered => isRecord(value) && value.answered === true,
        ),
    },

    setInstructions: (directory, text) =>
      call(
        'instructions.set',
        () => inner.setInstructions(directory, text),
        (value): value is { saved: true } => isRecord(value) && value.saved === true,
      ),

    emit: (topic, data) =>
      call(
        'panels.emit',
        () => inner.emit(topic, data),
        (value): value is { delivered: true } => isRecord(value) && value.delivered === true,
      ),

    needsConfiguration: (message) =>
      call(
        'status.set',
        () => inner.needsConfiguration(message),
        (value): value is { saved: true } => isRecord(value) && value.saved === true,
      ),

    close: () => {
      closed = true;
      log?.('service host wrapper closed', {});
    },

    get closed(): boolean {
      return closed;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * `ServiceHostError` is not imported as a value: a structural check keeps this
 * wrapper working when the SDK is deduped into a different module instance
 * (bundled here, resolved there).
 */
function toHostError(method: string, error: unknown): HostError {
  if (error instanceof HostError) return error;
  if (isRecord(error) && typeof error.message === 'string') {
    const code = typeof error.code === 'string' ? error.code : 'HOST_UNAVAILABLE';
    const status = typeof error.status === 'number' ? error.status : 0;
    return new HostError(error.message, code, status, error);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new HostError(`OpenChamber did not answer ${method}: ${message}`, 'HOST_UNAVAILABLE', 0, error);
}
