/**
 * Syntax and wiring gates for generated browser code.
 *
 * The voice page ships its client logic as JavaScript built into a string.
 * Neither `tsc` nor esbuild parses that string: to them it is opaque text. A
 * stray bracket there produces a page that dies with `SyntaxError` before it
 * renders a single pixel, while typecheck, build and every string-matching
 * test stay green. This file closes that hole by compiling the emitted script
 * with the real JavaScript parser, which is the only thing that can tell
 * whether generated code is actually valid.
 *
 * `vm.Script` compiles without executing, so no DOM is required and no
 * side effect can escape.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  renderLivePage,
  renderOrbScript,
  renderAudioScript,
  renderCaptureWorkletSource,
} from '../service/main.js';

/** Pull the body of every inline <script> out of a rendered document. */
function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) scripts.push(match[1]);
  return scripts;
}

/**
 * Compile with the real parser. Throws a SyntaxError carrying the offending
 * line when the generated source is not valid JavaScript.
 */
function assertCompiles(source, label) {
  try {
    new vm.Script(source, { filename: `${label}.generated.js` });
  } catch (err) {
    assert.fail(
      `${label} is not valid JavaScript: ${err.message}\n` +
        `This is generated browser code, so no other gate can catch it.`
    );
  }
}

const LIVE_PAGE_OPTIONS = { token: 'test-token-abc123', wsPath: '/live/ws', needsAuth: false };

describe('generated browser code is syntactically valid', () => {
  test('every inline script in the live page compiles', () => {
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    const scripts = extractInlineScripts(html);

    // Guard the guard: if the extraction regex silently matches nothing, the
    // compile loop below would pass vacuously and the gate would be a no-op.
    assert.ok(scripts.length >= 3, `expected the page to carry inline scripts, found ${scripts.length}`);

    scripts.forEach((src, i) => {
      assert.ok(src.trim().length > 0, `inline script #${i} is empty`);
      assertCompiles(src, `live-page inline script #${i}`);
    });
  });

  test('the live page carries a substantial client program', () => {
    // The syntax gate is only meaningful while the client logic really lives
    // in this string. If it shrinks to near nothing the logic moved, and this
    // test must be pointed at its new home rather than passing on an empty page.
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    const total = extractInlineScripts(html).join('\n').length;
    assert.ok(total > 5000, `inline client program looks too small (${total} chars) - did it move?`);
  });

  test('the orb script compiles on its own', () => {
    assertCompiles(renderOrbScript(), 'orb script');
  });

  test('the audio script compiles on its own', () => {
    assertCompiles(renderAudioScript(), 'audio script');
  });

  test('the capture worklet compiles on its own', () => {
    // Served to the browser as a real module, so a syntax error here silently
    // drops capture to the throttled fallback path instead of failing loudly.
    assertCompiles(renderCaptureWorkletSource(), 'capture worklet');
  });

  test('authenticated and unauthenticated renders both compile', () => {
    // Token and auth flags are interpolated into the script, so each branch
    // emits different source and each needs parsing.
    for (const needsAuth of [true, false]) {
      const html = renderLivePage({ ...LIVE_PAGE_OPTIONS, needsAuth });
      extractInlineScripts(html).forEach((src, i) => {
        assertCompiles(src, `live page (needsAuth=${needsAuth}) script #${i}`);
      });
    }
  });
});

describe('generated browser code is wired to elements that exist', () => {
  test('every getElementById target has a matching id in the markup', () => {
    const html = renderLivePage(LIVE_PAGE_OPTIONS);
    const scripts = extractInlineScripts(html).join('\n');

    const referenced = new Set();
    const re = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = re.exec(scripts)) !== null) referenced.add(match[1]);

    assert.ok(referenced.size > 10, `expected many element lookups, found ${referenced.size}`);

    const markup = html.replace(/<script[\s\S]*?<\/script>/gi, '');
    const missing = [...referenced].filter((id) => !markup.includes(`id="${id}"`));

    assert.deepEqual(
      missing,
      [],
      `client code looks up element ids that the markup never defines: ${missing.join(', ')}`
    );
  });
});
