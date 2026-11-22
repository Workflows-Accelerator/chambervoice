/**
 * The panel's microphone path: host capture, resampling and the uplink queue.
 *
 * Two facts this file is built around, both from the frozen contract:
 *
 *  - `openMicrophone()` takes no rate argument (`sdk/dist/microphone.d.ts`), so
 *    the frame captures at its own `AudioContext` rate and resamples to the
 *    provider's declared input rate (§7.1, §10 R5/D-B). That rate is not known
 *    until the `connect` reply, so capture is opened first and starts posting
 *    only afterwards.
 *  - One request in flight, a six-second queue, drop-oldest only past that
 *    ceiling (§7.6). A second POST while one is pending reorders audio; the
 *    queue is what makes out-of-order delivery impossible by construction.
 *    The ceiling is recovery capacity for a stalled request, not added
 *    steady-state latency: healthy chunks still leave every 200 ms.
 *
 * What this file deliberately does not do: run a local RMS VAD to silence a
 * reply. §6.1's trigger cannot establish which reply the person is talking
 * over. A reply the player already holds may be the answer to quieter speech in
 * the same utterance that only crossed the threshold now, so a local volume
 * edge is as likely to cut the answer to the current question as an older
 * reply. An automatic Stop is therefore the provider's own named interruption
 * (`interrupted {source:'provider', turnId}`) or an explicit Stop press; the
 * capture path only forwards audio.
 *
 * `downsample()` and `toBase64Pcm16()` are copied verbatim from
 * `live/audio.ts:93-129`, with the target rate passed in instead of the
 * module-level `TARGET_RATE` constant.
 */

import { ApiError, TransportError } from './protocol.js';
import type { AudioInputRequest, AudioInputResponse } from '../shared/protocol.js';

/** Why the service refused an uplink chunk (§4.3). */
type UplinkRefusalReason = NonNullable<AudioInputResponse['reason']>;

/** §7.1: one wire chunk is 200 ms of audio. */
export const UPLINK_CHUNK_MS = 200;

/**
 * §7.6: six seconds of recovery capacity for one stalled request. This is not
 * added steady-state latency — a healthy uplink still posts one 200 ms chunk
 * every 200 ms. Drop-oldest starts only past this ceiling.
 */
export const UPLINK_QUEUE_MS = 6_000;
export const UPLINK_QUEUE_SLOTS = Math.ceil(UPLINK_QUEUE_MS / UPLINK_CHUNK_MS);

/** The queue is growing, though no audio has been lost yet (§8.3). */
export const UPLINK_SLOW_QUEUE_SLOTS = 3;

/** One retryable failure gets three attempts in total: 250 ms, then 500 ms. */
export const UPLINK_MAX_ATTEMPTS = 3;
export const UPLINK_RETRY_BACKOFF_MS = [250, 500] as const;

// ---------- conversion (live/audio.ts:93-129) ----------

/** Box-average resample to `targetRate`. Equal rates are a pass-through. */
export function downsample(buffer: Float32Array, inputRate: number, targetRate: number): Float32Array {
  if (inputRate === targetRate) return buffer;
  const ratio = inputRate / targetRate;
  const length = Math.round(buffer.length / ratio);
  const result = new Float32Array(length);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < length) {
    const nextOffset = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
    offsetResult++;
    offsetBuffer = nextOffset;
  }
  return result;
}

/** Signed 16-bit little-endian mono, base64. */
export function toBase64Pcm16(floats: Float32Array): string {
  const pcm = new Int16Array(floats.length);
  for (let i = 0; i < floats.length; i++) {
    const s = Math.max(-1, Math.min(1, floats[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  const len = bytes.length;
  for (let j = 0; j < len; j += 1024) {
    const sub = bytes.subarray(j, Math.min(j + 1024, len));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/** Root mean square of one capture frame; the level orb uses it. */
export function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

// ---------- the uplink queue ----------

export interface UplinkChunk {
  /** Assigned when the chunk enters the queue, never reassigned on retry (§7.2). */
  seq: number;
  pcmBase64: string;
  samples: number;
  final: boolean;
}

export interface UplinkQueueStats {
  /** Chunks dropped by drop-oldest or a failed second attempt. */
  dropped: number;
  /** Chunks the service accepted. */
  accepted: number;
  /** Largest number of chunks ever waiting behind the in-flight one. */
  peakQueued: number;
}

export interface UplinkQueueDeps {
  /** One POST. Throws `ApiError` or `TransportError`; the queue classifies. */
  send: (chunk: UplinkChunk) => Promise<AudioInputResponse>;
  maxQueued?: number;
  /**
   * The queue is growing but nothing has been dropped yet (§8.3). Fired once
   * per growth episode; re-armed when the queue drains below the threshold.
   */
  onOverflow?: () => void;
  /**
   * Drop-oldest fired: `count` chunks and `ms` of audio were discarded in one
   * synchronous overflow burst. One call per burst, never one per chunk.
   */
  onDropped?: (count: number, ms: number) => void;
  /** The growth episode is over: the queue drained completely. */
  onRecovered?: () => void;
  /** A chunk was lost on the wire after all retries; the service will see a gap. */
  onLost?: (chunk: UplinkChunk) => void;
  /** Our own sizing or framing was refused (§13.2 F2): a bug, not a user error. */
  onBug?: (chunk: UplinkChunk, err: unknown) => void;
  onGap?: (missing: number) => void;
  onRefused?: (reason: UplinkRefusalReason) => void;
  /** A real `401 UNAUTHENTICATED`: the bearer is gone and the call is over. */
  onFatal?: (err: unknown) => void;
  /** `409 SUPERSEDED`: another window owns the call. Not an authentication failure. */
  onSuperseded?: (err: unknown) => void;
  /** How long the audio in one chunk lasts; injected so a test can measure it. */
  chunkDurationMs?: (chunk: UplinkChunk) => number;
  /** Retry backoff, injected so tests never sleep. */
  wait?: (ms: number) => Promise<void>;
}

/**
 * §7.2/§7.3/§7.6, in one object.
 *
 * A retryable failure retries the same `seq` up to three attempts, with a
 * short backoff (250 ms, then 500 ms) — the service recognises the duplicate
 * and does not feed the provider twice. A 401 `UNAUTHENTICATED` is fatal: the
 * bearer is gone and no retry can help (§13 R9). A 400 or a 413 is a panel bug
 * (`AUDIO_FORMAT`, `FRAME_TOO_LARGE`, §13.1 F2): the chunk is dropped and
 * logged, the call keeps running, and no retry prompt is put in front of the
 * user.
 */
export class UplinkQueue {
  private readonly deps: UplinkQueueDeps;
  private readonly maxQueued: number;
  private readonly slowQueued: number;
  private readonly queue: UplinkChunk[] = [];
  private nextSeq = 0;
  private inFlight = false;
  private finished = false;
  private aborted = false;
  private slow = false;
  private dropScheduled = false;
  private burstDropped = 0;
  private burstDroppedMs = 0;
  private stats: UplinkQueueStats = { dropped: 0, accepted: 0, peakQueued: 0 };

  constructor(deps: UplinkQueueDeps) {
    this.deps = deps;
    this.maxQueued = deps.maxQueued ?? UPLINK_QUEUE_SLOTS;
    this.slowQueued = Math.max(1, Math.min(UPLINK_SLOW_QUEUE_SLOTS, this.maxQueued));
  }

  /** Chunks waiting behind the in-flight one. */
  get queued(): number {
    return this.queue.length;
  }

  get busy(): boolean {
    return this.inFlight;
  }

  get snapshot(): UplinkQueueStats {
    return { ...this.stats };
  }

  /** Queue the remainder of the call. Nothing is accepted after this until reset. */
  finish(): void {
    this.finished = true;
  }

  /** A new call reuses the object but starts at `seq` 0 again. */
  reset(): void {
    this.queue.length = 0;
    this.nextSeq = 0;
    this.inFlight = false;
    this.finished = false;
    this.aborted = false;
    this.slow = false;
    this.burstDropped = 0;
    this.burstDroppedMs = 0;
    this.stats = { dropped: 0, accepted: 0, peakQueued: 0 };
  }

  /**
   * Enqueue one chunk. Returns its `seq`, or null when the queue is closed.
   * Drop-oldest happens here, so the `seq` the next accepted chunk carries
   * jumps by exactly the number of dropped chunks and the service reports it.
   */
  push(pcmBase64: string, samples: number, final = false): UplinkChunk | null {
    if (this.finished) return null;

    const chunk: UplinkChunk = { seq: this.nextSeq++, pcmBase64, samples, final };

    if (this.queue.length >= this.maxQueued) {
      const dropped = this.queue.shift();
      if (dropped) this.recordDrop(dropped);
    }

    this.queue.push(chunk);
    if (this.queue.length > this.stats.peakQueued) this.stats.peakQueued = this.queue.length;
    if (!this.slow && this.queue.length >= this.slowQueued) {
      this.slow = true;
      this.deps.onOverflow?.();
    }
    void this.pump();
    return chunk;
  }

  /**
   * Wait until nothing is in flight and the queue is empty.
   *
   * Bounded on purpose: `stop()` must release the microphone on every path
   * (§7.1), so a POST that never answers delays the teardown by at most
   * `timeoutMs` instead of holding the device open forever.
   */
  async drain(timeoutMs = 2_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.inFlight || this.queue.length > 0) {
      if (this.aborted) return false;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return true;
  }

  /**
   * §13.2 G12: give up on the queue. Nothing queued is sent, nothing in flight
   * is retried, and a chunk that finishes after teardown is not reported as a
   * failure — a slow uplink on Stop is not an authentication problem.
   */
  abort(): void {
    this.aborted = true;
    this.finished = true;
    this.queue.length = 0;
    // A burst counted just before teardown is still real loss. Reporting it
    // here, rather than dropping the pending microtask, means Stop cannot hide
    // audio the person already lost.
    this.flushDrops();
  }

  /**
   * Report queued audio that will never be sent, then leave it to `abort()`.
   * `flush()` calls this when the uplink does not drain before teardown, so the
   * tail is named instead of vanishing with the queue.
   */
  reportPending(): void {
    const pending = this.queue.splice(0, this.queue.length);
    for (const chunk of pending) this.recordDrop(chunk);
    this.flushDrops();
  }

  /**
   * Count one lost chunk and report the overflow once per synchronous burst.
   *
   * Drops inside one `push` loop (or one refused `record`) land in the same
   * microtask, so the caller sees `onDropped(count, ms)` once with the total,
   * never one call per chunk.
   */
  private recordDrop(chunk: UplinkChunk): void {
    this.stats.dropped += 1;
    this.burstDropped += 1;
    this.burstDroppedMs += this.chunkMs(chunk);
    if (this.dropScheduled) return;
    this.dropScheduled = true;
    void Promise.resolve().then(() => this.flushDrops());
  }

  private flushDrops(): void {
    this.dropScheduled = false;
    const count = this.burstDropped;
    const ms = this.burstDroppedMs;
    this.burstDropped = 0;
    this.burstDroppedMs = 0;
    if (count > 0) this.deps.onDropped?.(count, ms);
  }

  private chunkMs(chunk: UplinkChunk): number {
    if (this.deps.chunkDurationMs) return this.deps.chunkDurationMs(chunk);
    return chunk.samples > 0 ? UPLINK_CHUNK_MS : 0;
  }

  private async pump(): Promise<void> {
    if (this.inFlight || this.aborted) return;
    const chunk = this.queue.shift();
    if (!chunk) return;

    // Re-arm the growth warning only after the queue has fully drained: one
    // congestion episode is one sentence, not one per chunk.
    if (this.queue.length === 0 && this.slow) {
      this.slow = false;
      this.deps.onRecovered?.();
    }
    this.inFlight = true;
    try {
      await this.deliver(chunk);
    } finally {
      this.inFlight = false;
      if (this.queue.length > 0 && !this.aborted) void this.pump();
    }
  }

  private async deliver(chunk: UplinkChunk): Promise<void> {
    let attempt = 0;
    for (;;) {
      if (this.aborted) return;
      attempt += 1;
      try {
        const result = await this.deps.send(chunk);
        if (this.aborted) return;
        this.record(chunk, result);
        return;
      } catch (err) {
        if (this.aborted) return;
        // §13.2 G12: only a real 401 is fatal. `NO_CALL` means the call closed
        // underneath us (the teardown path) and the chunk is simply gone;
        // `SUPERSEDED` has its own terminal path, not the auth one.
        if (this.isAuthFailure(err)) {
          this.stats.dropped += 1;
          this.deps.onFatal?.(err);
          return;
        }
        if (this.isSuperseded(err)) {
          this.stats.dropped += 1;
          // §R4: the service refused this chunk because another window holds the
          // call. The rest of the queue describes the same call, so nothing else
          // is posted: one refusal is the whole signal, not one per queued chunk.
          this.abort();
          this.deps.onSuperseded?.(err);
          return;
        }
        if (this.isNoCall(err)) {
          this.stats.dropped += 1;
          return;
        }
        // §13.1 F2: a 400/413 is our own framing being refused. Log it, drop
        // the chunk, and leave the call running — there is nothing to retry.
        if (this.isBug(err)) {
          this.stats.dropped += 1;
          this.deps.onBug?.(chunk, err);
          return;
        }
        if (attempt < UPLINK_MAX_ATTEMPTS && this.isRetryable(err)) {
          const backoff = UPLINK_RETRY_BACKOFF_MS[attempt - 1] ?? 0;
          await this.wait(backoff);
          if (this.aborted) return;
          continue;
        }
        this.stats.dropped += 1;
        this.deps.onLost?.(chunk);
        return;
      }
    }
  }

  private record(chunk: UplinkChunk, result: AudioInputResponse): void {
    if (result.accepted) {
      this.stats.accepted += 1;
      if (typeof result.gap === 'number' && result.gap > 0) this.deps.onGap?.(result.gap);
      return;
    }

    const reason = result.reason ?? 'not-ready';
    // §13 R14: a chunk refused because the gate is closed does not advance the
    // service's counter. Re-use its seq when it is still the newest number, so
    // one gate race cannot manufacture a gap on the next accepted chunk.
    if (reason === 'not-ready' || reason === 'stale') {
      if (chunk.seq === this.nextSeq - 1 && this.queue.length === 0) {
        this.nextSeq = chunk.seq;
      } else {
        // The refusal cannot rewind: another chunk is already behind it, so
        // this audio is lost for good. Count and surface it exactly as a
        // drop-oldest overflow, or the service's gap notice becomes the only
        // trace and the panel says nothing.
        this.recordDrop(chunk);
      }
    }
    this.deps.onRefused?.(reason);
  }

  private isAuthFailure(err: unknown): boolean {
    return err instanceof ApiError && err.code === 'UNAUTHENTICATED';
  }

  private isSuperseded(err: unknown): boolean {
    return err instanceof ApiError && err.code === 'SUPERSEDED';
  }

  private isNoCall(err: unknown): boolean {
    return err instanceof ApiError && err.code === 'NO_CALL';
  }

  private isRetryable(err: unknown): boolean {
    if (err instanceof TransportError) return true;
    if (err instanceof ApiError) return err.status >= 500;
    return false;
  }

  private wait(ms: number): Promise<void> {
    if (this.deps.wait) return this.deps.wait(ms);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** §13.1 F2: the service refused our own framing. A bug, not a user error. */
  private isBug(err: unknown): boolean {
    if (!(err instanceof ApiError)) return false;
    if (err.code === 'AUDIO_FORMAT' || err.code === 'FRAME_TOO_LARGE') return true;
    return err.status === 400 || err.status === 413;
  }
}

// ---------- the capture graph ----------

/**
 * The smallest slice of `AudioContext` this module uses, so the capture graph
 * can be driven by a stub in the harness without a browser.
 */
export interface CaptureFrameEvent {
  inputBuffer: { getChannelData: (channel: number) => Float32Array };
  outputBuffer: { getChannelData: (channel: number) => Float32Array };
}

export interface CaptureProcessorLike {
  onaudioprocess: ((event: CaptureFrameEvent) => void) | null;
  connect: (node: unknown) => void;
  disconnect: () => void;
}

export interface CaptureNodeLike {
  connect: (node: unknown) => void;
  disconnect: () => void;
}

export interface CaptureGainLike extends CaptureNodeLike {
  gain: { value: number };
}

export interface CaptureContextLike {
  readonly sampleRate: number;
  readonly state: string;
  readonly destination: unknown;
  createMediaStreamSource: (stream: MediaStream) => CaptureNodeLike;
  createGain: () => CaptureGainLike;
  createScriptProcessor?: (
    bufferSize: number,
    inputChannels: number,
    outputChannels: number,
  ) => CaptureProcessorLike;
  resume?: () => Promise<void>;
  close?: () => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/** What `host.openMicrophone()` hands back, narrowed to what the panel uses. */
export interface MicHandleLike {
  stream: MediaStream;
  close: () => void;
  onEnded: (listener: (reason: string) => void) => () => void;
}

export interface MicSessionDeps {
  /** `host.openMicrophone`, injected so the harness can produce each rejection. */
  open: () => Promise<MicHandleLike>;
  createContext: () => CaptureContextLike;
  /** One POST to `/audio/input`. The session supplies callId and rate. */
  send: (chunk: UplinkChunk, call: { callId: string; sampleRate: number }) => Promise<AudioInputResponse>;
  onLevel?: (rms: number) => void;
  onEnded?: (reason: string) => void;
  /** The queue is growing, though no audio has been lost yet (§8.3). */
  onOverflow?: () => void;
  /** Chunks and audio duration discarded by drop-oldest or an unrewindable refusal. */
  onDropped?: (count: number, ms: number) => void;
  /** The queue drained: the uplink is flowing normally again. */
  onRecovered?: () => void;
  /** A chunk was lost after all retries; the service will report the gap. */
  onLost?: (chunk: UplinkChunk) => void;
  /** A chunk was refused as malformed: our bug, logged, call continues (§13.1 F2). */
  onBug?: (chunk: UplinkChunk, err: unknown) => void;
  onGap?: (missing: number) => void;
  /** A real `401 UNAUTHENTICATED`; every other refusal has its own path. */
  onFatal?: (err: unknown) => void;
  /** `409 SUPERSEDED`: another window owns the call. */
  onSuperseded?: () => void;
  /** No capture frame for longer than the watchdog window while open. */
  onCaptureStalled?: () => void;
  /** Every capture frame for the silence window was exactly zero. */
  onSilentCapture?: () => void;
  /** Clock and timer seams so a test drives the watchdog deterministically. */
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => MicTimer;
  clearTimer?: (handle: MicTimer) => void;
}

/** A timer handle from either a browser or Node, opaque to this module. */
export type MicTimer = ReturnType<typeof setTimeout>;

/**
 * §R2 M1: how long `open()` waits for a suspended `AudioContext` to resume. A
 * blocked autoplay policy can leave `resume()` pending forever; unbounded, that
 * hangs `connect()` with the host microphone already open and no way back.
 */
export const RESUME_TIMEOUT_MS = 2_000;

/** No frame for this long while open: the capture graph has stalled. */
export const CAPTURE_STALL_MS = 1_500;
/** Every frame for this long has RMS exactly zero: nothing is reaching the graph. */
export const CAPTURE_SILENCE_MS = 1_000;

/** Capture frame size for the `ScriptProcessorNode` path: 85 ms at 48 kHz. */
const CAPTURE_FRAME = 4096;

/** Resolve after `ms`, whatever `promise` does; a lost race is not an error. */
async function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * The capture session: one host microphone, one graph, one uplink queue.
 *
 * `open()` builds the graph at the device rate and posts nothing. `start()`
 * fixes the provider's rate and turns posting on, which is what lets §13 R5's
 * order hold: a microphone failure happens before `connect` is ever sent.
 */
export class MicSession {
  private readonly deps: MicSessionDeps;
  private handle: MicHandleLike | null = null;
  private ctx: CaptureContextLike | null = null;
  private source: CaptureNodeLike | null = null;
  private processor: CaptureProcessorLike | null = null;
  private sink: CaptureGainLike | null = null;
  private readonly queue: UplinkQueue;
  /** Every refusal the service sent, in order, for a caller that wants to log it. */
  private readonly refusals: UplinkRefusalReason[] = [];

  private gate: 'open' | 'muted' | 'standby' = 'open';
  private targetRate = 0;
  private chunkSamples = 0;
  private call: { callId: string; sampleRate: number } | null = null;
  private pending: Float32Array = new Float32Array(0);
  private streaming = false;
  private closed = false;
  private detachEnded: (() => void) | null = null;

  private lastFrameAt = 0;
  private stallTimer: MicTimer | null = null;
  private stalledEpisode = false;
  private silenceTimer: MicTimer | null = null;
  private zeroSince: number | null = null;
  private silentEpisode = false;
  private stateListener: (() => void) | null = null;

  constructor(deps: MicSessionDeps) {
    this.deps = deps;
    this.queue = new UplinkQueue({
      send: (chunk) => {
        // §13.2 G12: a send after teardown is a no-op, never a `NO_CALL` the
        // queue would have to classify as a failure.
        if (!this.call) {
          return Promise.resolve({
            ok: true,
            v: 2,
            accepted: false,
            reason: 'not-ready' as const,
            forwarded: false,
          });
        }
        return this.deps.send(chunk, this.call);
      },
      onOverflow: () => this.deps.onOverflow?.(),
      onDropped: (count, ms) => this.deps.onDropped?.(count, ms),
      onRecovered: () => this.deps.onRecovered?.(),
      chunkDurationMs: (chunk) =>
        this.targetRate > 0 ? (chunk.samples / this.targetRate) * 1000 : UPLINK_CHUNK_MS,
      onLost: (chunk) => this.deps.onLost?.(chunk),
      onBug: (chunk, err) => this.deps.onBug?.(chunk, err),
      onGap: (missing) => this.deps.onGap?.(missing),
      onFatal: (err) => this.deps.onFatal?.(err),
      onSuperseded: () => this.deps.onSuperseded?.(),
      // §13.1 F4: a refusal is not news. The session already caches the gate
      // from `call_state` / `microphone` and stops posting when it is closed;
      // this callback exists only so a harness can see the refusal happened.
      onRefused: (reason) => {
        this.refusals.push(reason);
      },
    });
  }

  /** The frame's own capture rate, for the record and for a test. */
  get deviceRate(): number {
    return this.ctx?.sampleRate ?? 0;
  }

  /** The provider's declared input rate, once `start()` has run. */
  get inputRate(): number {
    return this.targetRate;
  }

  get queued(): number {
    return this.queue.queued;
  }

  get stats(): UplinkQueueStats {
    return this.queue.snapshot;
  }

  /** Refusals the service sent, in order (§13.1 F4: never a `/status` read). */
  get refused(): UplinkRefusalReason[] {
    return [...this.refusals];
  }

  /**
   * Open the host microphone and build the capture graph. Throws the SDK's
   * rejection untouched so the caller can render its sentence (§8.2).
   */
  async open(): Promise<void> {
    if (this.handle) return;
    const handle = await this.deps.open();
    this.handle = handle;
    try {
      const ctx = this.deps.createContext();
      this.ctx = ctx;
      // §R2 (and §R2 M1): a suspended capture context is a "connected,
      // listening, silent" call. Resume it — bounded, because a blocked autoplay
      // policy can leave the promise pending forever — re-check, and refuse to
      // proceed if it is still not running: the caller renders "the microphone
      // could not start".
      if (ctx.state === 'suspended' && ctx.resume) {
        try {
          await waitAtMost(ctx.resume(), RESUME_TIMEOUT_MS);
        } catch {
          // The state check below decides; a rejected resume is not special.
        }
      }
      if (ctx.state !== 'running') {
        throw Object.assign(new Error('The capture context is not running.'), { code: 'NOT_RUNNING' });
      }
      this.attachGraph(ctx, handle.stream);
      this.attachContextWatcher(ctx);
    } catch (err) {
      // A graph that cannot be built must not leave a host microphone open.
      this.teardown();
      throw err;
    }
    this.detachEnded = handle.onEnded((reason) => {
      this.deps.onEnded?.(reason);
    });
  }

  private attachGraph(ctx: CaptureContextLike, stream: MediaStream): void {
    if (typeof ctx.createScriptProcessor !== 'function') {
      throw new Error('NO_CAPTURE_NODE');
    }
    const source = ctx.createMediaStreamSource(stream);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);

    const processor = ctx.createScriptProcessor(CAPTURE_FRAME, 1, 1);
    processor.onaudioprocess = (event) => {
      const output = event.outputBuffer.getChannelData(0);
      output.fill(0);
      this.handleFrame(event.inputBuffer.getChannelData(0));
    };
    source.connect(processor);
    processor.connect(sink);

    this.source = source;
    this.processor = processor;
    this.sink = sink;
  }

  /**
   * Begin posting. `sampleRate` comes from the `connect` reply's
   * `capabilities.inputAudio.sampleRate` and nowhere else.
   */
  start(call: { callId: string; sampleRate: number }): void {
    this.call = call;
    this.targetRate = call.sampleRate;
    this.chunkSamples = Math.round((call.sampleRate * UPLINK_CHUNK_MS) / 1000);
    this.pending = new Float32Array(0);
    this.queue.reset();
    this.streaming = true;
    this.closed = false;
    this.resetWatchdog();
    this.lastFrameAt = this.now();
    this.armStallTimer();
  }

  /**
   * §7.5/§13 R14. The panel stops posting while the gate is not open, and
   * discards whatever partial chunk it was holding so an unmute never splices
   * pre-mute audio onto post-mute audio.
   */
  setGate(gate: 'open' | 'muted' | 'standby'): void {
    if (this.gate === gate) return;
    this.gate = gate;
    this.resetWatchdog();
    if (gate !== 'open') {
      this.pending = new Float32Array(0);
      return;
    }
    this.lastFrameAt = this.now();
    this.armStallTimer();
  }

  /** One capture frame, already at the device rate. */
  private handleFrame(samples: Float32Array): void {
    if (this.closed) return;
    const ctx = this.ctx;
    if (!ctx) return;

    const level = rmsOf(samples);
    this.deps.onLevel?.(level);
    this.noteFrame(samples, level);

    if (!this.streaming || this.gate !== 'open' || !this.call) return;

    const resampled = downsample(samples, ctx.sampleRate, this.targetRate);
    if (resampled.length === 0) return;

    const merged = new Float32Array(this.pending.length + resampled.length);
    merged.set(this.pending, 0);
    merged.set(resampled, this.pending.length);
    this.pending = merged;

    // §7.1: post only whole chunks. A short body is never sent except as
    // `final`, because the service would reject it as the wrong format.
    while (this.pending.length >= this.chunkSamples) {
      const chunk = this.pending.slice(0, this.chunkSamples);
      this.pending = this.pending.slice(this.chunkSamples);
      this.queue.push(toBase64Pcm16(chunk), chunk.length, false);
    }
  }

  // ---------- capture watchdog ----------

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private setTimer(callback: () => void, ms: number): MicTimer {
    if (this.deps.setTimer) return this.deps.setTimer(callback, ms);
    return setTimeout(callback, ms);
  }

  private clearTimer(handle: MicTimer): void {
    if (this.deps.clearTimer) this.deps.clearTimer(handle);
    else clearTimeout(handle);
  }

  /** True only while frames are supposed to be moving audio into the uplink. */
  private captureActive(): boolean {
    return this.streaming && this.gate === 'open' && !this.closed && this.call !== null;
  }

  private resetWatchdog(): void {
    if (this.stallTimer !== null) {
      this.clearTimer(this.stallTimer);
      this.stallTimer = null;
    }
    this.stalledEpisode = false;
    this.resetSilence();
  }

  private resetSilence(): void {
    if (this.silenceTimer !== null) {
      this.clearTimer(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.zeroSince = null;
    this.silentEpisode = false;
  }

  /** Watch the capture context's own state, not just the frames it produces. */
  private attachContextWatcher(ctx: CaptureContextLike): void {
    if (typeof ctx.addEventListener !== 'function') return;
    const listener = () => this.handleContextStateChange();
    this.stateListener = listener;
    try {
      ctx.addEventListener('statechange', listener);
    } catch {
      this.stateListener = null;
    }
  }

  private handleContextStateChange(): void {
    const ctx = this.ctx;
    if (!ctx || !this.captureActive()) return;
    if (ctx.state !== 'suspended' && ctx.state !== 'interrupted') return;
    if (typeof ctx.resume !== 'function') {
      this.reportStalled();
      return;
    }
    let resumed: Promise<void>;
    try {
      resumed = Promise.resolve(ctx.resume());
    } catch {
      this.reportStalled();
      return;
    }
    void resumed
      .then(() => {
        if (this.ctx !== ctx || this.closed || !this.captureActive()) return;
        if (ctx.state !== 'running') this.reportStalled();
      })
      .catch(() => {
        if (this.ctx === ctx && !this.closed && this.captureActive()) this.reportStalled();
      });
  }

  /** One frame arrived, so the stall episode is over; silence is measured here. */
  private noteFrame(samples: Float32Array, level: number): void {
    this.lastFrameAt = this.now();
    this.stalledEpisode = false;
    this.armStallTimer();

    if (!this.captureActive() || samples.length === 0) {
      this.resetSilence();
      return;
    }
    if (level !== 0) {
      this.resetSilence();
      return;
    }
    if (this.zeroSince === null) this.zeroSince = this.now();
    this.armSilenceTimer();
  }

  private armStallTimer(): void {
    if (!this.captureActive() || this.stalledEpisode) return;
    if (this.stallTimer !== null) this.clearTimer(this.stallTimer);
    this.stallTimer = this.setTimer(() => this.checkStalled(), CAPTURE_STALL_MS);
  }

  private checkStalled(): void {
    this.stallTimer = null;
    if (!this.captureActive() || this.stalledEpisode) return;
    if (this.now() - this.lastFrameAt < CAPTURE_STALL_MS) {
      this.armStallTimer();
      return;
    }
    // Recovery first, report second: a context that was merely suspended is
    // asked to resume before the person is told anything.
    const ctx = this.ctx;
    if (ctx && ctx.state !== 'running' && typeof ctx.resume === 'function') {
      try {
        void Promise.resolve(ctx.resume()).catch(() => undefined);
      } catch {
        // The report below is the outcome either way.
      }
    }
    this.reportStalled();
  }

  private reportStalled(): void {
    if (!this.captureActive() || this.stalledEpisode) return;
    this.stalledEpisode = true;
    this.deps.onCaptureStalled?.();
  }

  private armSilenceTimer(): void {
    if (!this.captureActive() || this.silentEpisode || this.zeroSince === null) return;
    if (this.silenceTimer !== null) this.clearTimer(this.silenceTimer);
    const remaining = Math.max(0, CAPTURE_SILENCE_MS - (this.now() - this.zeroSince));
    this.silenceTimer = this.setTimer(() => this.checkSilent(), remaining);
  }

  private checkSilent(): void {
    this.silenceTimer = null;
    if (!this.captureActive() || this.silentEpisode || this.zeroSince === null) return;
    const now = this.now();
    if (now - this.zeroSince < CAPTURE_SILENCE_MS) {
      this.armSilenceTimer();
      return;
    }
    // A stalled graph has no frames at all; that is the stall watchdog's
    // sentence, not a claim that a live device is picking up nothing.
    if (now - this.lastFrameAt >= CAPTURE_SILENCE_MS) return;
    this.silentEpisode = true;
    this.deps.onSilentCapture?.();
  }

  /**
   * §7.6: flush with `final: true`, then stop. The remainder may be shorter
   * than a chunk (the service accepts a final chunk of any length); when there
   * is no remainder at all a zero-sample final chunk is sent so the service
   * still sees the end of the call.
   *
   * The final chunk is queued **before** the queue is closed, so `finish()`
   * cannot refuse it — and closing it afterwards means no later frame can be
   * accepted behind it, so drop-oldest can never discard it.
   */
  async flush(): Promise<void> {
    if (!this.streaming) return;
    this.streaming = false;
    this.resetWatchdog();
    const remainder = this.pending;
    this.pending = new Float32Array(0);
    if (remainder.length > 0) {
      this.queue.push(toBase64Pcm16(remainder), remainder.length, true);
    } else {
      this.queue.push('', 0, true);
    }
    this.queue.finish();
    const drained = await this.queue.drain();
    // §13.2 G12: an uplink that did not drain in 2 s is abandoned whole. The
    // `disconnect` that follows carries the tail; nothing retries into a call
    // that is already closing. The abandoned tail is named first: a Stop must
    // not hide audio the person already lost.
    if (!drained) {
      this.queue.reportPending();
      this.queue.abort();
    }
  }

  /** Stop capture, post the tail, and release the host microphone. */
  async stop(): Promise<void> {
    if (this.handle) {
      try {
        await this.flush();
      } catch {
        // A flush that fails must not keep the microphone open.
      }
    }
    this.teardown();
  }

  /** Release everything without a flush; used on a fatal error path. */
  abort(): void {
    this.streaming = false;
    this.queue.abort();
    this.teardown();
  }

  private teardown(): void {
    if (this.closed && !this.handle) return;
    this.closed = true;
    this.streaming = false;
    this.resetWatchdog();
    if (this.ctx && this.stateListener && typeof this.ctx.removeEventListener === 'function') {
      try {
        this.ctx.removeEventListener('statechange', this.stateListener);
      } catch {
        // A listener that cannot be removed is not worth a second failure.
      }
    }
    this.stateListener = null;
    // §13.2 G12: the queue is closed before `call` is nulled, so no queued
    // chunk can be handed a teardown-time send.
    this.queue.abort();
    this.call = null;
    this.pending = new Float32Array(0);
    if (this.detachEnded) {
      try {
        this.detachEnded();
      } catch {
        // A listener that cannot be removed is not worth a second failure.
      }
      this.detachEnded = null;
    }
    if (this.processor) {
      try {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      } catch {
        // Already disconnected.
      }
      this.processor = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // Already disconnected.
      }
      this.source = null;
    }
    if (this.sink) {
      try {
        this.sink.disconnect();
      } catch {
        // Already disconnected.
      }
      this.sink = null;
    }
    if (this.ctx) {
      try {
        this.ctx.close?.();
      } catch {
        // Already closed.
      }
      this.ctx = null;
    }
    if (this.handle) {
      try {
        this.handle.close();
      } catch {
        // The host already closed it.
      }
      this.handle = null;
    }
  }
}

/** The audio request body for one queued chunk (§4.3). */
export function toAudioInputRequest(
  chunk: UplinkChunk,
  call: { callId: string; sampleRate: number },
): AudioInputRequest {
  return {
    v: 2,
    callId: call.callId,
    seq: chunk.seq,
    sampleRate: call.sampleRate,
    samples: chunk.samples,
    pcmBase64: chunk.pcmBase64,
    final: chunk.final,
  };
}
