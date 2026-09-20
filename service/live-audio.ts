/**
 * Microphone capture and call resilience for the voice page.
 *
 * Two problems are solved here, both of which made a phone call unusable.
 *
 * The first is capture. `ScriptProcessorNode` is deprecated and runs on the
 * main thread, so it is throttled the moment the page stops being foreground
 * and it competes with rendering even when it is. An `AudioWorklet` runs on
 * the audio thread, which browsers keep servicing far longer and at a steady
 * cadence. The old node is still built when a worklet cannot be created, so a
 * browser without it degrades rather than failing.
 *
 * The second is the screen turning off. The page holds a screen Wake Lock for
 * the duration of a call so the phone does not sleep mid-conversation, and
 * re-acquires it on return because the lock is dropped whenever the page is
 * hidden. Even with that, an OS can still suspend audio, so the page detects a
 * suspended context and tells the user plainly instead of appearing to listen
 * while hearing nothing.
 */

/** Sample rate Gemini expects for inbound audio. */
export const TARGET_RATE = 16000;

/** Sample rate Gemini produces. */
export const OUTPUT_RATE = 24000;

/**
 * Generate a valid mono PCM WAV buffer of pure silence.
 * Used for background audio playback on iOS WebKit to maintain VoIP/Audio session.
 */
export function generateSilentWav(durationSeconds = 1): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.max(80, Math.round(sampleRate * durationSeconds));
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);

  // fmt chunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  // data chunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  // data bytes are already 0x00 (silence)

  return buffer;
}

/**
 * The capture worklet, as a module source string.
 *
 * Loaded through a blob URL because the voice page is one self-contained
 * document: adding a second served file would mean a second route, a second
 * token check, and another thing to keep in sync with the page.
 */
export function renderCaptureWorkletSource(): string {
  return `
class ChamberVoiceCapture extends AudioWorkletProcessor {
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
`;
}

/**
 * Capture, playback, wake lock and resume handling, as browser source.
 *
 * Exposes a small control surface to the page so the page owns presentation
 * and this owns the audio pipeline.
 */
export function renderAudioScript(): string {
  const silentWavBase64 = generateSilentWav(0.5).toString('base64');
  return `
(function (global) {
  'use strict';

  var TARGET_RATE = ${TARGET_RATE};
  var OUTPUT_RATE = ${OUTPUT_RATE};
  var WORKLET_SOURCE = ${JSON.stringify(renderCaptureWorkletSource())};
  var SILENT_WAV_URL = 'data:audio/wav;base64,${silentWavBase64}';

  function createAudioEngine(options) {
    var onChunk = options.onChunk || function () {};
    var onLevel = options.onLevel || function () {};
    var onPlaybackState = options.onPlaybackState || function () {};
    var onNotice = options.onNotice || function () {};

    var captureCtx = null;
    var playCtx = null;
    var stream = null;
    var sourceNode = null;
    var workletNode = null;
    var scriptNode = null;
    var silentGain = null;
    var silentAudio = null;
    var playHead = 0;
    var activeSources = [];
    var muted = false;
    var stopped = false;
    var wakeLock = null;
    var usingWorklet = false;

    // ---------- conversion ----------

    function downsample(buffer, inputRate) {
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

    function toBase64Pcm16(floats) {
      var pcm = new Int16Array(floats.length);
      for (var i = 0; i < floats.length; i++) {
        var s = Math.max(-1, Math.min(1, floats[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      var bytes = new Uint8Array(pcm.buffer);
      var binary = '';
      var CHUNK = 0x8000;
      for (var j = 0; j < bytes.length; j += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(j, j + CHUNK));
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
        var Ctx = global.AudioContext || global.webkitAudioContext;
        playCtx = new Ctx({ sampleRate: OUTPUT_RATE });
      }
      if (playCtx.state === 'suspended') playCtx.resume();
      return playCtx;
    }

    function playPcmChunk(base64) {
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
    function playWakeChime(onDone) {
      function after(ms) {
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

    function handleSamples(samples, rms) {
      onLevel(rms);
      if (stopped || muted) return;
      onChunk(toBase64Pcm16(downsample(samples, captureCtx.sampleRate)));
    }

    function attachWorklet() {
      // First attempt loading from dedicated HTTP route to satisfy strict iOS Safari origin policies
      return captureCtx.audioWorklet.addModule('/live/worklet.js').then(function () {
        workletNode = new AudioWorkletNode(captureCtx, 'chambervoice-capture');
        workletNode.port.onmessage = function (event) {
          var data = event.data;
          if (!data) return;
          if (data.samples) handleSamples(data.samples, data.rms);
          else onLevel(data.rms);
        };
        sourceNode.connect(workletNode);
        // The worklet produces no output, but the graph still needs a sink to
        // stay scheduled in some browsers.
        workletNode.connect(silentGain);
        usingWorklet = true;
      }).catch(function () {
        var blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
        var url = URL.createObjectURL(blob);
        return captureCtx.audioWorklet.addModule(url).then(function () {
          URL.revokeObjectURL(url);
          workletNode = new AudioWorkletNode(captureCtx, 'chambervoice-capture');
          workletNode.port.onmessage = function (event) {
            var data = event.data;
            if (!data) return;
            if (data.samples) handleSamples(data.samples, data.rms);
            else onLevel(data.rms);
          };
          sourceNode.connect(workletNode);
          workletNode.connect(silentGain);
          usingWorklet = true;
        }).catch(function () {
          URL.revokeObjectURL(url);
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
      scriptNode = captureCtx.createScriptProcessor(4096, 1, 1);
      var hangoverSamples = Math.round(captureCtx.sampleRate * 0.60);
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
      sourceNode.connect(scriptNode);
      scriptNode.connect(silentGain);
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
        var Ctx = global.AudioContext || global.webkitAudioContext;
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

        if (captureCtx.audioWorklet && global.AudioWorkletNode) {
          return attachWorklet();
        }
        attachScriptProcessor();
        return undefined;
      });
    }

    function setMuted(next) {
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

  global.ChamberVoiceAudio = { create: createAudioEngine };
})(window);
`;
}
