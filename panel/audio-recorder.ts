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
  private parentBridgeActive = false;
  private messageListener: ((e: MessageEvent) => void) | null = null;

  constructor(options: AudioRecorderOptions) {
    this.options = options;
  }

  public async start(): Promise<void> {
    if (this.isRecording) return;

    // Strategy 1: Attempt Host Parent Bridge (Supported directly in OpenChamber Desktop)
    const hostBridgeSuccess = await this.tryHostParentBridge();
    if (hostBridgeSuccess) {
      this.isRecording = true;
      this.parentBridgeActive = true;
      return;
    }

    // Strategy 2: Direct Local navigator.mediaDevices.getUserMedia
    const constraints: MediaStreamConstraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    };

    let stream: MediaStream | null = null;
    let localErr: Error | null = null;

    try {
      if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      }
    } catch (err: any) {
      localErr = err;
    }

    // Strategy 3: Try direct window.parent mediaDevices
    if (!stream) {
      try {
        if (window.parent && window.parent !== window && window.parent.navigator?.mediaDevices?.getUserMedia) {
          stream = await window.parent.navigator.mediaDevices.getUserMedia(constraints);
        }
      } catch {}
    }

    if (!stream) {
      const errMsg = localErr?.message || 'Access denied in frame';
      throw new Error(`Microphone unavailable: ${errMsg}. Check OpenChamber microphone permissions.`);
    }

    this.mediaStream = stream;

    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.audioCtx = new AudioContextClass();

    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);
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

  private tryHostParentBridge(): Promise<boolean> {
    return new Promise((resolve) => {
      if (!window.parent || window.parent === window) {
        resolve(false);
        return;
      }

      let settled = false;
      const timeoutTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupListener();
          resolve(false);
        }
      }, 500);

      const onMessage = (e: MessageEvent) => {
        if (!e.data || typeof e.data !== 'object') return;

        if (e.data.type === 'chambervoice.mic_started') {
          if (!settled) {
            settled = true;
            clearTimeout(timeoutTimer);
            resolve(true);
          }
        } else if (e.data.type === 'chambervoice.mic_chunk') {
          if (this.isRecording && !this.isMuted) {
            const { pcmBase64, volume } = e.data;
            if (pcmBase64) this.options.onPcmChunk(pcmBase64);
            if (typeof volume === 'number') this.options.onVolumeChange?.(Math.min(1.0, volume * 5));
          }
        } else if (e.data.type === 'chambervoice.mic_error') {
          if (!settled) {
            settled = true;
            clearTimeout(timeoutTimer);
            cleanupListener();
            resolve(false);
          }
        }
      };

      const cleanupListener = () => {
        if (this.messageListener) {
          window.removeEventListener('message', this.messageListener);
          this.messageListener = null;
        }
      };

      this.messageListener = onMessage;
      window.addEventListener('message', onMessage);

      // Send start request to parent OpenChamber window
      window.parent.postMessage({ type: 'chambervoice.start_mic' }, '*');
    });
  }

  public stop(): void {
    if (!this.isRecording) return;
    this.isRecording = false;

    if (this.parentBridgeActive) {
      this.parentBridgeActive = false;
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'chambervoice.stop_mic' }, '*');
      }
      if (this.messageListener) {
        window.removeEventListener('message', this.messageListener);
        this.messageListener = null;
      }
    }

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
