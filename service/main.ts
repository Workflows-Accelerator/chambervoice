import { loadInitialConfig } from './config.js';
import { GeminiLiveSession } from './gemini-live.js';
import { ChamberVoiceServer } from './server.js';
import { ChamberVoiceLiveServer } from './live-server.js';

async function main() {
  const config = loadInitialConfig();
  console.log(`[ChamberVoice Service] Booting on port ${config.port}...`);

  const geminiSession = new GeminiLiveSession({
    apiKey: config.geminiApiKey || '',
    model: config.model,
    voice: config.voice,
    systemPrompt: config.systemPromptContext,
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
  });
  server.setLiveServer(liveServer);

  try {
    const boundPort = await server.start();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);

    try {
      const livePort = await liveServer.start();
      console.log(`[ChamberVoice Service] Voice window listener on 0.0.0.0:${livePort}`);
      if (config.livePublicOrigin) {
        console.log(`[ChamberVoice Service] Voice window origin: ${config.livePublicOrigin}/live`);
      } else {
        console.log('[ChamberVoice Service] No public voice origin configured. Set CHAMBERVOICE_LIVE_ORIGIN to enable the microphone window.');
      }
    } catch (liveErr) {
      // A busy voice port must not take the whole service down; the panel
      // still works for audio output and reports the microphone as offline.
      console.error('[ChamberVoice Service] Voice listener failed to start:', liveErr);
    }

    if (config.geminiApiKey) {
      console.log(`[ChamberVoice Service] Discovered Gemini API key. Connecting to Gemini Multimodal Live API (${config.model})...`);
      geminiSession.connect();
    } else {
      console.log('[ChamberVoice Service] Waiting for Gemini API key configuration from panel...');
    }
  } catch (err) {
    console.error('[ChamberVoice Service] Fatal error starting server:', err);
    process.exit(1);
  }

  const shutdown = async (signal: string) => {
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
  DEFAULT_LIVE_PORT,
} from './config.js';
export { GeminiLiveSession } from './gemini-live.js';
export { ChamberVoiceServer } from './server.js';
export { ChamberVoiceLiveServer } from './live-server.js';
export { LiveSessionTokens } from './live-session.js';
export { renderLivePage } from './live-page.js';

// If executed directly, run the server
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[ChamberVoice Service] Uncaught error in main:', err);
    process.exit(1);
  });
}
