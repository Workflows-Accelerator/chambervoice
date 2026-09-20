// live/worklet.ts
var ChamberVoiceCapture = class extends AudioWorkletProcessor {
  _muted;
  /** Frames are batched to prevent 375 postMessages/sec flood while maintaining low latency. */
  _chunkCapacity;
  _chunkBuffer;
  _chunkPos;
  constructor() {
    super();
    this._muted = false;
    const rate = typeof sampleRate === "number" && sampleRate > 0 ? sampleRate : 48e3;
    this._chunkCapacity = Math.round(rate * 0.06);
    this._chunkBuffer = new Float32Array(this._chunkCapacity);
    this._chunkPos = 0;
    this.port.onmessage = (event) => {
      if (event.data && typeof event.data.muted === "boolean") {
        this._muted = event.data.muted;
        if (this._muted) {
          this._chunkPos = 0;
        }
      }
    };
  }
  _flushChunk(rms) {
    if (this._chunkPos > 0) {
      const chunk = this._chunkBuffer.slice(0, this._chunkPos);
      this.port.postMessage({ rms, muted: false, samples: chunk }, []);
      this._chunkPos = 0;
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
    for (let i = 0; i < channel.length; i++) {
      this._chunkBuffer[this._chunkPos++] = channel[i];
      if (this._chunkPos >= this._chunkCapacity) {
        this._flushChunk(rms);
      }
    }
    return true;
  }
};
registerProcessor("chambervoice-capture", ChamberVoiceCapture);
