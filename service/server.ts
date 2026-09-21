import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { GeminiLiveSession, TranscriptEvent } from './gemini-live.js';
import { ServiceConfig, resolveGeminiApiKey, normalizeGeminiModel, modelDisplayName, resolveProjectDirectory } from './config.js';
import { ChamberVoiceLiveServer } from './live-server.js';
import { LIVE_PAGE_VERSION } from './live-page.js';
import { TOOL_DECLARATIONS } from './tools.js';
import { SessionReader, formatDurationHuman, formatRunningSince, formatLastActive } from './session-reader.js';
import { TaskboardReader, isTaskboardInstalled } from './taskboard.js';
import { getLogger } from './logger.js';
import { HostClient, resolveHostPassword, resolveHostOrigin } from './host-client.js';
import { ToolExecutor } from './tool-executor.js';
import { renderRosterForPrompt, RosterEntry, worktreeLabel, ROSTER_LIMIT } from './roster.js';
import { ConversationCompactor, CompactionResult } from './compaction.js';
import { TranscriptEntry, TranscriptLog } from '../shared/transcript.js';

export const ALERT_COOLDOWN_MS = 60000;
export const DEFAULT_IDLE_SETTLING_MS = 3000;

export interface PendingToolCall {
  callId: string;
  name: string;
  args: Record<string, any>;
  timestamp: number;
}

function formatToolCallArgs(args: any): string {
  if (!args || typeof args !== 'object' || Object.keys(args).length === 0) return '';
  const entries = Object.entries(args).map(([k, v]) => {
    const val = typeof v === 'string' ? (v.length > 35 ? `${v.slice(0, 32)}...` : v) : JSON.stringify(v);
    return `${k}: ${val}`;
  });
  return entries.join(', ');
}

export class ChamberVoiceServer {
  private config: ServiceConfig;
  private geminiSession: GeminiLiveSession | null = null;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;

  private pendingAudioChunks: string[] = [];
  private pendingTranscripts: TranscriptEvent[] = [];
  private pendingToolCalls: PendingToolCall[] = [];
  private latestSessions: any[] = [];
  private latestUsage: any = null;
  private latestCost: any = null;
  private pendingTelemetryUpdate = false;
  private pollResolvers: Array<() => void> = [];
  private liveServer: ChamberVoiceLiveServer | null = null;
  private sessionReader: SessionReader;
  private taskboardReader: TaskboardReader;
  private log = getLogger();
  private hostClient: HostClient;
  private toolExecutor: ToolExecutor;

  /**
   * Project directory the supervisor is watching.
   *
   * Seeded from the service configuration and refined by the panel when one is
   * attached, so a desktop user following a project is tracked, while a
   * phone-only call still has a directory to work from.
   */
  private activeDirectory: string | null = null;
  private activeProjectId: string | null = null;
  private liveAudioBuffer: string[] = [];

  /** Previous session activities for detecting finish/block/question transitions. */
  private previousSessionStates = new Map<string, { activity: string; title: string; worktree: string | null; outcome?: string | null }>();
  private activeAlertedActivities = new Map<string, string>();
  private lastAlertTimestamps = new Map<string, number>();
  private pendingIdleTimers = new Map<string, NodeJS.Timeout>();
  private pendingPermissionTimers = new Map<string, NodeJS.Timeout>();
  private pendingClearAlertTimers = new Map<string, NodeJS.Timeout>();
  private sessionMonitorTimer: NodeJS.Timeout | null = null;
  private lastPanelContactAt = 0;
  private lastPushedSessionsSignature = '';

  /**
   * Standby: the voice window is muted and not triggering the model, but the
   * call stays connected. Spoken alerts are held here until the window wakes,
   * so the wake chime is always heard before the agent starts talking.
   */
  public clientStandby = false;
  public standbyTimer: NodeJS.Timeout | null = null;
  public standbyDeadline: number | null = null;
  private pendingStandbyAlerts: string[] = [];
  private compactor: ConversationCompactor;
  private serverTranscriptLog = new TranscriptLog({ limit: 500 });
  private allTranscriptEntries: TranscriptEntry[] = [];
  private standbyStartedAt = 0;
  private totalStandbySavedSeconds = 0;
  private callStartedAt = 0;
  private isSoftReconnecting = false;
  private inactivityTimer: NodeJS.Timeout | null = null;
  private muteTimer: NodeJS.Timeout | null = null;

  /**
   * Authoritative microphone mute state.
   *
   * Held here because two surfaces show it and only one of them owns the
   * microphone: the panel cannot open a mic at all, so it has to be told. Any
   * surface that renders a mute indicator reads this rather than assuming.
   */
  private micMuted = false;

  /**
   * When each pending tool call was dispatched, keyed by call id.
   *
   * A tool that never comes back is the failure that leaves the user listening
   * to silence, so the wait itself has to be measurable: without this, a call
   * that hung for ten minutes and one that answered instantly look identical
   * afterwards.
   */
  private toolCallStarts = new Map<string, { name: string; startedAt: number }>();
  private idleSettlingMs: number;

  constructor(config: ServiceConfig) {
    this.config = config;
    this.idleSettlingMs = config.idleSettlingMs ?? DEFAULT_IDLE_SETTLING_MS;
    this.sessionReader = new SessionReader();
    this.taskboardReader = new TaskboardReader({ enabled: config.taskboardEnabled });
    this.hostClient = new HostClient();
    this.toolExecutor = new ToolExecutor(this.hostClient, this.taskboardReader);
    this.compactor = new ConversationCompactor(this.hostClient, {
      minTurns: 8,
      minTokens: 3000,
      verbatimTurns: 6,
    });
    this.activeDirectory = config.projectDirectory ?? null;
    this.log.info('service.start', {
      port: config.port,
      model: config.model,
      voice: config.voice,
      livePort: config.livePort,
      liveOriginConfigured: Boolean(config.livePublicOrigin),
      taskboardEnabled: config.taskboardEnabled,
      // Without host credentials the supervisor is blind and handless on a
      // phone, so this is the first thing to check in a bad call.
      hostConfigured: this.hostClient.isConfigured(),
      hostOrigin: this.hostClient.getOrigin(),
      directory: this.activeDirectory,
    });
  }

  /**
   * Attach the public-origin voice listener. Audio captured by the voice window
   * is fed into the same Gemini realtime path the panel would have used, so
   * everything downstream (tool calls, playback, transcripts) is unchanged.
   */
  public setLiveServer(liveServer: ChamberVoiceLiveServer): void {
    this.liveServer = liveServer;
  }

  public handleLiveAudioChunk(pcmBase64: string): void {
    this.trackInboundAudio(pcmBase64.length);
    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }
    this.resetInactivityTimer();
    if (this.geminiSession && this.geminiSession.getConnected()) {
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession.sendRealtimeAudio(chunk);
        }
      }
      this.geminiSession.sendRealtimeAudio(pcmBase64);
    } else {
      if (this.liveAudioBuffer.length < 40) {
        this.liveAudioBuffer.push(pcmBase64);
      }
    }
  }

  private resetInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
    this.inactivityTimer = setTimeout(() => {
      const promptTokens = this.latestUsage?.promptTokens || 0;
      if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
        this.log.info('compaction.inactivity_trigger', {
          entriesCount: this.allTranscriptEntries.length,
          promptTokens,
        });
        void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
          if (res.compacted && res.summary) {
            this.applyCompactionAndReconnect(res);
          }
        });
      }
    }, 90000);
    this.inactivityTimer.unref?.();
  }

  private evaluateTurnCompaction(): void {
    if (this.clientStandby || this.compactor.isCompacting()) return;
    const promptTokens = this.latestUsage?.promptTokens || 0;
    if (this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
      this.log.info('compaction.turn_trigger', {
        entriesCount: this.allTranscriptEntries.length,
        promptTokens,
      });
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.applyCompactionAndReconnect(res);
        }
      });
    }
  }

  private applyCompactionAndReconnect(res: CompactionResult): void {
    if (!res.compacted || !res.summary) return;
    this.allTranscriptEntries = res.verbatimEntries;
    this.geminiSession?.updateOptions({ compactedContext: res.summary });
    this.broadcastCompactionUpdate(res);

    // If actively in a live call (not in standby), perform seamless soft-reconnect
    // to physically reset Google's server-side context window with the compacted context.
    if (this.geminiSession?.getConnected() && !this.clientStandby) {
      this.log.info('compaction.soft_reconnect', {
        savedTokens: res.savedTokens,
        tokensAfter: res.tokensAfter,
      });
      this.isSoftReconnecting = true;
      this.geminiSession.disconnect();
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.geminiSession.updateOptions({ apiKey, compactedContext: res.summary });
      }
      this.geminiSession.connect();
    }
  }

  private broadcastCompactionUpdate(res: CompactionResult): void {
    const payload = {
      type: 'compaction',
      summary: res.summary,
      tokensBefore: res.tokensBefore,
      tokensAfter: res.tokensAfter,
      savedTokens: res.savedTokens,
      compactedCount: res.compactedCount,
    };
    this.broadcastWs(payload);
    this.liveServer?.broadcast(payload);
    this.notifyPollers();
  }

  /**
   * Summarise the inbound microphone stream on a fixed cadence.
   *
   * A chunk arrives roughly every 250ms, so logging each one would bury every
   * other event and burn the retention budget on noise. A periodic summary
   * still answers the question that matters: a gap in these lines is the phone
   * suspending capture, which is exactly what a locked screen looks like.
   */
  private audioWindow = { chunks: 0, bytes: 0, since: 0, lastChunkAt: 0 };

  private trackInboundAudio(b64Length: number): void {
    const now = Date.now();
    if (this.audioWindow.since === 0) this.audioWindow.since = now;

    const gap = this.audioWindow.lastChunkAt ? now - this.audioWindow.lastChunkAt : 0;
    // A gap far beyond the normal cadence is a stall, not a pause between
    // words, and it is worth its own line the moment it happens.
    if (gap > 3000) {
      this.log.warn('audio.gap', {
        gapMs: gap,
        geminiConnected: this.geminiSession?.getConnected() ?? false,
        liveLinked: this.liveServer?.isLinked() ?? false,
      });
    }
    this.audioWindow.lastChunkAt = now;
    this.audioWindow.chunks += 1;
    this.audioWindow.bytes += b64Length;

    if (now - this.audioWindow.since >= 15000) {
      this.log.debug('audio.in', {
        chunks: this.audioWindow.chunks,
        b64Chars: this.audioWindow.bytes,
        windowMs: now - this.audioWindow.since,
      });
      this.audioWindow = { chunks: 0, bytes: 0, since: now, lastChunkAt: now };
    }
  }

  public getEnrichedCost(baseCost: any = this.latestCost || this.geminiSession?.getCost() || null): any {
    const now = Date.now();
    const callDurationSeconds = this.callStartedAt > 0 ? (now - this.callStartedAt) / 1000 : 0;
    const activeCallSeconds = Math.max(0, callDurationSeconds - this.totalStandbySavedSeconds);
    const standbySavedUsd = (this.totalStandbySavedSeconds / 60) * 0.00576;
    if (!baseCost) {
      return {
        totalCost: 0,
        inputTextCost: 0,
        inputAudioCost: 0,
        outputTextCost: 0,
        outputAudioCost: 0,
        groundingCost: 0,
        currency: 'USD',
        formatted: {
          total: '$0.0000',
          inputText: '$0.0000',
          inputAudio: '$0.0000',
          outputText: '$0.0000',
          outputAudio: '$0.0000',
          grounding: '$0.0000',
        },
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd,
        callDurationSeconds: Math.round(callDurationSeconds),
        activeCallSeconds: Math.round(activeCallSeconds),
        callStartedAt: this.callStartedAt,
        // The surfaces that show cost also name the model. Sending it with the
        // figures keeps the label honest instead of baking a name into markup
        // that never updates when the model changes.
        model: modelDisplayName(this.config.model),
      };
    }
    return {
      ...baseCost,
      standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
      standbySavedUsd,
      callDurationSeconds: Math.round(callDurationSeconds),
      activeCallSeconds: Math.round(activeCallSeconds),
      callStartedAt: this.callStartedAt,
      model: modelDisplayName(this.config.model),
    };
  }

  /** Snapshot a voice window receives the moment it connects. */
  public buildLiveHello(): Record<string, unknown> {
    return {
      connected: this.geminiSession?.getConnected() || false,
      model: this.config.model,
      voice: this.config.voice,
      sessions: this.enrichedSessions(),
      tools: this.voiceToolNames(),
      usage: this.latestUsage || this.geminiSession?.getUsage() || null,
      cost: this.getEnrichedCost(),
      standby: this.clientStandby,
      compaction: {
        compacted: Boolean(this.compactor.getActiveSummary()),
        summary: this.compactor.getActiveSummary(),
        standbySavedSeconds: Math.round(this.totalStandbySavedSeconds),
        standbySavedUsd: (this.totalStandbySavedSeconds / 60) * 0.00576,
      },
    };
  }

  public async verifyHostPassword(password: string): Promise<boolean> {
    const expected = resolveHostPassword();
    if (expected && password === expected) return true;
    try {
      const probe = new HostClient({ origin: resolveHostOrigin(), password });
      await probe.getSessionActivity();
      return true;
    } catch {
      return false;
    }
  }

  public async listProjects(): Promise<Array<{ id: string; label: string; path: string }>> {
    return this.hostClient.listProjects();
  }

  public async listTasks(): Promise<any> {
    return this.taskboardReader.getTasks();
  }

  public async selectProject(projectId: string): Promise<{ ok: boolean; error?: string }> {
    const projects = await this.hostClient.listProjects();
    const match = projects.find((p) => p.id === projectId);
    if (!match) return { ok: false, error: 'Project not found' };
    this.activeProjectId = match.id;
    this.activeDirectory = match.path;
    this.pushSessionsToLive();
    return { ok: true };
  }

  public async startCallFromLive(projectId?: string): Promise<{ ok: boolean; token?: string; error?: string }> {
    if (projectId) {
      await this.selectProject(projectId);
    }
    const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
    if (apiKey && this.geminiSession) {
      this.config.geminiApiKey = apiKey;
      this.geminiSession.updateOptions({ apiKey });
    }
    this.liveAudioBuffer = [];
    this.clientStandby = false;
    if (this.geminiSession && !this.geminiSession.getConnected()) {
      this.geminiSession.connect();
    } else if (this.geminiSession?.getConnected()) {
      void this.reconcileSessionsOnConnect({ isFreshConnect: true });
    }
    return { ok: true };
  }

  /** Names of the tools the voice agent can act on, for display. */
  private voiceToolNames(): string[] {
    return TOOL_DECLARATIONS.map((t: any) => t?.name).filter((n: any) => typeof n === 'string');
  }

  /** True when a desktop panel has recently contacted this service. */
  public isPanelAttached(): boolean {
    return Date.now() - this.lastPanelContactAt < 10000;
  }

  /**
   * Push the session list to connected voice windows.
   *
   * Idle durations are computed on the way out so every surface renders the
   * same clock without each one needing its own ticker against raw timestamps.
   */
  public pushSessionsToLive(force = false): void {
    const signature = this.latestSessions
      .map((s) => `${s.id}:${s.activity}:${s.worktree || ''}:${s.title || ''}`)
      .join('|');
    if (!force && signature === this.lastPushedSessionsSignature) {
      return;
    }
    this.lastPushedSessionsSignature = signature;
    this.liveServer?.broadcast({ type: 'sessions', sessions: this.enrichedSessions() });
  }

  /**
   * Compare new session states with previously observed states to detect
   * when agents finish their work, become blocked on a question or permission,
   * or enter error retry. Dispatches proactive spoken alerts to Gemini Live.
   */
  public checkSessionTransitions(
    sessions: Array<{ id: string; title: string; activity?: string; worktree?: string | null }>,
  ): void {
    for (const s of sessions) {
      if (!s || !s.id) continue;
      const prev = this.previousSessionStates.get(s.id);
      const currActivity = s.activity || 'unknown';

      if (prev) {
        const prevActivity = prev.activity;
        const isFinished =
          (prevActivity === 'busy' ||
            prevActivity === 'running' ||
            prevActivity === 'retrying' ||
            prevActivity === 'waiting-permission' ||
            prevActivity === 'waiting-question' ||
            prevActivity === 'working') &&
          currActivity === 'idle';
        const isQuestion =
          currActivity === 'waiting-question' &&
          this.activeAlertedActivities.get(s.id) !== 'waiting-question';
        const isPermission =
          currActivity === 'waiting-permission' &&
          this.activeAlertedActivities.get(s.id) !== 'waiting-permission';
        const isError = currActivity === 'retrying' && prevActivity !== 'retrying';

        // Clear active alerted blocker activity only after stable transition away from blocked state
        if (currActivity === 'busy' || currActivity === 'running') {
          if (!this.pendingClearAlertTimers.has(s.id)) {
            const clearTimer = setTimeout(() => {
              this.pendingClearAlertTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && (latest.activity === 'busy' || latest.activity === 'running')) {
                this.activeAlertedActivities.delete(s.id);
              }
            }, 2000);
            clearTimer.unref?.();
            this.pendingClearAlertTimers.set(s.id, clearTimer);
          }
        } else if (currActivity === 'waiting-question' || currActivity === 'waiting-permission') {
          const clearTimer = this.pendingClearAlertTimers.get(s.id);
          if (clearTimer) {
            clearTimeout(clearTimer);
            this.pendingClearAlertTimers.delete(s.id);
          }
        }

        if (isFinished) {
          // OpenCode agents frequently touch idle for a few seconds between tool calls,
          // planning, or before asking a question. We wait for a quiet settling window
          // and double-check with the live host before announcing completion to prevent false alarms.
          if (!this.pendingIdleTimers.has(s.id)) {
            const timer = setTimeout(async () => {
              this.pendingIdleTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (!latest || latest.activity !== 'idle') return;

              // Double-check with live host activity before announcing completion
              if (this.hostClient.isConfigured()) {
                try {
                  const activityMap = await this.hostClient.getSessionActivity(this.activeDirectory).catch(() => null);
                  if (activityMap) {
                    const liveActivity = activityMap[s.id];
                    // If session resumed working or entered a question/permission blocker, cancel the idle alert!
                    if (liveActivity && liveActivity !== 'idle') {
                      this.log.info('session.idle_probe_cancelled', { sessionId: s.id, liveActivity });
                      this.previousSessionStates.set(s.id, { ...latest, activity: liveActivity });
                      this.checkSessionTransitions([{ id: s.id, title: latest.title, activity: liveActivity, worktree: latest.worktree }]);
                      return;
                    }
                  }
                } catch (err: any) {
                  this.log.debug('session.idle_probe_failed', { sessionId: s.id, message: err?.message });
                }
              }

              this.activeAlertedActivities.delete(s.id);
              const isFailed = latest.outcome === 'failed';
              const text = isFailed
                ? `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || 'default'}") stopped with an error or failure. Notify the developer that the agent failed or encountered an error, and offer to inspect the error messages or check git status.]`
                : `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${latest.title}" (worktree "${latest.worktree || 'default'}") has finished working and is now idle. Summarize that the agent has completed its task, and ask the developer if they'd like to review the work, check git status, or inspect the test results.]`;
              this.dispatchSessionAlert(s.id, isFailed ? 'failed' : 'idle', latest.title, text);
            }, this.idleSettlingMs);
            timer.unref?.();
            this.pendingIdleTimers.set(s.id, timer);
          }
        } else {
          // If session is no longer idle (e.g. entered waiting-question or busy), cancel any pending idle alert!
          const idleTimer = this.pendingIdleTimers.get(s.id);
          if (idleTimer) {
            clearTimeout(idleTimer);
            this.pendingIdleTimers.delete(s.id);
          }
        }

        let alertText: string | null = null;
        if (isQuestion) {
          this.activeAlertedActivities.set(s.id, 'waiting-question');
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || 'default'}") is blocked in 'waiting-question' state. Immediately call get_pending_question("${s.id}"). Note: If the request is a bundle of multiple questions, walk through ALL questions conversationally with the developer to collect their choice for each one, then submit answers: [ans1, ans2, ...] together. Partial answers will be rejected by the tool. Do NOT tell the developer to open OpenChamber on a desktop.]`;
        } else if (isPermission) {
          // Immediately mark as alerted to prevent race conditions during settling/network window
          this.activeAlertedActivities.set(s.id, 'waiting-permission');
          // Debounce permission alerts (600ms settling window) to prevent race conditions
          // where auto-accept or background replies resolve the request before user notification.
          if (!this.pendingPermissionTimers.has(s.id)) {
            const permTimer = setTimeout(async () => {
              this.pendingPermissionTimers.delete(s.id);
              const latest = this.previousSessionStates.get(s.id);
              if (latest && latest.activity === 'waiting-permission') {
                const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
                if (isAuto) return;
                const title = latest.title || s.title;
                const worktree = latest.worktree || s.worktree || 'default';
                const text = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${title}" (worktree "${worktree}") is in 'waiting-permission' state and requires permission approval. Call get_session_details("${s.id}") to inspect the requested permission. Inform the developer and ask if they'd like you to approve it, deny it, or enable auto-accept mode so future permissions run hands-free. Call approve_permission("${s.id}"), deny_permission("${s.id}"), or set_session_auto_accept("${s.id}", true) directly over voice.]`;
                this.dispatchSessionAlert(s.id, 'waiting-permission', title, text);
              }
            }, 600);
            permTimer.unref?.();
            this.pendingPermissionTimers.set(s.id, permTimer);
          }
        } else if (isError) {
          alertText = `[SYSTEM NOTIFICATION: The OpenChamber coding agent in session "${s.title}" (worktree "${s.worktree || 'default'}") encountered an error and is retrying. Notify the developer.]`;
        }

        if (currActivity !== 'waiting-permission') {
          const permTimer = this.pendingPermissionTimers.get(s.id);
          if (permTimer) {
            clearTimeout(permTimer);
            this.pendingPermissionTimers.delete(s.id);
          }
        }

        if (alertText) {
          this.dispatchSessionAlert(s.id, currActivity, s.title, alertText);
        }
      }

      this.previousSessionStates.set(s.id, {
        activity: currActivity,
        title: s.title || s.id,
        worktree: s.worktree ?? null,
        outcome: (s as any).outcome ?? null,
      });
    }
  }

  /**
   * Dispatches a session alert: logs to transcript, notifies Gemini Live, and broadcasts.
   */
  private dispatchSessionAlert(sessionId: string, activity: string, title: string, alertText: string): void {
    const now = Date.now();
    const alertKey = `${sessionId}:${activity}`;
    const lastAlert = this.lastAlertTimestamps.get(alertKey) ?? 0;
    if (now - lastAlert < ALERT_COOLDOWN_MS) return;
    this.lastAlertTimestamps.set(alertKey, now);

    if (activity === 'waiting-permission' || activity === 'waiting-question') {
      this.activeAlertedActivities.set(sessionId, activity);
    }

    if (this.compactor.isCompacting()) {
      this.compactor.cancelInFlight();
    }

    this.log.info('session.alert', { sessionId, activity });

    // 1. Log the alert explicitly to the transcript log so users see why the assistant spoke
    const transcriptText = `[Supervisor] Alert: Agent in '${title}' is ${activity}`;
    this.pendingTranscripts.push({
      role: 'tool',
      text: transcriptText,
      timestamp: now,
    });
    this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: transcriptText, timestamp: now } });
    this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: transcriptText, timestamp: now } });

    // 2. Dispatch to Gemini Live (queued if currently speaking). While the
    // window is in standby:
    // If timed standby is active (wait_seconds > 0): incoming session alerts
    // are queued into pendingStandbyAlerts to respect the developer's request for quiet.
    // When the timer expires, handleStandbyTimeout will wake and flush alerts.
    // If untimed standby (wait_seconds not provided or <= 0):
    // Immediately execute server-directed wake: set clientStandby = false,
    // broadcast wake control to client, reconnect Gemini Live, and dispatch the alert prompt so the assistant speaks immediately.
    if (this.clientStandby) {
      if (this.standbyTimer !== null) {
        this.pendingStandbyAlerts.push(alertText);
        // A long standby must not grow without bound; the oldest alerts are the
        // least useful by the time the user wakes.
        if (this.pendingStandbyAlerts.length > 10) this.pendingStandbyAlerts.shift();

        // Pre-connect Gemini in background
        if (this.geminiSession && !this.geminiSession.getConnected()) {
          const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
          if (apiKey) {
            this.config.geminiApiKey = apiKey;
            this.geminiSession.updateOptions({ apiKey });
          }
          this.geminiSession.connect();
        }
      } else {
        this.setClientStandby(false);
        this.liveServer?.broadcast({ type: 'control', action: 'wake', payload: { source: 'alert' } });
        if (this.geminiSession && !this.geminiSession.getConnected()) {
          const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
          if (apiKey) {
            this.config.geminiApiKey = apiKey;
            this.geminiSession.updateOptions({ apiKey });
          }
          this.geminiSession.connect();
        }
        this.geminiSession?.sendProactivePrompt(alertText);
      }
    } else if (this.geminiSession && this.geminiSession.getConnected()) {
      this.geminiSession.sendProactivePrompt(alertText);
    }

    // 3. Broadcast session alert event
    if (this.standbyTimer === null) {
      this.liveServer?.broadcast({ type: 'sessionAlert', sessionId, activity, alertText });
    }
    this.broadcastWs({ type: 'sessionAlert', sessionId, activity, alertText });
    this.notifyPollers();
  }

  /**
   * Proactively poll session activity from host when no panel is attached,
   * enabling hands-free session completion and question notifications on mobile.
   */
  public async pollSessionActivity(options?: { force?: boolean; skipTransitions?: boolean }): Promise<void> {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;

    // Panel Guard: if a desktop panel is attached, it maintains an authoritative
    // real-time subscription to the open project's sessions. Suppress background
    // polling to avoid clobbering the panel's active sessions and causing UI blinking.
    if (!options?.force && this.isPanelAttached()) {
      return;
    }

    try {
      const isListSessionsMocked = Object.prototype.hasOwnProperty.call(this.hostClient, 'listSessions');
      const isGlobalSessionsMocked = Object.prototype.hasOwnProperty.call(this.hostClient, 'listGlobalSessions');
      const [sessions, globalSessions, activityMap] = await Promise.all([
        this.hostClient.listSessions(this.activeDirectory).catch(() => []),
        isListSessionsMocked && !isGlobalSessionsMocked
          ? Promise.resolve([])
          : this.hostClient.listGlobalSessions().catch(() => []),
        this.hostClient.getSessionActivity(this.activeDirectory).catch(() => ({} as Record<string, any>)),
      ]);

      const sessionMap = new Map<string, any>();
      if (Array.isArray(sessions)) {
        for (const s of sessions) {
          if (s && s.id) {
            sessionMap.set(s.id, s);
          }
        }
      }

      if (Array.isArray(globalSessions)) {
        for (const s of globalSessions) {
          if (!s || !s.id || sessionMap.has(String(s.id))) continue;
          const sDir = typeof s.directory === 'string' ? s.directory : null;
          const isOwnWorktree = sDir && (
            sDir === this.activeDirectory ||
            sDir.startsWith(this.activeDirectory + '/') ||
            sDir.startsWith(this.activeDirectory + '\\') ||
            worktreeLabel(sDir, this.activeDirectory) !== null
          );
          if (isOwnWorktree) {
            sessionMap.set(String(s.id), {
              id: String(s.id),
              title: typeof s.title === 'string' && s.title.trim() ? s.title : String(s.id),
              directory: sDir,
              createdAt: typeof s?.time?.created === 'number' ? s.time.created : null,
              updatedAt: typeof s?.time?.updated === 'number' ? s.time.updated : null,
              archived: s?.archived === true || typeof s?.time?.archived === 'number',
            });
          }
        }
      }

      const allSessionsList = Array.from(sessionMap.values()).filter(
        (s) => !s.archived && typeof s?.time?.archived !== 'number',
      );
      const existingMap = new Map(this.latestSessions.map((s) => [s.id, s]));
      const merged = allSessionsList.map((s) => {
        const existing = existingMap.get(s.id);
        return {
          id: s.id,
          title: s.title || existing?.title || s.id,
          directory: s.directory || existing?.directory || null,
          worktree: existing?.worktree || worktreeLabel(s.directory, this.activeDirectory),
          activity: activityMap[s.id] ?? existing?.activity ?? 'unknown',
          createdAt: s.createdAt ?? existing?.createdAt ?? null,
          updatedAt: s.updatedAt ?? existing?.updatedAt ?? null,
          outcome: existing?.outcome ?? null,
        };
      });

      const byRecency = (a: any, b: any): number => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      const isBlocked = (act: string) => act === 'waiting-permission' || act === 'waiting-question';
      const isWorking = (act: string) => act === 'busy' || act === 'running' || act === 'retrying';

      const blocked = merged.filter((s) => isBlocked(s.activity)).sort(byRecency);
      const working = merged.filter((s) => isWorking(s.activity) && !isBlocked(s.activity)).sort(byRecency);
      const rest = merged.filter((s) => !isBlocked(s.activity) && !isWorking(s.activity)).sort(byRecency);

      const sorted = [...blocked, ...working, ...rest].slice(0, ROSTER_LIMIT);

      this.latestSessions = sorted;
      if (!options?.skipTransitions) {
        this.checkSessionTransitions(sorted);
      }
      this.pushSessionsToLive();
    } catch {
      // Host poll failed
    }
  }

  /**
   * Reconciles session states when a call starts or resumes, ensuring that any
   * blockers or finished sessions that occurred while away are immediately reported.
   */
  public async reconcileSessionsOnConnect(options?: { isFreshConnect?: boolean }): Promise<void> {
    if (!this.hostClient.isConfigured()) return;
    if (!this.activeDirectory) {
      this.activeDirectory = resolveProjectDirectory();
      if (!this.activeDirectory) {
        const projects = await this.hostClient.listProjects().catch(() => []);
        if (projects.length > 0) this.activeDirectory = projects[0].path;
      }
    }
    if (!this.activeDirectory) return;

    // Snapshot what was known before this poll
    const prevStates = new Map(this.previousSessionStates);

    // Reset alert tracking so the fresh Gemini session receives current blockers
    this.activeAlertedActivities.clear();
    this.lastAlertTimestamps.clear();
    for (const timer of this.pendingIdleTimers.values()) clearTimeout(timer);
    this.pendingIdleTimers.clear();
    for (const timer of this.pendingPermissionTimers.values()) clearTimeout(timer);
    this.pendingPermissionTimers.clear();

    await this.pollSessionActivity({ force: true, skipTransitions: true });

    let dispatchedCount = 0;
    // Check current sessions for active blockers or sessions that finished while away
    for (const s of this.latestSessions) {
      if (!s || !s.id) continue;
      const activity = s.activity;
      const prev = prevStates.get(s.id);

      if (activity === 'waiting-question') {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || 'default'}") is currently waiting for your answer to a question. Call get_pending_question("${s.id}") and inform the developer immediately.]`;
        this.dispatchSessionAlert(s.id, 'waiting-question', s.title, text);
        this.activeAlertedActivities.set(s.id, 'waiting-question');
        dispatchedCount++;
      } else if (activity === 'waiting-permission') {
        const isAuto = await this.hostClient.getSessionAutoAccept(s.id).catch(() => false);
        if (!isAuto) {
          const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || 'default'}") is currently waiting for permission approval. Call get_session_details("${s.id}") to inspect it, and inform the developer so you can approve, deny, or enable auto-accept mode.]`;
          this.dispatchSessionAlert(s.id, 'waiting-permission', s.title, text);
          this.activeAlertedActivities.set(s.id, 'waiting-permission');
          dispatchedCount++;
        }
      } else if (activity === 'retrying') {
        const text = `[SYSTEM NOTIFICATION: Welcome back to the call. Active session "${s.title}" (worktree "${s.worktree || 'default'}") encountered an error and is retrying. Notify the developer.]`;
        this.dispatchSessionAlert(s.id, 'retrying', s.title, text);
        dispatchedCount++;
      } else if (
        activity === 'idle' &&
        ((prev &&
          (prev.activity === 'busy' ||
            prev.activity === 'running' ||
            prev.activity === 'retrying' ||
            prev.activity === 'waiting-permission' ||
            prev.activity === 'waiting-question' ||
            prev.activity === 'working')) ||
          (s.updatedAt && this.callStartedAt > 0 && s.updatedAt >= this.callStartedAt))
      ) {
        const isFailed = s.outcome === 'failed';
        const text = isFailed
          ? `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || 'default'}") stopped with an error or failure. Notify the developer.]`
          : `[SYSTEM NOTIFICATION: While you were away, session "${s.title}" (worktree "${s.worktree || 'default'}") finished working and is now idle. Summarize that the agent completed its task.]`;
        this.dispatchSessionAlert(s.id, isFailed ? 'failed' : 'idle', s.title, text);
        dispatchedCount++;
      }
    }

    // When connecting fresh without pending blockers or finished sessions, prompt the model to speak first
    if (options?.isFreshConnect && dispatchedCount === 0 && this.geminiSession) {
      const activeCount = this.latestSessions.filter(
        (s) => s.activity === 'busy' || s.activity === 'running' || s.activity === 'working',
      ).length;
      const sessionContext =
        activeCount > 0
          ? `There ${activeCount === 1 ? 'is 1 active agent session' : `are ${activeCount} active agent sessions`} running right now.`
          : 'There are no active agent sessions running right now.';
      const greetingPrompt = `[SYSTEM NOTIFICATION: The developer has just connected to this ChamberVoice session. Start the conversation yourself by greeting them warmly and concisely in 1-2 sentences. Let them know you're ready as their voice coding supervisor. ${sessionContext}]`;
      this.geminiSession.sendProactivePrompt(greetingPrompt);
    }
  }

  public enrichedSessions(): any[] {
    const now = Date.now();
    return this.latestSessions.map((s) => {
      const createdAt = typeof s.createdAt === 'number' ? s.createdAt : null;
      const updatedAt = typeof s.updatedAt === 'number' ? s.updatedAt : null;
      return {
        ...s,
        // A busy session's idle time is zero; an idle one shows how long it
        // has been quiet. Creation and last-activity are computed server-side
        // so the voice window needs no clocks of its own.
        createdAgoMs: createdAt ? Math.max(0, now - createdAt) : null,
        idleMs: s.activity === 'busy' || s.activity === 'running' ? 0 : updatedAt ? Math.max(0, now - updatedAt) : null,
      };
    });
  }

  /** Controls issued from the voice window: mute, interrupt, hang up. */
  public handleLiveControl(action: string, payload: Record<string, unknown>): void {
    if (action === 'interrupt') {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: 'interrupted' });
      this.broadcastWs({ type: 'interrupted' });
      this.notifyPollers();
      return;
    }

    if (action === 'disconnect') {
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
      this.geminiSession?.disconnect();
      this.pendingAudioChunks = [];
      this.pendingToolCalls = [];
      this.broadcastWs({ type: 'interrupted' });
      this.liveServer?.endCall();
      this.callStartedAt = 0;
      this.totalStandbySavedSeconds = 0;
      // Clear the mic state with the call. A mute left set would make the next
      // call start with the indicator claiming muted, or worse, disagreeing
      // with the fresh voice window that has an open microphone.
      this.micMuted = false;
      this.notifyPollers();
      return;
    }

    if (action === 'standby') {
      const waitSeconds = typeof payload?.wait_seconds === 'number'
        ? payload.wait_seconds
        : (typeof payload?.waitSeconds === 'number' ? payload.waitSeconds : 0);
      const reason = typeof payload?.reason === 'string' ? payload.reason : '';
      this.enterStandby(waitSeconds, reason);
      return;
    }

    if (action === 'wake') {
      this.resumeStandby();
      void this.reconcileSessionsOnConnect({ isFreshConnect: false });
      return;
    }

    if (action === 'mute') {
      const muted = payload.muted === true;
      this.micMuted = muted;

      // The microphone lives in the voice window, so the window is the only
      // place a mute can actually take effect. Relaying it is what makes mute
      // real when the request came from the panel, which holds no microphone
      // and could otherwise only relabel its own button.
      this.liveServer?.broadcast({ type: 'control', action: 'mute', payload: { muted } });

      this.broadcastWs({ type: 'micMuted', muted });
      this.pendingTranscripts.push({
        role: 'model',
        text: muted ? '[Notice] Microphone muted.' : '[Notice] Microphone unmuted.',
        timestamp: Date.now(),
      });
      this.notifyPollers();

      if (muted) {
        if (this.muteTimer) clearTimeout(this.muteTimer);
        this.muteTimer = setTimeout(() => {
          const promptTokens = this.latestUsage?.promptTokens || 0;
          if (!this.clientStandby && this.compactor.shouldCompact(this.allTranscriptEntries, promptTokens)) {
            this.log.info('compaction.mute_trigger', {
              entriesCount: this.allTranscriptEntries.length,
              promptTokens,
            });
            void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
              if (res.compacted && res.summary) {
                this.applyCompactionAndReconnect(res);
              }
            });
          }
        }, 30000);
        this.muteTimer.unref?.();
      } else {
        if (this.muteTimer) {
          clearTimeout(this.muteTimer);
          this.muteTimer = null;
        }
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
    }
  }

  public enterStandby(
    waitSecondsOrOptions?: number | { wait_seconds?: number; waitSeconds?: number; reason?: string },
    maybeReason?: string
  ): void {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;

    let waitSeconds = 0;
    let reason = '';

    if (typeof waitSecondsOrOptions === 'number') {
      waitSeconds = waitSecondsOrOptions;
      if (typeof maybeReason === 'string') reason = maybeReason;
    } else if (waitSecondsOrOptions && typeof waitSecondsOrOptions === 'object') {
      waitSeconds = Number(waitSecondsOrOptions.wait_seconds ?? waitSecondsOrOptions.waitSeconds ?? 0);
      reason = waitSecondsOrOptions.reason ?? (typeof maybeReason === 'string' ? maybeReason : '');
    } else if (typeof maybeReason === 'string') {
      reason = maybeReason;
    }

    if (waitSeconds > 0) {
      const ms = waitSeconds * 1000;
      this.standbyDeadline = Date.now() + ms;
      this.standbyTimer = setTimeout(() => {
        this.handleStandbyTimeout();
      }, ms);
      this.standbyTimer.unref?.();
    }

    this.setClientStandby(true);
  }

  private handleStandbyTimeout(): void {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;
    this.setClientStandby(false);
    this.liveServer?.broadcast({ type: 'control', action: 'wake', payload: { source: 'timer' } });
    if (this.geminiSession && !this.geminiSession.getConnected()) {
      const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
      if (apiKey) {
        this.config.geminiApiKey = apiKey;
        this.geminiSession.updateOptions({ apiKey });
      }
      this.geminiSession.connect();
    }
    if (this.pendingStandbyAlerts.length > 0) {
      const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
      for (const text of pending) {
        this.geminiSession?.sendProactivePrompt(text);
      }
    }
  }

  public resumeStandby(): void {
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    this.standbyDeadline = null;
    this.setClientStandby(false);
    if (this.pendingStandbyAlerts.length > 0) {
      const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
      for (const text of pending) {
        this.geminiSession?.sendProactivePrompt(text);
      }
    }
  }

  /**
   * One place flips the standby state. Entering records a notice so the
   * transcript explains the silence; leaving flushes any alerts that arrived
   * while the window was asleep, so none are lost.
   */
  private setClientStandby(on: boolean): void {
    if (this.clientStandby === on) return;
    this.clientStandby = on;
    this.pendingTranscripts.push({
      role: 'model',
      text: on
        ? '[Notice] Standby: microphone idle until a session needs attention.'
        : '[Notice] Listening again.',
      timestamp: Date.now(),
    });
    this.broadcastWs({
      type: 'standby',
      active: on,
      wait_seconds: this.standbyDeadline ? Math.max(0, Math.round((this.standbyDeadline - Date.now()) / 1000)) : undefined,
      deadline: this.standbyDeadline,
    });
    this.notifyPollers();

    if (on) {
      this.standbyStartedAt = Date.now();
      // Compact in background if eligible
      void this.compactor.compact(this.allTranscriptEntries, { directory: this.activeDirectory }).then((res) => {
        if (res.compacted && res.summary) {
          this.allTranscriptEntries = res.verbatimEntries;
          this.geminiSession?.updateOptions({
            compactedContext: res.summary,
          });
          this.broadcastCompactionUpdate(res);
        }
      }).catch(() => {}).finally(() => {
        // Cold Standby: cleanly disconnect Gemini Live WebSocket to stop token billing
        if (this.clientStandby && this.geminiSession?.getConnected()) {
          this.log.info('standby.cold_disconnect', { reason: 'entering cold standby to eliminate token burn' });
          this.geminiSession.disconnect();
        }
      });
    } else {
      if (this.standbyStartedAt > 0) {
        const elapsedSec = (Date.now() - this.standbyStartedAt) / 1000;
        this.totalStandbySavedSeconds += elapsedSec;
        this.standbyStartedAt = 0;
      }

      // Reconnect Gemini Live if disconnected
      if (this.geminiSession && !this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      }

      if (this.pendingStandbyAlerts.length > 0) {
        const pending = this.pendingStandbyAlerts.splice(0, this.pendingStandbyAlerts.length);
        for (const text of pending) {
          this.geminiSession?.sendProactivePrompt(text);
        }
      }
    }
  }

  public handleLiveLinkChange(linked: boolean): void {
    this.log.info(linked ? 'voice.linked' : 'voice.unlinked', {
      geminiConnected: this.geminiSession?.getConnected() ?? false,
      rosterSize: this.latestSessions.length,
      pendingTools: this.pendingToolCalls.length,
    });
    if (linked && this.geminiSession) {
      if (this.callStartedAt === 0) {
        this.callStartedAt = Date.now();
      }
      this.clientStandby = false;
      if (!this.geminiSession.getConnected()) {
        const apiKey = this.config.geminiApiKey || resolveGeminiApiKey();
        if (apiKey) {
          this.config.geminiApiKey = apiKey;
          this.geminiSession.updateOptions({ apiKey });
        }
        this.geminiSession.connect();
      } else {
        void this.reconcileSessionsOnConnect({ isFreshConnect: true });
      }
    }
    if (!linked) {
      // A window that went away can never send 'wake', so standby ends with
      // it. Dropping held alerts beats holding them forever for a microphone
      // that is no longer there; the next window starts active.
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      this.clientStandby = false;
      this.pendingStandbyAlerts = [];
    }
    this.pendingTranscripts.push({
      role: 'model',
      text: linked
        ? '[Notice] Voice window connected. Microphone is live.'
        : '[Notice] Voice window disconnected. Microphone stopped.',
      timestamp: Date.now(),
    });
    this.broadcastWs({ type: 'liveLink', linked });
    this.notifyPollers();
  }

  public setGeminiSession(session: GeminiLiveSession): void {
    this.geminiSession = session;

    this.geminiSession.on('audioChunk', (chunk: string) => {
      // Playback follows the microphone. When a voice window owns the mic, the
      // audio must play there so the browser's echo canceller can subtract it;
      // playing it in the panel instead feeds the speakers back into the mic.
      if (this.liveServer?.isLinked()) {
        this.liveServer.broadcast({ type: 'audioChunk', data: chunk });
      } else {
        this.pendingAudioChunks.push(chunk);
        this.broadcastWs({ type: 'audioChunk', data: chunk });
      }
      this.notifyPollers();
    });

    this.geminiSession.on('transcript', (evt: TranscriptEvent) => {
      // Transcripts are recorded so a call can be replayed afterwards: "it
      // started to talk but never got to the answer" is only diagnosable if
      // what was actually said survives the call.
      this.log.info('transcript', {
        role: evt.role,
        text: evt.text,
        turnId: (evt as any).turnId,
        final: (evt as any).final === true,
      });
      const applied = this.serverTranscriptLog.apply(evt);
      if (applied) {
        this.allTranscriptEntries = this.serverTranscriptLog.all();
      }
      if (evt.role === 'user' && evt.text && evt.text.trim()) {
        this.resetInactivityTimer();
        if (this.compactor.isCompacting()) {
          this.compactor.cancelInFlight();
        }
      }
      this.pendingTranscripts.push(evt);
      this.liveServer?.broadcast({ type: 'transcript', data: evt });
      this.broadcastWs({ type: 'transcript', data: evt });
      this.notifyPollers();
    });

    this.geminiSession.on('turnComplete', () => {
      this.evaluateTurnCompaction();
    });

    this.geminiSession.on('interrupted', () => {
      this.pendingAudioChunks = [];
      this.liveServer?.broadcast({ type: 'interrupted' });
      this.broadcastWs({ type: 'interrupted' });
      this.notifyPollers();
    });

    this.geminiSession.on('toolCall', (call: { callId: string; name: string; args: any }) => {
      const panelAttached = (this.wss?.clients.size ?? 0) > 0;

      this.log.info('tool.requested', {
        callId: call.callId,
        name: call.name,
        args: call.args,
        panelAttached,
        liveLinked: this.liveServer?.isLinked() ?? false,
        directory: this.activeDirectory,
      });

      this.toolCallStarts.set(call.callId, { name: call.name, startedAt: Date.now() });

      const argsSummary = formatToolCallArgs(call.args);
      const callText = `[Tool] Calling: ${call.name}${argsSummary ? `(${argsSummary})` : '()'}`;
      const now = Date.now();
      this.pendingTranscripts.push({ role: 'tool', text: callText, timestamp: now });
      this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: callText, timestamp: now } });
      this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: callText, timestamp: now } });
      this.liveServer?.broadcast({ type: 'toolCallStart', callId: call.callId, name: call.name });

      // Standby is a voice-window control, not a host action: route it to the
      // window and answer the model here. Without a linked window there is no
      // microphone to idle, so the call is refused rather than holding alerts
      // that nothing can ever wake.
      if (call.name === 'enter_standby' || call.name === 'resume_standby') {
        if (!this.liveServer?.isLinked()) {
          this.toolCallStarts.delete(call.callId);
          this.geminiSession?.sendToolResponse(call.callId, {
            error: 'Standby is only available while the voice window is connected.',
          });
          return;
        }
        const entering = call.name === 'enter_standby';
        const waitSeconds = entering && typeof call.args?.wait_seconds === 'number' ? Number(call.args.wait_seconds) : 0;
        if (entering) {
          this.enterStandby(waitSeconds, call.args?.reason || '');
        } else {
          this.resumeStandby();
        }
        this.liveServer?.broadcast({
          type: 'control',
          action: entering ? 'standby' : 'wake',
          payload: {
            reason: call.args?.reason || '',
            wait_seconds: waitSeconds > 0 ? waitSeconds : undefined,
            deadline: this.standbyDeadline,
            source: 'agent',
          },
        });
        const started = this.toolCallStarts.get(call.callId);
        const durationMs = started ? Date.now() - started.startedAt : 0;
        this.toolCallStarts.delete(call.callId);
        const standbyText = `[Tool] ${call.name} -> ${entering ? 'standby' : 'active'} (${durationMs}ms)`;
        const sNow = Date.now();
        this.pendingTranscripts.push({ role: 'tool', text: standbyText, timestamp: sNow });
        this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: standbyText, timestamp: sNow } });
        this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: standbyText, timestamp: sNow } });
        this.liveServer?.broadcast({ type: 'toolCallEnd', callId: call.callId, name: call.name });

        this.geminiSession?.sendToolResponse(call.callId, entering
          ? {
              status: 'standby',
              note: waitSeconds > 0
                ? `Microphone is idle for ${waitSeconds} seconds. You will wake automatically when the timer expires.`
                : 'Microphone is idle. You will be woken when a session needs attention.',
            }
          : { status: 'active', note: 'Listening again.' });
        return;
      }

      // The service executes the tool itself. It is always running, so a call
      // from a phone with no panel open is answered exactly like one from the
      // desktop rather than queued against a frame that will never reply.
      void this.toolExecutor
        .execute(
          call.name,
          call.args ?? {},
          {
            directory: this.activeDirectory,
            panelAttached,
            delegateToPanel: (callId, name, args) => {
              // A UI action with a panel present is handed to it, and the
              // panel answers through the usual tool_result route. The start
              // record is kept under the delegated name so the eventual reply
              // can still be attributed and timed.
              this.toolCallStarts.set(callId, { name, startedAt: Date.now() });
              this.pendingToolCalls.push({ callId, name, args, timestamp: Date.now() });
              this.broadcastWs({ type: 'toolCall', data: { callId, name, args } });
              this.notifyPollers();
            },
          },
          call.callId,
        )
        .then((outcome) => {
          if (outcome.delegated) return;

          if (call.name === 'approve_permission' || call.name === 'deny_permission') {
            const sId = (call.args as any)?.session_id;
            if (sId) {
              const permTimer = this.pendingPermissionTimers.get(sId);
              if (permTimer) {
                clearTimeout(permTimer);
                this.pendingPermissionTimers.delete(sId);
              }
              this.activeAlertedActivities.set(sId, 'permission-resolved');
            }
          } else if (call.name === 'answer_session_question') {
            const sId = (call.args as any)?.session_id;
            if (sId) {
              this.activeAlertedActivities.set(sId, 'question-resolved');
            }
          }

          const started = this.toolCallStarts.get(call.callId);
          const durationMs = started ? Date.now() - started.startedAt : 0;
          this.toolCallStarts.delete(call.callId);

          const errorMsg = outcome.result?.error;
          const statusMsg = outcome.result?.message || outcome.result?.status;
          const resultText = errorMsg
            ? `[Error] ${call.name} error: ${errorMsg} (${durationMs}ms)`
            : `[Tool] ${call.name} done${statusMsg ? `: ${statusMsg}` : ''} (${durationMs}ms)`;

          const doneNow = Date.now();
          this.pendingTranscripts.push({ role: 'tool', text: resultText, timestamp: doneNow });
          this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: resultText, timestamp: doneNow } });
          this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: resultText, timestamp: doneNow } });
          this.liveServer?.broadcast({ type: 'toolCallEnd', callId: call.callId, name: call.name });

          this.geminiSession?.sendToolResponse(call.callId, outcome.result ?? {});
        })
        .catch((error) => {
          // Reaching here means the executor's own guard failed. The model is
          // still told, because an unanswered call is the one outcome that
          // leaves the user listening to nothing.
          const started = this.toolCallStarts.get(call.callId);
          const durationMs = started ? Date.now() - started.startedAt : 0;
          this.toolCallStarts.delete(call.callId);
          this.log.error('tool.dispatchFailed', { callId: call.callId, name: call.name, err: error });

          const errText = `[Error] ${call.name} failed: ${error?.message || 'The tool failed unexpectedly.'} (${durationMs}ms)`;
          const errNow = Date.now();
          this.pendingTranscripts.push({ role: 'tool', text: errText, timestamp: errNow });
          this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: errText, timestamp: errNow } });
          this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: errText, timestamp: errNow } });
          this.liveServer?.broadcast({ type: 'toolCallEnd', callId: call.callId, name: call.name });

          this.geminiSession?.sendToolResponse(call.callId, {
            error: error?.message || 'The tool failed unexpectedly.',
          });
        });
    });

    this.geminiSession.on('connected', () => {
      this.isSoftReconnecting = false;
      if (this.liveAudioBuffer.length > 0) {
        const buffered = this.liveAudioBuffer.splice(0, this.liveAudioBuffer.length);
        for (const chunk of buffered) {
          this.geminiSession?.sendRealtimeAudio(chunk);
        }
      }
      this.log.info('gemini.connected', {
        model: this.config.model,
        voice: this.config.voice,
        rosterSize: this.latestSessions.length,
        liveLinked: this.liveServer?.isLinked() ?? false,
      });
      this.pendingTranscripts.push({
        role: 'model',
        text: `[Connected] Gemini Live session active (${this.config.model})`,
        timestamp: Date.now(),
      });
      this.liveServer?.broadcast({ type: 'status', connected: true, model: this.config.model });
      this.broadcastWs({ type: 'status', connected: true });
      this.notifyPollers();
      void this.reconcileSessionsOnConnect({ isFreshConnect: true });
    });

    this.geminiSession.on('error', (err: Error) => {
      this.log.error('gemini.error', { err, pendingTools: this.pendingToolCalls.length });
      this.pendingTranscripts.push({
        role: 'model',
        text: `[Error] ${err.message || 'Gemini Live error'}`,
        timestamp: Date.now(),
      });
      this.liveServer?.broadcast({ type: 'status', connected: false, error: err.message });
      this.liveServer?.broadcast({ type: 'error', error: err.message });
      this.broadcastWs({ type: 'error', error: err.message });
      this.notifyPollers();
    });

    this.geminiSession.on('disconnected', (info) => {
      if (this.isSoftReconnecting) {
        this.log.info('gemini.disconnected_soft_reconnect', { reason: info.reason });
        return;
      }
      this.log.info('gemini.disconnected', {
        code: info.code,
        reason: info.reason,
        clean: info.code === 1000,
        // Tools still outstanding at disconnect never received a response, so
        // the model was left waiting on them when the socket went away.
        abandonedTools: Array.from(this.toolCallStarts.values()).map((entry) => ({
          name: entry.name,
          waitedMs: Date.now() - entry.startedAt,
        })),
        usage: this.latestUsage,
        cost: this.latestCost?.formatted?.total ?? null,
      });
      this.toolCallStarts.clear();
      if (info.code !== 1000 && !this.clientStandby) {
        this.pendingTranscripts.push({
          role: 'model',
          text: `[Error] Disconnected from Gemini (${info.code}): ${info.reason || 'Connection closed'}`,
          timestamp: Date.now(),
        });
      }
      const broadcastReason = this.clientStandby ? 'standby' : info.reason;
      this.liveServer?.broadcast({ type: 'status', connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.broadcastWs({ type: 'status', connected: false, reason: broadcastReason, standby: this.clientStandby });
      this.notifyPollers();
    });

    this.geminiSession.on('usage', (usageData: any) => {
      this.latestUsage = usageData;
      this.latestCost = this.geminiSession?.getCost() || this.latestCost;
      this.pendingTelemetryUpdate = true;
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: 'usage', usage: this.latestUsage, cost: enrichedCost });
      this.liveServer?.broadcast({ type: 'usage', usage: this.latestUsage, cost: enrichedCost });
      this.notifyPollers();
    });

    this.geminiSession.on('cost', (costData: any) => {
      this.latestCost = costData.cost || costData;
      if (costData.usage) {
        this.latestUsage = costData.usage;
      } else if (!this.latestUsage) {
        this.latestUsage = this.geminiSession?.getUsage();
      }
      this.pendingTelemetryUpdate = true;
      const enrichedCost = this.getEnrichedCost(this.latestCost);
      this.broadcastWs({ type: 'cost', cost: enrichedCost, usage: this.latestUsage });
      this.liveServer?.broadcast({ type: 'cost', cost: enrichedCost, usage: this.latestUsage });
      this.notifyPollers();
    });
  }

  private notifyPollers(): void {
    while (this.pollResolvers.length > 0) {
      const resolve = this.pollResolvers.shift();
      if (resolve) resolve();
    }
  }

  private authenticate(req: http.IncomingMessage): boolean {
    if (!this.config.token) {
      // In dev or standalone test without a token, allow loopback
      return true;
    }
    const authHeader = req.headers['authorization'];
    if (!authHeader) return false;
    const expected = `Bearer ${this.config.token}`;
    return authHeader === expected;
  }

  private parseBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 256 * 1024) {
          req.destroy(new Error('Body too large'));
          reject(new Error('Body too large'));
        }
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
  }

  private sendJson(res: http.ServerResponse, status: number, body: any): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(text),
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    });
    res.end(text);
  }

  /**
   * One request to POST /control: every action the panel can issue.
   *
   * Extracted verbatim from start(), where it had grown to ~290 lines nested
   * inside the route table. start() reads as a route table again and this
   * action list is greppable next to its siblings.
   */
  private async handleControlRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const bodyStr = await this.parseBody(req);
      const body = JSON.parse(bodyStr);
      const { action, payload } = body;

      if (action === 'config') {
        if (payload.apiKey) {
          this.config.geminiApiKey = payload.apiKey.trim();
        }
        if (payload.model) {
          this.config.model = normalizeGeminiModel(payload.model);
        }
        if (payload.voice) {
          this.config.voice = payload.voice.trim();
        }
        if (payload.systemPromptContext) {
          this.config.systemPromptContext = payload.systemPromptContext;
        }
        if (payload.taskboardEnabled !== undefined) {
          const enabled = Boolean(payload.taskboardEnabled);
          this.config.taskboardEnabled = enabled;
          this.taskboardReader.setEnabled(enabled);
        }
        if (payload.thinkingEnabled !== undefined) {
          this.config.thinkingEnabled = payload.thinkingEnabled === true || payload.thinkingEnabled === 'true';
        }
        if (typeof payload.thinkingBudget === 'number') {
          this.config.thinkingBudget = payload.thinkingBudget;
        }

        this.geminiSession?.updateOptions({
          apiKey: this.config.geminiApiKey || undefined,
          model: this.config.model,
          voice: this.config.voice,
          systemPrompt: this.config.systemPromptContext,
          taskboardEnabled: this.config.taskboardEnabled,
          thinkingEnabled: this.config.thinkingEnabled,
          thinkingBudget: this.config.thinkingBudget,
        });

        this.sendJson(res, 200, {
          status: 'ok',
          config: {
            model: this.config.model,
            voice: this.config.voice,
            hasKey: Boolean(this.config.geminiApiKey),
            taskboardEnabled: this.config.taskboardEnabled,
            thinkingEnabled: this.config.thinkingEnabled,
            thinkingBudget: this.config.thinkingBudget,
          },
        });
        return;
      }

      if (action === 'interrupt') {
        this.pendingAudioChunks = [];
        this.sendJson(res, 200, { status: 'interrupted' });
        return;
      }

      if (action === 'connect') {
        // In-app microphone input is not supported in the OpenChamber desktop app.
        // Voice sessions must be opened in the web voice window where mic capture works.
        // Code is preserved for future in-app OpenChamber SDK mic support (via forceInApp: true),
        // but starting blind audio output in the desktop app without a voice window is prohibited.
        const allowInApp = payload?.forceInApp === true;
        if (!allowInApp && !this.liveServer?.isLinked()) {
          this.sendJson(res, 400, {
            error: 'In-app microphone is not supported in the OpenChamber desktop app. Please open the Web Voice window.',
            reason: 'mic-unsupported-in-app',
          });
          return;
        }

        const apiKey = payload?.apiKey || this.config.geminiApiKey || resolveGeminiApiKey();
        if (!apiKey) {
          this.sendJson(res, 400, { error: 'No Gemini API key available.' });
          return;
        }
        this.config.geminiApiKey = apiKey;
        this.geminiSession?.resetUsage();
        this.latestUsage = null;
        this.latestCost = null;
        this.callStartedAt = Date.now();
        this.totalStandbySavedSeconds = 0;
        this.standbyStartedAt = 0;
        this.geminiSession?.updateOptions({
          apiKey,
          model: payload?.model || this.config.model,
          voice: payload?.voice || this.config.voice,
          systemPrompt: payload?.systemPrompt || this.config.systemPromptContext,
          thinkingEnabled: typeof payload?.thinkingEnabled === 'boolean' ? payload.thinkingEnabled : this.config.thinkingEnabled,
          thinkingBudget: typeof payload?.thinkingBudget === 'number' ? payload.thinkingBudget : this.config.thinkingBudget,
        });
        this.geminiSession?.connect();
        this.sendJson(res, 200, { status: 'connecting' });
        return;
      }

      if (action === 'disconnect') {
        this.geminiSession?.disconnect();
        // Drop audio Gemini already produced. Without this the queue
        // keeps draining to the surfaces after the user pressed
        // Disconnect, so the assistant carries on speaking.
        this.pendingAudioChunks = [];
        this.pendingToolCalls = [];
        this.callStartedAt = 0;
        this.totalStandbySavedSeconds = 0;
        this.standbyStartedAt = 0;
        this.broadcastWs({ type: 'interrupted' });
        this.liveServer?.endCall();
        this.notifyPollers();
        this.sendJson(res, 200, { status: 'disconnected' });
        return;
      }

      // Mint a one-time link to the voice window. The panel cannot open
      // the microphone itself: its iframe origin is opaque, so the
      // browser refuses getUserMedia there.
      if (action === 'live_session') {
        // The listener object exists even when its bind failed, so the
        // port must be confirmed held. Otherwise the panel hands the
        // user a link to a port nothing answers on, and the browser
        // shows a proxy error instead of the voice window.
        if (!this.liveServer || !this.liveServer.isListening()) {
          this.sendJson(res, 503, {
            error: `The voice listener is not holding port ${this.config.livePort}.`,
            reason: 'listener-down',
            livePort: this.config.livePort,
          });
          return;
        }
        if (!this.config.livePublicOrigin) {
          this.sendJson(res, 409, {
            error: 'No public voice origin is configured.',
            reason: 'no-origin',
            livePort: this.config.livePort,
          });
          return;
        }
        const minted = this.liveServer.mintSessionPath();
        this.log.info('voice.linkMinted', {
          origin: this.config.livePublicOrigin,
          expiresAt: minted.expiresAt,
          geminiConnected: this.geminiSession?.getConnected() ?? false,
          rosterSize: this.latestSessions.length,
        });
        this.sendJson(res, 200, {
          status: 'ok',
          url: `${this.config.livePublicOrigin}${minted.path}`,
          expiresAt: minted.expiresAt,
        });
        return;
      }

      if (action === 'live_end') {
        this.liveServer?.revokeSessions();
        this.sendJson(res, 200, { status: 'ok' });
        return;
      }

      if (action === 'tool_result') {
        this.lastPanelContactAt = Date.now();
        const { callId, output } = payload;
        const started = callId ? this.toolCallStarts.get(callId) : undefined;
        if (callId) this.toolCallStarts.delete(callId);

        if (callId && this.geminiSession) {
          this.geminiSession.sendToolResponse(callId, output || {});
        }

        if (started?.name) {
          const durationMs = started ? Date.now() - started.startedAt : 0;
          const errorMsg = output?.error;
          const statusMsg = output?.message || output?.status;
          const resultText = errorMsg
            ? `[Error] ${started.name} error: ${errorMsg} (${durationMs}ms)`
            : `[Tool] ${started.name} done${statusMsg ? `: ${statusMsg}` : ''} (${durationMs}ms)`;
          const doneNow = Date.now();
          this.pendingTranscripts.push({ role: 'tool', text: resultText, timestamp: doneNow });
          this.liveServer?.broadcast({ type: 'transcript', data: { role: 'tool', text: resultText, timestamp: doneNow } });
          this.broadcastWs({ type: 'transcript', data: { role: 'tool', text: resultText, timestamp: doneNow } });
          this.liveServer?.broadcast({ type: 'toolCallEnd', callId, name: started.name });
        }

        this.log.info('tool.completed', {
          callId,
          name: started?.name ?? 'unknown',
          executor: 'panel',
          durationMs: started ? Date.now() - started.startedAt : null,
          failed: Boolean(output?.error),
          error: output?.error,
          // A result arriving with no recorded dispatch means the panel
          // answered a call this process never queued (a reconnect, or a
          // second panel), which would otherwise look like a normal reply.
          orphaned: !started,
          delivered: Boolean(this.geminiSession),
        });

        this.sendJson(res, 200, { status: 'ok' });
        return;
      }

      if (action === 'session_snapshot') {
        this.lastPanelContactAt = Date.now();
        // A panel knows which project the user actually has open, which
        // is better than the configured default. Adopting it keeps a
        // desktop-driven call pointed at the right project.
        if (typeof payload?.directory === 'string' && payload.directory.trim()) {
          const next = payload.directory.trim();
          if (next !== this.activeDirectory) {
            this.log.info('directory.changed', { from: this.activeDirectory, to: next, source: 'panel' });
            this.activeDirectory = next;
          }
        }
        if (Array.isArray(payload?.sessions)) {
          // The roster only ever arrives from an attached panel. Logging
          // the source makes the mobile gap explicit: with no panel there
          // is no snapshot, so the supervisor talks about an empty world.
          this.log.debug('roster.updated', {
            source: 'panel',
            count: payload.sessions.length,
            previousCount: this.latestSessions.length,
          });
          this.latestSessions = payload.sessions;
          // The voice window has no subscription of its own, so session
          // changes reach it through this push.
          this.pushSessionsToLive();
          this.checkSessionTransitions(payload.sessions);
        }
        this.sendJson(res, 200, { status: 'ok', sessionCount: this.latestSessions.length });
        return;
      }

      if (action === 'get_session_details') {
        const sessionId = payload?.sessionId;
        if (!sessionId) {
          this.sendJson(res, 400, { error: 'sessionId is required' });
          return;
        }
        const details = this.sessionReader.getSessionDetails(sessionId);
        if (details) {
          this.sendJson(res, 200, { status: 'ok', details });
          return;
        }
        // Fallback to in-memory snapshot if DB row is not present
        const memSession = this.latestSessions.find((s) => s.id === sessionId);
        if (memSession) {
          const now = Date.now();
          const runningMs = memSession.createdAt ? Math.max(0, now - memSession.createdAt) : null;
          const idleMs = memSession.updatedAt ? Math.max(0, now - memSession.updatedAt) : null;
          this.sendJson(res, 200, {
            status: 'ok',
            details: {
              id: memSession.id,
              title: memSession.title || memSession.id,
              activity: memSession.activity,
              worktree: memSession.worktree,
              directory: memSession.directory,
              runningDuration: formatDurationHuman(runningMs),
              idleDuration: formatDurationHuman(idleMs),
              runningSince: formatRunningSince(runningMs),
              lastActive: formatLastActive(idleMs),
              runningDurationMs: runningMs ?? 0,
              idleDurationMs: idleMs ?? 0,
              messageCount: 0,
              outcome: memSession.outcome || null,
              lastMessage: null,
            },
          });
          return;
        }
        this.sendJson(res, 404, { error: `Session not found: ${sessionId}` });
        return;
      }

      if (action === 'get_taskboard_tasks') {
        const result = await this.taskboardReader.getTasks(payload?.status);
        this.sendJson(res, 200, { status: 'ok', ...result });
        return;
      }

      if (action === 'get_taskboard_status') {
        this.sendJson(res, 200, {
          status: 'ok',
          installed: isTaskboardInstalled(),
          enabled: this.taskboardReader.getEnabled(),
        });
        return;
      }

      if (action === 'prompt' || action === 'proactive_alert') {
        const alertText = payload?.text;
        if (alertText && this.geminiSession) {
          this.geminiSession.sendProactivePrompt(alertText);
        }
        this.sendJson(res, 200, { status: 'ok', sent: Boolean(alertText) });
        return;
      }

      this.sendJson(res, 400, { error: `Unknown control action: ${action}` });
    } catch (err: any) {
      this.sendJson(res, 400, { error: err.message || 'Invalid control payload' });
    }
  }

  public start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.httpServer = http.createServer(async (req, res) => {
        // CORS preflight
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          });
          res.end();
          return;
        }

        const url = new URL(req.url || '/', `http://127.0.0.1:${this.config.port}`);
        const pathname = url.pathname;

        // Health check endpoint (mandatory for OpenChamber service readiness)
        if (pathname === '/health' && req.method === 'GET') {
          if (!this.authenticate(req)) {
            this.sendJson(res, 401, { error: 'Unauthorized' });
            return;
          }
          this.sendJson(res, 200, {
            status: 'ok',
            service: 'chambervoice-live',
            version: '1.0.0',
            geminiConnected: this.geminiSession?.getConnected() || false,
            apiKeyConfigured: Boolean(this.config.geminiApiKey),
          });
          return;
        }

        // Authenticate all other endpoints
        if (!this.authenticate(req)) {
          this.sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }

        // Audio Input: stream raw PCM 16kHz from panel
        if (pathname === '/audio/input' && req.method === 'POST') {
          try {
            const bodyStr = await this.parseBody(req);
            const payload = JSON.parse(bodyStr);
            if (payload.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(payload.pcmBase64);
            }
            // Piggyback: return any available audio chunks to minimize latency
            const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
            const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
            const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);

            this.sendJson(res, 200, {
              status: 'ok',
              audioChunks,
              transcripts,
              toolCalls,
              usage: this.latestUsage || this.geminiSession?.getUsage() || null,
              cost: this.getEnrichedCost(),
              connected: this.geminiSession?.getConnected() || false,
            });
          } catch (err: any) {
            this.sendJson(res, 400, { error: err.message || 'Invalid audio payload' });
          }
          return;
        }

        // Audio Events: poll for output chunks, transcripts, tool calls
        if (pathname === '/audio/events' && req.method === 'GET') {
          this.lastPanelContactAt = Date.now();
          const waitParam = url.searchParams.get('wait');
          const timeout = parseInt(url.searchParams.get('timeout') || '1500', 10);

          const hasPending =
            this.pendingAudioChunks.length > 0 ||
            this.pendingTranscripts.length > 0 ||
            this.pendingToolCalls.length > 0 ||
            this.pendingTelemetryUpdate;

          if (!hasPending && waitParam === 'true') {
            await new Promise<void>((resolveWait) => {
              const timer = setTimeout(() => {
                const idx = this.pollResolvers.indexOf(onEvent);
                if (idx !== -1) this.pollResolvers.splice(idx, 1);
                resolveWait();
              }, Math.min(timeout, 5000));

              const onEvent = () => {
                clearTimeout(timer);
                resolveWait();
              };

              this.pollResolvers.push(onEvent);
            });
          }

          this.pendingTelemetryUpdate = false;

          const audioChunks = this.pendingAudioChunks.splice(0, this.pendingAudioChunks.length);
          const transcripts = this.pendingTranscripts.splice(0, this.pendingTranscripts.length);
          const toolCalls = this.pendingToolCalls.splice(0, this.pendingToolCalls.length);

          this.sendJson(res, 200, {
            status: 'ok',
            audioChunks,
            transcripts,
            toolCalls,
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.getEnrichedCost(),
            connected: this.geminiSession?.getConnected() || false,
            // Authoritative mic state, so the panel indicator follows the real
            // microphone instead of guessing from its own button presses.
            micMuted: this.micMuted,
            liveLinked: this.liveServer?.isLinked() ?? false,
          });
          return;
        }

        // Control: connect, disconnect, update config, submit tool results.
        // Every action the panel can issue lives in handleControlRequest(),
        // directly below, so start() stays a route table.
        if (pathname === '/control' && req.method === 'POST') {
          await this.handleControlRequest(req, res);
          return;
        }

        // Diagnostics: recent log lines and the retained file sizes. Reading
        // the record must not require shell access to the host, because the
        // person debugging a bad call is often holding a phone.
        if (pathname === '/logs' && req.method === 'GET') {
          const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1), 2000);
          this.sendJson(res, 200, {
            status: 'ok',
            file: this.log.getFilePath(),
            enabled: this.log.isEnabled(),
            files: this.log.listFiles(),
            lines: this.log.tail(limit),
          });
          return;
        }

        // Status
        if (pathname === '/status' && req.method === 'GET') {
          this.sendJson(res, 200, {
            connected: this.geminiSession?.getConnected() || false,
            model: this.config.model,
            voice: this.config.voice,
            hasApiKey: Boolean(this.config.geminiApiKey || resolveGeminiApiKey()),
            activeSessions: this.latestSessions.length,
            servicePort: this.config.port,
            liveLinked: this.liveServer?.isLinked() || false,
            liveListening: this.liveServer?.isListening() || false,
            micMuted: this.micMuted,
            livePort: this.config.livePort,
            livePageVersion: LIVE_PAGE_VERSION,
            liveOriginConfigured: Boolean(this.config.livePublicOrigin),
            usage: this.latestUsage || this.geminiSession?.getUsage() || null,
            cost: this.getEnrichedCost(),
            taskboard: {
              installed: isTaskboardInstalled(),
              enabled: this.taskboardReader.getEnabled(),
            },
            thinkingEnabled: Boolean(this.config.thinkingEnabled),
            thinkingBudget: this.config.thinkingBudget || 1024,
          });
          return;
        }

        this.sendJson(res, 404, { error: 'Not found' });
      });

      // Attach optional loopback WebSocket server
      this.wss = new WebSocketServer({ noServer: true });

      this.httpServer.on('upgrade', (request, socket, head) => {
        // Authenticate WebSocket upgrade
        const url = new URL(request.url || '/', `http://127.0.0.1:${this.config.port}`);
        const tokenQuery = url.searchParams.get('token');
        const authHeader = request.headers['authorization'];
        const isAuthed =
          !this.config.token ||
          tokenQuery === this.config.token ||
          authHeader === `Bearer ${this.config.token}`;

        if (!isAuthed) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        this.wss?.handleUpgrade(request, socket, head, (ws) => {
          this.wss?.emit('connection', ws, request);
        });
      });

      this.wss.on('connection', (ws: WebSocket) => {
        ws.send(JSON.stringify({
          type: 'init',
          connected: this.geminiSession?.getConnected() || false,
          model: this.config.model,
          voice: this.config.voice,
          usage: this.latestUsage || this.geminiSession?.getUsage() || null,
          cost: this.latestCost || this.geminiSession?.getCost() || null,
        }));

        ws.on('message', (message) => {
          try {
            const data = JSON.parse(message.toString());
            if (data.type === 'audioInput' && data.pcmBase64 && this.geminiSession) {
              this.geminiSession.sendRealtimeAudio(data.pcmBase64);
            } else if (data.type === 'toolResult' && data.callId) {
              this.geminiSession?.sendToolResponse(data.callId, data.output || {});
            } else if (data.type === 'proactiveAlert' && data.text) {
              this.geminiSession?.sendProactivePrompt(data.text);
            }
          } catch (err) {
            // A malformed browser message otherwise vanishes; the phone shows
            // no reaction and there is nothing in the log to explain it.
            this.log.debug('ws.message_unparsed', { message: (err as Error)?.message });
          }
        });
      });

      this.httpServer.listen(this.config.port, '127.0.0.1', () => {
        const address = this.httpServer?.address();
        const actualPort = typeof address === 'object' && address ? address.port : this.config.port;
        this.config.port = actualPort;
        resolve(actualPort);
      });

      this.httpServer.on('error', reject);
    });
  }

  /**
   * Poll host session activity while a call or voice window is live.
   *
   * The panel pushes snapshots on a desktop, but a phone has no panel: without
   * this ticker the supervisor would never learn an agent finished or blocked.
   * Polling runs only while something is listening, so an idle service is free.
   */
  public startSessionMonitor(intervalMs = 5000): void {
    if (this.sessionMonitorTimer) return;
    this.sessionMonitorTimer = setInterval(() => {
      const hasListener = this.geminiSession?.getConnected() || this.liveServer?.isLinked() || this.clientStandby;
      if (hasListener) void this.pollSessionActivity();
    }, intervalMs);
    // The monitor must never hold the process open on its own.
    this.sessionMonitorTimer.unref?.();
  }

  public stopSessionMonitor(): void {
    if (this.sessionMonitorTimer) {
      clearInterval(this.sessionMonitorTimer);
      this.sessionMonitorTimer = null;
    }
  }

  private broadcastWs(msg: any): void {
    if (!this.wss) return;
    const text = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(text);
      }
    }
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      this.stopSessionMonitor();
      if (this.standbyTimer) {
        clearTimeout(this.standbyTimer);
        this.standbyTimer = null;
      }
      this.standbyDeadline = null;
      if (this.inactivityTimer) {
        clearTimeout(this.inactivityTimer);
        this.inactivityTimer = null;
      }
      if (this.muteTimer) {
        clearTimeout(this.muteTimer);
        this.muteTimer = null;
      }
      this.compactor.cancelInFlight();
      for (const timer of this.pendingIdleTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingIdleTimers.clear();
      for (const timer of this.pendingPermissionTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingPermissionTimers.clear();
      for (const timer of this.pendingClearAlertTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingClearAlertTimers.clear();
      this.geminiSession?.disconnect();
      if (this.wss) {
        for (const client of this.wss.clients) {
          client.terminate();
        }
        this.wss.close();
        this.wss = null;
      }
      if (this.httpServer) {
        this.httpServer.close(() => resolve());
        this.httpServer = null;
      } else {
        resolve();
      }
    });
  }
}
