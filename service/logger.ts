import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Where OpenChamber keeps its data, so this module can put `logs/chambervoice`
 * beside it.
 *
 * This used to live in `config.ts`, which also read guest storage. The storage
 * reading is gone (the panel owns its storage); the directory lookup stayed
 * here because the log writer is its only remaining consumer.
 */
export function resolveDataDir(): string {
  if (process.env.OPENCHAMBER_DATA_DIR) {
    return process.env.OPENCHAMBER_DATA_DIR;
  }
  const workspaceData = path.join(process.cwd(), '.openchamber-data');
  if (fs.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = '/workspace/.openchamber-data';
  if (fs.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path.join(os.homedir(), '.openchamber');
}

/**
 * Rotating diagnostic log for ChamberVoice.
 *
 * The host keeps only the last 2000 characters of a guest service's stdout in
 * memory and never writes it to disk, so a call that misbehaved five minutes
 * ago leaves no evidence at all. That is why a mobile call could hang on a
 * tool and nobody could say why afterwards.
 *
 * Everything here is bounded on purpose. The log lives on a server that also
 * holds worktrees and model caches, so it must never be the thing that fills
 * the disk: each file is capped, the number of files is capped, and the oldest
 * file is deleted rather than kept "just in case".
 */

/** One log file may reach this size before the writer rolls to a new one. */
export const LOG_MAX_BYTES = 1024 * 1024;

/** How many files are retained, current file included. Total cap is the product. */
export const LOG_MAX_FILES = 5;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Keys whose values must never reach disk.
 *
 * The log is meant to be pasted into a chat or read by an agent while
 * debugging, so a Gemini key or a session token landing in it would be a leak
 * with a long tail. Matching is on the key name, not the value, because a
 * secret is not recognisable by shape once it is in a nested payload.
 */
const REDACTED_KEY = /(api[-_]?key|token|secret|password|authorization|bearer|cookie)/i;

/** Keys for LLM token metrics that must NOT be redacted. */
const TOKEN_METRIC_KEY = /(tokens?count|tokens?details|prompttokens|candidatestokens|thoughtstokens|totaltokens|inputtexttokens|inputaudiotokens|inputimagetokens|outputtexttokens|outputaudiotokens|savedtokens|tokensbefore|tokensafter)/i;

/** Marker written in place of a redacted value. */
export const REDACTED = '[redacted]';

/**
 * Fields carrying raw media. Audio is base64 PCM at 16kHz: a single minute of
 * conversation is megabytes of meaningless text, which would blow the whole
 * retention budget in one call and tell us nothing we cannot learn from a
 * byte count.
 */
const MEDIA_KEY = /^(pcmbase64|audiochunks?|data|audio)$/i;

const MAX_STRING = 600;
const MAX_ARRAY = 20;
const MAX_DEPTH = 4;

/**
 * Make a payload safe and small enough to write.
 *
 * Returns a new structure; the caller's object is never mutated, because a
 * logger that edits what it is handed would corrupt the very state it is
 * supposed to observe.
 */
export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...[+${value.length - MAX_STRING} chars]` : value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;

  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack?.split('\n').slice(0, 4).join('\n') };
  }

  if (depth >= MAX_DEPTH) return '[depth-limit]';

  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_ARRAY).map((entry) => sanitizeLogValue(entry, depth + 1));
    if (value.length > MAX_ARRAY) head.push(`[+${value.length - MAX_ARRAY} more]`);
    return head;
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEY.test(key) && !TOKEN_METRIC_KEY.test(key)) {
        out[key] = REDACTED;
        continue;
      }
      if (MEDIA_KEY.test(key)) {
        // Size is the only useful signal here, and it is the one that answers
        // "was audio actually flowing?" during a silent call.
        if (typeof entry === 'string') out[key] = `[${entry.length} b64 chars]`;
        else if (Array.isArray(entry)) out[key] = `[${entry.length} chunks]`;
        else out[key] = '[media]';
        continue;
      }
      const cleaned = sanitizeLogValue(entry, depth + 1);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }

  return String(value);
}

export interface LoggerOptions {
  /** Directory the files live in. Defaults to the OpenChamber data directory. */
  dir?: string;
  /** Lowest level written. Anything below is dropped before formatting. */
  level?: LogLevel;
  maxBytes?: number;
  maxFiles?: number;
  /** Injected for tests; the real clock otherwise. */
  now?: () => number;
}

/**
 * Append-only writer with size-based rotation.
 *
 * Writes are synchronous and best-effort: a call must never fail, stall, or
 * lose audio because the disk is full or read-only. Every failure path here
 * degrades to silence rather than throwing into the audio pipeline.
 */
export class ChamberVoiceLogger {
  private dir: string;
  private file: string;
  private level: LogLevel;
  private maxBytes: number;
  private maxFiles: number;
  private now: () => number;
  private size = 0;
  private disabled = false;

  constructor(options: LoggerOptions = {}) {
    this.dir = options.dir ?? path.join(resolveDataDir(), 'logs', 'chambervoice');
    this.level = options.level ?? 'info';
    this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
    this.maxFiles = Math.max(1, options.maxFiles ?? LOG_MAX_FILES);
    this.now = options.now ?? Date.now;
    this.file = path.join(this.dir, 'chambervoice.log');

    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.size = fs.existsSync(this.file) ? fs.statSync(this.file).size : 0;
    } catch {
      // No writable location: the service still runs, it just keeps no record.
      this.disabled = true;
    }
  }

  public getFilePath(): string {
    return this.file;
  }

  public isEnabled(): boolean {
    return !this.disabled;
  }

  public setLevel(level: LogLevel): void {
    this.level = level;
  }

  /**
   * Roll `chambervoice.log` to `.1`, `.1` to `.2`, and drop whatever falls off
   * the end. Oldest is deleted first so the total footprint stays bounded at
   * maxBytes * maxFiles no matter how long a call runs.
   */
  private rotate(): void {
    try {
      const oldest = `${this.file}.${this.maxFiles - 1}`;
      if (fs.existsSync(oldest)) fs.unlinkSync(oldest);

      for (let index = this.maxFiles - 2; index >= 0; index--) {
        const from = index === 0 ? this.file : `${this.file}.${index}`;
        const to = `${this.file}.${index + 1}`;
        if (fs.existsSync(from)) fs.renameSync(from, to);
      }
      this.size = 0;
    } catch {
      // A failed rotation must not stop logging; the file simply grows past
      // the soft cap until the next successful attempt.
    }
  }

  public write(level: LogLevel, event: string, payload?: Record<string, unknown>): void {
    if (this.disabled) return;
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;

    let line: string;
    try {
      const record: Record<string, unknown> = {
        ts: new Date(this.now()).toISOString(),
        level,
        event,
      };
      if (payload && Object.keys(payload).length > 0) {
        record.data = sanitizeLogValue(payload);
      }
      line = `${JSON.stringify(record)}\n`;
    } catch {
      // An unserialisable payload (a cycle, a proxy) is still worth a line:
      // knowing the event fired matters more than its arguments.
      line = `${JSON.stringify({ ts: new Date(this.now()).toISOString(), level, event, data: '[unserializable]' })}\n`;
    }

    const bytes = Buffer.byteLength(line);
    if (this.size + bytes > this.maxBytes) this.rotate();

    try {
      fs.appendFileSync(this.file, line);
      this.size += bytes;
    } catch {
      this.disabled = true;
    }
  }

  public debug(event: string, payload?: Record<string, unknown>): void {
    this.write('debug', event, payload);
  }

  public info(event: string, payload?: Record<string, unknown>): void {
    this.write('info', event, payload);
  }

  public warn(event: string, payload?: Record<string, unknown>): void {
    this.write('warn', event, payload);
  }

  public error(event: string, payload?: Record<string, unknown>): void {
    this.write('error', event, payload);
  }

  /** Files currently on disk, newest first. Used by the diagnostics endpoint. */
  public listFiles(): Array<{ name: string; bytes: number }> {
    if (this.disabled) return [];
    try {
      return fs
        .readdirSync(this.dir)
        .filter((name) => name.startsWith('chambervoice.log'))
        .map((name) => {
          let bytes = 0;
          try {
            bytes = fs.statSync(path.join(this.dir, name)).size;
          } catch {
            bytes = 0;
          }
          return { name, bytes };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  /**
   * Last `limit` lines across the rotation, oldest first.
   *
   * Reads the current file and walks back through older ones only while more
   * lines are still needed, so asking for a handful never loads the full cap
   * into memory.
   */
  public tail(limit = 200): string[] {
    if (this.disabled) return [];
    const lines: string[] = [];
    for (let index = 0; index < this.maxFiles && lines.length < limit; index++) {
      const target = index === 0 ? this.file : `${this.file}.${index}`;
      try {
        if (!fs.existsSync(target)) continue;
        const contents = fs.readFileSync(target, 'utf8').split('\n').filter(Boolean);
        lines.unshift(...contents.slice(Math.max(0, contents.length - (limit - lines.length))));
      } catch {
        // A file that cannot be read is skipped; the rest still return.
      }
    }
    return lines.slice(-limit);
  }
}

/**
 * Process-wide logger.
 *
 * The service is one process per extension, and every module that needs to
 * record something needs the same rotation state, so a single shared instance
 * is the correct shape. Created lazily so importing this module in a test does
 * not create directories as a side effect.
 */
let shared: ChamberVoiceLogger | null = null;

/**
 * True when this process is a test run.
 *
 * A test that constructs a server without redirecting the logger would
 * otherwise append synthetic events to the real call log, which is the one
 * file someone reads to find out what went wrong during an actual call.
 * Detection is here rather than in each test because the damage is caused by
 * omission, and a rule that has to be remembered in every new test file is a
 * rule that will eventually be missed.
 */
const isTestRun = (): boolean =>
  // Set by the node:test runner in every child it spawns. The --test flag
  // itself is not visible here: the runner executes each file as a plain
  // child process, so checking argv for it silently never matches.
  Boolean(process.env.NODE_TEST_CONTEXT)
  || process.env.NODE_ENV === 'test'
  || process.env.CHAMBERVOICE_TEST === '1'
  || process.argv.some((arg) => arg === '--test')
  || (process.argv[1]?.endsWith('.test.js') ?? false);

export function getLogger(): ChamberVoiceLogger {
  if (!shared) {
    shared = isTestRun()
      ? new ChamberVoiceLogger({ dir: path.join(os.tmpdir(), 'chambervoice-test-logs') })
      : new ChamberVoiceLogger();
  }
  return shared;
}

/** Replace the shared logger. Tests use this to redirect writes to a temp dir. */
export function setLogger(logger: ChamberVoiceLogger | null): void {
  shared = logger;
}
