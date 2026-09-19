/**
 * The live voice window.
 *
 * Served from a publicly reachable origin over HTTPS, so the browser treats it
 * as a real secure origin and permits getUserMedia. This is the whole reason
 * the page exists: the extension panel runs in a sandboxed iframe with an
 * opaque origin, where microphone capture is refused by the browser itself
 * with "Invalid security origin" before any JavaScript runs.
 *
 * The page captures continuously at 16kHz and streams PCM16 over a WebSocket,
 * so speech reaches Gemini live rather than in committed segments.
 */

const escapeJs = (value: string): string =>
  value.replace(/[\\'"<>&\u2028\u2029]/g, (ch) => {
    const map: Record<string, string> = {
      '\\': '\\\\',
      "'": "\\'",
      '"': '\\"',
      '<': '\\u003c',
      '>': '\\u003e',
      '&': '\\u0026',
      '\u2028': '\\u2028',
      '\u2029': '\\u2029',
    };
    return map[ch] ?? ch;
  });

export interface LivePageOptions {
  token: string;
  wsPath?: string;
}

export function renderLivePage(options: LivePageOptions): string {
  const token = escapeJs(options.token);
  const wsPath = escapeJs(options.wsPath ?? '/live/ws');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>ChamberVoice Live</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b0d10;
    color: #e6e8ec;
    font-family: ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
  }
  main { width: 100%; max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.05rem; font-weight: 600; letter-spacing: 0.01em; margin: 0 0 0.35rem; }
  .sub { font-size: 0.82rem; color: #8b94a3; margin: 0 0 2rem; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 96px; margin-bottom: 1.75rem;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: #3d7dff; opacity: 0.85;
    transition: height 70ms linear;
  }
  #state {
    font-size: 0.86rem; font-weight: 500; margin-bottom: 0.4rem;
  }
  #detail { font-size: 0.78rem; color: #8b94a3; min-height: 1.2rem; }
  button {
    margin-top: 1.9rem; padding: 0.62rem 1.4rem; font-size: 0.85rem;
    font-family: inherit; font-weight: 500; color: #e6e8ec;
    background: #1a1f27; border: 1px solid #2c333e; border-radius: 7px;
    cursor: pointer;
  }
  button:hover { background: #222831; }
  button:disabled { opacity: 0.45; cursor: default; }
  .ok { color: #4ade80; }
  .warn { color: #fbbf24; }
  .err { color: #f87171; }
  .hint {
    margin-top: 1.5rem; font-size: 0.74rem; color: #6b7280; line-height: 1.6;
  }
</style>
</head>
<body>
<main>
  <h1>ChamberVoice Live</h1>
  <p class="sub">Microphone window. Keep this open while you talk.</p>
  <div id="bars"></div>
  <div id="state">Requesting microphone</div>
  <div id="detail">Allow access when the browser asks.</div>
  <button id="stop" disabled>End voice session</button>
  <p class="hint">Audio is captured here and streamed to your ChamberVoice service. Closing this window stops the microphone.</p>
</main>
<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;

  var barsEl = document.getElementById('bars');
  var stateEl = document.getElementById('state');
  var detailEl = document.getElementById('detail');
  var stopEl = document.getElementById('stop');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;

  function setState(text, cls) {
    stateEl.textContent = text;
    stateEl.className = cls || '';
  }

  function setDetail(text) {
    detailEl.textContent = text || '';
  }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 88 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(92, h)) + 'px';
    }
  }

  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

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

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setState('Listening', 'ok');
      setDetail('Speak normally. Audio is streaming live.');
      stopEl.disabled = false;
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setState('Disconnected', 'warn');
      setDetail(event.reason || 'The voice connection closed. Reopen from the panel.');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setState('Connection error', 'err');
      setDetail('Could not reach the ChamberVoice service.');
    };
  }

  function startCapture() {
    var constraints = {
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setState('Microphone unavailable', 'err');
      setDetail('This browser exposes no microphone API on this page.');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route to a muted gain node so the graph runs without echoing the mic.
      var muted = audioCtx.createGain();
      muted.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);
        paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        var pcm = downsample(input, inputRate);
        ws.send(JSON.stringify({ type: 'audioInput', pcmBase64: toBase64Pcm16(pcm) }));
      };

      sourceNode.connect(processor);
      processor.connect(muted);
      muted.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setState('Microphone blocked', 'err');
      if (name === 'NotAllowedError') {
        setDetail('Permission was denied. Allow microphone access for this site, then reload.');
      } else if (name === 'NotFoundError') {
        setDetail('No microphone was found on this device.');
      } else {
        setDetail(name + ': ' + ((err && err.message) || 'Microphone could not be opened.'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
      stream = null;
    }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    stopEl.disabled = true;
  }

  stopEl.addEventListener('click', function () {
    teardown();
    setState('Voice session ended', '');
    setDetail('You can close this window.');
  });

  window.addEventListener('beforeunload', teardown);

  resetBars();
  startCapture();
})();
</script>
</body>
</html>`;
}
