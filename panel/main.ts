import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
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
  bubble.className = `message-bubble ${role === 'tool' ? 'log' : role}`;

  if (text.startsWith('[Error]')) {
    bubble.classList.add('error');
  } else if (text.startsWith('[Notice]') || text.startsWith('[Supervisor]')) {
    bubble.classList.add('notice');
  } else if (text.startsWith('[Success]') || text.startsWith('[Connected]')) {
    bubble.classList.add('success');
  }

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
        elVoiceStatusText.textContent = audioRecorder?.getIsMuted() ? 'Microphone muted' : 'Listening for speech...';
      }
    },
  });

  audioRecorder = new AudioRecorder({
    onPcmChunk: (base64Pcm) => {
      sendAudioChunk(base64Pcm);
    },
    onVolumeChange: (vol) => {
      if (!audioPlayer?.getIsPlaying() && !audioRecorder?.getIsMuted()) {
        visualizer?.setVolume(vol);
        if (vol > 0.05) {
          visualizer?.setMode('listening');
          elVoiceStatusText.textContent = 'Hearing your voice...';
        } else {
          visualizer?.setMode('listening');
          elVoiceStatusText.textContent = 'Listening for speech...';
        }
      }
    },
  });
}

async function sendAudioChunk(base64Pcm: string) {
  if (directWs && directWs.readyState === WebSocket.OPEN) {
    directWs.send(JSON.stringify({ type: 'audioInput', pcmBase64: base64Pcm }));
    return;
  }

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
  } catch {
    // Ignore transient drop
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

  // 1. Play output audio chunks
  if (Array.isArray(data.audioChunks)) {
    for (const chunk of data.audioChunks) {
      audioPlayer?.playPcmChunk(chunk);
    }
  }

  // 2. Append new transcripts
  if (Array.isArray(data.transcripts)) {
    for (const t of data.transcripts) {
      appendTranscript(t.role === 'user' ? 'user' : 'model', t.text);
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
      updateStatus('live', 'Connected');
      elConnectLabel.textContent = 'Disconnect';
      elBtnConnect.className = 'btn btn-danger';
    } else if (!data.connected && isConnected) {
      isConnected = false;
      updateStatus('disconnected', 'Disconnected');
      elConnectLabel.textContent = 'Connect';
      elBtnConnect.className = 'btn btn-primary';
    }
  }
}

// ==========================================
// Tool Execution (Bi-directional Function Calling)
// ==========================================

async function executeToolCall(call: { callId: string; name: string; args: Record<string, any> }) {
  const { callId, name, args } = call;
  appendTranscript('tool', `[Tool] Call: ${name}(${JSON.stringify(args)})`);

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
        message: `Created worktree '${branch_name}' and started agent session.`,
      };
      appendTranscript('tool', `[Success] Started worktree '${branch_name}' (session: ${result.sessionId})`);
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
    worktree.textContent = s.worktree ? `worktree: ${s.worktree}` : (s.directory || 'root');

    meta.appendChild(title);
    meta.appendChild(worktree);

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
  }));

  updateSessionsUI(sessions);

  void host.serviceRequest({
    method: 'POST',
    path: '/control',
    body: JSON.stringify({
      action: 'session_snapshot',
      payload: { sessions },
    }),
  }).catch(() => {});

  for (const s of sessions) {
    const prevActivity = previousSessionsState.get(s.id);
    const currActivity = s.activity;

    if (
      currActivity !== prevActivity &&
      (currActivity === 'waiting-permission' || currActivity === 'waiting-question')
    ) {
      const alertType = currActivity === 'waiting-permission' ? 'permission approval' : 'answer to a question';
      const promptAlert = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || 'default'}") is now in '${currActivity}' state and requires your ${alertType}. Immediately interrupt and speak out loud conversationally over audio to notify the user and ask if they want to approve or jump to the session.]`;

      appendTranscript('tool', `[Supervisor] Alert: Agent in '${s.title}' is ${currActivity}`);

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
  const model = elSettingModel.value.trim() || 'models/gemini-2.5-flash-native-audio-latest';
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

    appendTranscript('tool', `[Settings] Updated: ${model} (${voice})`);
    elSettingsDrawer.classList.remove('open');
  } catch (err: any) {
    appendTranscript('tool', `[Error] Failed to save settings: ${err.message}`);
  }
}

async function toggleConnection() {
  if (isConnected) {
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
    elBtnConnect.className = 'btn btn-primary';
    elVoiceStatusText.textContent = 'Disconnected';
  } else {
    updateStatus('connecting', 'Connecting...');
    elConnectLabel.textContent = 'Connecting...';
    appendTranscript('tool', '[Notice] Connecting to Gemini Live service...');

    let micReady = false;
    try {
      await audioRecorder?.start();
      micReady = true;
    } catch (micErr: any) {
      appendTranscript('tool', `[Notice] Microphone not available (${micErr.name || 'Permission denied'}). Operating in audio-output supervisor mode.`);
    }

    try {
      const apiKey = elSettingApiKey.value.trim() || undefined;
      const model = elSettingModel.value.trim() || undefined;
      const voice = elSettingVoice.value || undefined;

      const res = await host.serviceRequest({
        method: 'POST',
        path: '/control',
        body: JSON.stringify({
          action: 'connect',
          payload: { apiKey, model, voice },
        }),
      });

      if (res.status !== 200) {
        let errDetail = `HTTP ${res.status}`;
        try {
          if (res.body) {
            const bodyParsed = JSON.parse(res.body);
            if (bodyParsed.error) errDetail = bodyParsed.error;
          }
        } catch {}
        throw new Error(errDetail);
      }

      isConnected = true;
      updateStatus('live', 'Connected');
      elConnectLabel.textContent = 'Disconnect';
      elBtnConnect.className = 'btn btn-danger';
      elVoiceStatusText.textContent = micReady ? 'Listening for speech...' : 'Connected (output only)';
    } catch (err: any) {
      audioRecorder?.stop();
      updateStatus('error', 'Connection failed');
      elConnectLabel.textContent = 'Connect';
      elBtnConnect.className = 'btn btn-primary';
      const errMsg = err.message || 'Check API key and service status.';
      elVoiceStatusText.textContent = `Connection failed: ${errMsg}`;
      appendTranscript('tool', `[Error] Connection failed: ${errMsg}`);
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
    elMuteLabel.textContent = 'Unmute';
    elBtnMute.classList.add('btn-danger');
    elVoiceStatusText.textContent = 'Microphone muted';
    visualizer?.setMode('muted');
  } else {
    elMuteLabel.textContent = 'Mute';
    elBtnMute.classList.remove('btn-danger');
    elVoiceStatusText.textContent = 'Listening for speech...';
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
  elTranscriptBox.innerHTML = '<div class="empty-state">Transcript cleared. Voice and agent logs will appear here...</div>';
};

setupAudioPipeline();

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
    if (settings['model']) elSettingModel.value = settings['model'];
    if (settings['voice']) elSettingVoice.value = settings['voice'];
    if (settings['api-key']) elSettingApiKey.value = settings['api-key'];
  }
});

updateStatus('disconnected', 'Disconnected');
