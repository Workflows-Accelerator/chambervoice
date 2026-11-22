/**
 * Downlink playback with a generation guard.
 *
 * Two hard rules from the contract shape this file:
 *
 *  - **Each chunk plays at its own `sampleRate`** (§6, §7.4). The old hardcoded
 *    24 000 is gone: the record carries the rate the adapter produced, and no
 *    other module may guess it.
 *  - **A chunk from an older generation is never heard** (§6.1). A bump of the
 *    playback generation makes every queued chunk with a lower `gen` stale, and
 *    `stopPlayback()` silences everything already scheduled. The two together
 *    are what let the panel cut the room off without waiting for the provider.
 *  - **An ended call keeps no queued audio.** `stopAndDiscard()` drops the
 *    pending chunks before stopping the sources, because a real browser fires
 *    `ended` for each stopped source and an `ended` handler that finds a queue
 *    would schedule the old call's audio after teardown.
 *
 * A small scheduling horizon (80 ms, unchanged) is kept as a jitter buffer:
 * chunks that arrive in a burst wait in `queue` instead of being scheduled
 * seconds ahead, which is also what makes dropping them on a barge-in possible
 * — a source already scheduled in the future can only be stopped, not unqueued.
 *
 * The horizon belongs to a start from silence. When a previous source has just
 * ended and the next chunk was already queued, re-arming it would insert a
 * fresh 80 ms of silence on every `ended` and hold playout below real time; the
 * continuation therefore starts at `now`, and the next true start from an empty
 * queue still gets the full horizon.
 */

/** §7.4: the lookahead that absorbs irregular adapter framing. */
export const PLAYBACK_LOOKAHEAD_S = 0.08;

/** One downlink `audio` record, as the player needs it. */
export interface PlaybackRecord {
  gen: number;
  pcmBase64: string;
  sampleRate: number;
  /**
   * The reply this chunk belongs to. The player is the only owner of "what is
   * still sounding", so a Stop asks it which replies to cut rather than
   * trusting the provider's completion record: a provider can finish
   * generating a turn while its audio is still queued or playing.
   */
  turnId?: string;
}

/** The smallest slice of `AudioContext` playback needs, so a stub can drive it. */
export interface PlaybackBufferLike {
  copyToChannel: (data: Float32Array, channel: number) => void;
  duration: number;
}

export interface PlaybackSourceLike {
  buffer: unknown;
  onended: (() => void) | null;
  connect: (node: unknown) => void;
  disconnect: () => void;
  start: (when: number) => void;
  stop: () => void;
}

export interface PlaybackGainLike {
  gain: { value: number };
  connect: (node: unknown) => void;
}

export interface PlaybackContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  createBuffer: (channels: number, length: number, sampleRate: number) => PlaybackBufferLike;
  createBufferSource: () => PlaybackSourceLike;
  createGain: () => PlaybackGainLike;
  resume?: () => Promise<void>;
  close?: () => void;
}

export interface AudioPlayerOptions {
  onVolumeChange?: (volume: number) => void;
  onPlaybackStateChange?: (isPlaying: boolean) => void;
  /** Test seam. Defaults to the frame's own `AudioContext`. */
  createContext?: () => PlaybackContextLike;
}

interface Queued {
  gen: number;
  samples: Float32Array;
  sampleRate: number;
  duration: number;
  turnId?: string;
}

export class AudioPlayer {
  private audioCtx: PlaybackContextLike | null = null;
  private nextPlayTime = 0;
  private activeSources: PlaybackSourceLike[] = [];
  /** The reply each scheduled source speaks for, so `heldTurns` can name it. */
  private sourceTurns = new Map<PlaybackSourceLike, string>();
  /** When each scheduled source ends, so cutting one can reschedule the rest. */
  private sourceEnds = new Map<PlaybackSourceLike, number>();
  private queue: Queued[] = [];
  private options: AudioPlayerOptions;
  private outputGain: PlaybackGainLike | null = null;
  /** Every record with `gen` below this floor is stale (§6.1 step 3). */
  private genFloor = 0;
  /**
   * Bumped by `stopAndDiscard()`. A source scheduled before the bump belongs to
   * the call that ended; its `onended` must not pump anything afterwards.
   */
  private playbackEpoch = 0;

  constructor(options: AudioPlayerOptions) {
    this.options = options;
  }

  private ensureAudioContext(): PlaybackContextLike {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioCtx = this.options.createContext
        ? this.options.createContext()
        : (new AudioContext() as unknown as PlaybackContextLike);
      this.outputGain = this.audioCtx.createGain();
      this.outputGain.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended' && this.audioCtx.resume) {
      void this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  /** Chunks decoded and waiting for their slot. */
  get queued(): number {
    return this.queue.length;
  }

  get isPlaying(): boolean {
    return this.activeSources.length > 0;
  }

  /**
   * Accept one record. Returns false when it belongs to an interrupted
   * generation and was dropped without being scheduled.
   */
  play(record: PlaybackRecord): boolean {
    if (record.gen < this.genFloor) return false;

    let samples: Float32Array;
    try {
      samples = decodePcm16(record.pcmBase64);
    } catch {
      return false;
    }
    if (samples.length < 48) return false; // padding chunk

    const rate = record.sampleRate > 0 ? record.sampleRate : 24_000;
    this.queue.push({
      gen: record.gen,
      samples,
      sampleRate: rate,
      duration: samples.length / rate,
      ...(record.turnId ? { turnId: record.turnId } : {}),
    });
    this.pump();
    return true;
  }

  /**
   * The replies this player still holds: decoded chunks waiting for a slot,
   * plus sources already scheduled or sounding. A provider `turn_complete` does
   * not remove a reply from this set — only playing it out or stopping it does.
   */
  heldTurns(): ReadonlySet<string> {
    const turns = new Set<string>();
    for (const item of this.queue) {
      if (item.turnId) turns.add(item.turnId);
    }
    for (const turnId of this.sourceTurns.values()) turns.add(turnId);
    return turns;
  }

  /** An unidentified held chunk makes an upstream Stop ambiguous. */
  get holdsUnidentifiedAudio(): boolean {
    return this.activeSources.some(source => !this.sourceTurns.has(source)) || this.queue.some(item => !item.turnId);
  }

  /** Schedule whatever fits inside the lookahead horizon. */
  private pump(resume = false): void {
    if (this.queue.length === 0) return;

    let ctx: PlaybackContextLike;
    try {
      ctx = this.ensureAudioContext();
    } catch (err) {
      console.error('[AudioPlayer] no audio context:', (err as Error)?.message);
      return;
    }

    const now = ctx.currentTime;
    // `resume` is a continuation after `ended`: the queued chunk follows the
    // source that just finished, so only the callback's own delay is real. A
    // start from silence (`play()`, a drained queue) keeps the full horizon.
    if (this.nextPlayTime < now) {
      this.nextPlayTime = resume ? now : now + PLAYBACK_LOOKAHEAD_S;
    }

    while (this.queue.length > 0 && this.nextPlayTime <= now + PLAYBACK_LOOKAHEAD_S) {
      const next = this.queue.shift();
      if (!next) break;
      if (next.gen < this.genFloor) continue; // guarded again after a bump
      this.schedule(ctx, next);
    }
  }

  private schedule(ctx: PlaybackContextLike, item: Queued): void {
    try {
      const audioBuffer = ctx.createBuffer(1, item.samples.length, item.sampleRate);
      audioBuffer.copyToChannel(item.samples, 0);

      let sum = 0;
      for (let i = 0; i < item.samples.length; i++) sum += item.samples[i] * item.samples[i];
      const rms = Math.sqrt(sum / item.samples.length);
      this.options.onVolumeChange?.(Math.min(1, rms * 4));

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      if (this.outputGain) source.connect(this.outputGain);
      else source.connect(ctx.destination);

      source.start(this.nextPlayTime);
      this.activeSources.push(source);
      if (item.turnId) this.sourceTurns.set(source, item.turnId);
      this.options.onPlaybackStateChange?.(true);
      this.nextPlayTime += item.duration;
      this.sourceEnds.set(source, this.nextPlayTime);

      const epoch = this.playbackEpoch;
      source.onended = () => {
        this.sourceTurns.delete(source);
        this.sourceEnds.delete(source);
        // A source stopped by `stopAndDiscard()` belongs to an ended call. Its
        // `ended` event still fires in a real browser, and pumping here would
        // restart whatever was queued behind it. After a discard there is
        // nothing to pump and this callback must do nothing at all.
        if (epoch !== this.playbackEpoch) return;
        const idx = this.activeSources.indexOf(source);
        if (idx !== -1) this.activeSources.splice(idx, 1);
        if (this.activeSources.length === 0) {
          this.options.onPlaybackStateChange?.(false);
          this.options.onVolumeChange?.(0);
        }
        this.pump(true);
      };
    } catch (err) {
      console.error('[AudioPlayer] scheduling failed:', (err as Error)?.message);
    }
  }

  /**
   * End the call's audio completely: drop every chunk still waiting for a slot,
   * then stop the scheduled sources. The queue goes first because `stop()` fires
   * a real `ended` event for each stopped source, and an `ended` callback that
   * finds those chunks would schedule them again — audio from the ended call
   * playing after teardown.
   *
   * Unlike `dropBelow()`, this does not move the generation floor: the next call
   * may legitimately start at the same generation, and discarding is about this
   * call's bytes, not about rejecting a newer record.
   */
  stopAndDiscard(): void {
    this.queue = [];
    this.playbackEpoch += 1;
    this.stopPlayback();
  }

  /**
   * §6.1 step 2: stop every scheduled source. The decode queue is left for
   * `dropBelow()` to prune, so the two steps stay separately observable.
   */
  stopPlayback(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Stopping an already-stopped source throws; harmless by contract.
      }
    }
    this.activeSources = [];
    this.sourceTurns.clear();
    this.sourceEnds.clear();
    if (this.audioCtx) this.nextPlayTime = this.audioCtx.currentTime;
    this.options.onPlaybackStateChange?.(false);
    this.options.onVolumeChange?.(0);
  }

  /**
   * Cut exactly the named replies: discard their queued chunks and stop the
   * sources that speak for them. A reply that was not named keeps playing and
   * stays queued, which is what a Stop that knows what it held must not touch —
   * the provider may already be generating a newer reply the panel did not
   * receive. Returns how many queued chunks were dropped.
   */
  stopTurns(turnIds: ReadonlySet<string>): number {
    const before = this.queue.length;
    this.queue = this.queue.filter((item) => !(item.turnId && turnIds.has(item.turnId)));

    const kept: PlaybackSourceLike[] = [];
    let stoppedAny = false;
    for (const source of this.activeSources) {
      const turnId = this.sourceTurns.get(source);
      if (turnId && turnIds.has(turnId)) {
        this.sourceTurns.delete(source);
        this.sourceEnds.delete(source);
        try {
          source.stop();
          source.disconnect();
        } catch {
          // Stopping an already-stopped source throws; harmless by contract.
        }
        stoppedAny = true;
      } else {
        kept.push(source);
      }
    }
    this.activeSources = kept;
    // Silence only if the cut removed the last sound. Otherwise the latest kept
    // source still sets the slot the next chunk must follow; leaving a stopped
    // source's end time behind would insert that much silence before it.
    if (stoppedAny) {
      let end = 0;
      for (const source of kept) end = Math.max(end, this.sourceEnds.get(source) ?? 0);
      if (this.audioCtx) this.nextPlayTime = kept.length === 0 ? this.audioCtx.currentTime : end;
      if (kept.length === 0) {
        this.options.onPlaybackStateChange?.(false);
        this.options.onVolumeChange?.(0);
      }
    }
    return before - this.queue.length;
  }

  /**
   * §6.1 step 3: discard every queued chunk older than `gen`. Returns how many
   * were dropped, and raises the floor so a late-arriving stale record cannot
   * slip into the queue behind it.
   */
  dropBelow(gen: number): number {
    if (gen > this.genFloor) this.genFloor = gen;
    const before = this.queue.length;
    this.queue = this.queue.filter((item) => item.gen >= this.genFloor);
    return before - this.queue.length;
  }

  /**
   * §13.2 G3: sets the floor to exactly what it is given. Only a new `callId`
   * may pass a value below the current floor — the old number described a call
   * that no longer exists. A truncated ring passes `max(panel, service)`, so it
   * clears the queue without lowering the floor; lowering it there would leave
   * the player deaf at the service's live generation while the panel still
   * showed Connected.
   */
  resetGeneration(gen: number): void {
    this.genFloor = Math.max(0, gen);
    this.queue = this.queue.filter((item) => item.gen >= this.genFloor);
  }

  /** Discard everything and release the context. */
  close(): void {
    this.stopAndDiscard();
    if (this.audioCtx) {
      try {
        this.audioCtx.close?.();
      } catch {
        // Already closed.
      }
      this.audioCtx = null;
      this.outputGain = null;
    }
  }
}

/** Base64 PCM16 little-endian mono to floats, at the caller's own scale. */
export function decodePcm16(base64: string): Float32Array {
  if (!base64) return new Float32Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
  const floats = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / 32768;
  return floats;
}
