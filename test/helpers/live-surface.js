/**
 * The voice window as the browser receives it.
 *
 * The page used to be one string, so a test could assert anything about it by
 * matching the output of `renderLivePage()`. It is now four artifacts - markup,
 * stylesheet, client bundle, worklet - fetched separately by the browser.
 *
 * `liveSurface()` joins them so a test can still ask "does the page do X"
 * without caring which file carries it. Where a test means something more
 * specific, it should read the individual artifact instead: asserting that a
 * selector is in the stylesheet, or a handler in the client, says more than
 * asserting it is somewhere in the pile.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderLivePage,
  readLiveStyles,
  readLiveScript,
  readLiveWorklet,
} from '../../service/main.js';

const DEFAULT_OPTIONS = { token: 'test-token', wsPath: '/live/ws', needsAuth: false };

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'live');

/** Client source, unminified: stable identifiers, quotes and literal values. */
export function liveClientSource() {
  return fs.readFileSync(path.join(SOURCE_ROOT, 'main.ts'), 'utf8');
}

/** Voice window stylesheet as written. */
export function liveStylesSource() {
  return fs.readFileSync(path.join(SOURCE_ROOT, 'styles.css'), 'utf8');
}

/** Markup, styles, client bundle and worklet concatenated. */
export function liveSurface(options = {}) {
  return [
    renderLivePage({ ...DEFAULT_OPTIONS, ...options }),
    readLiveStyles(),
    readLiveScript(),
    readLiveWorklet(),
  ].join('\n');
}

/** Markup plus styles, for presentation-only assertions. */
export function liveMarkupAndStyles(options = {}) {
  return [renderLivePage({ ...DEFAULT_OPTIONS, ...options }), readLiveStyles()].join('\n');
}

/** Markup plus client bundle, for behaviour-and-wiring assertions. */
export function liveMarkupAndClient(options = {}) {
  return [renderLivePage({ ...DEFAULT_OPTIONS, ...options }), readLiveScript()].join('\n');
}

export { renderLivePage, readLiveStyles, readLiveScript, readLiveWorklet };
