export interface AudioPlayerOptions {
  onVolumeChange?: (volume: number) => void;
  onPlaybackStateChange?: (isPlaying: boolean) => void;
}

export class AudioPlayer {
  private audioCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private options: AudioPlayerOptions;
  private outputGain: GainNode | null = null;

  constructor(options: AudioPlayerOptions) {
    this.options = options;
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioCtx = new AudioContextClass();
      this.outputGain = this.audioCtx.createGain();
      this.outputGain.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  public playPcmChunk(base64Pcm: string): void {
    try {
      const ctx = this.ensureAudioContext();
      const arrayBuffer = this.base64ToArrayBuffer(base64Pcm);
      const int16Array = new Int16Array(arrayBuffer);

      if (int16Array.length < 48) {
        return; // Skip tiny padding chunks
      }

      // Convert Int16 to Float32
      const float32Array = new Float32Array(int16Array.length);
      let sum = 0;
      for (let i = 0; i < int16Array.length; i++) {
        const val = int16Array[i] / 32768.0;
        float32Array[i] = val;
        sum += val * val;
      }

      // Compute volume for visualizer
      const rms = Math.sqrt(sum / int16Array.length);
      this.options.onVolumeChange?.(Math.min(1.0, rms * 4));

      // Gemini output sample rate is 24000 Hz
      const sampleRate = 24000;
      const audioBuffer = ctx.createBuffer(1, float32Array.length, sampleRate);
      audioBuffer.copyToChannel(float32Array, 0);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;

      if (this.outputGain) {
        source.connect(this.outputGain);
      } else {
        source.connect(ctx.destination);
      }

      const now = ctx.currentTime;
      if (this.nextPlayTime < now) {
        // Lookahead jitter buffer (80ms)
        this.nextPlayTime = now + 0.08;
      }

      source.start(this.nextPlayTime);
      this.activeSources.push(source);
      this.options.onPlaybackStateChange?.(true);

      const duration = float32Array.length / sampleRate;
      this.nextPlayTime += duration;

      source.onended = () => {
        const idx = this.activeSources.indexOf(source);
        if (idx !== -1) {
          this.activeSources.splice(idx, 1);
        }
        if (this.activeSources.length === 0) {
          this.options.onPlaybackStateChange?.(false);
          this.options.onVolumeChange?.(0);
        }
      };
    } catch (err) {
      console.error('[AudioPlayer] Error playing PCM chunk:', err);
    }
  }

  public stopPlayback(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch (err) {
        // Stopping an already-stopped source throws; harmless by contract.
        console.debug('source stop failed (already stopped):', (err as Error)?.message);
      }
    }
    this.activeSources = [];
    if (this.audioCtx) {
      this.nextPlayTime = this.audioCtx.currentTime;
    }
    this.options.onPlaybackStateChange?.(false);
    this.options.onVolumeChange?.(0);
  }

  public getIsPlaying(): boolean {
    return this.activeSources.length > 0;
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = window.atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
