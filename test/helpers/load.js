/**
 * Loads a TypeScript module from the tree for a test.
 *
 * Why not `import '../service/server.js'`? There is no such file to import.
 * `service/main.js` is the bundled entry point the host runs, and it is not a
 * barrel: it exports nothing a test can use, by design (`service/main.ts`).
 * Tests must exercise the module they name, so this helper bundles exactly
 * that module with the esbuild already in devDependencies, writes it to a
 * temporary directory, and imports the result. `.js` specifiers inside the
 * source resolve to their `.ts` neighbours as they do for `tsc`.
 *
 * One bundle per module per test process. Node runs each test file in its own
 * process, so nothing is shared between files.
 */

import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = new Map();
let outDir = null;

function temporaryDir() {
  if (outDir === null) {
    // Isolate test bundles from symlinked `node_modules` so worktrees never
    // write into or resolve imports against another checkout, while still
    // letting Node ESM resolve external packages upward.
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-tests-'));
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

/**
 * Bundles `relativePath` (from the repository root, with its real extension)
 * and returns its module namespace.
 */
export async function loadSource(relativePath) {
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
    logLevel: 'silent',
  });

  const loaded = await import(pathToFileURL(outfile).href);
  cache.set(relativePath, loaded);
  return loaded;
}

/** The repository root, for tests that read a fixture or a manifest. */
export const repoRoot = root;
