/**
 * Loads a panel TypeScript module for a test, with the build's own version.
 *
 * `panel/session.ts` reads `__PANEL_APP_VERSION__` at load with **no**
 * fallback (§13.2 G9): a bundle built without the define throws
 * `ReferenceError` on purpose, because a panel that reports `0.0.0` is a panel
 * nobody shipped. `helpers/load.js` deliberately supplies no define, so it
 * cannot load this file. The value below is read from `package.json` — the
 * same single source `panel/build.mjs` reads — so the harness and the shipped
 * bundle cannot drift.
 *
 * One bundle per module per test process, like `helpers/load.js`.
 */

import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const cache = new Map();
let outDir = null;

function temporaryDir() {
  if (outDir === null) {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-panel-tests-'));
    const nodeModules = path.join(root, 'node_modules');
    if (fs.existsSync(nodeModules)) {
      fs.symlinkSync(nodeModules, path.join(outDir, 'node_modules'), 'dir');
    }
    process.on('exit', () => {
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        // A leftover temporary bundle is not worth failing a test over.
      }
    });
  }
  return outDir;
}

/** Bundles `relativePath` (from the repository root) and returns its namespace. */
export async function loadPanelSource(relativePath) {
  if (cache.has(relativePath)) return cache.get(relativePath);

  const outfile = path.join(temporaryDir(), relativePath.replace(/[\\/]/g, '__').replace(/\.ts$/, '.mjs'));
  await build({
    entryPoints: [path.join(root, relativePath)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    preserveSymlinks: true,
    define: { __PANEL_APP_VERSION__: JSON.stringify(version) },
    logLevel: 'silent',
  });

  const loaded = await import(pathToFileURL(outfile).href);
  cache.set(relativePath, loaded);
  return loaded;
}

export const panelVersion = version;

/**
 * One bundle for the whole panel controller graph.
 *
 * `CallSession` decides `err instanceof ApiError` (`session.ts:handlePollFailure`),
 * so the `ApiError` thrown by the `PanelApi` a test constructs must be the
 * **same class** the session bundled. Loading `panel/session.ts` and
 * `panel/protocol.ts` separately gives two copies of that class and every
 * `SUPERSEDED` test silently stops working — a cross-bundle `instanceof` is
 * always false. This entry exists so the harness has one module graph, exactly
 * as `panel/main.ts` has one.
 */
export async function loadPanelBundle() {
  // The same per-process directory `loadPanelSource` uses. Bundling via `stdin`
  // with `resolveDir: root` guarantees imports always resolve against this
  // checkout rather than following a symlinked `node_modules` directory.
  const entryDir = temporaryDir();
  const outfile = path.join(entryDir, 'panel-bundle.mjs');
  await build({
    stdin: {
      contents: [
        "export { CallSession, PANEL_APP_VERSION, phasePresentation } from './panel/session.js';",
        "export { PanelApi, ApiError, TransportError } from './panel/protocol.js';",
        "export { formatUsageCost, PANEL_COPY, PROVIDER_LABELS, providerErrorCopy, micErrorCopy, MIC_ERRORS } from './panel/copy.js';",
        "export { MicSession, UplinkQueue, toAudioInputRequest, downsample, UPLINK_CHUNK_MS, UPLINK_QUEUE_MS, UPLINK_QUEUE_SLOTS, UPLINK_MAX_ATTEMPTS } from './panel/mic.js';",
        "export { AudioPlayer, decodePcm16, PLAYBACK_LOOKAHEAD_S } from './panel/audio-player.js';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    preserveSymlinks: true,
    define: { __PANEL_APP_VERSION__: JSON.stringify(version) },
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}
