/**
 * The voice window client.
 *
 * Served from a routable origin over HTTPS so the browser treats it as a real
 * secure origin and permits getUserMedia. That is the whole reason this page
 * exists: the extension panel runs in a sandboxed iframe with an opaque origin,
 * where microphone capture is refused by the browser itself with "Invalid
 * security origin" before any JavaScript runs.
 *
 * This program used to be a ~1265-line template literal inside
 * service/live-page.ts. Neither tsc nor esbuild parsed it, so a stray bracket
 * shipped a page that died on load while every gate stayed green. It is now
 * ordinary source, type-checked and bundled.
 *
 * Configuration arrives as a JSON block in the document rather than
 * interpolated into this file, so no page value is ever spliced into code.
 */

import { createOrb } from './orb.js';
import { createAudioEngine } from './audio.js';
import { readLiveConfig } from './config.js';
import { mustFind, findOptional } from './dom.js';

const liveConfig = readLiveConfig();
const WS_PATH = liveConfig.wsPath;
const NEEDS_AUTH = liveConfig.needsAuth;

/**
 * Current socket token. Reassigned when the service issues a fresh one after an
 * auth exchange or a reconnect, so it cannot be const.
 */
let TOKEN = liveConfig.token;

const statusPill = mustFind('statusPill');
const statusText = mustFind('statusText');
const voiceState = mustFind('voiceState');
const voiceHint = mustFind('voiceHint');
const captions = mustFind('captions');
const costEl = mustFind('cost');
const callDurationEl = findOptional('callDuration');
var callStartedAtClient = 0;
var standbySavedSecondsClient = 0;

function formatDurationClock(totalSecs: number): string {
  if (!totalSecs || totalSecs <= 0 || isNaN(totalSecs)) return '00:00';
  var sec = Math.max(0, Math.floor(totalSecs));
  var m = Math.floor(sec / 60);
  var s = sec % 60;
  var mm = m < 10 ? '0' + m : '' + m;
  var ss = s < 10 ? '0' + s : '' + s;
  return mm + ':' + ss;
}
const sessionList = mustFind('sessionList');
const sessionCount = mustFind('sessionCount');
const btnMute = mustFind<HTMLButtonElement>('btnMute');
const muteLabel = findOptional('muteLabel');
const muteCell = findOptional('muteCell');
const btnHangUp = mustFind<HTMLButtonElement>('btnHangUp');
const hangCell = findOptional('hangCell');
const standbyCell = findOptional('standbyCell');
const btnStandby = findOptional<HTMLButtonElement>('btnStandby');
const wakeCell = findOptional('wakeCell');
const btnWake = findOptional<HTMLButtonElement>('btnWake');
const btnReset = findOptional<HTMLButtonElement>('btnReset');
const btnResume = findOptional<HTMLButtonElement>('btnResume');
const sheet = mustFind('sheet');
const scrim = mustFind('scrim');
const noticeEl = mustFind('notice');

const projectSelect = findOptional<HTMLSelectElement>('projectSelect');
const btnCloseWindow = findOptional('btnCloseWindow');
const authModal = findOptional('authModal');
const authPassword = findOptional<HTMLInputElement>('authPassword');
const authError = findOptional('authError');
const btnAuthSubmit = findOptional<HTMLButtonElement>('btnAuthSubmit');
const taskSheet = findOptional('taskSheet');
const taskList = mustFind('taskList');
const taskSheetClose = findOptional('taskSheetClose');
const linkTaskboard = findOptional('linkTaskboard');
const costSheet = findOptional('costSheet');
const costSheetClose = findOptional('costSheetClose');
const btnCostDetails = findOptional('btnCostDetails');

const errorCard = mustFind('errorCard');
const errorTitle = findOptional('errorTitle');
const errorText = findOptional('errorText');
const btnDismissError = findOptional('btnDismissError');
const btnCopyError = findOptional('btnCopyError');
const btnCopyErrorLabel = findOptional('btnCopyErrorLabel');
var lastErrorDetail = '';

var isDesktopWindow = Boolean(window.opener || (window.innerWidth > 800 && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)));
if (isDesktopWindow && btnCloseWindow) {
  btnCloseWindow.style.display = 'inline-flex';
}
if (btnCloseWindow) {
  btnCloseWindow.addEventListener('click', function () {
    try { window.close(); } catch (e) {}
    setStage('Window closed', 'You can safely close this browser tab');
  });
}

let ws: WebSocket | null = null;
var muted = false;
var stopped = false;
var standby = false;
var speaking = false;
let turns: Record<string, HTMLElement> = {};
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

const orb = createOrb(mustFind<HTMLCanvasElement>('orb'));
orb.setStatus('connecting');

// ---------- presentation ----------

function setStatus(cls: string, text: string): void {
  statusPill.className = 'pill' + (cls ? ' ' + cls : '');
  statusText.textContent = text;
}

function setStage(state: string, hint?: string): void {
  voiceState.textContent = state;
  if (hint !== undefined) voiceHint.textContent = hint;
}

/**
 * The call row holds two mutually exclusive sets: the live call controls
 * (mute / end) while connected, and the stopped actions (reset / resume)
 * after a call ends. Only one set is display:flex at a time, so the row
 * always has exactly the visible children it centres.
 */
function setCallControls(mode: string): void {
  var active = mode === 'active';
  var sleeping = mode === 'standby';
  var stoppedMode = mode === 'stopped';
  if (muteCell) muteCell.style.display = active ? 'flex' : 'none';
  if (hangCell) hangCell.style.display = (active || sleeping) ? 'flex' : 'none';
  if (standbyCell) standbyCell.style.display = active ? 'flex' : 'none';
  if (wakeCell) wakeCell.style.display = sleeping ? 'flex' : 'none';
  if (btnReset) btnReset.style.display = stoppedMode ? 'inline-flex' : 'none';
  if (btnResume) btnResume.style.display = stoppedMode ? 'inline-flex' : 'none';
}

/** Wipe the on-screen conversation so a fresh call starts visually clean. */
function resetTranscript() {
  turns = {};
  captions.innerHTML = '';
  captions.scrollTop = 0;
  document.body.classList.remove('has-captions');
}

function setMuteVisual(isMuted: boolean): void {
  if (btnMute) {
    btnMute.classList.toggle('muted-active', isMuted);
    btnMute.classList.toggle('on', isMuted);
  }
  if (muteCell) muteCell.classList.toggle('is-muted', isMuted);
  if (muteLabel) muteLabel.textContent = isMuted ? 'Muted' : 'Mute';
}

/**
 * Standby keeps the call connected but mutes the microphone, so room speech
 * and side conversations trigger nothing. The server holds spoken alerts
 * until wakeFromStandby reports the chime has played, so the agent never
 * talks over the cue.
 */
var standbyCountdownTimer: any = null;

function clearStandbyCountdown(): void {
  if (standbyCountdownTimer) {
    clearInterval(standbyCountdownTimer);
    standbyCountdownTimer = null;
  }
}

function enterStandby(reason?: string, waitSeconds?: number, deadline?: number): void {
  if (standby || stopped) return;
  standby = true;
  muted = true;
  audio.setMuted(true);
  setMuteVisual(true);
  orb.setStatus('paused');
  setStatus('standby', 'Standby');
  clearStandbyCountdown();

  var effectiveDeadline = typeof deadline === 'number' && deadline > Date.now()
    ? deadline
    : (typeof waitSeconds === 'number' && waitSeconds > 0 ? Date.now() + waitSeconds * 1000 : null);

  if (effectiveDeadline && effectiveDeadline > Date.now()) {
    const targetDeadline = effectiveDeadline;
    var updateCountdown = function () {
      if (!standby) {
        clearStandbyCountdown();
        return;
      }
      var remainingSec = Math.max(0, Math.ceil((targetDeadline - Date.now()) / 1000));
      var timerNote = 'Waking in ' + remainingSec + 's' + (reason ? ' (' + reason + ')' : '');
      setStage('Standby', timerNote);
      if (remainingSec <= 0) {
        clearStandbyCountdown();
      }
    };
    updateCountdown();
    standbyCountdownTimer = setInterval(updateCountdown, 1000);
  } else if (typeof waitSeconds === 'number' && waitSeconds > 0) {
    setStage('Standby', 'Waking in ' + Math.round(waitSeconds) + 's' + (reason ? ' (' + reason + ')' : ''));
  } else {
    setStage('Standby', reason || 'Waiting for a session to finish or need attention');
  }

  setCallControls('standby');
  send({ type: 'control', action: 'standby', payload: { reason: reason || '', wait_seconds: waitSeconds } });
}

function wakeFromStandby(source: string): void {
  clearStandbyCountdown();
  if (!standby) return;
  standby = false;
  setStage('Waking up...', '');
  var finish = function () {
    if (stopped) return;
    muted = false;
    audio.setMuted(false);
    setMuteVisual(false);
    orb.setStatus('connected');
    setStatus('live', 'Listening');
    setStage('Listening', 'Say what you need');
    setCallControls('active');
    send({ type: 'control', action: 'wake' });
    if (source === 'alert') notify('A session needs attention');
  };
  if (typeof audio.playWakeChime === 'function') audio.playWakeChime(finish);
  else finish();
}

function copyText(text: string, onCopied: () => void): void {
  if (!text) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).then(onCopied).catch(fallback);
  } else {
    fallback();
  }
  function fallback() {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'absolute';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      onCopied();
    } catch (e) {}
  }
}

function showError(title: string, detail: string): void {
  if (!errorCard || !detail) return;
  lastErrorDetail = String(detail);
  if (errorTitle) errorTitle.textContent = title || 'Error';
  if (errorText) errorText.textContent = lastErrorDetail;
  if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
  errorCard.classList.add('visible');
}

function hideError() {
  if (!errorCard) return;
  errorCard.classList.remove('visible');
  lastErrorDetail = '';
}

if (btnDismissError) {
  btnDismissError.addEventListener('click', hideError);
}

if (btnCopyError) {
  btnCopyError.addEventListener('click', function () {
    copyText(lastErrorDetail, function () {
      if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copied';
      notify('Copied error to clipboard');
      setTimeout(function () {
        if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
      }, 2000);
    });
  });
}

function notify(text: string, kind?: string): void {
  noticeEl.textContent = text;
  noticeEl.className = 'notice show' + (kind ? ' ' + kind : '');
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(function () {
    noticeEl.className = 'notice' + (kind ? ' ' + kind : '');
  }, 5200);
}

function clearEmpty(node: HTMLElement): void {
  var empty = node.querySelector('.empty');
  if (empty) empty.remove();
}

/**
 * Render a turn. Model speech animates word by word so the caption tracks
 * the voice; a log line appears at once because nobody is speaking it.
 */
function appendCaption(role: string, text: string, turnId?: string, isFinal?: boolean): void {
  if (role === 'user') noteUserActivity();
  var isNearBottom = (captions.scrollHeight - captions.scrollTop - captions.clientHeight) < 100;

  if (turnId && turns[turnId]) {
    var open = turns[turnId];
    if (text) appendWords(open, text, role === 'model');
    if (isFinal) {
      open.classList.remove('streaming');
      delete turns[turnId];
    }
    if (isNearBottom) captions.scrollTop = captions.scrollHeight;
    return;
  }
  if (!text) return;

  clearEmpty(captions);
  // The first caption switches the stage from a centred orb to a
  // transcript-led layout, so the conversation gets the space.
  document.body.classList.add('has-captions');

  var p = document.createElement('p');
  var cls = role === 'tool' ? 'log' : role;
  p.className = 'caption ' + cls;
  if (role === 'tool') {
    if (text.indexOf('[Error]') === 0) {
      p.classList.add('err');
      p.title = 'Tap to copy error';
      p.addEventListener('click', function () {
        copyText(text.slice(7).trim(), function () {
          notify('Copied error to clipboard');
        });
      });
      showError('Tool error', text.slice(7).trim());
    }
    else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) p.classList.add('ok');
    else if (text.indexOf('[Tool]') === 0) p.classList.add('tool');
    else if (text.indexOf('[Supervisor]') === 0) p.classList.add('supervisor');
  }

  appendWords(p, text, role === 'model');
  captions.appendChild(p);

  if (turnId && !isFinal) {
    p.classList.add('streaming');
    turns[turnId] = p;
  }

  // Keep full history (up to 500 entries) so the user can scroll up and view turns
  while (captions.children.length > 500 && captions.firstChild) captions.removeChild(captions.firstChild);
  if (isNearBottom) captions.scrollTop = captions.scrollHeight;
}

function appendWords(node: HTMLElement, text: string, animate?: boolean): void {
  if (!animate) {
    node.appendChild(document.createTextNode(text));
    return;
  }
  var words = text.split(/(\\s+)/);
  for (var i = 0; i < words.length; i++) {
    if (!words[i]) continue;
    if (/^\\s+$/.test(words[i])) {
      node.appendChild(document.createTextNode(words[i]));
      continue;
    }
    var span = document.createElement('span');
    span.className = 'w';
    span.textContent = words[i];
    span.style.animationDelay = Math.min(i * 28, 400) + 'ms';
    node.appendChild(span);
  }
}

// ---------- sessions ----------

function formatDuration(ms: number): string {
  if (ms === null || ms === undefined) return '';
  var s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  var m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  var h = Math.floor(m / 60);
  if (h < 24) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

var lastSessionListSignature = '';

function renderSessions(list: any[]): void {
  sessionCount.textContent = String(list.length);
  const tabCount1 = findOptional('tabSessionCount');
  if (tabCount1) tabCount1.textContent = String(list.length);
  const tabCount2 = findOptional('tabSessionCountTasks');
  if (tabCount2) tabCount2.textContent = String(list.length);

  var needing = 0;
  for (var n = 0; n < list.length; n++) {
    var a = list[n].activity;
    if (a === 'waiting-permission' || a === 'waiting-question') needing++;
  }
  sessionCount.className = needing > 0 ? 'count alert' : 'count';

  if (!list.length) {
    if (lastSessionListSignature !== '__empty__') {
      sessionList.innerHTML = '<div class="empty">No sessions yet.</div>';
      lastSessionListSignature = '__empty__';
    }
    return;
  }

  // Check if existing rendered items have matching structure so we can update in place without DOM flickering
  const structureSig = list.map(function (s) { return String(s.id) + ':' + String(s.activity || '') + ':' + String(s.title || '') + ':' + String(s.worktree || ''); }).join('|');
  const existingItems = sessionList.querySelectorAll('.session');

  if (structureSig === lastSessionListSignature && existingItems.length === list.length) {
    for (var j = 0; j < list.length; j++) {
      var itemS = list[j];
      var itemEl = existingItems[j];
      var whenEl = itemEl.querySelector('.session-when');
      if (whenEl) {
        var isBusy = itemS.activity === 'busy' || itemS.activity === 'running';
        var isWait = itemS.activity === 'waiting-permission' || itemS.activity === 'waiting-question';
        whenEl.className = 'session-when' + (isBusy ? ' busy' : isWait ? ' waiting' : '');
        whenEl.textContent = isBusy ? 'working' : isWait ? 'needs you' : formatDuration(itemS.idleMs);
      }
    }
    return;
  }

  lastSessionListSignature = structureSig;
  sessionList.innerHTML = '';

  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    var activity = s.activity || 'unknown';
    var item = document.createElement('div');
    item.className = 'session s-' + String(activity).replace(/[^a-z-]/gi, '');

    var top = document.createElement('div');
    top.className = 'session-top';

    var name = document.createElement('div');
    name.className = 'session-name';
    name.textContent = s.title || s.id;

    var when = document.createElement('span');
    var busy = activity === 'busy' || activity === 'running';
    var waiting = activity === 'waiting-permission' || activity === 'waiting-question';
    when.className = 'session-when' + (busy ? ' busy' : waiting ? ' waiting' : '');
    when.textContent = busy ? 'working' : waiting ? 'needs you' : formatDuration(s.idleMs);

    top.appendChild(name);
    top.appendChild(when);
    item.appendChild(top);

    var sub = document.createElement('div');
    sub.className = 'session-sub';
    sub.textContent = s.worktree ? s.worktree : activity;
    item.appendChild(sub);

    sessionList.appendChild(item);
  }
}

// ---------- sheet & desktop sidebar ----------

function isDesktopLayout(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia && window.matchMedia('(min-width: 900px) and (min-height: 560px)').matches);
}

function showSessionsTab(): void {
  document.body.classList.remove('show-tasks-tab');
  if (linkTaskboard) linkTaskboard.classList.remove('active');
  const t1 = findOptional('tabSessions');
  const t2 = findOptional('tabTasks');
  const t3 = findOptional('tabSessionsFromTasks');
  const t4 = findOptional('tabTasksFromTasks');
  if (t1) { t1.classList.add('active'); t1.setAttribute('aria-selected', 'true'); }
  if (t2) { t2.classList.remove('active'); t2.setAttribute('aria-selected', 'false'); }
  if (t3) { t3.classList.add('active'); t3.setAttribute('aria-selected', 'true'); }
  if (t4) { t4.classList.remove('active'); t4.setAttribute('aria-selected', 'false'); }
  if (!isDesktopLayout()) {
    openSheet();
  }
}

function showTasksTab(): void {
  document.body.classList.add('show-tasks-tab');
  if (linkTaskboard) linkTaskboard.classList.add('active');
  const t1 = findOptional('tabSessions');
  const t2 = findOptional('tabTasks');
  const t3 = findOptional('tabSessionsFromTasks');
  const t4 = findOptional('tabTasksFromTasks');
  if (t1) { t1.classList.remove('active'); t1.setAttribute('aria-selected', 'false'); }
  if (t2) { t2.classList.add('active'); t2.setAttribute('aria-selected', 'true'); }
  if (t3) { t3.classList.remove('active'); t3.setAttribute('aria-selected', 'false'); }
  if (t4) { t4.classList.add('active'); t4.setAttribute('aria-selected', 'true'); }
  loadTasks();
  if (!isDesktopLayout()) {
    openTaskSheet();
  }
}

function openSheet() {
  closeCostSheet();
  if (isDesktopLayout()) {
    showSessionsTab();
    return;
  }
  closeTaskSheet();
  sheet.style.height = '';
  sheet.classList.add('open');
  scrim.classList.add('open');
}

function closeSheet() {
  sheet.classList.remove('open');
  if (isDesktopLayout()) return;
  if ((!taskSheet || !taskSheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
    scrim.classList.remove('open');
  }
}

function openTaskSheet() {
  closeCostSheet();
  if (isDesktopLayout()) {
    showTasksTab();
    return;
  }
  closeSheet();
  if (taskSheet) {
    taskSheet.style.height = '';
    taskSheet.classList.add('open');
  }
  scrim.classList.add('open');
  loadTasks();
}

function closeTaskSheet() {
  if (taskSheet) taskSheet.classList.remove('open');
  if (isDesktopLayout()) {
    showSessionsTab();
    return;
  }
  if ((!sheet || !sheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
    scrim.classList.remove('open');
  }
}

function openCostSheet() {
  closeSheet();
  closeTaskSheet();
  if (costSheet) {
    costSheet.style.height = '';
    costSheet.classList.add('open');
  }
  scrim.classList.add('open');
}

function closeCostSheet() {
  if (costSheet) costSheet.classList.remove('open');
  if (isDesktopLayout()) {
    scrim.classList.remove('open');
    return;
  }
  if ((!sheet || !sheet.classList.contains('open')) && (!taskSheet || !taskSheet.classList.contains('open'))) {
    scrim.classList.remove('open');
  }
}

mustFind('sheetOpen').addEventListener('click', openSheet);
mustFind('sheetClose').addEventListener('click', closeSheet);
if (taskSheetClose) taskSheetClose.addEventListener('click', closeTaskSheet);
if (costSheetClose) costSheetClose.addEventListener('click', closeCostSheet);

const tabSessions = findOptional('tabSessions');
const tabTasks = findOptional('tabTasks');
const tabSessionsFromTasks = findOptional('tabSessionsFromTasks');
const tabTasksFromTasks = findOptional('tabTasksFromTasks');

if (tabSessions) tabSessions.addEventListener('click', () => showSessionsTab());
if (tabTasks) tabTasks.addEventListener('click', () => showTasksTab());
if (tabSessionsFromTasks) tabSessionsFromTasks.addEventListener('click', () => showSessionsTab());
if (tabTasksFromTasks) tabTasksFromTasks.addEventListener('click', () => showTasksTab());

if (btnCostDetails) {
  btnCostDetails.addEventListener('click', function (e) {
    e.preventDefault();
    openCostSheet();
  });
}
if (linkTaskboard) {
  linkTaskboard.addEventListener('click', function (e) {
    e.preventDefault();
    if (isDesktopLayout() && document.body.classList.contains('show-tasks-tab')) {
      showSessionsTab();
    } else {
      openTaskSheet();
    }
  });
}
scrim.addEventListener('click', function () {
  if (isDesktopLayout()) {
    closeCostSheet();
    return;
  }
  closeSheet();
  closeTaskSheet();
  closeCostSheet();
});

window.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    closeCostSheet();
    if (!isDesktopLayout()) {
      closeTaskSheet();
    }
  }
});

// ---------- sheet drag (touch) ----------

// Three snap heights. 75dvh is the CSS default, so an un-dragged sheet
// lands exactly where it always did; 35 is a glance and 95 is full.
var SHEET_SNAPS = ['35dvh', '75dvh', '95dvh'];

function attachSheetDrag(el: HTMLElement): void {
  if (!el) return;
  var grip = el.querySelector('.sheet-grip');
  var head = el.querySelector('.sheet-head');
  var startY = 0;
  var startH = 0;
  var lastY = 0;
  var lastT = 0;
  var velocity = 0;
  var dragging = false;

  function onStart(e: PointerEvent | TouchEvent | MouseEvent): void {
    if (isDesktopLayout()) return;
    if (!el.classList.contains('open')) return;
    // Let the Done button receive its own tap.
    if (e.target instanceof Element && e.target.closest('button')) return;
    var t = 'touches' in e ? e.touches[0] : null;
    if (!t) return;
    dragging = true;
    startY = t.clientY;
    lastY = t.clientY;
    lastT = Date.now();
    velocity = 0;
    startH = el.getBoundingClientRect().height;
    el.classList.add('dragging');
    el.style.height = startH + 'px';
  }

  function onMove(e: PointerEvent | TouchEvent | MouseEvent): void {
    if (!dragging) return;
    var t = 'touches' in e ? e.touches[0] : null;
    if (!t) return;
    var next = startH + (startY - t.clientY);
    var max = window.innerHeight;
    if (next < 90) next = 90;
    if (next > max) next = max;
    el.style.height = next + 'px';
    var now = Date.now();
    var dt = now - lastT;
    if (dt > 0) velocity = (lastY - t.clientY) / dt;
    lastY = t.clientY;
    lastT = now;
    if (e.cancelable) e.preventDefault();
  }

  function onEnd() {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    var vh = window.innerHeight / 100;
    var current = el.getBoundingClientRect().height / vh;
    // Released below the compact point, or flicked down hard from near it,
    // dismisses rather than bouncing back to a snap.
    if (current < 25 || (current < 45 && velocity < -0.6)) {
      el.style.height = '';
      if (el === taskSheet) closeTaskSheet(); else if (el === costSheet) closeCostSheet(); else closeSheet();
      return;
    }
    var projected = current + velocity * 90;
    var snap = SHEET_SNAPS[1];
    var best = Infinity;
    for (var i = 0; i < SHEET_SNAPS.length; i++) {
      var d = Math.abs(parseFloat(SHEET_SNAPS[i]) - projected);
      if (d < best) { best = d; snap = SHEET_SNAPS[i]; }
    }
    el.style.height = snap;
  }

  function onDoubleTap(e: Event): void {
    if (isDesktopLayout()) return;
    if (e.target instanceof Element && e.target.closest('button')) return;
    var vh = window.innerHeight / 100;
    var current = el.getBoundingClientRect().height / vh;
    var idx = 0;
    for (var i = 0; i < SHEET_SNAPS.length; i++) {
      if (parseFloat(SHEET_SNAPS[i]) <= current + 2) idx = i;
    }
    el.style.height = SHEET_SNAPS[(idx + 1) % SHEET_SNAPS.length];
  }

  var handles = grip ? [grip, head] : [head];
  for (var h = 0; h < handles.length; h++) {
    var node = handles[h];
    if (!node) continue;
    node.addEventListener('touchstart', onStart as EventListener, { passive: true });
    node.addEventListener('touchmove', onMove as EventListener, { passive: false });
    node.addEventListener('touchend', onEnd);
    node.addEventListener('touchcancel', onEnd);
    node.addEventListener('dblclick', onDoubleTap);
  }
}

attachSheetDrag(sheet);
// Both sheets are optional in the markup, so only wire them when present.
if (taskSheet) attachSheetDrag(taskSheet);
if (costSheet) attachSheetDrag(costSheet);

function loadTasks() {
  if (!taskList) return;
  taskList.innerHTML = '<div class="empty">Loading tasks...</div>';
  var url = '/live/tasks' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : '');
  fetch(url)
    .then(function (res) { return res.json(); })
    .then(function (data) {
      renderTasks(data && data.tasks ? data.tasks : [], data && data.repo ? data.repo : '');
    })
    .catch(function (err) {
      taskList.innerHTML = '<div class="empty">Unable to load tasks: ' + (err.message || 'Error') + '</div>';
    });
}

// /live/tasks ships label names, not GitHub colours, so the labels people
// actually use are mapped, and a hash keeps unknown labels distinct instead
// of all sharing one grey.
const TASK_LABEL_COLORS: Record<string, string> = {
  bug: '#f85149',
  critical: '#f85149',
  urgent: '#f85149',
  'priority:critical': '#f85149',
  feature: '#58a6ff',
  enhancement: '#58a6ff',
  'priority:high': '#f0883e',
  high: '#f0883e',
  'priority:medium': '#d29922',
  priority: '#d29922',
  good: '#3fb950',
  documentation: '#3fb950',
  docs: '#3fb950',
  question: '#a371f7',
  design: '#db61a2',
  frontend: '#39c5cf'
};
var TASK_FALLBACK_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#f85149', '#a371f7', '#db61a2', '#39c5cf'];

function taskLabelColor(name: string): string {
  var key = String(name || '').toLowerCase().trim();
  if (TASK_LABEL_COLORS[key]) return TASK_LABEL_COLORS[key];
  var hash = 0;
  for (var i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return TASK_FALLBACK_COLORS[hash % TASK_FALLBACK_COLORS.length];
}

function taskLabelName(label: unknown): string {
  if (!label) return '';
  if (typeof label === 'string') return label;
  const named = label as { name?: unknown };
  return typeof named.name === 'string' ? named.name : '';
}

function taskLabelHex(label: unknown): string {
  const coloured = label as { color?: unknown } | null;
  if (coloured && typeof label === 'object' && coloured.color) {
    var raw = String(coloured.color).replace('#', '').trim();
    if (/^[0-9a-fA-F]{6}$/.test(raw)) return '#' + raw;
    if (/^[0-9a-fA-F]{3}$/.test(raw)) return '#' + raw;
  }
  return taskLabelColor(taskLabelName(label));
}

function renderTasks(tasks: any[], repo?: string): void {
  if (!taskList) return;
  taskList.innerHTML = '';
  const titleEl = findOptional('taskSheetTitle');
  if (titleEl) {
    titleEl.textContent = repo ? 'Tasks (' + repo + ')' : 'Task Board';
  }
  const countStr = String(tasks ? tasks.length : 0);
  const tabTask1 = findOptional('tabTaskCount');
  if (tabTask1) tabTask1.textContent = countStr;
  const tabTask2 = findOptional('tabTaskCountTasks');
  if (tabTask2) tabTask2.textContent = countStr;
  if (!tasks || !tasks.length) {
    var empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No open tasks on the board.';
    taskList.appendChild(empty);
    return;
  }

  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i];
    var card = document.createElement('div');
    card.className = 'task-card';

    var top = document.createElement('div');
    top.className = 'task-card-top';

    var idWrap = document.createElement('div');
    idWrap.className = 'task-id-wrap';

    var num = document.createElement('span');
    num.className = 'task-num';
    num.textContent = '#' + t.number;
    idWrap.appendChild(num);

    if (repo) {
      var repoTag = document.createElement('span');
      repoTag.className = 'task-repo';
      repoTag.textContent = repo;
      idWrap.appendChild(repoTag);
    }

    var state = document.createElement('span');
    var isClosed = String(t.state || '').toLowerCase() === 'closed';
    state.className = 'task-state' + (isClosed ? ' closed' : '');
    state.textContent = isClosed ? 'CLOSED' : 'OPEN';

    top.appendChild(idWrap);
    top.appendChild(state);
    card.appendChild(top);

    var title = document.createElement('div');
    title.className = 'task-title';
    title.textContent = t.title;
    card.appendChild(title);

    if (Array.isArray(t.labels) && t.labels.length) {
      var labelsWrap = document.createElement('div');
      labelsWrap.className = 'task-labels';
      for (var j = 0; j < t.labels.length; j++) {
        var name = taskLabelName(t.labels[j]);
        if (!name) continue;
        var hex = taskLabelHex(t.labels[j]);
        var chip = document.createElement('span');
        chip.className = 'task-label';
        chip.textContent = name;
        chip.style.background = hex + '22';
        chip.style.color = hex;
        chip.style.border = '1px solid ' + hex + '55';
        labelsWrap.appendChild(chip);
      }
      if (labelsWrap.children.length) card.appendChild(labelsWrap);
    }

    taskList.appendChild(card);
  }
}

// ---------- audio ----------

var audio = createAudioEngine({
  onChunk: function (pcmBase64) {
    send({ type: 'audioInput', pcmBase64: pcmBase64 });
  },
  onLevel: function (rms) {
    // While the assistant speaks, the orb follows its voice instead of the
    // room, so the two never fight over the same indicator.
    if (speaking) return;
    orb.setVolume(Math.min(1, rms * 5));
    orb.setSpeaker(muted ? 'none' : (rms > 0.04 ? 'client' : 'none'));
  },
  onPlaybackState: function (isPlaying) {
    speaking = isPlaying;
    if (isPlaying) {
      orb.setSpeaker('model');
      orb.setVolume(0.55);
      setStatus('speaking', 'Speaking');
      setStage('Speaking', 'Interrupt any time by talking');
    } else {
      orb.setSpeaker('none');
      orb.setVolume(0);
      if (stopped) return;
      if (muted) {
        setStatus('muted', 'Muted');
        setStage('Muted', 'Tap the microphone to speak again');
      } else {
        setStatus('live', 'Listening');
        setStage('Listening', 'Say what you need');
      }
    }
  },
  onNotice: function (text) { notify(text); }
});

// ---------- socket ----------

function send(message: Record<string, unknown>): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function formatCompact(num: number): string {
  if (!num || num <= 0) return '0';
  if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\\.0$/, '') + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
  return String(num);
}

function updateCost(costData: any, usageData: any, compactionData: any): void {
  if (!costData && !usageData && !compactionData) return;
  if (costData) {
    var text = (costData.formatted && costData.formatted.total)
      || (typeof costData.totalCost === 'number' ? '$' + costData.totalCost.toFixed(4) : '');
    if (text) costEl.textContent = text;

    const elCsTotal = findOptional('csTotalCost');
    if (elCsTotal && text) elCsTotal.textContent = text;

    // Name the model the figures were actually billed against, rather than a
    // name baked into the markup that never changes.
    const elCsModel = findOptional('csModelName');
    if (elCsModel && costData.model) elCsModel.textContent = costData.model;

    if (costData.formatted) {
      const elAudioIn = findOptional('csAudioInVal');
      if (elAudioIn && costData.formatted.inputAudio) elAudioIn.textContent = costData.formatted.inputAudio;
      const elAudioOut = findOptional('csAudioOutVal');
      if (elAudioOut && costData.formatted.outputAudio) elAudioOut.textContent = costData.formatted.outputAudio;
      const elTextIn = findOptional('csTextInVal');
      if (elTextIn && costData.formatted.inputText) elTextIn.textContent = costData.formatted.inputText;
      const elThink = findOptional('csThinkVal');
      if (elThink && costData.formatted.outputText) elThink.textContent = costData.formatted.outputText;
    }

    const elStandbySaved = findOptional('csStandbySaved');
    const elStandbyTime = findOptional('csStandbyTime');
    if (elStandbySaved && typeof costData.standbySavedUsd === 'number') {
      elStandbySaved.textContent = '$' + costData.standbySavedUsd.toFixed(4);
    }
    if (elStandbyTime && typeof costData.standbySavedSeconds === 'number') {
      var mins = Math.floor(costData.standbySavedSeconds / 60);
      var secs = Math.round(costData.standbySavedSeconds % 60);
      elStandbyTime.textContent = (mins > 0 ? mins + 'm ' : '') + secs + 's cold sleep ($0 token burn)';
    }

    if (typeof costData.callStartedAt === 'number' && costData.callStartedAt > 0) {
      callStartedAtClient = costData.callStartedAt;
    }
    if (typeof costData.standbySavedSeconds === 'number') {
      standbySavedSecondsClient = costData.standbySavedSeconds;
    }
    var durSecs = typeof costData.callDurationSeconds === 'number' ? costData.callDurationSeconds : (callStartedAtClient > 0 ? (Date.now() - callStartedAtClient) / 1000 : 0);
    var clockText = formatDurationClock(durSecs);
    if (callDurationEl) callDurationEl.textContent = clockText;
    const elCsCallDurVal = findOptional('csCallDurationVal');
    if (elCsCallDurVal) elCsCallDurVal.textContent = clockText;
    const elCsCallDurSub = findOptional('csCallDurationSub');
    if (elCsCallDurSub) {
      var actSecs = typeof costData.activeCallSeconds === 'number' ? costData.activeCallSeconds : Math.max(0, durSecs - standbySavedSecondsClient);
      elCsCallDurSub.textContent = formatDurationClock(actSecs) + ' active';
    }
  }

  if (usageData) {
    const elAudioInTok = findOptional('csAudioInTok');
    if (elAudioInTok) elAudioInTok.textContent = formatCompact(usageData.inputAudioTokens || 0) + ' tokens';
    const elAudioOutTok = findOptional('csAudioOutTok');
    if (elAudioOutTok) elAudioOutTok.textContent = formatCompact(usageData.outputAudioTokens || 0) + ' tokens';
    const elTextInTok = findOptional('csTextInTok');
    if (elTextInTok) elTextInTok.textContent = formatCompact(usageData.inputTextTokens || usageData.promptTokens || 0) + ' tokens';
    const elThinkTok = findOptional('csThinkTok');
    if (elThinkTok) elThinkTok.textContent = formatCompact(usageData.thoughtsTokens || 0) + ' tokens';
  }

  if (compactionData) {
    const elCompStatus = findOptional('csCompactionStatus');
    const elCompSaved = findOptional('csCompactionSaved');
    if (elCompStatus) {
      elCompStatus.textContent = compactionData.compacted ? 'Active (Compacted)' : 'Monitoring';
      elCompStatus.style.color = compactionData.compacted ? 'var(--succ)' : 'var(--txt-muted)';
    }
    if (elCompSaved && compactionData.savedTokens) {
      elCompSaved.textContent = 'Saved ~' + formatCompact(compactionData.savedTokens) + ' context tokens';
    }
  }
}

setInterval(function () {
  if (callStartedAtClient > 0 && ws && ws.readyState === WebSocket.OPEN) {
    var elapsed = (Date.now() - callStartedAtClient) / 1000;
    var clock = formatDurationClock(elapsed);
    if (callDurationEl) callDurationEl.textContent = clock;
    const elCsCallDurVal = findOptional('csCallDurationVal');
    if (elCsCallDurVal) elCsCallDurVal.textContent = clock;
    const elCsCallDurSub = findOptional('csCallDurationSub');
    if (elCsCallDurSub) {
      var act = Math.max(0, elapsed - standbySavedSecondsClient);
      elCsCallDurSub.textContent = formatDurationClock(act) + ' active';
    }
  }
}, 1000);

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(function () {
    if (ws && ws.readyState === WebSocket.OPEN) {
      send({ type: 'heartbeat' });
    }
  }, 15000);
}
function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function openSocket() {
  if (ws) {
    try { ws.close(1000, 'reopening'); } catch (e) {}
    ws = null;
  }

  var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN));

  ws.onopen = function () {
    btnMute.disabled = false;
    btnHangUp.disabled = false;
    setCallControls('active');
    startHeartbeat();
    if (!audio.isUsingWorklet()) {
      notify('This browser uses the older audio path. Keep the page open during the call.', 'warn');
    }
  };

  ws.onmessage = function (event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ready') {
      if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
      if (msg.cost || msg.usage || msg.compaction) updateCost(msg.cost, msg.usage, msg.compaction);
      setCallControls('active');
      if (msg.standby === true) {
        enterStandby('Standby active', msg.wait_seconds, msg.standbyDeadline);
      } else {
        if (standby) {
          wakeFromStandby('ready');
        } else {
          standby = false;
          setMuteVisual(muted);
        }
      }
      if (msg.connected) {
        orb.setStatus(standby ? 'paused' : 'connected');
        setStatus(standby ? 'standby' : 'live', standby ? 'Standby' : 'Listening');
        if (!standby) {
          setStage('Listening', 'Say what you need');
        }
      } else {
        orb.setStatus('connecting');
        setStatus('connecting', 'Connecting...');
        setStage('Connecting to Gemini...', 'Holding call while Gemini Live connects');
      }
      return;
    }
    if (msg.type === 'heartbeat') return;
    if (msg.type === 'compaction') {
      updateCost(null, null, msg);
      notify('Context compacted (saved ~' + formatCompact(msg.savedTokens) + ' tokens)');
      return;
    }
    if (msg.type === 'cost' || msg.type === 'usage') { updateCost(msg.cost, msg.usage, null); return; }
    if (msg.type === 'audioChunk' && msg.data) { audio.playPcmChunk(msg.data); return; }
    if (msg.type === 'interrupted') { audio.stopPlayback(); return; }
    if (msg.type === 'transcript' && msg.data) {
      appendCaption(msg.data.role === 'tool' ? 'tool' : (msg.data.role === 'user' ? 'user' : 'model'), msg.data.text || '', msg.data.turnId, msg.data.final === true);
      return;
    }
    if (msg.type === 'toolCallStart') {
      setStatus('tool', 'Using ' + (msg.name || 'tool') + '...');
      return;
    }
    if (msg.type === 'toolCallEnd') {
      setStatus('live', 'Listening');
      return;
    }
    if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
    if (msg.type === 'sessionAlert') {
      // A session finished or needs attention: wake first, so the chime
      // plays and the mic comes back before the agent starts talking.
      // During timed standby, wait for timer or manual wake.
      if (standby && !standbyCountdownTimer) wakeFromStandby('alert');
      return;
    }
    if (msg.type === 'control') {
      if (msg.action === 'standby') {
        var payload = msg.payload || {};
        enterStandby(payload.reason || '', payload.wait_seconds || payload.waitSeconds, payload.deadline || payload.standbyDeadline);
      } else if (msg.action === 'wake') {
        wakeFromStandby('agent');
      } else if (msg.action === 'mute') {
        applyMute(!!(msg.payload && msg.payload.muted));
      }
      return;
    }
    if (msg.type === 'status') {
      if (msg.connected === true) {
        if (standby || msg.standby === false) {
          wakeFromStandby('server');
        }
        orb.setStatus('connected');
        setStatus('live', 'Listening');
        setStage('Listening', 'Say what you need');
        hideError();
      } else if (msg.connecting === true) {
        if (msg.standby === false && standby) {
          wakeFromStandby('server');
        }
        orb.setStatus('connecting');
        setStatus('connecting', 'Connecting...');
        setStage('Connecting to Gemini...', 'Holding call while Gemini connects');
      } else {
        if (msg.standby === false && standby) {
          wakeFromStandby('server');
        } else if (standby || msg.standby === true) {
          orb.setStatus('paused');
          setStatus('standby', 'Standby');
          if (msg.standbyDeadline || msg.wait_seconds) {
            var dl = msg.standbyDeadline || (msg.wait_seconds ? Date.now() + msg.wait_seconds * 1000 : null);
            if (dl && !standbyCountdownTimer) {
              enterStandby(msg.reason !== 'standby' ? (msg.reason || '') : '', msg.wait_seconds, dl);
            }
          } else if (!standbyCountdownTimer) {
            setStage('Standby', 'Waiting for a session to finish or need attention');
          }
          hideError();
          return;
        }
        orb.setStatus('paused');
        setStatus('', 'Disconnected');
        var detail = msg.error || msg.reason || 'Gemini disconnected';
        setStage('Call ended', detail);
        if (msg.error || (msg.reason && msg.reason !== 'client ended' && msg.reason !== 'normal closure' && msg.reason !== 'Client requested disconnect' && msg.reason !== 'standby')) {
          showError('Gemini disconnected', detail);
        }
        showReconnect(detail);
      }
      return;
    }
    if (msg.type === 'error') {
      orb.setStatus('paused');
      setStatus('error', 'Error');
      var errDetail = msg.error || 'Connection error';
      setStage('Gemini error', errDetail);
      showError('Gemini error', errDetail);
      showReconnect(errDetail);
      return;
    }
    if (msg.type === 'callEnded') { endCall('The call ended.'); return; }
  };

  ws.onclose = function (event) {
    stopHeartbeat();
    if (stopped) return;
    orb.setStatus('paused');
    setStatus('', 'Disconnected');
    setStage('Call ended', event.reason || 'Tap Resume Call to start again');
    teardown();
    showReconnect(event.reason);
  };

  ws.onerror = function () {
    stopHeartbeat();
    if (stopped) return;
    orb.setStatus('paused');
    setStatus('error', 'Connection error');
    setStage('Connection lost', 'Could not reach the ChamberVoice service');
    showReconnect('Connection lost');
  };
}

// ---------- lifecycle ----------

function teardown() {
  stopped = true;
  stopHeartbeat();
  clearStandbyCountdown();
  orb.setSpeaker('none');
  orb.setStatus('paused');
  audio.teardown();
  if (ws) {
    try { ws.close(1000, 'client ended'); } catch (e) {}
    ws = null;
  }
  btnMute.disabled = true;
  btnHangUp.disabled = true;
  standby = false;
  muted = false;
  setMuteVisual(false);
  setCallControls('stopped');
}

function showReconnect(reason: string): void {
  setCallControls('stopped');
  setStage('Call ended', reason || 'Tap Resume Call to start again');
}

function endCall(reason: string): void {
  teardown();
  setStatus('', 'Call ended');
  showReconnect(reason);
  if (isDesktopWindow) {
    setTimeout(function () { try { window.close(); } catch (e) {} }, 1200);
  }
}

function loadProjects(token: string): void {
  fetch('/live/projects' + (token ? '?token=' + encodeURIComponent(token) : ''))
    .then(function (res) { return res.json(); })
    .then(function (data) {
      if (data && Array.isArray(data.projects) && projectSelect) {
        projectSelect.innerHTML = '<option value="">Current Project</option>';
        for (var i = 0; i < data.projects.length; i++) {
          var p = data.projects[i];
          var opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.label;
          projectSelect.appendChild(opt);
        }
      }
    }).catch(function () {});
}

if (projectSelect) {
  projectSelect.addEventListener('change', function () {
    var projectId = projectSelect.value;
    if (!projectId) return;
    notify('Switching project...');
    fetch('/live/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: projectId, token: TOKEN })
    }).then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && data.token) {
          TOKEN = data.token;
          reconnectCall();
        }
      }).catch(function (err) {
        notify('Project switch failed: ' + err.message, 'err');
      });
  });
}

if (btnResume) {
  btnResume.addEventListener('click', function () {
    hideError();
    reconnectCall();
  });
}

if (btnReset) {
  btnReset.addEventListener('click', function () {
    resetTranscript();
    hideError();
    teardown();
    notify('Conversation reset');
    reconnectCall();
  });
}

function reconnectCall() {
  setCallControls('active');
  var savedAuth = localStorage.getItem('chambervoice_password');
  var audioPromise = audio.start();

  fetch('/live/session/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: TOKEN || undefined,
      password: savedAuth || undefined,
      projectId: projectSelect ? projectSelect.value || undefined : undefined
    })
  }).then(function (res) {
    if (res.status === 401) {
      showAuthModal();
      throw new Error('Authentication required');
    }
    return res.json();
  }).then(function (data) {
    if (data && data.token) {
      TOKEN = data.token;
      stopped = false;
      return audioPromise.then(function () {
        openSocket();
      }).catch(function (err) {
        setStatus('error', 'Microphone error');
        setStage('Microphone error', err.message);
        showReconnect('Microphone access needed');
      });
    }
  }).catch(function (err) {
    if (err.message !== 'Authentication required') {
      notify('Failed to reconnect: ' + err.message, 'err');
      showReconnect('Connection failed');
    }
  });
}

function showAuthModal() {
  if (authModal) {
    authModal.style.display = 'flex';
    if (authPassword) {
      authPassword.value = '';
      authPassword.focus();
    }
    if (authError) authError.style.display = 'none';
  }
}

if (btnAuthSubmit) {
  btnAuthSubmit.addEventListener('click', function (e) {
    e.preventDefault();
    var pwd = authPassword ? authPassword.value : '';
    if (!pwd) return;
    btnAuthSubmit.disabled = true;
    if (authError) authError.style.display = 'none';

    fetch('/live/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd })
    }).then(function (res) {
      btnAuthSubmit.disabled = false;
      if (!res.ok) throw new Error('Incorrect password');
      return res.json();
    }).then(function (data) {
      localStorage.setItem('chambervoice_password', pwd);
      if (authModal) authModal.style.display = 'none';
      TOKEN = data.token;
      if (data.projects) loadProjects(TOKEN);
      stopped = false;
      audio.start().then(function () {
        openSocket();
      });
    }).catch(function (err) {
      btnAuthSubmit.disabled = false;
      if (authError) {
        authError.textContent = err.message || 'Incorrect password';
        authError.style.display = 'block';
      }
    });
  });
}

/**
 * Put the microphone into the given state and show it.
 *
 * Shared by the button here and by a mute relayed from the service, so a
 * mute issued from the panel takes exactly the same path as a local tap and
 * the two surfaces cannot drift into disagreeing about the mic.
 */
function applyMute(next: boolean): void {
  if (muted === next) return;
  muted = next;
  audio.setMuted(muted);
  setMuteVisual(muted);
  btnMute.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
  if (!speaking) {
    if (muted) { setStatus('muted', 'Muted'); setStage('Muted', 'Tap the microphone to speak again'); }
    else { setStatus('live', 'Listening'); setStage('Listening', 'Say what you need'); }
  }
}

btnMute.addEventListener('click', function () {
  applyMute(!muted);
  send({ type: 'control', action: 'mute', payload: { muted: muted } });
});

btnHangUp.addEventListener('click', function () {
  send({ type: 'control', action: 'disconnect' });
  endCall('You ended the call');
});

if (btnStandby) {
  btnStandby.addEventListener('click', function () {
    enterStandby('Standing by. Waiting for a session to finish or need attention');
  });
}

if (btnWake) {
  btnWake.addEventListener('click', function () {
    wakeFromStandby('manual');
  });
}

var lastUserActivity = Date.now();
var INACTIVITY_STANDBY_MS = 90000;

function noteUserActivity() {
  lastUserActivity = Date.now();
}

window.addEventListener('pointerdown', noteUserActivity, { passive: true });
window.addEventListener('keydown', noteUserActivity, { passive: true });

setInterval(function () {
  if (stopped || standby || !ws || ws.readyState !== WebSocket.OPEN) return;
  if (speaking) {
    noteUserActivity();
    return;
  }
  if (Date.now() - lastUserActivity >= INACTIVITY_STANDBY_MS) {
    enterStandby('Microphone idle after 90 seconds of inactivity');
    appendCaption('tool', '[Notice] Standby: microphone idle after 90 seconds of inactivity.');
  }
}, 3000);

window.addEventListener('beforeunload', function () {
  send({ type: 'control', action: 'disconnect' });
  teardown();
});

// Until a call is live, the row shows the live controls disabled. A failed
// connection flips it to the reset/resume pair.
setCallControls('active');

if (NEEDS_AUTH || !TOKEN) {
  var stored = localStorage.getItem('chambervoice_password');
  if (stored) {
    fetch('/live/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: stored })
    }).then(function (r) {
      if (!r.ok) throw new Error('Auth failed');
      return r.json();
    }).then(function (d) {
      if (d && d.ok && d.token) {
        TOKEN = d.token;
        loadProjects(TOKEN);
        audio.start().then(function () {
          openSocket();
        }).catch(function () {
          setStatus('error', 'Microphone standby');
          setStage('Ready to connect', 'Tap Resume Call and allow microphone access');
          setCallControls('stopped');
        });
      } else {
        showAuthModal();
      }
    }).catch(function () { showAuthModal(); });
  } else {
    showAuthModal();
  }
} else {
  loadProjects(TOKEN);
  audio.start().then(function () {
    openSocket();
  }).catch(function (err) {
    var name = (err && err.name) || (err && err.message) || 'Error';
    orb.setStatus('paused');
    setStatus('error', 'Blocked');
    setCallControls('stopped');
    if (name === 'NotAllowedError') {
      setStage('Microphone blocked', 'Tap Resume Call and allow microphone access');
    } else if (name === 'NotFoundError') {
      setStage('No microphone', 'This device has no microphone available');
    } else if (name === 'NO_MEDIA_DEVICES') {
      setStage('Microphone unavailable', 'This browser exposes no microphone on this page');
    } else {
      setStage('Microphone unavailable', (err && err.message) || name);
    }
  });
}
