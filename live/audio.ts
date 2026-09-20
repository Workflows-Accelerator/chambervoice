/**
 * Microphone capture, playback, wake lock and resume handling.
 *
 * Capture and playback share this one document deliberately: a browser's echo
 * canceller can only subtract audio played by the same page, so putting the
 * model's voice elsewhere while the mic runs here would feed the speakers
 * straight back into the microphone.
 *
 * Previously emitted as a source string from service/live-audio.ts. Now a real
 * module, checked by tsc and bundled by esbuild.
 */

/** Rate Gemini expects for input audio. */
export const TARGET_RATE = 16000;

/** Rate Gemini streams output audio at. */
export const OUTPUT_RATE = 24000;

/**
 * Served worklet path, tried before the blob fallback.
 *
 * WebKit refuses `addModule(blobUrl)` on some origins and silently drops to a
 * ScriptProcessorNode, which iOS throttles the moment the screen locks. A real
 * served file is what keeps capture alive in a pocket.
 */
const WORKLET_URL = '/live/worklet.js';

/** A looping silent element keeps the iOS media session in playback mode. */
const SILENT_WAV_URL = '/live/silence.wav';

declare global {
  interface Window {
    /** Safari still exposes AudioContext only under its prefix on older iOS. */
    webkitAudioContext?: typeof AudioContext;
  }
}


/** Callbacks the page supplies; each is optional. */
export interface AudioEngineOptions {
  /** Base64 PCM16 ready to send upstream. */
  onChunk?: (base64: string) => void;
  /** Input level, 0..1, for the orb. */
  onLevel?: (rms: number) => void;
  /** True while the model's voice is playing. */
  onPlaybackState?: (playing: boolean) => void;
  /** Human-readable problems worth surfacing, e.g. a refused microphone. */
  onNotice?: (message: string) => void;
}

/** The control surface the page drives; it never touches the graph directly. */
export interface AudioEngine {
  start: () => Promise<void>;
  setMuted: (muted: boolean) => void;
  playPcmChunk: (base64: string) => void;
  stopPlayback: () => void;
  playWakeChime: (onDone?: () => void) => void;
  teardown: () => void;
  /** False when capture fell back to a ScriptProcessorNode, which iOS throttles. */
  isUsingWorklet: () => boolean;
  hasWakeLock: () => boolean;
}

/** Not in the DOM lib on every target; the API is behind a permission prompt. */
interface WakeLockSentinel {
  release: () => Promise<void>;
  released: boolean;
}

export function createAudioEngine(options: AudioEngineOptions): AudioEngine {
  const onChunk = options.onChunk || function () {};
  const onLevel = options.onLevel || function () {};
  const onPlaybackState = options.onPlaybackState || function () {};
  const onNotice = options.onNotice || function () {};

  let captureCtx: AudioContext | null = null;
  let playCtx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let silentAudio: HTMLAudioElement | null = null;
  let playHead = 0;
  let activeSources: AudioBufferSourceNode[] = [];
  let muted = false;
  let stopped = false;
  let wakeLock: WakeLockSentinel | null = null;
  let usingWorklet = false;

  // ---------- conversion ----------

  function downsample(buffer: Float32Array, inputRate: number): Float32Array {
    if (inputRate === TARGET_RATE) return buffer;
    var ratio = inputRate / TARGET_RATE;
    var length = Math.round(buffer.length / ratio);
    var result = new Float32Array(length);
    var offsetResult = 0;
    var offsetBuffer = 0;
    while (offsetResult < length) {
      var nextOffset = Math.round((offsetResult + 1) * ratio);
      var accum = 0;
      var count = 0;
      for (var i = offsetBuffer; i < nextOffset && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : buffer[offsetBuffer] || 0;
      offsetResult++;
      offsetBuffer = nextOffset;
    }
    return result;
  }

  function toBase64Pcm16(floats: Float32Array): string {
    var pcm = new Int16Array(floats.length);
    for (var i = 0; i < floats.length; i++) {
      var s = Math.max(-1, Math.min(1, floats[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    var bytes = new Uint8Array(pcm.buffer);
    var binary = '';
    var CHUNK = 0x8000;
    for (var j = 0; j < bytes.length; j += CHUNK) {
      binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(j, j + CHUNK)));
    }
    return btoa(binary);
  }

  // ---------- wake lock ----------

  // A phone that sleeps stops delivering microphone audio, so the call
  // silently becomes one-way. The lock is re-requested on visibility
  // because the browser releases it whenever the page is hidden.
  function requestWakeLock() {
    if (stopped) return;
    if (!('wakeLock' in navigator)) return;
    try {
      navigator.wakeLock.request('screen').then(function (lock) {
        if (stopped) { try { lock.release(); } catch (e) {} return; }
        wakeLock = lock;
        lock.addEventListener('release', function () { wakeLock = null; });
      }).catch(function () {
        // Denied locks are not fatal; the call continues without one.
      });
    } catch (e) {}
  }

  function releaseWakeLock() {
    if (!wakeLock) return;
    try { wakeLock.release(); } catch (e) {}
    wakeLock = null;
  }

  /**
   * Returning to the page must restore the call, not just the screen.
   * An audio context suspended by the OS stays suspended until something
   * resumes it, and a call that looks live while capturing nothing is
   * worse than one that admits it stopped.
   */
  function handleVisibility() {
    if (stopped) return;

    requestWakeLock();

    if (silentAudio && silentAudio.paused && !stopped) {
      try { silentAudio.play().catch(function () {}); } catch (e) {}
    }

    var contexts = [captureCtx, playCtx];
    var resumed = false;
    for (var i = 0; i < contexts.length; i++) {
      var ctx = contexts[i];
      if (ctx && ctx.state === 'suspended') {
        resumed = true;
        try { ctx.resume(); } catch (e) {}
      }
    }
    if (resumed && document.visibilityState === 'visible') {
      onNotice('Audio resumed after the screen was off.');
    }
  }

  // ---------- playback ----------

  function ensurePlayCtx() {
    if (!playCtx || playCtx.state === 'closed') {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      playCtx = new Ctx({ sampleRate: OUTPUT_RATE });
    }
    if (playCtx.state === 'suspended') playCtx.resume();
    return playCtx;
  }

  function playPcmChunk(base64: string): void {
    if (stopped) return;
    var ctx = ensurePlayCtx();
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var pcm = new Int16Array(bytes.buffer);
    if (!pcm.length) return;

    var buffer = ctx.createBuffer(1, pcm.length, OUTPUT_RATE);
    var channel = buffer.getChannelData(0);
    for (var j = 0; j < pcm.length; j++) channel[j] = pcm[j] / 32768;

    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    var now = ctx.currentTime;
    if (playHead < now) playHead = now + 0.03;
    src.start(playHead);
    playHead += buffer.duration;

    activeSources.push(src);
    src.onended = function () {
      var idx = activeSources.indexOf(src);
      if (idx !== -1) activeSources.splice(idx, 1);
      if (!activeSources.length) onPlaybackState(false);
    };
    onPlaybackState(true);
  }

  function stopPlayback() {
    for (var i = 0; i < activeSources.length; i++) {
      try { activeSources[i].stop(); } catch (e) {}
    }
    activeSources = [];
    playHead = 0;
    onPlaybackState(false);
  }

  /**
   * A short rising two-tone chime that says "I'm back" before the agent
   * speaks. Synthesized here so the page stays one self-contained document
   * with no asset to serve. onDone fires once the cue has finished, which is
   * what lets the page unmute and wake the call after the sound, not before.
   */
  function playWakeChime(onDone?: () => void): void {
    function after(ms: number): void {
      setTimeout(function () { if (onDone) onDone(); }, ms);
    }
    if (stopped) { after(0); return; }
    var ctx;
    try { ctx = ensurePlayCtx(); } catch (e) { after(0); return; }

    var now = ctx.currentTime;
    var notes = [
      { freq: 659.25, at: 0.00, dur: 0.16 },
      { freq: 880.00, at: 0.18, dur: 0.30 }
    ];
    var total = 0.18 + 0.30;
    for (var i = 0; i < notes.length; i++) {
      var note = notes[i];
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.at);
      gain.gain.setValueAtTime(0.0001, now + note.at);
      gain.gain.exponentialRampToValueAtTime(0.22, now + note.at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.at);
      osc.stop(now + note.at + note.dur + 0.03);
    }
    after(Math.round((total + 0.05) * 1000));
  }

  // ---------- capture ----------

  /**
   * The capture graph, or a clear failure.
   *
   * Capture functions run only after start() has built the graph, so these are
   * never null in practice. Asserting it once here beats sprinkling non-null
   * assertions, and if the invariant is ever broken the message says so instead
   * of a bare "cannot read property of null".
   */
  function requireCapture(): { ctx: AudioContext; source: MediaStreamAudioSourceNode; sink: GainNode } {
    if (!captureCtx || !sourceNode || !silentGain) {
      throw new Error('live audio: capture graph used before start()');
    }
    return { ctx: captureCtx, source: sourceNode, sink: silentGain };
  }

  function handleSamples(samples: Float32Array, rms: number): void {
    onLevel(rms);
    if (stopped || muted) return;
    onChunk(toBase64Pcm16(downsample(samples, requireCapture().ctx.sampleRate)));
  }

  /** Wire a registered worklet node into the graph. */
  function connectWorkletNode() {
    const { ctx, source, sink } = requireCapture();
    workletNode = new AudioWorkletNode(ctx, 'chambervoice-capture');
    workletNode.port.onmessage = function (event) {
      var data = event.data;
      if (!data) return;
      if (data.samples) handleSamples(data.samples, data.rms);
      else onLevel(data.rms);
    };
    source.connect(workletNode);
    // The worklet produces no output, but the graph still needs a sink to stay
    // scheduled in some browsers.
    workletNode.connect(sink);
    usingWorklet = true;
  }

  function attachWorklet() {
    // The served file is the primary path: WebKit refuses addModule() on a blob
    // URL from some origins, and failing over to a ScriptProcessorNode means
    // capture dies as soon as an iOS screen locks.
    return requireCapture().ctx.audioWorklet
      .addModule(WORKLET_URL)
      .then(connectWorkletNode)
      .catch(function () {
        // Fallback: fetch the same file and register it through a blob, for
        // browsers that reject the direct module load but accept a blob.
        return fetch(WORKLET_URL)
          .then(function (res) { return res.text(); })
          .then(function (source) {
            var blob = new Blob([source], { type: 'application/javascript' });
            var url = URL.createObjectURL(blob);
            return requireCapture().ctx.audioWorklet
              .addModule(url)
              .then(function () {
                URL.revokeObjectURL(url);
                connectWorkletNode();
              })
              .catch(function (err) {
                URL.revokeObjectURL(url);
                throw err;
              });
          })
          .catch(function () {
            // Last resort. Throttled when backgrounded, but better than silence.
            attachScriptProcessor();
          });
      });
  }

  /**
   * Legacy path for browsers without AudioWorklet. Throttled in the
   * background, which is exactly the weakness the worklet fixes, so it is
   * only ever a fallback.
   */
  function attachScriptProcessor() {
    const { ctx: capCtx, source: capSource, sink: capSink } = requireCapture();
    scriptNode = capCtx.createScriptProcessor(4096, 1, 1);
    var hangoverSamples = Math.round(capCtx.sampleRate * 0.60);
    var hangoverRemaining = 0;
    var isVoicing = false;

    scriptNode.onaudioprocess = function (event) {
      var out = event.outputBuffer.getChannelData(0);
      out.fill(0);
      if (stopped) return;
      var input = event.inputBuffer.getChannelData(0);
      var sum = 0;
      for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
      var rms = Math.sqrt(sum / input.length);

      if (muted) {
        onLevel(rms);
        return;
      }

      if (rms >= 0.016) {
        hangoverRemaining = hangoverSamples;
        isVoicing = true;
        handleSamples(input, rms);
        return;
      }

      if (isVoicing) {
        hangoverRemaining -= input.length;
        if (hangoverRemaining > 0) {
          handleSamples(input, rms);
          return;
        }
        isVoicing = false;
      }

      onLevel(rms);
    };
    capSource.connect(scriptNode);
    scriptNode.connect(capSink);
    usingWorklet = false;
  }

  function start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('NO_MEDIA_DEVICES'));
    }

    stopped = false;
    muted = false;
    playHead = 0;
    activeSources = [];
    if (stream) {
      try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
      stream = null;
    }
    if (captureCtx && captureCtx.state === 'closed') {
      captureCtx = null;
    }
    if (playCtx && playCtx.state === 'closed') {
      playCtx = null;
    }

    return navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    }).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!captureCtx || captureCtx.state === 'closed') {
        captureCtx = new Ctx();
      }
      if (captureCtx.state === 'suspended') captureCtx.resume();
      ensurePlayCtx();

      sourceNode = captureCtx.createMediaStreamSource(stream);
      silentGain = captureCtx.createGain();
      silentGain.gain.value = 0;
      silentGain.connect(captureCtx.destination);

      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('pageshow', handleVisibility);
      window.addEventListener('focus', handleVisibility);

      if (captureCtx) {
        captureCtx.onstatechange = function () {
          if (!stopped && captureCtx && captureCtx.state === 'suspended') {
            try { captureCtx.resume(); } catch (e) {}
          }
        };
      }
      if (playCtx) {
        playCtx.onstatechange = function () {
          if (!stopped && playCtx && playCtx.state === 'suspended') {
            try { playCtx.resume(); } catch (e) {}
          }
        };
      }

      requestWakeLock();

      // Background silent audio playback loop keeps iOS WebKit active during screen lock
      try {
        if (!silentAudio) {
          silentAudio = document.createElement('audio');
          silentAudio.setAttribute('playsinline', '');
          silentAudio.setAttribute('webkit-playsinline', '');
          silentAudio.loop = true;
          silentAudio.src = '/live/silence.wav';
          silentAudio.volume = 0.01;
          silentAudio.onpause = function () {
            if (!stopped && silentAudio) {
              setTimeout(function () {
                if (!stopped && silentAudio && silentAudio.paused) {
                  try { silentAudio.play().catch(function () {}); } catch (e) {}
                }
              }, 100);
            }
          };
        }
        var playPromise = silentAudio.play();
        if (playPromise && playPromise.catch) {
          playPromise.catch(function () {
            if (silentAudio) {
              silentAudio.src = SILENT_WAV_URL;
              silentAudio.play().catch(function () {});
            }
          });
        }
      } catch (e) {}

      // MediaSession integration maintains PlayAndRecord VoIP category in iOS
      try {
        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: 'ChamberVoice Call',
            artist: 'OpenChamber',
          });
          navigator.mediaSession.playbackState = 'playing';
        }
      } catch (e) {}

      if (captureCtx.audioWorklet && window.AudioWorkletNode) {
        return attachWorklet();
      }
      attachScriptProcessor();
      return undefined;
    });
  }

  function setMuted(next: boolean): void {
    muted = next;
    if (workletNode) workletNode.port.postMessage({ muted: next });
  }

  function teardown() {
    stopped = true;
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('pageshow', handleVisibility);
    window.removeEventListener('focus', handleVisibility);
    if (captureCtx) { captureCtx.onstatechange = null; }
    if (playCtx) { playCtx.onstatechange = null; }
    if (silentAudio) {
      try {
        silentAudio.onpause = null;
        silentAudio.pause();
        silentAudio.removeAttribute('src');
        silentAudio.load();
      } catch (e) {}
      silentAudio = null;
    }
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'none';
      }
    } catch (e) {}
    releaseWakeLock();
    stopPlayback();
    if (workletNode) { try { workletNode.disconnect(); workletNode.port.onmessage = null; } catch (e) {} workletNode = null; }
    if (scriptNode) { try { scriptNode.disconnect(); } catch (e) {} scriptNode = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (silentGain) { try { silentGain.disconnect(); } catch (e) {} silentGain = null; }
    if (stream) { stream.getTracks().forEach(function (track) { track.stop(); }); stream = null; }
    if (captureCtx) { try { captureCtx.close(); } catch (e) {} captureCtx = null; }
    if (playCtx) { try { playCtx.close(); } catch (e) {} playCtx = null; }
  }

  return {
    start: start,
    setMuted: setMuted,
    playPcmChunk: playPcmChunk,
    stopPlayback: stopPlayback,
    playWakeChime: playWakeChime,
    teardown: teardown,
    isUsingWorklet: function () { return usingWorklet; },
    hasWakeLock: function () { return Boolean(wakeLock); }
  };
}

