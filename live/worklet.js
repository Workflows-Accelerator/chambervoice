// live/worklet.ts
var ChamberVoiceCapture = class extends AudioWorkletProcessor {
  _muted;
  /** Pre-roll ring buffer, so the start of a word is not clipped. */
  _preRollCapacity;
  _ringBuffer;
  _ringWritePos;
  _ringCount;
  _isVoicing;
  _hangoverSamples;
  _hangoverRemaining;
  _noiseFloor;
  /** Speech is batched into frames; per-render postMessage would flood. */
  _chunkCapacity;
  _chunkBuffer;
  _chunkPos;
  constructor() {
    super();
    this._muted = false;
    const rate = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48e3;
    this._preRollCapacity = Math.round(rate * 0.35);
    this._ringBuffer = new Float32Array(this._preRollCapacity);
    this._ringWritePos = 0;
    this._ringCount = 0;
    this._isVoicing = false;
    this._hangoverSamples = Math.round(rate * 0.6);
    this._hangoverRemaining = 0;
    this._noiseFloor = 0.01;
    this._chunkCapacity = Math.round(rate * 0.15);
    this._chunkBuffer = new Float32Array(this._chunkCapacity);
    this._chunkPos = 0;
    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.muted === "boolean") {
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
  _flushChunk(rms) {
    if (this._chunkPos > 0) {
      const chunk = this._chunkBuffer.slice(0, this._chunkPos);
      this.port.postMessage({ rms, muted: false, samples: chunk, isVoicing: true });
      this._chunkPos = 0;
    }
  }
  _appendChannel(channel, rms) {
    for (let i = 0; i < channel.length; i++) {
      this._chunkBuffer[this._chunkPos++] = channel[i];
      if (this._chunkPos >= this._chunkCapacity) {
        this._flushChunk(rms);
      }
    }
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    let sum = 0;
    for (let i = 0; i < channel.length; i++) sum += channel[i] * channel[i];
    const rms = Math.sqrt(sum / channel.length);
    if (this._muted) {
      this.port.postMessage({ rms, muted: true });
      return true;
    }
    if (rms < this._noiseFloor) {
      this._noiseFloor = this._noiseFloor * 0.95 + rms * 0.05;
    } else {
      this._noiseFloor = Math.min(0.04, this._noiseFloor * 0.999 + rms * 1e-3);
    }
    const vadThreshold = Math.max(0.016, this._noiseFloor * 1.8 + 6e-3);
    const speechDetected = rms >= vadThreshold;
    if (speechDetected) {
      this._hangoverRemaining = this._hangoverSamples;
      if (!this._isVoicing) {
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
    if (this._isVoicing) {
      this._hangoverRemaining -= channel.length;
      if (this._hangoverRemaining > 0) {
        this._appendChannel(channel, rms);
        return true;
      }
      this._flushChunk(rms);
      this._isVoicing = false;
      this._ringCount = 0;
      this._ringWritePos = 0;
      this.port.postMessage({ rms, muted: false, isVoicing: false });
      return true;
    }
    for (let i = 0; i < channel.length; i++) {
      this._ringBuffer[this._ringWritePos] = channel[i];
      this._ringWritePos = (this._ringWritePos + 1) % this._preRollCapacity;
      if (this._ringCount < this._preRollCapacity) {
        this._ringCount++;
      }
    }
    this.port.postMessage({ rms, muted: false, isVoicing: false });
    return true;
  }
};
registerProcessor("chambervoice-capture", ChamberVoiceCapture);
