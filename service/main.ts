import { loadInitialConfig } from './config.js';
import { GeminiLiveSession } from './gemini-live.js';
import { ChamberVoiceServer } from './server.js';
import { ChamberVoiceLiveServer, reclaimStalePort } from './live-server.js';

async function main() {
  const config = loadInitialConfig();
  console.log(`[ChamberVoice Service] Booting on port ${config.port}...`);

  const geminiSession = new GeminiLiveSession({
    apiKey: config.geminiApiKey || '',
    model: config.model,
    voice: config.voice,
    systemPrompt: config.systemPromptContext,
    taskboardEnabled: config.taskboardEnabled,
    thinkingEnabled: config.thinkingEnabled,
    thinkingBudget: config.thinkingBudget,
  });

  const server = new ChamberVoiceServer(config);
  server.setGeminiSession(geminiSession);

  // The voice window listens on a fixed, routable port. The control server
  // above is bound to a random loopback port chosen by the host, which a
  // reverse proxy cannot map.
  const liveServer = new ChamberVoiceLiveServer({
    port: config.livePort,
    onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
    onLinkChange: (linked) => server.handleLiveLinkChange(linked),
    onControl: (action, payload) => server.handleLiveControl(action, payload),
    buildHello: () => server.buildLiveHello(),
    verifyPassword: async (pwd) => server.verifyHostPassword(pwd),
    listProjects: async () => server.listProjects(),
    listTasks: async () => server.listTasks(),
    onSelectProject: async (projectId) => server.selectProject(projectId),
    onStartCall: async (projectId) => server.startCallFromLive(projectId),
  });
  server.setLiveServer(liveServer);

  try {
    const boundPort = await server.start();
    server.startSessionMonitor();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);

    // Reclaim port if held by a previous stale instance
    reclaimStalePort(config.livePort);

    // Taking the port is retried in the background. A restart can leave the
    // previous process holding it for a moment, and a listener that lost that
    // race used to stay down until the next restart, sending the user to a
    // proxy error with no way back.
    void liveServer
      .startWithRetry()
      .then((livePort) => {
        console.log(`[ChamberVoice Service] Voice window listener on 0.0.0.0:${livePort}`);
        if (config.livePublicOrigin) {
          console.log(`[ChamberVoice Service] Voice window origin: ${config.livePublicOrigin}/live`);
        } else {
          console.log('[ChamberVoice Service] No public voice origin configured. Set live_origin in extension storage to enable the microphone window.');
        }
      })
      .catch((liveErr) => {
        // A voice port that never frees must not take the whole service down;
        // the panel still works and reports the microphone as unavailable.
        console.error('[ChamberVoice Service] Voice listener gave up on the port:', liveErr?.message || liveErr);
      });

    // Gemini is dialled when the user presses Connect, never at boot. Opening
    // the panel starts this service, so connecting here would report a live
    // call before the user asked for one, and would hold an open session
    // against their quota for as long as the panel stayed open.
    if (config.geminiApiKey) {
      console.log(`[ChamberVoice Service] Gemini API key found. Idle until the panel requests a connection (${config.model}).`);
    } else {
      console.log('[ChamberVoice Service] Waiting for Gemini API key configuration from panel...');
    }
  } catch (err) {
    console.error('[ChamberVoice Service] Fatal error starting server:', err);
    process.exit(1);
  }

  // Idle durations age, so the session cards in the voice window need a
  // periodic refresh rather than relying on panel pushes alone.
  const liveSessionTicker = setInterval(() => {
    if (liveServer.isLinked()) {
      server.pushSessionsToLive();
    }
  }, 30000);

  const shutdown = async (signal: string) => {
    clearInterval(liveSessionTicker);
    console.log(`[ChamberVoice Service] Received ${signal}, shutting down gracefully...`);
    await liveServer.stop();
    await server.stop();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

export {
  loadInitialConfig,
  resolveLivePublicOrigin,
  resolveLivePort,
  resolveDataDir,
  resolveGeminiApiKey,
  migrateLegacyGuestStorage,
  DEFAULT_LIVE_PORT,
} from './config.js';
export { GeminiLiveSession } from './gemini-live.js';
export { ChamberVoiceServer } from './server.js';
export { ChamberVoiceLiveServer } from './live-server.js';
export { LiveSessionTokens, LIVE_TOKEN_TTL_MS } from './live-session.js';
export {
  renderLivePage,
  renderWebManifest,
  readLiveMarkup,
  readLiveStyles,
  readLiveScript,
  readLiveWorklet,
  LIVE_PAGE_VERSION,
} from './live-page.js';
export { generateSilentWav } from './silence-wav.js';
export {
  ChamberVoiceLogger,
  getLogger,
  setLogger,
  sanitizeLogValue,
  LOG_MAX_BYTES,
  LOG_MAX_FILES,
  REDACTED,
} from './logger.js';
export {
  HostClient,
  HostClientError,
  resolveHostPassword,
  resolveHostOrigin,
  QuestionOption,
  QuestionInfo,
  PendingQuestionRequest,
  PendingPermissionRequest,
} from './host-client.js';
export {
  buildRoster,
  renderRosterForPrompt,
  rosterEntryForTool,
  searchRoster,
  worktreeLabel,
  ROSTER_LIMIT,
} from './roster.js';
export { ToolExecutor, UI_ACTIONS } from './tool-executor.js';
export { resolveProjectDirectory } from './config.js';
export { DEFAULT_GEMINI_MODEL, normalizeGeminiModel, modelDisplayName } from '../shared/model.js';
export { SessionReader } from './session-reader.js';
export {
  formatDurationHuman,
  formatRelativeTime,
  formatRunningSince,
  formatLastActive,
} from '../shared/duration.js';
export { buildStartSessionRequest, sanitizeBranchName } from '../shared/session-request.js';
export { formatTranscriptForClipboard } from '../shared/transcript-export.js';
export { TranscriptLog, TranscriptEntry, TranscriptFragment, TranscriptRole } from '../shared/transcript.js';
export { TaskboardManager, TaskboardReader, isTaskboardInstalled, buildLiveSystemPrompt, TASKBOARD_TOOL_DECLARATION, getToolDeclarations } from './taskboard.js';
export { TOOL_DECLARATIONS } from './tools.js';
export { ConversationCompactor, CompactionOptions, CompactionResult } from './compaction.js';
export {
  synthesizeSessionPrompt,
  SessionSynthesisResult,
  SynthesizeSessionPromptOptions,
} from './session-synthesizer.js';
export * from './cost.js';

// If executed directly, run the server
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[ChamberVoice Service] Uncaught error in main:', err);
    process.exit(1);
  });
}
