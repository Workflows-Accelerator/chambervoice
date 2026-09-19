/**
 * The live voice window.
 *
 * Served from a routable origin over HTTPS so the browser treats it as a real
 * secure origin and permits getUserMedia. This is the whole reason the page
 * exists: the extension panel runs in a sandboxed iframe with an opaque
 * origin, where microphone capture is refused by the browser itself with
 * "Invalid security origin" before any JavaScript runs.
 *
 * Playback lives here too, alongside capture. A browser's echo canceller can
 * only subtract audio played by the same page, so putting Gemini's voice in
 * the panel while the mic runs here would feed the speakers straight back into
 * the microphone. Mic and speaker must share a document.
 *
 * The panel keeps its own full implementation. If the host ever grants the
 * iframe microphone access, the whole call can move back there unchanged.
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
  .status-badge.cost-badge {
    background: rgba(59, 130, 246, 0.08);
    border: 1px solid rgba(59, 130, 246, 0.25);
    color: #93c5fd;
    font-family: var(--mono-family);
    font-weight: 600;
  }

  .toolbar-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    padding: 9px 18px; font-family: inherit; font-size: 13.5px; font-weight: 600;
    color: var(--txt); background: var(--surf-muted);
    border: 1px solid var(--border-col); border-radius: var(--rad);
    cursor: pointer; white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease, filter 120ms ease;
  }
  .btn:hover:not(:disabled) { background: var(--surf-subtle); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn svg { width: 15px; height: 15px; flex-shrink: 0; }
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

  .session-list { overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 7px; }
  .session-item {
    padding: 9px 10px; border-radius: var(--rad);
    background: var(--surf-muted); border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--txt-faint);
  }
  .session-item.a-running { border-left-color: var(--succ); }
  .session-item.a-idle { border-left-color: var(--prim); }
  .session-item.a-waiting-permission,
  .session-item.a-waiting-question { border-left-color: var(--warn); background: rgba(245,158,11,0.06); }
  .session-item.a-retrying { border-left-color: var(--err); }
  .session-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .session-title {
    font-size: 12.5px; font-weight: 600; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-duration {
    font-size: 11px; font-weight: 600; color: var(--txt-muted);
    font-family: var(--mono-family); flex-shrink: 0;
  }
  .session-duration.busy { color: var(--succ); }
  .session-duration.waiting { color: var(--warn); }
  .session-rows { display: flex; flex-direction: column; gap: 2px; margin-top: 5px; }
  .session-field { display: flex; gap: 6px; font-size: 10.5px; line-height: 1.45; min-width: 0; }
  .session-field-label {
    color: var(--txt-faint); flex-shrink: 0; width: 58px;
    text-transform: uppercase; letter-spacing: 0.04em; font-size: 9.5px; padding-top: 1px;
  }
  .session-field-value {
    color: var(--txt-muted); font-family: var(--mono-family);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-field-value.outcome-completed { color: var(--succ); }
  .session-field-value.outcome-failed { color: var(--err); }
  .session-field-value.waiting-permission,
  .session-field-value.waiting-question { color: var(--warn); }

  .tool-list { display: flex; flex-wrap: wrap; gap: 5px; padding: 9px; }
  .tool-chip {
    font-size: 10px; font-family: var(--mono-family);
    color: var(--txt-muted); background: var(--surf-muted);
    border: 1px solid var(--border-subtle); border-radius: 999px;
    padding: 3px 9px;
  }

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
    <div class="status-badge cost-badge" id="costBadge" style="display:none;" title="Estimated session cost">
      <span id="costBadgeValue">$0.0000</span>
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
        <div id="voiceCostHud" style="display:flex;align-items:center;justify-content:space-between;width:100%;margin-top:10px;padding:7px 12px;background:var(--surf-muted);border:1px solid var(--border-col);border-radius:var(--rad);font-size:11px;">
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Cost: </span>
            <span id="winCostTotal" style="font-family:var(--mono-family);font-weight:600;color:#60a5fa;">$0.0000</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Audio: </span>
            <span id="winAudioTokens" style="font-family:var(--mono-family);font-weight:500;">0 / 0</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Text: </span>
            <span id="winTextTokens" style="font-family:var(--mono-family);font-weight:500;">0 / 0</span>
          </div>
          <div>
            <span style="color:var(--txt-muted);font-size:10px;text-transform:uppercase;">Tokens: </span>
            <span id="winTotalTokens" style="font-family:var(--mono-family);font-weight:600;">0</span>
          </div>
        </div>
      </div>
    </div>

    <div class="section-card transcript-container">
      <div class="section-header">
        <span class="section-title">Live transcript</span>
        <button id="btnCopyTranscript" class="btn" style="height: 24px; padding: 2px 10px; font-size: 11px;">Copy</button>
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
      <div class="section-header">
        <span class="section-title">Voice tools</span>
      </div>
      <div class="tool-list" id="toolList"></div>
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
  var btnCopyTranscript = document.getElementById('btnCopyTranscript');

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

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      if (btnCopyTranscript) {
        btnCopyTranscript.textContent = 'Copied!';
        setTimeout(function () { btnCopyTranscript.textContent = 'Copy'; }, 2000);
      }
    } catch (e) {}
    ta.remove();
  }

  if (btnCopyTranscript) {
    btnCopyTranscript.onclick = function () {
      var rows = transcriptBox.querySelectorAll('.message-row');
      var lines = [];
      for (var i = 0; i < rows.length; i++) {
        var bubble = rows[i].querySelector('.message-bubble');
        var time = rows[i].querySelector('.message-time');
        if (!bubble) continue;
        var text = (bubble.textContent || '').trim();
        if (!text) continue;
        var timeText = time ? (time.textContent || '').trim() : '';
        var isUser = rows[i].classList.contains('user');
        var isModel = rows[i].classList.contains('model');
        var isTool = rows[i].classList.contains('tool') || rows[i].classList.contains('log');
        var prefix = timeText ? '[' + timeText + '] ' : '';
        if (isTool || text.charAt(0) === '[') {
          lines.push(prefix + text);
        } else if (isUser) {
          lines.push(prefix + 'User: ' + text);
        } else if (isModel) {
          lines.push(prefix + 'ChamberVoice: ' + text);
        } else {
          lines.push(prefix + text);
        }
      }
      var fullText = lines.join('\n\n');
      if (!fullText) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullText).then(function () {
          btnCopyTranscript.textContent = 'Copied!';
          setTimeout(function () { btnCopyTranscript.textContent = 'Copy'; }, 2000);
        }).catch(function () {
          fallbackCopy(fullText);
        });
      } else {
        fallbackCopy(fullText);
      }
    };
  }

  function formatDuration(ms) {
    if (ms === null || ms === undefined || isNaN(ms)) return null;
    var totalSeconds = Math.floor(ms / 1000);
    if (totalSeconds < 60) return 'just now';
    var minutes = Math.floor(totalSeconds / 60);
    if (minutes < 60) return minutes + ' min';
    var hours = Math.floor(minutes / 60);
    var remMinutes = minutes % 60;
    if (hours < 24) return remMinutes > 0 ? hours + 'h ' + remMinutes + 'm' : hours + 'h';
    var days = Math.floor(hours / 24);
    return days + 'd' + (hours % 24 > 0 ? ' ' + (hours % 24) + 'h' : '');
  }

  function fieldRow(label, value, valueClass) {
    var row = document.createElement('div');
    row.className = 'session-field';
    var labelEl = document.createElement('span');
    labelEl.className = 'session-field-label';
    labelEl.textContent = label;
    var valueEl = document.createElement('span');
    valueEl.className = 'session-field-value' + (valueClass ? ' ' + valueClass : '');
    valueEl.textContent = value;
    valueEl.title = value;
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    return row;
  }

  function summaryFor(s) {
    // The wording mirrors what the voice agent is taught to interpret:
    // busy means working now, idle means finished and quiet.
    if (s.activity === 'busy' || s.activity === 'running') {
      return { label: 'working', detail: 'active now', cls: 'busy' };
    }
    if (s.activity === 'waiting-permission' || s.activity === 'waiting-question') {
      return { label: 'needs you', detail: '', cls: 'waiting' };
    }
    if (s.idleMs !== null && s.idleMs !== undefined) {
      return { label: formatDuration(s.idleMs), detail: 'idle', cls: '' };
    }
    return { label: s.activity || 'unknown', detail: '', cls: '' };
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
      var activity = s.activity || 'unknown';
      item.className = 'session-item a-' + String(activity).replace(/[^a-z-]/gi, '');

      var top = document.createElement('div');
      top.className = 'session-top';
      var title = document.createElement('div');
      title.className = 'session-title';
      title.textContent = s.title || s.id;
      title.title = s.title || s.id;
      var duration = document.createElement('span');
      var sum = summaryFor(s);
      duration.className = 'session-duration ' + sum.cls;
      duration.textContent = sum.label;
      top.appendChild(title);
      top.appendChild(duration);
      item.appendChild(top);

      var rows = document.createElement('div');
      rows.className = 'session-rows';
      rows.appendChild(fieldRow('State', activity + (sum.detail ? ' (' + sum.detail + ')' : ''),
        String(activity).indexOf('waiting') === 0 ? 'waiting-' + activity : ''));
      if (s.idleMs !== null && s.idleMs !== undefined && sum.cls !== 'busy') {
        rows.appendChild(fieldRow('Idle', formatDuration(s.idleMs)));
      }
      if (s.createdAgoMs !== null && s.createdAgoMs !== undefined) {
        rows.appendChild(fieldRow('Created', formatDuration(s.createdAgoMs) + ' ago'));
      }
      if (s.worktree) {
        rows.appendChild(fieldRow('Worktree', s.worktree));
      }
      if (s.outcome) {
        rows.appendChild(fieldRow('Last run', s.outcome, 'outcome-' + s.outcome));
      }
      item.appendChild(rows);
      sessionList.appendChild(item);
    }
  }

  function renderTools(names) {
    var list = document.getElementById('toolList');
    if (!list) return;
    list.innerHTML = '';
    if (!names || !names.length) return;
    for (var i = 0; i < names.length; i++) {
      var chip = document.createElement('span');
      chip.className = 'tool-chip';
      chip.textContent = names[i];
      list.appendChild(chip);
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

    function formatCompact(num) {
      if (!num || num <= 0) return '0';
      if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
      return String(num);
    }

    function updateCostAndUsage(costData, usageData) {
      if (costData) {
        var text = (costData.formatted && costData.formatted.total) || (typeof costData.totalCost === 'number' ? '$' + costData.totalCost.toFixed(4) : '');
        if (text) {
          var badge = document.getElementById('costBadge');
          var badgeVal = document.getElementById('costBadgeValue');
          if (badge && badgeVal) {
            badgeVal.textContent = text;
            badge.style.display = 'inline-flex';
          }
          var winCost = document.getElementById('winCostTotal');
          if (winCost) winCost.textContent = text;
        }
      }
      if (usageData) {
        var audioIn = usageData.inputAudioTokens || 0;
        var audioOut = usageData.outputAudioTokens || 0;
        var textTokens = (usageData.inputTextTokens || 0) + (usageData.outputTextTokens || 0);
        var thinkTokens = usageData.thoughtsTokens || 0;
        var totalTokens = usageData.totalTokens || ((usageData.promptTokens || 0) + (usageData.candidatesTokens || 0));

        var elAudio = document.getElementById('winAudioTokens');
        if (elAudio) elAudio.textContent = formatCompact(audioIn) + ' / ' + formatCompact(audioOut);
        var elText = document.getElementById('winTextTokens');
        if (elText) elText.textContent = formatCompact(textTokens) + ' / ' + formatCompact(thinkTokens);
        var elTotal = document.getElementById('winTotalTokens');
        if (elTotal) elTotal.textContent = formatCompact(totalTokens);
      }
    }

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        if (Array.isArray(msg.tools)) renderTools(msg.tools);
        if (msg.cost || msg.usage) updateCostAndUsage(msg.cost, msg.usage);
        return;
      }
      if (msg.type === 'cost' || msg.type === 'usage') {
        if (msg.cost || msg.usage) updateCostAndUsage(msg.cost, msg.usage);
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
