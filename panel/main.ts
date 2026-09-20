import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { AudioPlayer } from './audio-player.js';
import { AudioVisualizer } from './visualizer.js';
import { buildStartSessionRequest } from '../shared/session-request.js';
import {
  formatDurationHuman,
  formatRunningSince,
  formatLastActive,
  formatRelativeTime,
} from '../shared/duration.js';
import { formatTranscriptForClipboard, FormattedTranscriptMessage } from '../shared/transcript-export.js';
import { DEFAULT_GEMINI_MODEL, normalizeGeminiModel, modelDisplayName } from '../shared/model.js';

// ==========================================
// Types & Interfaces
// ==========================================

interface SessionSummary {
  id: string;
  title: string;
  activity: string;
  worktree?: string | null;
  directory?: string | null;
  /** Epoch ms when the session was created. */
  createdAt?: number | null;
  /** Epoch ms of the last observed activity. */
  updatedAt?: number | null;
  /** Last observed turn outcome: completed, failed, or null while working. */
  outcome?: string | null;
}

/**
 * The model the panel currently believes is connected, kept as state so status
 * text can report the truth instead of a hardcoded name.
 */
let activeModel: string = DEFAULT_GEMINI_MODEL;

/** Short model name for status lines, with the `models/` prefix removed. */
const activeModelName = (): string => modelDisplayName(activeModel);

// ==========================================
// Initialization & Host Connection
// ==========================================

const host = connectHost();

let audioPlayer: AudioPlayer | null = null;
let visualizer: AudioVisualizer | null = null;

/**
 * Whether the microphone is muted.
 *
 * The microphone belongs to the voice window - this panel runs in a sandboxed
 * iframe with an opaque origin, where getUserMedia is refused outright - so
 * this is a reflection of state the service reports, never a local guess. The
 * panel previously toggled a recorder it had never started, which left the
 * button claiming "Microphone muted" while the real microphone stayed live.
 */
let micMuted = false;

let isConnected = false;
let isPolling = false;
let voiceLinked = false;
let activeSessions: SessionSummary[] = [];
let activeProjectId: string | null = null;
let activeProjectDirectory: string | null = null;

// DOM References
const elStatusBadge = document.getElementById('statusBadge') as HTMLDivElement;
const elStatusText = document.getElementById('statusText') as HTMLSpanElement;
const elCostBadge = document.getElementById('costBadge') as HTMLDivElement | null;
const elCostBadgeValue = document.getElementById('costBadgeValue') as HTMLSpanElement | null;
const elHudCostTotal = document.getElementById('hudCostTotal') as HTMLSpanElement | null;
const elHudAudioTokens = document.getElementById('hudAudioTokens') as HTMLSpanElement | null;
const elHudTextTokens = document.getElementById('hudTextTokens') as HTMLSpanElement | null;
const elHudTotalTokens = document.getElementById('hudTotalTokens') as HTMLSpanElement | null;
const elHudStandbySaved = document.getElementById('hudStandbySaved') as HTMLSpanElement | null;
const elVoiceStatusText = document.getElementById('voiceStatusText') as HTMLDivElement;
const elVoiceActivityLabel = document.getElementById('voiceActivityLabel') as HTMLDivElement | null;
const elBtnStopAudio = document.getElementById('btnStopAudio') as HTMLButtonElement | null;
const elBtnMute = document.getElementById('btnMute') as HTMLButtonElement;
const elMuteLabel = document.getElementById('muteLabel') as HTMLSpanElement;
const elBtnConnect = document.getElementById('btnConnect') as HTMLButtonElement;
const elConnectLabel = document.getElementById('connectLabel') as HTMLSpanElement;
const elBtnSettings = document.getElementById('btnSettings') as HTMLButtonElement;
const elInputCommand = document.getElementById('inputCommand') as HTMLInputElement | null;
const elBtnSendCommand = document.getElementById('btnSendCommand') as HTMLButtonElement | null;
const elSettingsDrawer = document.getElementById('settingsDrawer') as HTMLDivElement;
const elSettingApiKey = document.getElementById('settingApiKey') as HTMLInputElement;
const elSettingModel = document.getElementById('settingModel') as HTMLInputElement;
const elSettingVoice = document.getElementById('settingVoice') as HTMLSelectElement;
const elSettingTaskboard = document.getElementById('settingTaskboard') as HTMLInputElement | null;
const elTaskboardHint = document.getElementById('taskboardHint') as HTMLSpanElement | null;
const elSettingThinking = document.getElementById('settingThinking') as HTMLInputElement | null;
const elSettingThinkingBudget = document.getElementById('settingThinkingBudget') as HTMLInputElement | null;
const elGroupThinkingBudget = document.getElementById('groupThinkingBudget') as HTMLDivElement | null;
const elBtnSaveSettings = document.getElementById('btnSaveSettings') as HTMLButtonElement;
const elSessionList = document.getElementById('sessionList') as HTMLDivElement;
const elSessionCountBadge = document.getElementById('sessionCountBadge') as HTMLSpanElement;
const elTranscriptBox = document.getElementById('transcriptBox') as HTMLDivElement;
const elBtnCopyTranscript = document.getElementById('btnCopyTranscript') as HTMLButtonElement | null;
const elBtnClearTranscript = document.getElementById('btnClearTranscript') as HTMLButtonElement;
const elWaveCanvas = document.getElementById('waveCanvas') as HTMLCanvasElement;

// ==========================================
// UI Helpers
// ==========================================

function updateStatus(status: 'disconnected' | 'connecting' | 'live' | 'speaking' | 'error', text: string) {
  elStatusBadge.className = 'status-badge';
  if (status === 'live') {
    elStatusBadge.classList.add('live');
    visualizer?.setMode(micMuted ? 'muted' : 'listening');
  } else if (status === 'speaking') {
    elStatusBadge.classList.add('speaking');
    visualizer?.setMode('speaking');
  } else if (status === 'error') {
    elStatusBadge.classList.add('error');
    visualizer?.setMode('disconnected');
  } else {
    visualizer?.setMode('disconnected');
  }
  elStatusText.textContent = text;
}

function updateActivity(text: string) {
  if (elVoiceActivityLabel) {
    elVoiceActivityLabel.textContent = text;
  }
}

function formatCompactNumber(num?: number | null): string {
  if (!num || num <= 0 || !Number.isFinite(num)) return '0';
  if (num >= 1_000_000) {
    return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  }
  if (num >= 1_000) {
    return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return num.toLocaleString();
}

function updateCostUI(costData?: any, usageData?: any) {
  if (costData) {
    const totalFormatted =
      costData.formatted?.total ||
      (typeof costData.totalCost === 'number' ? `$${costData.totalCost.toFixed(4)}` : '$0.0000');
    if (elCostBadgeValue) {
      elCostBadgeValue.textContent = totalFormatted.replace(/^\$/, '');
    }
    if (elCostBadge) {
      elCostBadge.style.display = isConnected ? 'inline-flex' : 'none';
    }
    if (elHudCostTotal) {
      elHudCostTotal.textContent = totalFormatted;
    }
    if (elHudStandbySaved) {
      const savedUsd = costData.standbySavedUsd;
      elHudStandbySaved.textContent = typeof savedUsd === 'number' ? `$${savedUsd.toFixed(4)}` : '$0.0000';
    }
  }

  if (usageData) {
    const audioIn = usageData.inputAudioTokens ?? 0;
    const audioOut = usageData.outputAudioTokens ?? 0;
    const textTokens = (usageData.inputTextTokens ?? 0) + (usageData.outputTextTokens ?? 0);
    const thinkTokens = usageData.thoughtsTokens ?? 0;
    const totalTokens =
      usageData.totalTokens ??
      ((usageData.promptTokens ?? 0) + (usageData.candidatesTokens ?? 0));

    if (elHudAudioTokens) {
      elHudAudioTokens.textContent = `${formatCompactNumber(audioIn)} / ${formatCompactNumber(audioOut)}`;
    }
    if (elHudTextTokens) {
      elHudTextTokens.textContent = `${formatCompactNumber(textTokens)} / ${formatCompactNumber(thinkTokens)}`;
    }
    if (elHudTotalTokens) {
      elHudTotalTokens.textContent = formatCompactNumber(totalTokens);
    }
  }
}

/**
 * Open streaming turns, keyed by turn id.
 *
 * Gemini streams transcription in fragments, so a turn already on screen is
 * extended in place. Appending a message per fragment shreds one sentence
 * into a column of partial bubbles.
 */
const openTurnBubbles = new Map<string, HTMLDivElement>();

function appendTranscript(
  role: 'user' | 'model' | 'tool',
  text: string,
  turnId?: string,
  isFinal?: boolean,
) {
  if (turnId) {
    const existing = openTurnBubbles.get(turnId);
    if (existing) {
      if (text) existing.textContent = (existing.textContent || '') + text;
      if (isFinal) {
        existing.classList.remove('streaming');
        openTurnBubbles.delete(turnId);
      }
      const isNearBottom = (elTranscriptBox.scrollHeight - elTranscriptBox.scrollTop - elTranscriptBox.clientHeight) < 100;
      if (isNearBottom) elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
      return;
    }
    if (!text) return;
  }

  if (!text) return;

  const emptyState = elTranscriptBox.querySelector('.empty-state');
  if (emptyState) {
    emptyState.remove();
  }

  const row = document.createElement('div');
  row.className = `message-row ${role}`;

  const bubble = document.createElement('div');
  bubble.className = `message-bubble ${role === 'tool' ? 'log' : role}`;

  let copyBtn: HTMLButtonElement | null = null;
  if (text.startsWith('[Error]')) {
    bubble.classList.add('error');
    bubble.classList.add('log');
    copyBtn = document.createElement('button');
    copyBtn.className = 'error-copy-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    copyBtn.title = 'Copy error text to clipboard';
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rawText = text.replace(/^\[Error\]\s*/, '');
      const onCopied = () => {
        if (copyBtn) copyBtn.textContent = 'Copied!';
        setTimeout(() => { if (copyBtn) copyBtn.textContent = 'Copy'; }, 2000);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(rawText).then(onCopied).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      function fallbackCopy() {
        try {
          const ta = document.createElement('textarea');
          ta.value = rawText;
          ta.setAttribute('readonly', '');
          ta.style.position = 'absolute';
          ta.style.left = '-9999px';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          onCopied();
        } catch (err) {
          console.warn('copy fallback failed:', (err as Error)?.message);
        }
      }
    });
  } else if (text.startsWith('[Notice]') || text.startsWith('[Supervisor]')) {
    bubble.classList.add('notice');
  } else if (text.startsWith('[Success]') || text.startsWith('[Connected]')) {
    bubble.classList.add('success');
  }

  bubble.appendChild(document.createTextNode(text));
  if (copyBtn) bubble.appendChild(copyBtn);

  const time = document.createElement('span');
  time.className = 'message-time';
  const now = new Date();
  time.textContent = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

  row.appendChild(bubble);
  row.appendChild(time);
  elTranscriptBox.appendChild(row);

  if (turnId && !isFinal) {
    bubble.classList.add('streaming');
    openTurnBubbles.set(turnId, bubble);
  }

  const isNearBottom = (elTranscriptBox.scrollHeight - elTranscriptBox.scrollTop - elTranscriptBox.clientHeight) < 100;
  if (isNearBottom) elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
}

// ==========================================
// Audio Setup & Handlers
// ==========================================

function setupAudioPipeline() {
  visualizer = new AudioVisualizer(elWaveCanvas);

  audioPlayer = new AudioPlayer({
    onVolumeChange: (vol) => {
      if (audioPlayer?.getIsPlaying()) {
        visualizer?.setVolume(vol);
        visualizer?.setMode('speaking');
      }
    },
    onPlaybackStateChange: (isPlaying) => {
      if (isPlaying) {
        if (elBtnStopAudio) elBtnStopAudio.style.display = 'inline-flex';
        updateActivity('Assistant speaking (click Stop to interrupt)');
        updateStatus('speaking', 'Speaking');
        elVoiceStatusText.textContent = `${activeModelName()} speaking...`;
      } else {
        if (elBtnStopAudio) elBtnStopAudio.style.display = 'none';
        updateActivity(`Model: ${activeModelName()} | Standby`);
        visualizer?.setMode(micMuted ? 'muted' : 'listening');
        elVoiceStatusText.textContent = micMuted ? 'Microphone muted' : 'Listening for speech...';
        if (isConnected) updateStatus('live', 'Connected');
      }
    },
  });

}

/**
 * Track whether the voice window is streaming, so the panel shows the true
 * microphone state rather than assuming it once the window was opened.
 */
function setVoiceLinkState(linked: boolean): void {
  if (voiceLinked === linked) return;
  voiceLinked = linked;

  // While the voice window holds the microphone it also owns playback, so any
  // audio still queued here is stale and would double up with it.
  if (linked) {
    audioPlayer?.stopPlayback();
    isConnected = true;
    updateStatus('live', 'Connected');
    elConnectLabel.textContent = 'Disconnect Voice';
    elBtnConnect.className = 'btn btn-danger';
    visualizer?.setMode('listening');
    elVoiceStatusText.textContent = 'Listening in the voice window';
    updateActivity('Microphone and audio live in the voice window');
  } else {
    isConnected = false;
    updateStatus('disconnected', 'Disconnected');
    elConnectLabel.textContent = 'Open Voice Window';
    elBtnConnect.className = 'btn btn-primary';
    visualizer?.setMode('idle');
    elVoiceStatusText.textContent = 'Desktop App: Mic requires Web Voice window';
    updateActivity(`Model: ${activeModelName()} | Disconnected`);
  }
}

/**
 * Ask the service for a one-time voice link and open it in a real browser
 * window. Returns whether the microphone window was launched.
 */
async function openVoiceWindow(): Promise<boolean> {
  try {
    const res = await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({ action: 'live_session' }),
    });

    if (res.status === 200 && res.body) {
      const data = JSON.parse(res.body);
      if (data.url) {
        await host.openUrl(data.url);
        appendTranscript('tool', '[Notice] Voice window opened. Allow microphone access there, then speak.');
        updateActivity('Waiting for voice window to connect');
        return true;
      }
    }

    let reason = `HTTP ${res.status}`;
    try {
      if (res.body) {
        const parsed = JSON.parse(res.body);
        if (parsed.reason === 'no-origin') {
          appendTranscript(
            'tool',
            '[Notice] No public voice origin is configured, so the microphone window cannot open. Set live_origin in the extension storage file. Supervisor is active in audio-output mode.',
          );
          return false;
        }
        if (parsed.reason === 'listener-down') {
          appendTranscript(
            'tool',
            `[Notice] The voice listener is not holding port ${parsed.livePort}, so the window would not load. It retries every few seconds; try Connect again shortly. Supervisor is active in audio-output mode.`,
          );
          return false;
        }
        if (parsed.error) reason = parsed.error;
      }
    } catch {
      // fall through to the generic notice below
    }

    appendTranscript('tool', `[Notice] Voice window unavailable: ${reason}. Supervisor is active in audio-output mode.`);
    return false;
  } catch (err: any) {
    const detail = err?.message || 'Service unreachable';
    appendTranscript('tool', `[Notice] Voice window unavailable: ${detail}. Supervisor is active in audio-output mode.`);
    return false;
  }
}



// ==========================================
// Service Polling & Event Loop
// ==========================================

async function startEventPolling() {
  if (isPolling) return;
  isPolling = true;

  while (isPolling) {
    try {
      const res = await host.serviceRequest({
        method: 'GET',
        path: '/audio/events',
        query: { wait: 'true', timeout: '1000' },
      });

      if (res.status === 200 && res.body) {
        const data = JSON.parse(res.body);
        handleServicePayload(data);
      }
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function handleServicePayload(data: any) {
  if (!data) return;

  // 1. Play output audio chunks.
  // The surface holding the microphone also plays the reply, so the browser's
  // echo canceller can subtract it. When a voice window is live, it plays and
  // the panel stays silent rather than doubling the audio.
  if (Array.isArray(data.audioChunks) && !voiceLinked) {
    for (const chunk of data.audioChunks) {
      audioPlayer?.playPcmChunk(chunk);
    }
  }

  // 2. Append new transcripts
  if (Array.isArray(data.transcripts)) {
    for (const t of data.transcripts) {
      appendTranscript(t.role === 'tool' ? 'tool' : (t.role === 'user' ? 'user' : 'model'), t.text, t.turnId, t.final === true);
    }
  }

  // 3. Dispatch tool calls
  if (Array.isArray(data.toolCalls)) {
    for (const call of data.toolCalls) {
      executeToolCall(call);
    }
  }

  // 3b. Reflect whether the voice window is currently streaming audio
  if (typeof data.liveLinked === 'boolean') {
    setVoiceLinkState(data.liveLinked);
  }

  // 3b-ii. Follow the authoritative microphone state. This is what makes the
  // indicator honest: a mute tapped in the voice window shows up here too, and
  // a mute that failed to apply never shows up at all.
  if (typeof data.micMuted === 'boolean' && data.micMuted !== micMuted) {
    renderMicMuted(data.micMuted);
  }

  // 3c. Real-time cost and usage telemetry HUD
  if (data.cost || data.usage) {
    updateCostUI(data.cost, data.usage);
  }

  // 4. Check connection status (only claim connected in panel if voice window is linked)
  if (typeof data.connected === 'boolean') {
    if (data.connected && voiceLinked) {
      if (!isConnected) {
        isConnected = true;
        updateStatus('live', 'Connected');
        elConnectLabel.textContent = 'Disconnect Voice';
        elBtnConnect.className = 'btn btn-danger';
        updateActivity(`Model: ${activeModelName()} | Connected`);
      }
    } else if (!data.connected && isConnected) {
      isConnected = false;
      updateStatus('disconnected', 'Disconnected');
      elConnectLabel.textContent = 'Open Voice Window';
      elBtnConnect.className = 'btn btn-primary';
      updateActivity(`Model: ${activeModelName()} | Disconnected`);
    }
  }
}

// ==========================================
// Tool Execution (Bi-directional Function Calling)
// ==========================================

async function executeToolCall(call: { callId: string; name: string; args: Record<string, any> }) {
  const { callId, name, args } = call;
  appendTranscript('tool', `[Tool] Executing: ${name}(${JSON.stringify(args)})`);
  updateActivity(`Tool in progress: ${name}`);

  let output: Record<string, any> = {};

  try {
    if (name === 'start_task_worktree') {
      const startReq = buildStartSessionRequest(args, { projectId: activeProjectId });
      const result = await host.startSession(startReq);
      const branchName = startReq.worktree?.name || args.branch_name;
      output = {
        status: 'success',
        sessionId: result.sessionId,
        branch: branchName,
        message: `Created worktree '${branchName}' and started agent session.`,
      };
      appendTranscript('tool', `[Success] Started worktree '${branchName}' (session: ${result.sessionId})`);
    } else if (name === 'list_active_sessions') {
      const now = Date.now();
      output = {
        sessions: activeSessions.map((s) => {
          const runningMs = s.createdAt ? Math.max(0, now - s.createdAt) : null;
          const idleMs = s.updatedAt ? Math.max(0, now - s.updatedAt) : null;
          return {
            id: s.id,
            title: s.title,
            activity: s.activity,
            worktree: s.worktree,
            runningSince: formatRunningSince(runningMs),
            lastActive: formatLastActive(idleMs),
            runningDuration: formatRunningSince(runningMs),
            idleDuration: formatLastActive(idleMs),
            outcome: s.outcome || null,
          };
        }),
      };
    } else if (name === 'get_session_details') {
      const { session_id } = args;
      const res = await host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({
          action: 'get_session_details',
          payload: { sessionId: session_id },
        }),
      });
      const parsed = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
      if (parsed?.details) {
        output = parsed.details;
        const lastMsg = output.lastMessage;
        const lastSnippet = lastMsg ? ` (Last msg [${lastMsg.role}, ${lastMsg.relativeTime}]: ${lastMsg.text.slice(0, 80)}...)` : '';
        appendTranscript('tool', `[Session Details] ${output.title} | ${output.runningSince} | ${output.lastActive} | Messages: ${output.messageCount}${lastSnippet}`);
      } else {
        output = { error: parsed?.error || `Failed to fetch details for session ${session_id}` };
      }
    } else if (name === 'teleport_to_session') {
      const { session_id } = args;
      await host.openSession(session_id);
      output = {
        status: 'success',
        switchedTo: session_id,
        message: `Switched user interface to session '${session_id}'.`,
      };
      appendTranscript('tool', `[Notice] Teleported view to session '${session_id}'`);
    } else if (name === 'send_session_message') {
      const { session_id, text } = args;
      await host.openSession(session_id);
      await host.prompt({ text, send: true });
      output = {
        status: 'success',
        sessionId: session_id,
        message: `Sent message to session '${session_id}'.`,
      };
      appendTranscript('tool', `[Notice] Sent follow-up to agent in session '${session_id}'`);
    } else if (name === 'list_task_board_tasks') {
      const { status } = args;
      const res = await host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({
          action: 'get_taskboard_tasks',
          payload: { status },
        }),
      });
      const parsed = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
      if (parsed && Array.isArray(parsed.tasks)) {
        output = {
          repo: parsed.repo,
          tasksCount: parsed.tasks.length,
          tasks: parsed.tasks.map((t: any) => ({
            number: t.number,
            title: t.title,
            state: t.state,
            labels: t.labels,
          })),
        };
        appendTranscript('tool', `[Task Board] Retrieved ${parsed.tasks.length} tasks from ${parsed.repo || 'board'}`);
      } else {
        output = {
          status: 'unavailable',
          message: parsed?.message || 'Task board is currently disabled or unreachable',
          tasks: [],
        };
        appendTranscript('tool', `[Task Board] Notice: ${output.message}`);
      }
    } else if (name === 'approve_permission') {
      const { session_id } = args;
      await host.openSession(session_id);
      output = {
        status: 'success',
        sessionId: session_id,
        message: `Switched user directly to session '${session_id}' to approve permission.`,
      };
      appendTranscript('tool', `[Notice] Switched to session '${session_id}' for permission confirmation`);
    } else {
      output = { error: `Unknown tool name: ${name}` };
    }
  } catch (err: any) {
    output = { error: err.message || 'Tool execution failed' };
    appendTranscript('tool', `[Error] Tool failure: ${output.error}`);
  }

  updateActivity(`Model: ${activeModelName()} | Standby`);

  try {
    await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'tool_result',
        payload: { callId, output },
      }),
    });
  } catch (err) {
    // A lost tool result leaves the call hanging on a tool it never sees.
    console.error('tool_result dispatch failed:', (err as Error)?.message);
  }
}

// ==========================================
// Proactive Supervisor: Session Tracking
// ==========================================

function updateSessionsUI(sessions: SessionSummary[]) {
  activeSessions = sessions;
  elSessionCountBadge.textContent = `${sessions.length} active`;

  if (sessions.length === 0) {
    elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
    return;
  }

  elSessionList.innerHTML = '';
  for (const s of sessions) {
    const item = document.createElement('div');
    item.className = 'session-item';

    if (s.activity === 'waiting-permission') {
      item.classList.add('alert-permission');
    } else if (s.activity === 'waiting-question') {
      item.classList.add('alert-question');
    }

    const meta = document.createElement('div');
    meta.className = 'session-meta';

    const title = document.createElement('span');
    title.className = 'session-title-text';
    title.textContent = s.title || s.id;

    const worktree = document.createElement('span');
    worktree.className = 'session-worktree-text';
    worktree.textContent = s.worktree ? `worktree: ${s.worktree}` : (s.directory || 'root');

    const timeTag = document.createElement('span');
    timeTag.className = 'session-time-text';
    timeTag.style.fontSize = '10.5px';
    timeTag.style.color = 'var(--txt-muted)';
    timeTag.style.marginTop = '2px';
    const now = Date.now();
    const runningMs = s.createdAt ? Math.max(0, now - s.createdAt) : null;
    const idleMs = s.updatedAt ? Math.max(0, now - s.updatedAt) : null;
    timeTag.textContent = s.activity === 'running' || s.activity === 'busy'
      ? formatRunningSince(runningMs)
      : formatLastActive(idleMs);

    meta.appendChild(title);
    meta.appendChild(worktree);
    meta.appendChild(timeTag);

    const actions = document.createElement('div');
    actions.className = 'session-actions';

    const pill = document.createElement('span');
    pill.className = `activity-pill ${s.activity || 'idle'}`;
    pill.textContent = s.activity || 'idle';
    actions.appendChild(pill);

    const btnTeleport = document.createElement('button');
    btnTeleport.className = 'btn';
    btnTeleport.style.height = '22px';
    btnTeleport.style.padding = '1px 7px';
    btnTeleport.style.fontSize = '11px';
    btnTeleport.textContent = 'Jump';
    btnTeleport.onclick = () => {
      void host.openSession(s.id);
    };
    actions.appendChild(btnTeleport);

    item.appendChild(meta);
    item.appendChild(actions);
    elSessionList.appendChild(item);
  }
}

function handleSessionsUpdate(snapshot: any) {
  if (!snapshot || !Array.isArray(snapshot.sessions)) return;

  const sessions: SessionSummary[] = snapshot.sessions.map((s: any) => ({
    id: s.id,
    title: s.title || s.id,
    activity: s.activity || 'unknown',
    worktree: s.worktree || null,
    directory: s.directory || null,
    createdAt: typeof s.createdAt === 'number' ? s.createdAt : null,
    updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : null,
    outcome: typeof s.outcome === 'string' ? s.outcome : null,
  }));

  updateSessionsUI(sessions);

  void host.serviceRequest({
    method: 'POST',
    path: '/control',
    body: JSON.stringify({
      action: 'session_snapshot',
      // The directory rides along because the panel is the only surface that
      // knows which project the user actually has open. The service falls back
      // to a configured default when no panel is attached, as on a phone.
      payload: { sessions, directory: activeProjectDirectory },
    }),
  }).catch(() => {});
}

// ==========================================
// Settings & Connection Controls
// ==========================================

async function loadSavedSettings() {
  try {
    const savedKey = await host.storage.get('gemini_api_key');
    const savedModel = await host.storage.get('gemini_model');
    const savedVoice = await host.storage.get('gemini_voice');

    if (typeof savedKey === 'string') elSettingApiKey.value = savedKey;
    elSettingModel.value = normalizeGeminiModel(typeof savedModel === 'string' ? savedModel : DEFAULT_GEMINI_MODEL);
    activeModel = elSettingModel.value;
    if (typeof savedVoice === 'string') elSettingVoice.value = savedVoice;

    const savedThinking = await host.storage.get('gemini_thinking_enabled');
    const savedBudget = await host.storage.get('gemini_thinking_budget');
    if (elSettingThinking) {
      elSettingThinking.checked = savedThinking === true || savedThinking === 'true';
      if (elGroupThinkingBudget) {
        elGroupThinkingBudget.style.display = elSettingThinking.checked ? 'block' : 'none';
      }
    }
    if (elSettingThinkingBudget && savedBudget) {
      elSettingThinkingBudget.value = String(savedBudget);
    }

    try {
      const statusRes = await host.serviceRequest({ method: 'GET', path: '/status' });
      const statusData = typeof statusRes.body === 'string' ? JSON.parse(statusRes.body) : statusRes.body;
      const isInstalled = statusData?.taskboard?.installed !== false;
      const savedTb = await host.storage.get('taskboard_enabled');

      if (!isInstalled) {
        if (elSettingTaskboard) {
          elSettingTaskboard.checked = false;
          elSettingTaskboard.disabled = true;
        }
        if (elTaskboardHint) {
          elTaskboardHint.textContent = 'GitHub Task Board extension not detected';
        }
      } else {
        if (elSettingTaskboard) {
          elSettingTaskboard.disabled = false;
          elSettingTaskboard.checked = savedTb !== undefined ? (savedTb === true || savedTb === 'true') : (statusData?.taskboard?.enabled !== false);
        }
        if (elTaskboardHint) {
          elTaskboardHint.textContent = 'Enable voice queries for GitHub Task Board issues and to-dos';
        }
      }
    } catch (err) {
      console.debug('taskboard settings read failed:', (err as Error)?.message);
    }
  } catch (err) {
    console.debug('taskboard settings load failed:', (err as Error)?.message);
  }
}

elSettingThinking?.addEventListener('change', () => {
  if (elGroupThinkingBudget) {
    elGroupThinkingBudget.style.display = elSettingThinking.checked ? 'block' : 'none';
  }
});

async function saveSettings() {
  const apiKey = elSettingApiKey.value.trim();
  const rawModel = elSettingModel.value.trim() || DEFAULT_GEMINI_MODEL;
  const model = normalizeGeminiModel(rawModel);
  elSettingModel.value = model;
  activeModel = model;
  const voice = elSettingVoice.value;
  const taskboardEnabled = elSettingTaskboard ? elSettingTaskboard.checked : false;
  const thinkingEnabled = elSettingThinking ? elSettingThinking.checked : false;
  const thinkingBudget = elSettingThinkingBudget ? parseInt(elSettingThinkingBudget.value, 10) || 1024 : 1024;

  try {
    if (apiKey) await host.storage.set('gemini_api_key', apiKey);
    await host.storage.set('gemini_model', model);
    await host.storage.set('gemini_voice', voice);
    await host.storage.set('taskboard_enabled', taskboardEnabled);
    await host.storage.set('gemini_thinking_enabled', thinkingEnabled);
    await host.storage.set('gemini_thinking_budget', thinkingBudget);

    await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'config',
        payload: {
          apiKey: apiKey || undefined,
          model,
          voice,
          taskboardEnabled,
          thinkingEnabled,
          thinkingBudget,
        },
      }),
    });

    appendTranscript(
      'tool',
      `[Settings] Saved configuration: ${model} (${voice}, TaskBoard: ${taskboardEnabled ? 'on' : 'off'}, Thinking: ${thinkingEnabled ? 'on' : 'off'})`,
    );
    updateActivity(`Model: ${model}`);
    elSettingsDrawer.classList.remove('open');
  } catch (err: any) {
    appendTranscript('tool', `[Error] Failed to save settings: ${err.message}`);
  }
}

/**
 * Preserved for future in-app microphone support when the OpenChamber SDK
 * enables getUserMedia/microphone capture directly inside desktop app frames.
 * Currently dormant because in-app mic input is not supported in the desktop app.
 */
export async function toggleConnection() {
  if (isConnected) {
    // 1. Instant local shutdown and state update (zero lag)
    isConnected = false;
    isPolling = false;
    audioPlayer?.stopPlayback();
    voiceLinked = false;
    // Close any turn still streaming, so a half-finished sentence is not left
    // waiting for fragments that will never arrive.
    for (const bubble of openTurnBubbles.values()) bubble.classList.remove('streaming');
    openTurnBubbles.clear();
    if (elBtnStopAudio) elBtnStopAudio.style.display = 'none';
    if (elCostBadge) elCostBadge.style.display = 'none';
    updateStatus('disconnected', 'Disconnected');
    elConnectLabel.textContent = 'Connect';
    elBtnConnect.className = 'btn btn-primary';
    elVoiceStatusText.textContent = 'Disconnected';
    updateActivity('Disconnected');

    // 2. Fire disconnect request in background
    host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({ action: 'disconnect' }),
    }).catch(() => {});
    return;
  }

  updateStatus('connecting', 'Connecting...');
  elConnectLabel.textContent = 'Connecting...';
  appendTranscript('tool', `[Notice] Connecting to ${activeModelName()}...`);
  updateActivity(`Connecting to ${activeModelName()}...`);

  // The panel cannot open the microphone: this iframe is sandboxed without
  // allow-same-origin, so its origin is opaque and the browser refuses
  // getUserMedia here. Audio is captured by the voice window instead, which
  // runs on a routable origin and streams straight to the service.
  const micReady = await openVoiceWindow();

  try {
    const apiKey = elSettingApiKey.value.trim() || undefined;
    const model = normalizeGeminiModel(elSettingModel.value.trim() || DEFAULT_GEMINI_MODEL);
    activeModel = model;
    const voice = elSettingVoice.value || undefined;
    const thinkingEnabled = elSettingThinking ? elSettingThinking.checked : false;
    const thinkingBudget = elSettingThinkingBudget ? parseInt(elSettingThinkingBudget.value, 10) || 1024 : 1024;

    const res = await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'connect',
        payload: { apiKey, model, voice, thinkingEnabled, thinkingBudget },
      }),
    });

    if (res.status !== 200) {
      let errDetail = `HTTP ${res.status}`;
      try {
        if (res.body) {
          const bodyParsed = JSON.parse(res.body);
          if (bodyParsed.error) errDetail = bodyParsed.error;
        }
      } catch (err) {
        console.debug('error response body unparsed:', (err as Error)?.message);
      }
      // errDetail falls back to the HTTP status, which is already set above.
      throw new Error(errDetail);
    }

    isConnected = true;
    updateStatus('live', 'Connected');
    if (elCostBadge) elCostBadge.style.display = 'inline-flex';
    updateCostUI(
      { totalCost: 0, formatted: { total: '$0.0000' } },
      {
        totalTokens: 0,
        inputAudioTokens: 0,
        outputAudioTokens: 0,
        inputTextTokens: 0,
        outputTextTokens: 0,
        thoughtsTokens: 0,
      },
    );
    elConnectLabel.textContent = 'Disconnect';
    elBtnConnect.className = 'btn btn-danger';
    void startEventPolling();
    elVoiceStatusText.textContent = micReady
      ? 'Waiting for voice window to connect...'
      : 'Connected (output active)';
    updateActivity(`Model: ${model} | Standby`);
  } catch (err: any) {
    updateStatus('error', 'Connection failed');
    elConnectLabel.textContent = 'Connect';
    elBtnConnect.className = 'btn btn-primary';
    const errMsg = err.message || 'Check API key and service status.';
    elVoiceStatusText.textContent = `Connection failed: ${errMsg}`;
    appendTranscript('tool', `[Error] Connection failed: ${errMsg}`);
    updateActivity('Connection failed');
  }
}

// ==========================================
// Event Listeners & Bootstrapping
// ==========================================

if (elBtnStopAudio) {
  elBtnStopAudio.onclick = () => {
    audioPlayer?.stopPlayback();
    elBtnStopAudio.style.display = 'none';
    updateActivity(`Model: ${activeModelName()} | Interrupted`);
    elVoiceStatusText.textContent = 'Playback stopped';
    if (isConnected) updateStatus('live', 'Connected');
    appendTranscript('tool', '[Notice] Assistant audio playback stopped by user');
    void host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({ action: 'interrupt' }),
    }).catch(() => {});
  };
}

async function sendUserPrompt(text: string) {
  if (!text || !text.trim()) return;
  const prompt = text.trim();
  appendTranscript('user', prompt);
  updateActivity(`${activeModelName()} thinking...`);
  visualizer?.setMode('speaking');

  try {
    const res = await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'prompt',
        payload: { text: prompt },
      }),
    });
    if (res.status !== 200) {
      throw new Error(`Server returned HTTP ${res.status}`);
    }
  } catch (err: any) {
    appendTranscript('tool', `[Error] Failed to send prompt: ${err.message}`);
    updateActivity(`Model: ${activeModelName()} | Standby`);
    visualizer?.setMode('idle');
  }
}

if (elBtnSendCommand && elInputCommand) {
  elBtnSendCommand.onclick = () => {
    const val = elInputCommand.value;
    elInputCommand.value = '';
    void sendUserPrompt(val);
  };
  elInputCommand.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const val = elInputCommand.value;
      elInputCommand.value = '';
      void sendUserPrompt(val);
    }
  };
}

document.querySelectorAll('.quick-btn').forEach((btn) => {
  const el = btn as HTMLButtonElement;
  el.onclick = () => {
    const prompt = el.getAttribute('data-prompt');
    if (prompt) void sendUserPrompt(prompt);
  };
});

try {
  host.onResolve?.(async ({ command, args }) => {
    if (command === 'voice' && args) {
      void sendUserPrompt(args);
    }
    return null;
  });
} catch (err) {
  // Without the resolve hook the 'voice' command dies silently at the host.
  console.error('host connect failed:', (err as Error)?.message);
}

/**
 * Show the microphone state the service reports.
 *
 * Called when a mute is acknowledged rather than when the button is pressed, so
 * the indicator describes the real microphone instead of an intention.
 */
function renderMicMuted(muted: boolean): void {
  micMuted = muted;
  elMuteLabel.textContent = muted ? 'Unmute' : 'Mute';
  elBtnMute.classList.toggle('btn-danger', muted);
  elBtnMute.setAttribute('aria-pressed', muted ? 'true' : 'false');

  if (muted) {
    elVoiceStatusText.textContent = 'Microphone muted';
    visualizer?.setMode('muted');
    updateActivity('Microphone muted');
  } else {
    elVoiceStatusText.textContent = 'Listening for speech...';
    visualizer?.setMode('listening');
    updateActivity(`Model: ${activeModelName()} | Standby`);
  }
}

elBtnMute.onclick = () => {
  // The microphone is held by the voice window, so muting has to travel:
  // panel -> service -> window. Without the window linked there is no
  // microphone to mute and pretending otherwise is what made this button lie.
  if (!voiceLinked) {
    updateActivity('Open the voice window to control the microphone');
    elVoiceStatusText.textContent = 'No microphone: the voice window is closed';
    return;
  }

  const next = !micMuted;

  void host
    .serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({ action: 'mute', payload: { muted: next } }),
    })
    .then((res) => {
      // Only claim the change once the service has taken it. The broadcast
      // that follows is what actually settles the indicator.
      if (res.status === 200) renderMicMuted(next);
      else updateActivity('Mute failed: the microphone is unchanged');
    })
    .catch(() => {
      updateActivity('Mute failed: the microphone is unchanged');
    });
};

elBtnConnect.onclick = () => {
  if (voiceLinked) {
    void host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({ action: 'disconnect' }),
    }).catch(() => {});
    return;
  }
  void openVoiceWindow();
};

elBtnSettings.onclick = () => {
  elSettingsDrawer.classList.toggle('open');
};

elBtnSaveSettings.onclick = () => {
  void saveSettings();
};

elBtnClearTranscript.onclick = () => {
  elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Voice and agent logs will appear here...</div>';
};

if (elBtnCopyTranscript) {
  elBtnCopyTranscript.onclick = async () => {
    const rows = elTranscriptBox.querySelectorAll('.message-row');
    const messages: FormattedTranscriptMessage[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLElement;
      const bubble = row.querySelector('.message-bubble');
      const time = row.querySelector('.message-time');
      if (!bubble) continue;
      const text = bubble.textContent?.trim() || '';
      if (!text) continue;
      const timeText = time ? time.textContent?.trim() : undefined;
      const role = row.classList.contains('user') ? 'user' : (row.classList.contains('model') ? 'model' : 'tool');
      messages.push({ time: timeText, role, text });
    }
    const fullText = formatTranscriptForClipboard(messages);
    if (!fullText) return;

    let copied = false;
    try {
      await host.writeClipboard(fullText);
      copied = true;
    } catch {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(fullText);
          copied = true;
        }
      } catch (err) {
        console.debug('clipboard write failed:', (err as Error)?.message);
      }
    }
    if (copied) {
      elBtnCopyTranscript.textContent = 'Copied!';
      setTimeout(() => {
        if (elBtnCopyTranscript) elBtnCopyTranscript.textContent = 'Copy';
      }, 2000);
      void host.toast({ kind: 'success', message: 'Transcript copied to clipboard!' });
    }
  };
}

setupAudioPipeline();

async function initSessionTracking(targetDirectory?: string | null) {
  try {
    const projectsSnapshot = await host.listProjects();
    if (projectsSnapshot.projects && projectsSnapshot.projects.length > 0) {
      const activeProject =
        projectsSnapshot.projects.find((p) => p.directory === targetDirectory) ||
        projectsSnapshot.projects[0];

      if (activeProject) {
        activeProjectId = activeProject.id;
        activeProjectDirectory = activeProject.directory ?? targetDirectory ?? null;
        await host.onSessions(activeProject.id, (sessSnap) => {
          handleSessionsUpdate(sessSnap);
        });
      }
    }
  } catch (err: any) {
    console.warn('[ChamberVoice] Failed to subscribe to sessions:', err);
  }
}

host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  void loadSavedSettings();
  void startEventPolling();
  void initSessionTracking(ctx.directory);
});

host.onSettings((settings) => {
  if (settings) {
    if (settings['model']) elSettingModel.value = normalizeGeminiModel(settings['model']);
    if (settings['voice']) elSettingVoice.value = settings['voice'];
    if (settings['api-key']) elSettingApiKey.value = settings['api-key'];
  }
});

updateStatus('disconnected', 'Disconnected');
updateActivity(`Model: ${activeModelName()}`);
elConnectLabel.textContent = 'Open Voice Window';
elVoiceStatusText.textContent = 'Desktop App: Mic requires Web Voice window';
