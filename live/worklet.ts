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
 * Audio is streamed continuously to Gemini Live with ~60ms frame chunking.
 * Client-side VAD threshold gating was previously attempted, but cutting off
 * audio below fixed RMS thresholds starved Gemini's built-in neural VAD,
 * clipped consonants and quiet speech, and caused multi-second turn delays.
 * Gemini Live manages turn detection and end-of-speech detection natively.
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
  /** Frames are batched to prevent 375 postMessages/sec flood while maintaining low latency. */
  private _chunkCapacity: number;
  private _chunkBuffer: Float32Array;
  private _chunkPos: number;

  constructor() {
    super();
    this._muted = false;
    const rate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    // Buffer into ~60ms chunks (~16 postMessages/sec instead of 375/sec).
    // Keeps latency imperceptible while eliminating main-thread message flood.
    this._chunkCapacity = Math.round(rate * 0.06);
    this._chunkBuffer = new Float32Array(this._chunkCapacity);
    this._chunkPos = 0;

    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.muted === 'boolean') {
        this._muted = event.data.muted;
        if (this._muted) {
          this._chunkPos = 0;
        }
      }
    };
  }

  private _flushChunk(rms: number): void {
    if (this._chunkPos > 0) {
      const chunk = this._chunkBuffer.slice(0, this._chunkPos);
      this.port.postMessage({ rms, muted: false, samples: chunk }, []);
      this._chunkPos = 0;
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

    // Stream audio continuously into frames without clipping consonants or quiet speech.
    for (let i = 0; i < channel.length; i++) {
      this._chunkBuffer[this._chunkPos++] = channel[i];
      if (this._chunkPos >= this._chunkCapacity) {
        this._flushChunk(rms);
      }
    }

    return true;
  }
}

registerProcessor('chambervoice-capture', ChamberVoiceCapture);
