// service/live-server.ts
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

// service/live-session.js
import crypto from "node:crypto";
var LIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1e3;
var safeEqual = (a, b) => {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
};
var LiveSessionTokens = class {
  tokens = /* @__PURE__ */ new Map();
  ttlMs;
  now;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS;
    this.now = options.now ?? Date.now;
  }
  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  mint() {
    this.tokens.clear();
    const createdAt = this.now();
    const entry = {
      token: crypto.randomBytes(32).toString("hex"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }
  find(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual(entry.token, candidate)) return entry;
    }
    return null;
  }
  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  verify(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    return { ok: true };
  }
  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  redeem(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: "already-redeemed" };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }
  revokeAll() {
    this.tokens.clear();
  }
  activeCount() {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
};

// service/live-page.js
var escapeJs = (value) => value.replace(/[\\'"<>&\u2028\u2029]/g, (ch) => {
  const map = {
    "\\": "\\\\",
    "'": "\\'",
    '"': '\\"',
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029"
  };
  return map[ch] ?? ch;
});
function renderLivePage(options) {
  const token = escapeJs(options.token);
  const wsPath = escapeJs(options.wsPath ?? "/live/ws");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>ChamberVoice Live</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0f17;
    --surf: #121824;
    --surf-muted: #182030;
    --surf-subtle: #1e293b;
    --border-col: #202a3c;
    --border-subtle: rgba(255, 255, 255, 0.07);
    --txt: #f1f5f9;
    --txt-muted: #94a3b8;
    --txt-faint: rgba(255, 255, 255, 0.35);
    --prim: #3b82f6;
    --prim-fg: #ffffff;
    --succ: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --rad: 6px;
    --font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono-family: ui-monospace, "SF Mono", monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--txt);
    font-family: var(--font-family);
    font-size: 13px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .top-toolbar {
    display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 10px 14px;
    background: var(--surf); border-bottom: 1px solid var(--border-col);
    flex-shrink: 0;
  }
  .toolbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .brand { font-size: 13px; font-weight: 600; letter-spacing: 0.01em; white-space: nowrap; }
  .status-badge {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 9px; border-radius: 999px;
    background: var(--surf-muted); border: 1px solid var(--border-col);
    font-size: 11px; color: var(--txt-muted); white-space: nowrap;
  }
  .status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--txt-faint); flex-shrink: 0; }
  .status-badge.live .status-dot { background: var(--succ); box-shadow: 0 0 0 3px rgba(16,185,129,0.15); }
  .status-badge.live { color: var(--succ); }
  .status-badge.speaking .status-dot { background: var(--prim); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
  .status-badge.speaking { color: var(--prim); }
  .status-badge.error .status-dot { background: var(--err); }
  .status-badge.error { color: var(--err); }
  .status-badge.muted .status-dot { background: var(--warn); }
  .status-badge.muted { color: var(--warn); }

  .toolbar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    padding: 6px 12px; font-family: inherit; font-size: 12px; font-weight: 500;
    color: var(--txt); background: var(--surf-muted);
    border: 1px solid var(--border-col); border-radius: var(--rad);
    cursor: pointer; white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .btn:hover:not(:disabled) { background: var(--surf-subtle); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn-primary { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--prim); }
  .btn-danger { background: var(--err); border-color: var(--err); color: #fff; }
  .btn-danger:hover:not(:disabled) { filter: brightness(1.08); background: var(--err); }
  .btn-warn { background: var(--warn); border-color: var(--warn); color: #1a1205; }
  .btn-warn:hover:not(:disabled) { filter: brightness(1.08); background: var(--warn); }

  .content-container {
    flex: 1; display: grid; grid-template-columns: 1fr 260px;
    gap: 12px; padding: 12px; min-height: 0;
  }
  @media (max-width: 720px) {
    .content-container { grid-template-columns: 1fr; }
    .side-column { display: none; }
  }

  .main-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .side-column { display: flex; flex-direction: column; gap: 12px; min-height: 0; }

  .section-card {
    background: var(--surf); border: 1px solid var(--border-col);
    border-radius: var(--rad); overflow: hidden;
    display: flex; flex-direction: column; min-height: 0;
  }
  .section-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 12px; border-bottom: 1px solid var(--border-subtle); flex-shrink: 0;
  }
  .section-title {
    font-size: 11px; font-weight: 600; text-transform: uppercase;
    letter-spacing: 0.06em; color: var(--txt-muted);
  }

  .voice-stage { padding: 18px 14px 14px; flex-shrink: 0; }
  #bars {
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; height: 72px; margin-bottom: 14px;
  }
  #bars i {
    display: block; width: 5px; height: 4px; border-radius: 2px;
    background: var(--prim); opacity: 0.85; transition: height 70ms linear;
  }
  body.is-speaking #bars i { background: var(--succ); }
  body.is-muted #bars i { background: var(--txt-faint); }
  .voice-status-row { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .voice-status-text { font-size: 12.5px; font-weight: 500; text-align: center; }
  .voice-activity-label {
    display: block; margin-top: 5px; font-size: 11px;
    color: var(--txt-faint); text-align: center; font-family: var(--mono-family);
  }

  .transcript-container { flex: 1; min-height: 0; }
  .transcript-box {
    flex: 1; overflow-y: auto; padding: 10px 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .message-row { display: flex; flex-direction: column; gap: 2px; }
  .message-row.user { align-items: flex-end; }
  .message-bubble {
    max-width: 88%; padding: 7px 10px; border-radius: var(--rad);
    font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
  }
  .message-bubble.user { background: var(--prim); border-color: var(--prim); color: var(--prim-fg); }
  .message-bubble.log {
    background: transparent; border: none; padding: 2px 0;
    color: var(--txt-muted); font-size: 11.5px; font-family: var(--mono-family);
  }
  .message-bubble.notice { color: var(--txt-muted); }
  .message-bubble.success { color: var(--succ); }
  .message-bubble.error { color: var(--err); }
  .message-bubble.streaming::after {
    content: ''; display: inline-block; width: 6px; height: 12px;
    margin-left: 3px; vertical-align: -2px; background: currentColor;
    opacity: 0.5; animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink { to { visibility: hidden; } }
  .message-time { font-size: 10px; color: var(--txt-faint); padding: 0 2px; }
  .empty-state {
    margin: auto; text-align: center; color: var(--txt-faint);
    font-size: 12px; padding: 20px;
  }

  .session-list { overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
  .session-item {
    padding: 7px 9px; border-radius: var(--rad);
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
  }
  .session-title {
    font-size: 12px; font-weight: 500; margin-bottom: 3px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-meta { font-size: 10.5px; color: var(--txt-faint); font-family: var(--mono-family); }
  .session-meta.busy { color: var(--warn); }
  .session-meta.idle { color: var(--succ); }

  .hint {
    padding: 9px 12px; font-size: 11px; color: var(--txt-faint);
    line-height: 1.55; border-top: 1px solid var(--border-subtle);
  }
  .transcript-box::-webkit-scrollbar, .session-list::-webkit-scrollbar { width: 8px; }
  .transcript-box::-webkit-scrollbar-thumb, .session-list::-webkit-scrollbar-thumb {
    background: var(--surf-subtle); border-radius: 4px;
  }
</style>
</head>
<body>

<div class="top-toolbar">
  <div class="toolbar-left">
    <span class="brand">ChamberVoice Live</span>
    <div class="status-badge" id="statusBadge">
      <span class="status-dot"></span>
      <span id="statusText">Starting</span>
    </div>
  </div>
  <div class="toolbar-actions">
    <button class="btn" id="btnMute" disabled>Mute</button>
    <button class="btn btn-warn" id="btnStopAudio" style="display:none;">Stop audio</button>
    <button class="btn btn-danger" id="btnHangUp" disabled>Hang up</button>
  </div>
</div>

<div class="content-container">
  <div class="main-column">
    <div class="section-card">
      <div class="voice-stage">
        <div id="bars"></div>
        <div class="voice-status-row">
          <span class="voice-status-text" id="voiceStatusText">Requesting microphone</span>
        </div>
        <span class="voice-activity-label" id="activityLabel">Allow access when the browser asks</span>
      </div>
    </div>

    <div class="section-card transcript-container">
      <div class="section-header">
        <span class="section-title">Live transcript</span>
      </div>
      <div class="transcript-box" id="transcriptBox">
        <div class="empty-state">The conversation will appear here.</div>
      </div>
    </div>
  </div>

  <div class="side-column">
    <div class="section-card" style="flex:1;">
      <div class="section-header">
        <span class="section-title">Active sessions</span>
        <span class="section-title" id="sessionCount">0</span>
      </div>
      <div class="session-list" id="sessionList">
        <div class="empty-state">No active sessions.</div>
      </div>
    </div>
    <div class="section-card">
      <p class="hint" style="border-top:none;margin:0;">
        Audio is captured and played here so echo cancellation works.
        Closing this window ends the microphone.
      </p>
    </div>
  </div>
</div>

<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var BAR_COUNT = 32;
  var TARGET_RATE = 16000;
  var OUTPUT_RATE = 24000;

  var barsEl = document.getElementById('bars');
  var statusBadge = document.getElementById('statusBadge');
  var statusText = document.getElementById('statusText');
  var voiceStatusText = document.getElementById('voiceStatusText');
  var activityLabel = document.getElementById('activityLabel');
  var transcriptBox = document.getElementById('transcriptBox');
  var sessionList = document.getElementById('sessionList');
  var sessionCount = document.getElementById('sessionCount');
  var btnMute = document.getElementById('btnMute');
  var btnStopAudio = document.getElementById('btnStopAudio');
  var btnHangUp = document.getElementById('btnHangUp');

  var bars = [];
  for (var i = 0; i < BAR_COUNT; i++) {
    var bar = document.createElement('i');
    barsEl.appendChild(bar);
    bars.push(bar);
  }

  var ws = null;
  var audioCtx = null;
  var playCtx = null;
  var stream = null;
  var sourceNode = null;
  var processor = null;
  var stopped = false;
  var muted = false;
  var playHead = 0;
  var activeSources = [];
  var turns = {};

  function setStatus(cls, text) {
    statusBadge.className = 'status-badge' + (cls ? ' ' + cls : '');
    statusText.textContent = text;
  }
  function setVoiceText(text) { voiceStatusText.textContent = text; }
  function setActivity(text) { activityLabel.textContent = text; }

  function paint(level) {
    for (var i = 0; i < bars.length; i++) {
      var falloff = 1 - Math.abs(i - bars.length / 2) / (bars.length / 1.5);
      var h = 4 + level * 64 * Math.max(0.15, falloff) * (0.65 + Math.random() * 0.35);
      bars[i].style.height = Math.max(4, Math.min(68, h)) + 'px';
    }
  }
  function resetBars() {
    for (var i = 0; i < bars.length; i++) bars[i].style.height = '4px';
  }

  // ---------- transcript ----------

  function clearEmpty(container) {
    var empty = container.querySelector('.empty-state');
    if (empty) empty.remove();
  }

  function classifyNotice(text, bubble) {
    if (text.indexOf('[Error]') === 0) bubble.classList.add('error');
    else if (text.indexOf('[Notice]') === 0 || text.indexOf('[Supervisor]') === 0) bubble.classList.add('notice');
    else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) bubble.classList.add('success');
  }

  function appendTranscript(role, text, turnId, isFinal) {
    if (turnId && turns[turnId]) {
      var existing = turns[turnId];
      if (text) existing.textContent += text;
      if (isFinal) {
        existing.classList.remove('streaming');
        delete turns[turnId];
      }
      transcriptBox.scrollTop = transcriptBox.scrollHeight;
      return;
    }
    if (!text) return;

    clearEmpty(transcriptBox);

    var row = document.createElement('div');
    row.className = 'message-row ' + role;

    var bubble = document.createElement('div');
    bubble.className = 'message-bubble ' + (role === 'tool' ? 'log' : role);
    classifyNotice(text, bubble);
    bubble.textContent = text;

    var time = document.createElement('span');
    time.className = 'message-time';
    var now = new Date();
    time.textContent = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);

    row.appendChild(bubble);
    row.appendChild(time);
    transcriptBox.appendChild(row);
    transcriptBox.scrollTop = transcriptBox.scrollHeight;

    if (turnId && !isFinal) {
      bubble.classList.add('streaming');
      turns[turnId] = bubble;
    }
  }

  function renderSessions(list) {
    sessionList.innerHTML = '';
    sessionCount.textContent = String(list.length);
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No active sessions.';
      sessionList.appendChild(empty);
      return;
    }
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var item = document.createElement('div');
      item.className = 'session-item';
      var title = document.createElement('div');
      title.className = 'session-title';
      title.textContent = s.title || s.id;
      var meta = document.createElement('div');
      meta.className = 'session-meta ' + (s.activity === 'busy' ? 'busy' : s.activity === 'idle' ? 'idle' : '');
      meta.textContent = (s.activity || 'unknown') + (s.worktree ? ' | ' + s.worktree : '');
      item.appendChild(title);
      item.appendChild(meta);
      sessionList.appendChild(item);
    }
  }

  // ---------- playback ----------

  function ensurePlayCtx() {
    if (!playCtx) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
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
      if (!activeSources.length) onPlaybackIdle();
    };
    onPlaybackBusy();
  }

  function stopPlayback() {
    for (var i = 0; i < activeSources.length; i++) {
      try { activeSources[i].stop(); } catch (e) {}
    }
    activeSources = [];
    playHead = 0;
    onPlaybackIdle();
  }

  function onPlaybackBusy() {
    document.body.classList.add('is-speaking');
    btnStopAudio.style.display = 'inline-flex';
    setStatus('speaking', 'Speaking');
    setVoiceText('Gemini is speaking');
    setActivity('Interrupt at any time by speaking');
  }

  function onPlaybackIdle() {
    document.body.classList.remove('is-speaking');
    btnStopAudio.style.display = 'none';
    if (stopped) return;
    if (muted) {
      setStatus('muted', 'Muted');
      setVoiceText('Microphone muted');
    } else {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
    }
    setActivity('Model: gemini-3.8-live | Standby');
  }

  // ---------- capture ----------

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

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  function openSocket() {
    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN);
    ws = new WebSocket(url);

    ws.onopen = function () {
      setStatus('live', 'Listening');
      setVoiceText('Listening for speech');
      setActivity('Model: gemini-3.8-live | Standby');
      btnMute.disabled = false;
      btnHangUp.disabled = false;
    };

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        return;
      }
      if (msg.type === 'audioChunk' && msg.data) { playPcmChunk(msg.data); return; }
      if (msg.type === 'interrupted') { stopPlayback(); return; }
      if (msg.type === 'transcript' && msg.data) {
        var t = msg.data;
        appendTranscript(t.role === 'user' ? 'user' : 'model', t.text || '', t.turnId, t.final === true);
        return;
      }
      if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
      if (msg.type === 'status') {
        if (msg.connected === false) { setStatus('', 'Disconnected'); }
        return;
      }
      if (msg.type === 'callEnded') {
        endCall('The call ended. This window will close.');
        return;
      }
    };

    ws.onclose = function (event) {
      if (stopped) return;
      setStatus('', 'Disconnected');
      setVoiceText('Voice session closed');
      setActivity(event.reason || 'Reopen from the ChamberVoice panel');
      teardown();
    };

    ws.onerror = function () {
      if (stopped) return;
      setStatus('error', 'Connection error');
      setVoiceText('Could not reach the ChamberVoice service');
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
      setStatus('error', 'Unavailable');
      setVoiceText('Microphone unavailable');
      setActivity('This browser exposes no microphone API on this page');
      return;
    }

    navigator.mediaDevices.getUserMedia(constraints).then(function (micStream) {
      stream = micStream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      ensurePlayCtx();

      var inputRate = audioCtx.sampleRate;
      sourceNode = audioCtx.createMediaStreamSource(stream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      // Route through a silent gain node so the graph runs without monitoring.
      var silent = audioCtx.createGain();
      silent.gain.value = 0;

      processor.onaudioprocess = function (event) {
        var out = event.outputBuffer.getChannelData(0);
        out.fill(0);
        if (stopped) return;

        if (muted) { paint(0); return; }

        var input = event.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
        var rms = Math.sqrt(sum / input.length);

        if (!document.body.classList.contains('is-speaking')) paint(Math.min(1, rms * 5));

        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        send({ type: 'audioInput', pcmBase64: toBase64Pcm16(downsample(input, inputRate)) });
      };

      sourceNode.connect(processor);
      processor.connect(silent);
      silent.connect(audioCtx.destination);

      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || 'Error';
      setStatus('error', 'Blocked');
      setVoiceText('Microphone blocked');
      if (name === 'NotAllowedError') {
        setActivity('Permission denied. Allow microphone access, then reload');
      } else if (name === 'NotFoundError') {
        setActivity('No microphone was found on this device');
      } else {
        setActivity(name + ': ' + ((err && err.message) || 'Microphone could not be opened'));
      }
    });
  }

  function teardown() {
    stopped = true;
    resetBars();
    stopPlayback();
    if (processor) { try { processor.disconnect(); } catch (e) {} processor = null; }
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) {} sourceNode = null; }
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    if (audioCtx) { try { audioCtx.close(); } catch (e) {} audioCtx = null; }
    if (playCtx) { try { playCtx.close(); } catch (e) {} playCtx = null; }
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.close(1000, 'client ended'); } catch (e) {} }
    ws = null;
    btnMute.disabled = true;
    btnHangUp.disabled = true;
    btnStopAudio.style.display = 'none';
  }

  function endCall(reason) {
    teardown();
    setStatus('', 'Call ended');
    setVoiceText('Call ended');
    setActivity(reason || 'You can close this window');
    // The window opened itself for the call, so it closes with it. A window
    // the browser refuses to close still shows the ended state above.
    setTimeout(function () {
      try { window.close(); } catch (e) {}
    }, 900);
  }

  btnMute.addEventListener('click', function () {
    muted = !muted;
    document.body.classList.toggle('is-muted', muted);
    btnMute.textContent = muted ? 'Unmute' : 'Mute';
    btnMute.className = muted ? 'btn btn-primary' : 'btn';
    send({ type: 'control', action: 'mute', payload: { muted: muted } });
    if (!document.body.classList.contains('is-speaking')) {
      if (muted) { setStatus('muted', 'Muted'); setVoiceText('Microphone muted'); }
      else { setStatus('live', 'Listening'); setVoiceText('Listening for speech'); }
    }
    paint(0);
  });

  btnStopAudio.addEventListener('click', function () {
    stopPlayback();
    send({ type: 'control', action: 'interrupt' });
  });

  btnHangUp.addEventListener('click', function () {
    send({ type: 'control', action: 'disconnect' });
    endCall('You ended the call');
  });

  window.addEventListener('beforeunload', function () {
    send({ type: 'control', action: 'disconnect' });
    teardown();
  });

  resetBars();
  startCapture();
})();
</script>
</body>
</html>`;
}

// service/live-server.ts
var PAGE_PATH = "/live";
var WS_PATH = "/live/ws";
var ChamberVoiceLiveServer = class {
  options;
  server = null;
  wss = null;
  tokens;
  linked = false;
  listening = false;
  boundPort = null;
  /**
   * True only when the listener actually holds its port.
   *
   * The object exists whether or not the bind succeeded, so callers must ask
   * this before handing out a link. Minting a URL for a port nothing is
   * listening on sends the user to a proxy error instead of the voice window.
   */
  isListening() {
    return this.listening;
  }
  getBoundPort() {
    return this.boundPort;
  }
  constructor(options) {
    this.options = options;
    this.tokens = options.tokens ?? new LiveSessionTokens();
  }
  /** Mint a one-time token and return the path the panel should open. */
  mintSessionPath() {
    const entry = this.tokens.mint();
    return {
      token: entry.token,
      path: `${PAGE_PATH}?token=${encodeURIComponent(entry.token)}`,
      expiresAt: entry.expiresAt
    };
  }
  isLinked() {
    return this.linked;
  }
  /**
   * Push an event to every connected voice window.
   *
   * Playback belongs on the surface that owns the microphone: the browser's
   * echo canceller can only subtract audio played by the same page, so routing
   * Gemini's voice anywhere else feeds the speakers straight back into the mic.
   */
  broadcast(message) {
    if (!this.wss) return;
    const text = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(text);
        } catch {
        }
      }
    }
  }
  /**
   * End the call: tell the windows to close themselves, then revoke.
   * The notice goes first so the page can shut down cleanly rather than
   * treating the drop as a connection failure.
   */
  /**
   * End the call: tell the windows to close themselves, then drop the links.
   *
   * Tokens are revoked at once rather than on a timer, because a deferred
   * revoke would also invalidate a token minted for the next call if the user
   * reconnects quickly. Only the sockets open at this moment are closed, and
   * they are given a beat to deliver the notice so the page shuts down
   * cleanly instead of reporting a dropped connection.
   */
  endCall() {
    this.broadcast({ type: "callEnded" });
    this.tokens.revokeAll();
    const openNow = this.wss ? Array.from(this.wss.clients) : [];
    setTimeout(() => {
      for (const client of openNow) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }, 150);
  }
  revokeSessions() {
    this.tokens.revokeAll();
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.close(1e3, "session ended");
        } catch {
        }
      }
    }
  }
  setLinked(next) {
    if (this.linked === next) return;
    this.linked = next;
    this.options.onLinkChange?.(next);
  }
  handleRequest(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/health" && req.method === "GET") {
      const body = JSON.stringify({ status: "ok", surface: "live", linked: this.linked });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (url.pathname !== PAGE_PATH || req.method !== "GET") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const result = this.tokens.redeem(url.searchParams.get("token") || "");
    if (!result.ok) {
      const message = result.reason === "already-redeemed" ? "This voice link was already opened. Start a new voice session from the panel." : result.reason === "expired" ? "This voice link expired. Start a new voice session from the panel." : "Invalid voice link.";
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(message);
      return;
    }
    const html = renderLivePage({
      token: url.searchParams.get("token") || "",
      wsPath: WS_PATH
    });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // This page must keep a real origin to hold the microphone permission,
      // so it carries no sandbox directive. It loads no third-party code.
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws: wss:"
    });
    res.end(html);
  }
  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleRequest(req, res));
      this.wss = new WebSocketServer({ noServer: true });
      this.wss.on("connection", (socket) => {
        this.setLinked(true);
        try {
          socket.send(JSON.stringify({
            type: "ready",
            ...this.options.buildHello?.() ?? {}
          }));
        } catch {
        }
        socket.on("message", (raw, isBinary) => {
          if (isBinary) return;
          let message;
          try {
            message = JSON.parse(raw.toString("utf8"));
          } catch {
            return;
          }
          if (!message || typeof message !== "object") return;
          if (message.type === "audioInput" && typeof message.pcmBase64 === "string") {
            this.options.onAudioChunk(message.pcmBase64);
            return;
          }
          if (message.type === "control" && typeof message.action === "string") {
            const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
            this.options.onControl?.(message.action, payload);
          }
        });
        socket.on("close", () => {
          const stillOpen = this.wss ? Array.from(this.wss.clients).some((client) => client.readyState === WebSocket.OPEN) : false;
          if (!stillOpen) this.setLinked(false);
        });
        socket.on("error", () => {
        });
      });
      this.server.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url || "/", "http://localhost");
        if (url.pathname !== WS_PATH) {
          socket.destroy();
          return;
        }
        const result = this.tokens.verify(url.searchParams.get("token") || "");
        if (!result.ok) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit("connection", ws, req);
        });
      });
      const onStartupError = (err) => {
        this.listening = false;
        reject(err);
      };
      this.server.on("error", onStartupError);
      this.server.listen(this.options.port, this.options.host ?? "0.0.0.0", () => {
        const address = this.server?.address();
        const actual = typeof address === "object" && address ? address.port : this.options.port;
        this.listening = true;
        this.boundPort = actual;
        this.server?.off("error", onStartupError);
        this.server?.on("error", () => {
          this.listening = false;
        });
        this.server?.on("close", () => {
          this.listening = false;
        });
        resolve(actual);
      });
    });
  }
  /**
   * Keep trying to take the port.
   *
   * A previous process can still hold it for a moment during a restart, and a
   * listener that lost that race stayed down until the next restart, sending
   * the user to a proxy error with no way back. Retrying recovers on its own.
   */
  async startWithRetry(options = {}) {
    const attempts = options.attempts ?? 12;
    const delayMs = options.delayMs ?? 5e3;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.start();
      } catch (err) {
        const code = err?.code;
        await this.discardServer();
        if (attempt === attempts) {
          throw err;
        }
        console.error(
          `[ChamberVoice Service] Voice listener could not take port ${this.options.port} (${code || "error"}). Retry ${attempt} of ${attempts - 1} in ${Math.round(delayMs / 1e3)}s.`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return null;
  }
  /** Drop a half-built server so the next attempt starts clean. */
  discardServer() {
    return new Promise((resolve) => {
      this.listening = false;
      if (this.wss) {
        try {
          this.wss.close();
        } catch {
        }
        this.wss = null;
      }
      if (this.server) {
        const server = this.server;
        this.server = null;
        server.removeAllListeners();
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
        return;
      }
      resolve();
    });
  }
  stop() {
    return new Promise((resolve) => {
      this.tokens.revokeAll();
      if (this.wss) {
        for (const client of this.wss.clients) client.terminate();
        this.wss.close();
        this.wss = null;
      }
      if (this.server) {
        this.server.close(() => resolve());
        this.server = null;
      } else {
        resolve();
      }
    });
  }
};
export {
  ChamberVoiceLiveServer
};
