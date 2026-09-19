import { connectHost } from '@openchamber/sdk';
import { AudioRecorder } from './audio-recorder.js';
import { AudioPlayer } from './audio-player.js';
import { AudioVisualizer } from './visualizer.js';

// ==========================================
// Types & Interfaces
// ==========================================

interface SessionSummary {
  id: string;
  title: string;
  activity: string;
  worktree?: string | null;
  directory?: string | null;
}

// ==========================================
// Initialization & Host Connection
// ==========================================

const host = connectHost();

let audioRecorder: AudioRecorder | null = null;
let audioPlayer: AudioPlayer | null = null;
let visualizer: AudioVisualizer | null = null;

let isConnected = false;
let isPolling = false;
let directWs: WebSocket | null = null;
let previousSessionsState = new Map<string, string>(); // sessionId -> activity
let activeSessions: SessionSummary[] = [];

// DOM References
const elStatusBadge = document.getElementById('statusBadge') as HTMLDivElement;
const elStatusText = document.getElementById('statusText') as HTMLSpanElement;
const elVoiceStatusText = document.getElementById('voiceStatusText') as HTMLDivElement;
const elBtnMute = document.getElementById('btnMute') as HTMLButtonElement;
const elMuteIcon = document.getElementById('muteIcon') as HTMLSpanElement;
const elMuteLabel = document.getElementById('muteLabel') as HTMLSpanElement;
const elBtnConnect = document.getElementById('btnConnect') as HTMLButtonElement;
const elConnectLabel = document.getElementById('connectLabel') as HTMLSpanElement;
const elBtnSettings = document.getElementById('btnSettings') as HTMLButtonElement;
const elSettingsDrawer = document.getElementById('settingsDrawer') as HTMLDivElement;
const elSettingApiKey = document.getElementById('settingApiKey') as HTMLInputElement;
const elSettingModel = document.getElementById('settingModel') as HTMLInputElement;
const elSettingVoice = document.getElementById('settingVoice') as HTMLSelectElement;
const elBtnSaveSettings = document.getElementById('btnSaveSettings') as HTMLButtonElement;
const elSessionList = document.getElementById('sessionList') as HTMLDivElement;
const elSessionCountBadge = document.getElementById('sessionCountBadge') as HTMLSpanElement;
const elTranscriptBox = document.getElementById('transcriptBox') as HTMLDivElement;
const elBtnClearTranscript = document.getElementById('btnClearTranscript') as HTMLButtonElement;
const elWaveCanvas = document.getElementById('waveCanvas') as HTMLCanvasElement;

// ==========================================
// UI Helpers
// ==========================================

function updateStatus(status: 'disconnected' | 'connecting' | 'live' | 'error', text: string) {
  elStatusBadge.className = 'status-badge';
  if (status === 'live') {
    elStatusBadge.classList.add('live');
    visualizer?.setMode(audioRecorder?.getIsMuted() ? 'muted' : 'listening');
  } else if (status === 'error') {
    elStatusBadge.classList.add('error');
    visualizer?.setMode('disconnected');
  } else {
    visualizer?.setMode('disconnected');
  }
  elStatusText.textContent = text;
}

function appendTranscript(role: 'user' | 'model' | 'tool', text: string) {
  // Remove empty state if present
  const emptyState = elTranscriptBox.querySelector('.empty-state');
  if (emptyState) {
    emptyState.remove();
  }

  const row = document.createElement('div');
  row.className = `message-row ${role}`;

  const bubble = document.createElement('div');
  bubble.className = `message-bubble ${role}`;
  bubble.textContent = text;

  const time = document.createElement('span');
  time.className = 'message-time';
  const now = new Date();
  time.textContent = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

  row.appendChild(bubble);
  row.appendChild(time);
  elTranscriptBox.appendChild(row);

  elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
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
        elVoiceStatusText.textContent = 'Gemini speaking...';
      }
    },
    onPlaybackStateChange: (isPlaying) => {
      if (!isPlaying) {
        visualizer?.setMode(audioRecorder?.getIsMuted() ? 'muted' : 'listening');
        elVoiceStatusText.textContent = audioRecorder?.getIsMuted() ? 'Microphone muted' : 'Listening to you...';
      }
    },
  });

  audioRecorder = new AudioRecorder({
    onPcmChunk: (base64Pcm) => {
      // Send audio chunk to companion service
      sendAudioChunk(base64Pcm);
    },
    onVolumeChange: (vol) => {
      if (!audioPlayer?.getIsPlaying() && !audioRecorder?.getIsMuted()) {
        visualizer?.setVolume(vol);
        if (vol > 0.05) {
          visualizer?.setMode('listening');
          elVoiceStatusText.textContent = 'Hearing you...';
        } else {
          visualizer?.setMode('listening');
          elVoiceStatusText.textContent = 'Listening to you...';
        }
      }
    },
  });
}

async function sendAudioChunk(base64Pcm: string) {
  // Fast-path: direct WebSocket if open
  if (directWs && directWs.readyState === WebSocket.OPEN) {
    directWs.send(JSON.stringify({ type: 'audioInput', pcmBase64: base64Pcm }));
    return;
  }

  // Standard path: host.serviceRequest
  try {
    const res = await host.serviceRequest({
      method: 'POST',
      path: '/audio/input',
      body: JSON.stringify({ pcmBase64: base64Pcm }),
    });

    if (res.status === 200 && res.body) {
      const data = JSON.parse(res.body);
      handleServicePayload(data);
    }
  } catch (err) {
    // Ignore transient frame send drops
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
    } catch (err: any) {
      // Backoff slightly on error
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function handleServicePayload(data: any) {
  if (!data) return;

  // 1. Play output audio chunks
  if (Array.isArray(data.audioChunks)) {
    for (const chunk of data.audioChunks) {
      audioPlayer?.playPcmChunk(chunk);
    }
  }

  // 2. Append new transcripts
  if (Array.isArray(data.transcripts)) {
    for (const t of data.transcripts) {
      appendTranscript(t.role, t.text);
    }
  }

  // 3. Dispatch tool calls
  if (Array.isArray(data.toolCalls)) {
    for (const call of data.toolCalls) {
      executeToolCall(call);
    }
  }

  // 4. Check connection status
  if (typeof data.connected === 'boolean') {
    if (data.connected && !isConnected) {
      isConnected = true;
      updateStatus('live', 'Live Voice');
      elConnectLabel.textContent = 'Disconnect';
      elBtnConnect.className = 'btn-icon btn-danger';
    } else if (!data.connected && isConnected) {
      isConnected = false;
      updateStatus('disconnected', 'Disconnected');
      elConnectLabel.textContent = 'Connect';
      elBtnConnect.className = 'btn-icon btn-primary';
    }
  }
}

// ==========================================
// Tool Execution (Bi-directional Function Calling)
// ==========================================

async function executeToolCall(call: { callId: string; name: string; args: Record<string, any> }) {
  const { callId, name, args } = call;
  appendTranscript('tool', `⚙️ Tool Call: ${name}(${JSON.stringify(args)})`);

  let output: Record<string, any> = {};

  try {
    if (name === 'start_task_worktree') {
      const { branch_name, prompt, base_branch } = args;
      const startReq: any = {
        text: prompt,
        worktree: {
          kind: 'new',
          name: branch_name,
          baseBranch: base_branch || undefined,
        },
      };
      const result = await host.startSession(startReq);
      output = {
        status: 'success',
        sessionId: result.sessionId,
        branch: branch_name,
        message: `Successfully created worktree '${branch_name}' and started agent session.`,
      };
      appendTranscript('tool', `✅ Started worktree '${branch_name}' (session: ${result.sessionId})`);
    } else if (name === 'list_active_sessions') {
      output = {
        sessions: activeSessions.map((s) => ({
          id: s.id,
          title: s.title,
          activity: s.activity,
          worktree: s.worktree,
        })),
      };
    } else if (name === 'teleport_to_session') {
      const { session_id } = args;
      await host.openSession(session_id);
      output = {
        status: 'success',
        switchedTo: session_id,
        message: `Teleported user interface to session '${session_id}'.`,
      };
      appendTranscript('tool', `🚀 Teleported to session '${session_id}'`);
    } else if (name === 'send_session_message') {
      const { session_id, text } = args;
      // Jump to session and prompt it
      await host.openSession(session_id);
      await host.prompt({ text, send: true });
      output = {
        status: 'success',
        sessionId: session_id,
        message: `Sent message to session '${session_id}'.`,
      };
      appendTranscript('tool', `💬 Sent message to agent in session '${session_id}'`);
    } else if (name === 'approve_permission') {
      const { session_id } = args;
      await host.openSession(session_id);
      output = {
        status: 'success',
        sessionId: session_id,
        message: `Switched user directly to session '${session_id}' to confirm and approve permission.`,
      };
      appendTranscript('tool', `✅ Teleported to session '${session_id}' for permission approval`);
    } else {
      output = { error: `Unknown tool name: ${name}` };
    }
  } catch (err: any) {
    output = { error: err.message || 'Tool execution failed' };
    appendTranscript('tool', `❌ Tool error: ${output.error}`);
  }

  // Send result back to companion service
  try {
    await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'tool_result',
        payload: { callId, output },
      }),
    });
  } catch {}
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
    worktree.textContent = s.worktree ? `🌿 ${s.worktree}` : (s.directory || 'root');

    meta.appendChild(title);
    meta.appendChild(worktree);

    const actions = document.createElement('div');
    actions.className = 'session-actions';

    const pill = document.createElement('span');
    pill.className = `activity-pill ${s.activity || 'idle'}`;
    pill.textContent = s.activity || 'idle';
    actions.appendChild(pill);

    const btnTeleport = document.createElement('button');
    btnTeleport.className = 'btn-icon';
    btnTeleport.style.padding = '2px 8px';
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
  }));

  updateSessionsUI(sessions);

  // Sync snapshot with companion service
  void host.serviceRequest({
    method: 'POST',
    path: '/control',
    body: JSON.stringify({
      action: 'session_snapshot',
      payload: { sessions },
    }),
  }).catch(() => {});

  // Proactive Interruption: detect transitions to waiting-permission or waiting-question
  for (const s of sessions) {
    const prevActivity = previousSessionsState.get(s.id);
    const currActivity = s.activity;

    if (
      currActivity !== prevActivity &&
      (currActivity === 'waiting-permission' || currActivity === 'waiting-question')
    ) {
      const alertType = currActivity === 'waiting-permission' ? 'permission approval' : 'answer to a question';
      const promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || 'default'}") is now in '${currActivity}' state and requires your ${alertType}. Immediately interrupt and speak out loud conversationally over audio to notify the user and ask if they want to approve or jump to the session.]`;

      appendTranscript('tool', `🚨 Attention Alert: Agent in '${s.title}' is ${currActivity}!`);

      // Trigger Gemini conversational alert
      void host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({
          action: 'proactive_alert',
          payload: { text: promptAlert },
        }),
      }).catch(() => {});
    }

    previousSessionsState.set(s.id, currActivity);
  }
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
    if (typeof savedModel === 'string') elSettingModel.value = savedModel;
    if (typeof savedVoice === 'string') elSettingVoice.value = savedVoice;
  } catch {}
}

async function saveSettings() {
  const apiKey = elSettingApiKey.value.trim();
  const model = elSettingModel.value.trim() || 'models/gemini-3.8-flash-live';
  const voice = elSettingVoice.value;

  try {
    if (apiKey) await host.storage.set('gemini_api_key', apiKey);
    await host.storage.set('gemini_model', model);
    await host.storage.set('gemini_voice', voice);

    await host.serviceRequest({
      method: 'POST',
      path: '/control',
      body: JSON.stringify({
        action: 'config',
        payload: { apiKey: apiKey || undefined, model, voice },
      }),
    });

    appendTranscript('tool', `⚙️ Settings updated: ${model} (${voice})`);
    elSettingsDrawer.classList.remove('open');
  } catch (err: any) {
    console.error('[Settings] Error saving:', err);
  }
}

async function toggleConnection() {
  if (isConnected) {
    // Disconnect
    audioRecorder?.stop();
    audioPlayer?.stopPlayback();
    try {
      await host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({ action: 'disconnect' }),
      });
    } catch {}
    isConnected = false;
    updateStatus('disconnected', 'Disconnected');
    elConnectLabel.textContent = 'Connect';
    elBtnConnect.className = 'btn-icon btn-primary';
    elVoiceStatusText.textContent = 'Disconnected';
  } else {
    // Connect
    updateStatus('connecting', 'Connecting...');
    elConnectLabel.textContent = 'Connecting...';
    try {
      const apiKey = elSettingApiKey.value.trim() || undefined;
      const model = elSettingModel.value.trim() || undefined;
      const voice = elSettingVoice.value || undefined;

      await host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({
          action: 'connect',
          payload: { apiKey, model, voice },
        }),
      });

      await audioRecorder?.start();
      isConnected = true;
      updateStatus('live', 'Live Voice');
      elConnectLabel.textContent = 'Disconnect';
      elBtnConnect.className = 'btn-icon btn-danger';
      elVoiceStatusText.textContent = 'Listening to you...';
    } catch (err: any) {
      console.error('[Connect] Failed:', err);
      updateStatus('error', 'Connection failed');
      elConnectLabel.textContent = 'Connect';
      elBtnConnect.className = 'btn-icon btn-primary';
      elVoiceStatusText.textContent = 'Failed to connect. Check API key in settings.';
    }
  }
}

// ==========================================
// Event Listeners & Bootstrapping
// ==========================================

elBtnMute.onclick = () => {
  if (!audioRecorder) return;
  const newMuted = !audioRecorder.getIsMuted();
  audioRecorder.setMuted(newMuted);
  if (newMuted) {
    elMuteIcon.textContent = '🔇';
    elMuteLabel.textContent = 'Unmute';
    elBtnMute.classList.add('btn-danger');
    elVoiceStatusText.textContent = 'Microphone muted';
    visualizer?.setMode('muted');
  } else {
    elMuteIcon.textContent = '🎤';
    elMuteLabel.textContent = 'Mute';
    elBtnMute.classList.remove('btn-danger');
    elVoiceStatusText.textContent = 'Listening to you...';
    visualizer?.setMode('listening');
  }
};

elBtnConnect.onclick = () => {
  void toggleConnection();
};

elBtnSettings.onclick = () => {
  elSettingsDrawer.classList.toggle('open');
};

elBtnSaveSettings.onclick = () => {
  void saveSettings();
};

elBtnClearTranscript.onclick = () => {
  elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Say something to start again...</div>';
};

// Initialize
setupAudioPipeline();

// Subscribe to OpenChamber sessions
async function initSessionTracking(targetDirectory?: string | null) {
  try {
    const projectsSnapshot = await host.listProjects();
    if (projectsSnapshot.projects && projectsSnapshot.projects.length > 0) {
      const activeProject =
        projectsSnapshot.projects.find((p) => p.directory === targetDirectory) ||
        projectsSnapshot.projects[0];

      if (activeProject) {
        await host.onSessions(activeProject.id, (sessSnap) => {
          handleSessionsUpdate(sessSnap);
        });
      }
    }
  } catch (err) {
    console.warn('[ChamberVoice] Failed to subscribe to sessions:', err);
  }
}

host.onReady((ctx) => {
  console.log('[ChamberVoice] Host ready context received:', ctx.surface);
  void loadSavedSettings();
  void startEventPolling();
  void initSessionTracking(ctx.directory);
});

// Subscribe to settings changes from Integrations card
host.onSettings((settings) => {
  if (settings) {
    if (settings['model']) elSettingModel.value = settings['model'];
    if (settings['voice']) elSettingVoice.value = settings['voice'];
    if (settings['api-key']) elSettingApiKey.value = settings['api-key'];
  }
});

// Update initial status
updateStatus('disconnected', 'Disconnected');
