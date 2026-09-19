import { loadInitialConfig } from './config.js';
import { GeminiLiveSession } from './gemini-live.js';
import { ChamberVoiceServer } from './server.js';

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

  try {
    const boundPort = await server.start();
    console.log(`[ChamberVoice Service] Ready and listening on 127.0.0.1:${boundPort}`);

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
    await server.stop();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

export { loadInitialConfig } from './config.js';
export { GeminiLiveSession } from './gemini-live.js';
export { ChamberVoiceServer } from './server.js';

// If executed directly, run the server
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[ChamberVoice Service] Uncaught error in main:', err);
    process.exit(1);
  });
}
