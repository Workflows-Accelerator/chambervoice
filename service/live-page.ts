/**
 * Assembly of the live voice window.
 *
 * The page itself is a real frontend under live/: live/index.html for markup,
 * live/styles.css for presentation, and live/main.ts bundled to live/main.js
 * for the client program. This module only fills the few values the service
 * knows at request time.
 *
 * It used to hold all of it as one 2550-line template literal - roughly 921
 * lines of CSS, 243 of markup and 1265 of browser JavaScript. Neither tsc nor
 * esbuild parses a string, so none of that code was checked by anything: a
 * stray bracket shipped a page that died with SyntaxError before rendering,
 * while typecheck, build and the entire test suite stayed green. That was
 * verified by injecting one.
 *
 * Why the page exists at all: the extension panel runs in a sandboxed iframe
 * with an opaque origin, where the browser refuses getUserMedia outright. This
 * page is served from a routable origin so microphone capture is permitted.
 * Playback lives here too, because a browser's echo canceller can only subtract
 * audio played by the same document - mic and speaker must share a page.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LivePageOptions {
  token: string;
  wsPath?: string;
  needsAuth?: boolean;
}

/**
 * Renders with every page change, so /status can report which voice page a
 * running service serves. Without it, a stale process serving an old build is
 * indistinguishable from a broken phone.
 */
export const LIVE_PAGE_VERSION = 3;

/** Root of the extension, resolved from this module rather than the cwd. */
const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Assets live on disk; read once because they cannot change while running. */
const assetCache = new Map<string, string>();

function readAsset(relativePath: string): string {
  const cached = assetCache.get(relativePath);
  if (cached !== undefined) return cached;

  const full = path.join(extensionRoot, relativePath);
  const contents = fs.readFileSync(full, 'utf8');
  assetCache.set(relativePath, contents);
  return contents;
}

/** The page shell. */
export function readLiveMarkup(): string {
  return readAsset(path.join('live', 'index.html'));
}

/** The stylesheet, served at /live/styles.css. */
export function readLiveStyles(): string {
  return readAsset(path.join('live', 'styles.css'));
}

/**
 * The bundled client program, served at /live/main.js.
 *
 * Throws a directed error when missing: an unbuilt bundle otherwise surfaces as
 * a blank page on a phone, which is indistinguishable from a broken call.
 */
export function readLiveScript(): string {
  try {
    return readAsset(path.join('live', 'main.js'));
  } catch {
    throw new Error(
      'live/main.js is missing. Run `npm run build` to bundle the voice window client.'
    );
  }
}

/**
 * The bundled capture worklet, served at /live/worklet.js.
 *
 * A served file is the primary load path because WebKit refuses
 * `addModule(blobUrl)` on some origins and silently drops capture to a
 * ScriptProcessorNode, which iOS throttles the moment the screen locks.
 */
export function readLiveWorklet(): string {
  try {
    return readAsset(path.join('live', 'worklet.js'));
  } catch {
    throw new Error(
      'live/worklet.js is missing. Run `npm run build` to bundle the capture worklet.'
    );
  }
}

/**
 * The installable app manifest.
 *
 * Served inline as a data URL so installation needs no extra route or token
 * check. Installing gives a standalone window with no browser chrome, which on
 * a phone is the difference between a web page and something that feels like
 * the phone's own call screen.
 */
export function renderWebManifest(): string {
  return JSON.stringify({
    name: 'ChamberVoice Live',
    short_name: 'ChamberVoice',
    description: 'Voice supervisor for OpenChamber coding agents',
    start_url: '/live',
    scope: '/live',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0b0f17',
    theme_color: '#0b0f17',
    icons: [
      {
        // Inline SVG: one document, no extra routes, scales to every launcher.
        src:
          'data:image/svg+xml,'
          + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">'
            + '<rect width="192" height="192" rx="42" fill="#0b0f17"/>'
            + '<circle cx="96" cy="96" r="52" fill="#3b82f6" opacity="0.18"/>'
            + '<circle cx="96" cy="96" r="34" fill="#60a5fa"/>'
            + '<circle cx="84" cy="84" r="10" fill="#dbeafe" opacity="0.75"/>'
            + '</svg>',
          ),
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any maskable',
      },
    ],
  });
}

/**
 * Serialise page config for embedding in a JSON script block.
 *
 * `<` is escaped so a value can never close the surrounding tag. Previously
 * these values were interpolated straight into JavaScript source, where a
 * crafted token could break out of its string literal and execute.
 */
function serialiseConfig(config: Record<string, unknown>): string {
  return JSON.stringify(config).replace(/</g, '\\u003c');
}

/**
 * Fill the shell with request-time values.
 *
 * Only three things vary per request: the socket token, the socket path, and
 * whether the visitor must authenticate first.
 */
export function renderLivePage(options: LivePageOptions): string {
  const config = {
    token: options.token,
    wsPath: options.wsPath ?? '/live/ws',
    needsAuth: options.needsAuth === true,
  };

  return readLiveMarkup()
    .replace('__PAGE_VERSION__', String(LIVE_PAGE_VERSION))
    .replace(
      '__MANIFEST_HREF__',
      `data:application/manifest+json,${encodeURIComponent(renderWebManifest())}`
    )
    .replace('__LIVE_CONFIG__', serialiseConfig(config));
}
