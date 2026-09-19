export interface AudioRecorderOptions {
  onPcmChunk: (base64Pcm: string) => void;
  onVolumeChange?: (volume: number) => void;
}

export class AudioRecorder {
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private isRecording = false;
  private isMuted = false;
  private options: AudioRecorderOptions;

  constructor(options: AudioRecorderOptions) {
    this.options = options;
  }

  public async start(): Promise<void> {
    if (this.isRecording) return;

    const constraints: MediaStreamConstraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    };

    let stream: MediaStream | null = null;
    let firstError: Error | null = null;

    // 1. Try local iframe mediaDevices
    try {
      if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      }
    } catch (err: any) {
      firstError = err;
      console.warn('[AudioRecorder] Iframe getUserMedia failed:', err.name, err.message);
    }

    // 2. If blocked by sandbox SecurityError, try window.parent mediaDevices (same origin as dictation)
    if (!stream) {
      try {
        if (window.parent && window.parent !== window && window.parent.navigator?.mediaDevices?.getUserMedia) {
          stream = await window.parent.navigator.mediaDevices.getUserMedia(constraints);
        }
      } catch (parentErr: any) {
        console.warn('[AudioRecorder] Parent window getUserMedia failed:', parentErr.name, parentErr.message);
      }
    }

    // 3. Try window.top mediaDevices
    if (!stream) {
      try {
        if (window.top && window.top !== window && window.top !== window.parent && window.top.navigator?.mediaDevices?.getUserMedia) {
          stream = await window.top.navigator.mediaDevices.getUserMedia(constraints);
        }
      } catch {}
    }

    if (!stream) {
      const errName = firstError?.name || 'SecurityError';
      const errMsg = firstError?.message || 'Access denied in sandboxed frame';
      throw new Error(`${errName}: ${errMsg}. Use the popout button in the toolbar to run in a dedicated window with direct microphone access.`);
    }

    this.mediaStream = stream;

    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.audioCtx = new AudioContextClass();

    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);
    // Buffer size 4096 gives ~85ms chunks at 48kHz
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);

    const muteGain = this.audioCtx.createGain();
    muteGain.gain.value = 0; // Prevent Larsen feedback loop

    this.sourceNode.connect(this.processor);
    this.processor.connect(muteGain);
    muteGain.connect(this.audioCtx.destination);

    const inputSampleRate = this.audioCtx.sampleRate;
    const outputSampleRate = 16000;

    this.processor.onaudioprocess = (e: AudioProcessingEvent) => {
      const out = e.outputBuffer.getChannelData(0);
      out.fill(0);

      if (this.isMuted) {
        this.options.onVolumeChange?.(0);
        return;
      }

      const input = e.inputBuffer.getChannelData(0);

      let sum = 0;
      for (let i = 0; i < input.length; i++) {
        sum += input[i] * input[i];
      }
      const rms = Math.sqrt(sum / input.length);
      this.options.onVolumeChange?.(Math.min(1.0, rms * 5));

      const downsampled = this.downsampleBuffer(input, inputSampleRate, outputSampleRate);

      const int16Buffer = new Int16Array(downsampled.length);
      for (let i = 0; i < downsampled.length; i++) {
        const s = Math.max(-1, Math.min(1, downsampled[i]));
        int16Buffer[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }

      const base64 = this.arrayBufferToBase64(int16Buffer.buffer);
      this.options.onPcmChunk(base64);
    };

    this.isRecording = true;
  }

  public stop(): void {
    if (!this.isRecording) return;
    this.isRecording = false;

    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.options.onVolumeChange?.(0);
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (muted) {
      this.options.onVolumeChange?.(0);
    }
  }

  public getIsMuted(): boolean {
    return this.isMuted;
  }

  public getIsRecording(): boolean {
    return this.isRecording;
  }

  private downsampleBuffer(buffer: Float32Array, inputRate: number, outputRate: number): Float32Array {
    if (outputRate === inputRate) {
      return buffer;
    }
    const sampleRateRatio = inputRate / outputRate;
    const newLength = Math.round(buffer.length / sampleRateRatio);
    const result = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;

    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer];
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return result;
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }
}
