/**
 * The microphone capture worklet.
 *
 * Runs on the audio rendering thread, so it must not be throttled when the
 * phone screen locks - which is exactly why capture lives here rather than in a
 * ScriptProcessorNode.
 *
 * Served as a real module at /live/worklet.js. WebKit refuses
 * `addModule(blobUrl)` on some origins, so a served file is the primary path
 * and the blob is only a fallback; see live/audio.ts.
 *
 * Declared globals below come from the AudioWorklet scope, which the DOM lib
 * does not describe.
 */

declare const sampleRate: number;
declare const currentFrame: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

class ChamberVoiceCapture extends AudioWorkletProcessor {
  private _muted: boolean;
  /** Pre-roll ring buffer, so the start of a word is not clipped. */
  private _preRollCapacity: number;
  private _ringBuffer: Float32Array;
  private _ringWritePos: number;
  private _ringCount: number;
  private _isVoicing: boolean;
  private _hangoverSamples: number;
  private _hangoverRemaining: number;
  private _noiseFloor: number;
  /** Speech is batched into frames; per-render postMessage would flood. */
  private _chunkCapacity: number;
  private _chunkBuffer: Float32Array;
  private _chunkPos: number;

  constructor() {
    super();
    this._muted = false;
    // 350ms pre-roll circular buffer to prevent dropping consonants/word starts.
    const rate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this._preRollCapacity = Math.round(rate * 0.35);
    this._ringBuffer = new Float32Array(this._preRollCapacity);
    this._ringWritePos = 0;
    this._ringCount = 0;
    this._isVoicing = false;
    this._hangoverSamples = Math.round(rate * 0.60);
    this._hangoverRemaining = 0;
    this._noiseFloor = 0.01;

    // Buffer speech into ~150ms frames to prevent 375 postMessages/sec flood
    this._chunkCapacity = Math.round(rate * 0.15);
    this._chunkBuffer = new Float32Array(this._chunkCapacity);
    this._chunkPos = 0;

    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.muted === 'boolean') {
        this._muted = event.data.muted;
        if (this._muted) {
          this._isVoicing = false;
          this._ringCount = 0;
          this._ringWritePos = 0;
          this._hangoverRemaining = 0;
          this._chunkPos = 0;
        }
      }
    };
  }

  _flushChunk(rms: number): void {
    if (this._chunkPos > 0) {
      const chunk = this._chunkBuffer.slice(0, this._chunkPos);
      this.port.postMessage({ rms, muted: false, samples: chunk, isVoicing: true });
      this._chunkPos = 0;
    }
  }

  _appendChannel(channel: Float32Array, rms: number): void {
    for (let i = 0; i < channel.length; i++) {
      this._chunkBuffer[this._chunkPos++] = channel[i];
      if (this._chunkPos >= this._chunkCapacity) {
        this._flushChunk(rms);
      }
    }
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const channel = input[0];

    // Level is computed before the mute gate so the orb can still show that
    // the microphone is working while muted, which is how a user confirms
    // the mute is deliberate rather than a broken input.
    let sum = 0;
    for (let i = 0; i < channel.length; i++) sum += channel[i] * channel[i];
    const rms = Math.sqrt(sum / channel.length);

    if (this._muted) {
      this.port.postMessage({ rms, muted: true });
      return true;
    }

    // Adaptive noise floor tracking: slowly adapt to ambient quiet noise
    if (rms < this._noiseFloor) {
      this._noiseFloor = this._noiseFloor * 0.95 + rms * 0.05;
    } else {
      this._noiseFloor = Math.min(0.04, this._noiseFloor * 0.999 + rms * 0.001);
    }

    // Dynamic threshold: at least 0.016, or slightly above adaptive floor
    const vadThreshold = Math.max(0.016, this._noiseFloor * 1.8 + 0.006);
    const speechDetected = rms >= vadThreshold;

    if (speechDetected) {
      this._hangoverRemaining = this._hangoverSamples;
      if (!this._isVoicing) {
        // Speech just started! Flush 350ms pre-roll first so word-starts are never lost
        this._isVoicing = true;
        if (this._ringCount > 0) {
          const preRoll = new Float32Array(this._ringCount);
          const start = (this._ringWritePos - this._ringCount + this._preRollCapacity) % this._preRollCapacity;
          for (let i = 0; i < this._ringCount; i++) {
            preRoll[i] = this._ringBuffer[(start + i) % this._preRollCapacity];
          }
          this.port.postMessage({ rms, muted: false, samples: preRoll, isVoicing: true });
          this._ringCount = 0;
        }
      }
      this._appendChannel(channel, rms);
      return true;
    }

    // Not speech right now: check hangover
    if (this._isVoicing) {
      this._hangoverRemaining -= channel.length;
      if (this._hangoverRemaining > 0) {
        // In hangover period (short pause between words)
        this._appendChannel(channel, rms);
        return true;
      }
      // Hangover expired: flush any pending audio and return to silence
      this._flushChunk(rms);
      this._isVoicing = false;
      this._ringCount = 0;
      this._ringWritePos = 0;
      this.port.postMessage({ rms, muted: false, isVoicing: false });
      return true;
    }

    // Pure silence / below threshold: store into circular ring buffer
    for (let i = 0; i < channel.length; i++) {
      this._ringBuffer[this._ringWritePos] = channel[i];
      this._ringWritePos = (this._ringWritePos + 1) % this._preRollCapacity;
      if (this._ringCount < this._preRollCapacity) {
        this._ringCount++;
      }
    }

    // Emit only volume level for visual orb animation, zero PCM samples over the wire
    this.port.postMessage({ rms, muted: false, isVoicing: false });
    return true;
  }
}

registerProcessor('chambervoice-capture', ChamberVoiceCapture);
