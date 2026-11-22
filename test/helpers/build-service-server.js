/**
 * Builds the real `service/server.ts` for a test to import.
 *
 * There is no 1.x barrel any more, and a per-module `.js` beside its source is
 * gitignored on purpose (see `.gitignore`): a stale one shadows the `.ts` and
 * quietly runs old code. So a test that wants the server class bundles it here,
 * once per process, into a path inside the repo's own `node_modules` — the
 * bundle is ESM with `--packages=external`, so `ws` and `@openchamber/sdk`
 * must resolve upward from inside the package.
 *
 * `CallProviderError` is re-exported beside the server: it lives in a module
 * no entry point exports, and a test that wants a failed `connect` has to
 * throw one.
 *
 * `createToolExecutor` is exported from this same entry on purpose: it shares
 * `service/supervision.ts` with the server, and a second bundle would give the
 * executor a different roster singleton than the one `POST /session-events`
 * folds into. One entry, one module graph.
 *
 * `announcements` is exported for the same reason. The M1 regression — a
 * control Stop left the service's `assistantSpeaking` set, so every proactive
 * line queued forever — is only visible through the announcer the server
 * actually binds. A second bundle would hand the test a different singleton and
 * prove nothing.
 */
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT_DIR = perProcessDir();
const OUT_FILE = path.join(OUT_DIR, 'service-server.mjs');

/**
 * One output directory per test process.
 *
 * `node --test` runs test files in parallel processes, and a fixed directory
 * under `node_modules` was shared by all of them: one process truncated the
 * entry or the bundle while another bundled or imported it, and the loser got
 * an empty module. Keeping it in `os.tmpdir()` with a symlink to `node_modules`
 * avoids writing into a symlinked worktree `node_modules` while still letting
 * Node ESM resolve external packages (`ws`, `@openchamber/sdk`) upward.
 */
function perProcessDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'chambervoice-test-'));
  const nodeModules = path.join(ROOT, 'node_modules');
  if (existsSync(nodeModules)) {
    symlinkSync(nodeModules, path.join(dir, 'node_modules'), 'dir');
  }
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A leftover temporary bundle is not worth failing a test over.
    }
  });
  return dir;
}

const ENTRY_SOURCE = [
  "export { ChamberVoiceServiceServer, validateToolOutput } from './service/server.js';",
  "export { CallProviderError } from './service/providers/types.js';",
  "export { createToolExecutor } from './service/tool-executor.js';",
  "export { Announcer, announcements } from './service/announcements.js';",
  "export { supervision } from './service/supervision.js';",
  "export { TOOL_DECLARATIONS, TOOL_NAMES } from './service/tools.js';",
  "export { buildSystemPrompt } from './service/tools-prompt.js';",
].join('\n');

let pending = null;

/** Resolves with `{ ChamberVoiceServiceServer, CallProviderError }`. */
export function loadServerModule() {
  if (pending) return pending;
  pending = (async () => {
    await build({
      stdin: {
        contents: ENTRY_SOURCE,
        resolveDir: ROOT,
        loader: 'ts',
      },
      outfile: OUT_FILE,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      packages: 'external',
      preserveSymlinks: true,
      logLevel: 'silent',
    });
    return import(pathToFileURL(OUT_FILE).href);
  })();
  return pending;
}
