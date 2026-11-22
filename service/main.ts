/**
 * The service's entry point: boot, wire, listen, shut down.
 *
 * What this file no longer does, and why:
 *
 *   - it is not a barrel. The 1.x `main.ts` re-exported every service module so
 *     the old tests could import from the bundle; that made the entry point a
 *     dependency of half the codebase and hid real module boundaries. Tests of
 *     v2 import the module they test.
 *   - it does not read storage, hunt for an API key, or dial a provider at boot.
 *     Boot has two jobs: bind the host-chosen port, and start listening. A call
 *     is dialled only when a panel asks for one (§4.5, §8).
 *   - it does not build the Gemini session itself. The registry does, when the
 *     panel presses Connect, so a model or provider change needs no restart.
 *   - it does not serve the phone voice page. The owner deleted that surface on
 *     2026-11-16 (§13.2 G5): this service has one listener, the host-chosen
 *     loopback port.
 */
import { loadServiceConfig } from './config.js';
import { createHost } from './host.js';
import { getLogger } from './logger.js';
import { ChamberVoiceServiceServer, type ToolExecutorFactory } from './server.js';
import { createToolExecutor } from './tool-executor.js';

const log = getLogger();


async function main(): Promise<void> {
  const config = loadServiceConfig();
  if (!config.token) {
    // Started by hand, not by OpenChamber: every request would be refused, and
    // saying so here is kinder than a wall of 401s the caller cannot explain.
    console.error('[ChamberVoice Service] OPENCHAMBER_SERVICE_TOKEN is empty; every request will be refused.');
  }

  const host = createHost();
  const server = new ChamberVoiceServiceServer({ config, host, log, createToolExecutor });

  const shutdown = async (signal: string): Promise<void> => {
    log.info('service.shutdown', { signal });
    await server.stop().catch(() => undefined);
    host.close();
    process.exit(0);
  };

  try {
    const boundPort = await server.start();
    log.info('service.ready', { port: boundPort, version: config.version });
  } catch (error) {
    console.error('[ChamberVoice Service] Fatal error starting server:', error);
    process.exit(1);
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Run only when executed directly, never when a test imports this module.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error('[ChamberVoice Service] Uncaught error in main:', error);
    process.exit(1);
  });
}
