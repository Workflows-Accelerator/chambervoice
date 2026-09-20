import { renderOrbScript } from './live-orb.js';
import { renderAudioScript } from './live-audio.js';

/**
 * The live voice window.
 *
 * Served from a routable origin over HTTPS so the browser treats it as a real
 * secure origin and permits getUserMedia. This is the whole reason the page
 * exists: the extension panel runs in a sandboxed iframe with an opaque
 * origin, where microphone capture is refused by the browser itself with
 * "Invalid security origin" before any JavaScript runs.
 *
 * Playback lives here too, alongside capture. A browser's echo canceller can
 * only subtract audio played by the same page, so putting Gemini's voice in
 * the panel while the mic runs here would feed the speakers straight back into
 * the microphone. Mic and speaker must share a document.
 *
 * The layout is mobile-first, because this page is overwhelmingly opened on a
 * phone: it is the surface someone uses when they are away from their desk.
 * A single call stage fills the screen, controls sit within thumb reach at the
 * bottom, and the session list is a sheet that is pulled up deliberately
 * rather than a column competing for width.
 */

const escapeJs = (value: string): string =>
  value.replace(/[\\'"<>&\u2028\u2029]/g, (ch) => {
    const map: Record<string, string> = {
      '\\': '\\\\',
      "'": "\\'",
      '"': '\\"',
      '<': '\\u003c',
      '>': '\\u003e',
      '&': '\\u0026',
      '\u2028': '\\u2028',
      '\u2029': '\\u2029',
    };
    return map[ch] ?? ch;
  });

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
export const LIVE_PAGE_VERSION = 2;


/**
 * The installable app manifest.
 *
 * Served inline as a data URL so the page stays a single document: adding a
 * file would mean another route and another token check for no benefit.
 * Installing gives a standalone window with no browser chrome, which on a
 * phone is the difference between a web page and something that feels like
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

export function renderLivePage(options: LivePageOptions): string {
  const token = escapeJs(options.token);
  const wsPath = escapeJs(options.wsPath ?? '/live/ws');
  const manifest = renderWebManifest();

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no">
<meta name="robots" content="noindex, nofollow">
<meta name="chambervoice-page-version" content="${LIVE_PAGE_VERSION}">
<meta name="theme-color" content="#0b0f17">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="ChamberVoice">
<link rel="manifest" href="data:application/manifest+json,${encodeURIComponent(manifest)}">
<title>ChamberVoice Live</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0f17;
    --surf: #121824;
    --surf-muted: #182030;
    --border: #202a3c;
    --border-subtle: rgba(255,255,255,0.08);
    --txt: #f1f5f9;
    --txt-muted: #94a3b8;
    --txt-faint: rgba(255,255,255,0.38);
    --prim: #3b82f6;
    --succ: #10b981;
    --warn: #f59e0b;
    --err: #ef4444;
    --rad: 14px;
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --mono: ui-monospace, "SF Mono", monospace;
    /* Safe areas keep controls clear of the notch and the home indicator,
       which is the difference between a web page and a native-feeling call. */
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
  }

  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { height: 100%; margin: 0; overscroll-behavior: none; }

  body {
    background: var(--bg);
    color: var(--txt);
    font-family: var(--font);
    font-size: 15px;
    line-height: 1.5;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    /* 100vh first, 100dvh after: a browser without dvh support would discard
       the dvh declaration entirely and the page would grow with its content,
       pushing the call controls off the bottom of the screen. */
    height: 100vh;
    height: 100dvh;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }

  /* ---------- top bar ---------- */

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: calc(var(--safe-top) + 10px) 16px 6px;
    flex-shrink: 0;
  }

  .brand {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: var(--txt);
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  /* ---------- sub bar ---------- */

  .subbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 16px 8px;
    flex-shrink: 0;
    min-height: 34px;
  }

  .project-selector-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 10px 3px 8px;
    max-width: calc(100% - 90px);
    min-width: 0;
    flex: 0 1 auto;
  }

  .proj-icon {
    width: 14px;
    height: 14px;
    color: var(--txt-muted);
    flex-shrink: 0;
  }

  .project-select {
    background: transparent;
    color: var(--txt);
    border: none;
    font-size: 12px;
    font-family: inherit;
    font-weight: 600;
    cursor: pointer;
    text-overflow: ellipsis;
    white-space: nowrap;
    outline: none;
    min-width: 0;
    width: 100%;
    padding: 2px 0;
  }
  .project-select option {
    background: var(--surf);
    color: var(--txt);
  }

  .subbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .subbar-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    color: var(--txt-muted);
    text-decoration: none;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: color 120ms ease, border-color 120ms ease;
  }
  .subbar-btn svg {
    width: 12px;
    height: 12px;
  }
  .subbar-btn:hover {
    color: var(--txt);
    border-color: var(--prim);
  }
  .subbar-btn.btn-close {
    background: none;
    border-color: var(--border-subtle);
  }

  .btn-reconnect {
    margin-top: 14px;
    padding: 9px 20px;
    border-radius: 999px;
    background: var(--prim);
    color: #fff;
    border: none;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(59,130,246,0.35);
    transition: transform 120ms ease, opacity 120ms ease;
  }
  .btn-reconnect:active { transform: scale(0.96); }

  .error-card {
    display: none;
    margin: 12px auto 0;
    max-width: 480px;
    width: 92%;
    background: rgba(239, 68, 68, 0.14);
    border: 1px solid rgba(239, 68, 68, 0.4);
    border-radius: 12px;
    padding: 12px 14px;
    text-align: left;
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    box-sizing: border-box;
    flex-shrink: 0;
  }
  .error-card.visible {
    display: block;
    animation: error-card-in 160ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes error-card-in {
    from { opacity: 0; transform: translateY(-4px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .error-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .error-card-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 600;
    color: #fca5a5;
  }
  .error-card-title svg {
    width: 16px;
    height: 16px;
    stroke: #ef4444;
  }
  .btn-dismiss-error {
    background: none;
    border: none;
    color: var(--txt-muted);
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    padding: 0 4px;
  }
  .btn-dismiss-error:hover {
    color: #fff;
  }
  .error-card-text {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.5;
    color: #fecaca;
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid rgba(239, 68, 68, 0.25);
    border-radius: 6px;
    padding: 8px 10px;
    max-height: 110px;
    overflow-y: auto;
    word-break: break-word;
    user-select: text;
    -webkit-user-select: text;
  }
  .error-card-actions {
    display: flex;
    justify-content: flex-end;
    margin-top: 8px;
  }
  .btn-copy-error {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(239, 68, 68, 0.25);
    border: 1px solid rgba(239, 68, 68, 0.5);
    color: #fef2f2;
    padding: 6px 14px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .btn-copy-error:hover, .btn-copy-error:active {
    background: rgba(239, 68, 68, 0.4);
    border-color: rgba(239, 68, 68, 0.7);
  }
  .btn-copy-error svg {
    width: 14px;
    height: 14px;
  }
  .caption.log.err {
    cursor: pointer;
  }
  .caption.log.err:hover {
    background: rgba(239, 68, 68, 0.16);
  }

  .auth-modal {
    position: fixed;
    inset: 0;
    background: rgba(11, 15, 23, 0.88);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 50;
    padding: 20px;
  }
  .auth-card {
    background: var(--surf);
    border: 1px solid var(--border);
    border-radius: 18px;
    padding: 24px;
    max-width: 340px;
    width: 100%;
    text-align: center;
    box-shadow: 0 20px 40px rgba(0,0,0,0.6);
  }
  .auth-title { font-size: 17px; font-weight: 700; color: var(--txt); }
  .auth-desc { font-size: 13px; color: var(--txt-muted); margin: 6px 0 16px; }
  .auth-input {
    width: 100%;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
    color: var(--txt);
    font-size: 14px;
    outline: none;
    margin-bottom: 12px;
    box-sizing: border-box;
  }
  .auth-input:focus { border-color: var(--prim); }
  .auth-error { color: var(--err); font-size: 12px; margin-bottom: 10px; }
  .btn-auth {
    width: 100%;
    padding: 10px;
    border-radius: 10px;
    background: var(--prim);
    color: #fff;
    border: none;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    background: var(--surf-muted);
    border: 1px solid var(--border);
    font-size: 12px;
    font-weight: 600;
    color: var(--txt-muted);
    white-space: nowrap;
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--txt-faint); flex-shrink: 0; }
  .pill.live { color: var(--succ); border-color: rgba(16,185,129,0.35); }
  .pill.live .dot { background: var(--succ); box-shadow: 0 0 0 3px rgba(16,185,129,0.15); }
  .pill.speaking { color: var(--prim); border-color: rgba(59,130,246,0.35); }
  .pill.speaking .dot { background: var(--prim); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
  .pill.muted { color: var(--warn); border-color: rgba(245,158,11,0.35); }
  .pill.muted .dot { background: var(--warn); }
  .pill.error { color: var(--err); border-color: rgba(239,68,68,0.35); }
  .pill.error .dot { background: var(--err); }

  .cost-pill-btn {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--border-subtle);
    border-radius: 9999px;
    padding: 3px 9px;
    display: inline-flex;
    align-items: center;
    cursor: pointer;
    text-decoration: none;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .cost-pill-btn:hover, .cost-pill-btn:active {
    background: rgba(255, 255, 255, 0.1);
    border-color: rgba(255, 255, 255, 0.2);
  }

  .cost {
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 600;
    color: var(--txt-muted);
  }

  .cost-sheet-body {
    padding: 0 16px 28px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }
  .cost-summary-card {
    background: var(--surf-muted);
    border: 1px solid var(--border-col);
    border-radius: 12px;
    padding: 16px;
    text-align: center;
  }
  .cost-summary-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--txt-muted);
  }
  .cost-summary-val {
    font-family: var(--mono);
    font-size: 28px;
    font-weight: 700;
    color: var(--succ);
    margin: 4px 0;
  }
  .cost-summary-sub {
    font-size: 12px;
    color: var(--txt-muted);
  }
  .cost-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .cost-grid-item {
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 10px;
  }
  .cost-item-label {
    font-size: 11px;
    color: var(--txt-muted);
    margin-bottom: 2px;
  }
  .cost-item-val {
    font-family: var(--mono);
    font-size: 14px;
    font-weight: 600;
    color: var(--txt);
  }
  .cost-item-sub {
    font-size: 10px;
    color: var(--txt-muted);
    margin-top: 2px;
  }
  .cost-section-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--txt-muted);
    margin-top: 4px;
  }
  .savings-card {
    background: rgba(16, 185, 129, 0.06);
    border: 1px solid rgba(16, 185, 129, 0.2);
    border-radius: 10px;
    padding: 12px 14px;
  }
  .savings-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12.5px;
    font-weight: 500;
  }
  .savings-sub {
    font-size: 11px;
    color: var(--txt-muted);
    margin-top: 2px;
  }
  .savings-divider {
    height: 1px;
    background: rgba(255, 255, 255, 0.07);
    margin: 8px 0;
  }

  /* ---------- call stage ---------- */

  .stage {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    /* Centring is faked with margin:auto rather than justify-content, because
       a centred flex container clips overflow at both ends and its scroll
       area becomes unreachable. margin:auto collapses gracefully the moment
       the content is taller than the stage, which is what keeps the captions
       scrollable and the controls on screen. */
    padding: 0 20px;
    gap: 14px;
    text-align: center;
  }

  .orb-wrap {
    width: min(62vw, 260px);
    height: min(62vw, 260px);
    flex-shrink: 1;
    min-height: 120px;
    pointer-events: none;
  }
  #orb { width: 100%; height: 100%; display: block; }

  .stage-text { max-width: 30ch; flex-shrink: 0; }

  /* The orb and its status text sit in one group whose auto margins centre it
     in an empty call. Once the conversation starts the hero parks at the top
     and its free space belongs to the transcript, which grows instead of
     being pinned against the controls. */
  .stage-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    margin-block: auto;
    flex-shrink: 1;
    min-height: 160px;
  }

  body.has-captions .stage-hero {
    margin-block: 18px 0;
    flex-shrink: 0;
    min-height: 0;
  }

  .voice-state {
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    margin: 0;
  }

  .voice-hint {
    margin: 6px 0 0;
    font-size: 13.5px;
    color: var(--txt-muted);
    min-height: 20px;
  }

  /* Captions take the remaining stage while the controls keep their fixed
     ground: flex-basis grows the transcript area and min-height keeps a
     readable window even mid-conversation. */
  .captions {
    width: 100%;
    max-width: 520px;
    flex: 1 1 0;
    min-height: 84px;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 2px;
    user-select: text;
  }

  .caption { margin: 0; font-size: 15.5px; line-height: 1.55; text-align: left; }
  .caption.user { color: var(--succ); font-weight: 600; }
  .caption.model { color: var(--txt); }
  .caption.log { color: var(--txt-faint); font-size: 12.5px; font-family: var(--mono); word-break: break-word; }
  .caption.log.tool { color: #38bdf8; }
  .caption.log.supervisor { color: #fbbf24; }
  .caption.log.err { color: #fca5a5; }
  .caption.log.ok { color: #86efac; }

  .caption.streaming::after {
    content: '';
    display: inline-block;
    width: 7px; height: 14px;
    margin-left: 3px;
    vertical-align: -2px;
    background: currentColor;
    opacity: 0.5;
    animation: blink 1s steps(2, start) infinite;
  }
  @keyframes blink { to { visibility: hidden; } }

  /* Each word fades in, so a spoken sentence appears at the pace it is said */
  @keyframes wordIn { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
  .w { display: inline; opacity: 0; animation: wordIn 260ms ease forwards; }

  /* ---------- controls ---------- */

  .controls {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 16px 16px calc(var(--safe-bottom) + 18px);
  }

  .control-row {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 20px;
    width: 100%;
  }

  /* Pill actions for the stopped state. They are display:none until needed,
     so they never occupy space in the active call row. */
  .action-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-family: inherit;
    font-size: 13.5px;
    font-weight: 600;
    padding: 13px 20px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surf-muted);
    color: var(--txt);
    cursor: pointer;
    transition: transform 140ms ease, background 140ms ease, border-color 140ms ease;
  }
  .action-btn:active { transform: scale(0.96); }
  .action-btn svg { width: 17px; height: 17px; }
  .action-btn.primary { background: var(--prim); border-color: var(--prim); color: #fff; }

  /* 64px targets: a call control missed on a phone is a call dropped. */
  .cbtn {
    width: 64px; height: 64px;
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--surf-muted);
    color: var(--txt);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer;
    transition: transform 140ms ease, background 140ms ease, opacity 140ms ease;
    flex-shrink: 0;
  }
  .cbtn:active:not(:disabled) { transform: scale(0.92); }
  .cbtn:disabled { opacity: 0.4; cursor: default; }
  .cbtn svg { width: 26px; height: 26px; }
  .cbtn.on { background: var(--txt); color: var(--bg); border-color: var(--txt); }
  .cbtn.hang { background: var(--err); border-color: var(--err); color: #fff; }
  .cbtn.warn { background: var(--warn); border-color: var(--warn); color: #1a1205; }
  .cbtn.go { background: var(--succ); border-color: var(--succ); color: #04231a; }
  .cbtn .mic-slash { display: none; }
  .cbtn.muted-active {
    background: rgba(245, 158, 11, 0.18) !important;
    border-color: rgba(245, 158, 11, 0.7) !important;
    color: var(--warn) !important;
    box-shadow: 0 0 16px rgba(245, 158, 11, 0.25);
  }
  .cbtn.muted-active .mic-slash {
    display: inline;
    stroke: var(--warn);
  }
  .cbtn-cell.is-muted .cbtn-label {
    color: var(--warn);
    font-weight: 700;
  }

  .cbtn-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--txt-faint);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    margin-top: 7px;
  }
  .cbtn-cell { display: flex; flex-direction: column; align-items: center; }

  .sheet-handle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 9px 16px;
    border-radius: 999px;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--txt-muted);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .sheet-handle .count {
    background: var(--surf-muted);
    border-radius: 999px;
    padding: 1px 8px;
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .sheet-handle .count.alert { background: rgba(245,158,11,0.18); color: var(--warn); }

  /* ---------- sessions sheet ---------- */

  .scrim {
    position: fixed; inset: 0;
    background: rgba(0,0,0,0.55);
    display: none;
    z-index: 20;
  }
  /* display:none when closed removes the scrim from the layout entirely, so
     it cannot intercept taps in any engine, however it implements hit
     testing. The fade is an animation rather than a transition because
     display does not transition. */
  .scrim.open {
    display: block;
    animation: scrimIn 240ms ease forwards;
  }
  @keyframes scrimIn { from { opacity: 0; } to { opacity: 1; } }

  .sheet {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    z-index: 21;
    background: var(--surf);
    border-top-left-radius: 22px;
    border-top-right-radius: 22px;
    border-top: 1px solid var(--border);
    display: none;
    height: 75vh;
    height: 75dvh;
    max-height: 95dvh;
    flex-direction: column;
    padding-bottom: var(--safe-bottom);
    box-shadow: 0 -10px 40px rgba(0,0,0,0.5);
    /* The height transition makes a snap point land smoothly; a finger drag
       removes it so the sheet tracks the touch one-to-one. */
    transition: height 240ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  .sheet.open { display: flex; animation: sheetIn 280ms cubic-bezier(0.32, 0.72, 0, 1) forwards; }
  .sheet.dragging { transition: none; }

  @keyframes sheetIn { from { transform: translateY(100%); } to { transform: none; } }

  .sheet-grip {
    width: 40px; height: 4px; border-radius: 2px;
    background: var(--border);
    margin: 10px auto 4px;
    flex-shrink: 0;
    /* The grip and header are the drag handles, so the browser must not
       claim those touches for page scroll. */
    touch-action: none;
    cursor: grab;
  }

  .sheet-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 18px 12px;
    flex-shrink: 0;
    touch-action: none;
  }
  .sheet-title { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--txt-muted); }
  .sheet-close {
    background: none; border: none; color: var(--txt-muted);
    font-family: inherit; font-size: 14px; font-weight: 600;
    padding: 8px 4px; cursor: pointer;
  }

  .session-list, .task-list {
    /* min-height:0 is what lets the list scroll inside the sheet: a flex
       child defaults to min-height:auto and grows the sheet instead. */
    flex: 1 1 0;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 0 14px 18px;
    display: flex; flex-direction: column; gap: 9px;
  }

  /* ---------- task cards (mirrors the GitHub Task Board) ---------- */

  .task-card {
    padding: 13px 14px 12px;
    border-radius: var(--rad);
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--prim);
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: background 150ms ease, border-color 150ms ease;
  }
  .task-card:hover { background: var(--surf); border-color: var(--border); }
  .task-card-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .task-id-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .task-num { font-size: 11.5px; font-weight: 700; color: var(--prim); font-family: var(--mono); flex-shrink: 0; }
  .task-repo {
    font-size: 10.5px; font-family: var(--mono);
    padding: 1px 8px; border-radius: 999px;
    background: rgba(88, 166, 255, 0.12);
    color: #58a6ff;
    border: 1px solid rgba(88, 166, 255, 0.28);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .task-state {
    font-size: 10px; font-weight: 700;
    text-transform: uppercase; letter-spacing: 0.05em;
    padding: 2px 8px; border-radius: 999px; flex-shrink: 0;
    background: rgba(16, 185, 129, 0.14);
    color: var(--succ);
    border: 1px solid rgba(16, 185, 129, 0.32);
  }
  .task-state.closed {
    background: rgba(148, 163, 184, 0.12);
    color: var(--txt-muted);
    border-color: var(--border);
  }
  .task-title { font-size: 14px; font-weight: 600; line-height: 1.35; word-break: break-word; }
  .task-labels { display: flex; flex-wrap: wrap; gap: 6px; }
  .task-label {
    font-size: 10.5px; font-weight: 600;
    padding: 2px 9px; border-radius: 999px;
    font-family: var(--mono);
    /* background / colour / border are set inline per label colour */
  }

  .session {
    padding: 13px 14px;
    border-radius: var(--rad);
    background: var(--surf-muted);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--txt-faint);
  }
  .session.s-busy, .session.s-running { border-left-color: var(--succ); }
  .session.s-waiting-permission, .session.s-waiting-question {
    border-left-color: var(--warn);
    background: rgba(245,158,11,0.07);
  }
  .session.s-retrying { border-left-color: var(--err); }

  .session-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .session-name {
    font-size: 14.5px; font-weight: 600; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .session-when { font-size: 12px; font-weight: 600; color: var(--txt-faint); font-family: var(--mono); flex-shrink: 0; }
  .session-when.busy { color: var(--succ); }
  .session-when.waiting { color: var(--warn); }
  .session-sub { margin-top: 5px; font-size: 12px; color: var(--txt-muted); font-family: var(--mono); }

  .empty { text-align: center; color: var(--txt-faint); font-size: 13.5px; padding: 26px 16px; }

  /* ---------- notice ---------- */

  .notice {
    position: fixed;
    left: 14px; right: 14px;
    top: calc(var(--safe-top) + 62px);
    z-index: 30;
    background: var(--surf);
    border: 1px solid var(--border);
    border-radius: var(--rad);
    padding: 12px 14px;
    font-size: 13px;
    color: var(--txt-muted);
    box-shadow: 0 10px 30px rgba(0,0,0,0.4);
    opacity: 0;
    transform: translateY(-8px);
    pointer-events: none;
    transition: opacity 200ms ease, transform 200ms ease;
  }
  .notice.show { opacity: 1; transform: none; }
  .notice.warn { border-color: rgba(245,158,11,0.4); color: #fcd34d; }
  .notice.err { border-color: rgba(239,68,68,0.4); color: #fca5a5; }

  /* ---------- phone column ---------- */

  /* The column holding the top bar, stage and controls must itself be the
     flexed element that fills the screen: left unstated it sized to its
     content, so the stage never received the screen's height and the
     transcript squeezed the controls. */
  .main-col {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  /* ---------- wider screens ---------- */

  /* The phone layout is the design. A larger screen only gets more breathing
     room and a persistent session column, never a different structure. */
  @media (min-width: 900px) and (min-height: 560px) {
    body { flex-direction: row; }
    .main-col { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    #sheet {
      display: flex;
      position: static;
      width: 330px;
      max-height: none;
      border-radius: 0;
      border-top: none;
      border-left: 1px solid var(--border);
      height: 100%;
      animation: none;
    }
    #sheet .sheet-grip { display: none; }
    #sheet .sheet-close { display: none; }
    #sheet .sheet-handle { display: none; }

    #taskSheet, #costSheet {
      position: fixed;
      right: 0;
      top: 0;
      bottom: 0;
      width: min(440px, 90vw);
      height: 100% !important;
      max-height: none;
      border-radius: 0;
      border-left: 1px solid var(--border-col);
      transform: translateX(100%);
      transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      z-index: 100;
      display: flex;
    }
    #taskSheet.open, #costSheet.open {
      transform: translateX(0);
    }
    #taskSheet.open ~ .scrim, #costSheet.open ~ .scrim {
      display: block;
      z-index: 90;
    }
    .orb-wrap { width: min(34vw, 300px); height: min(34vw, 300px); }
  }

  @media (prefers-reduced-motion: reduce) {
    .w { animation: none; opacity: 1; }
    .sheet { transition: none; }
  }

  .transcript-box::-webkit-scrollbar, .session-list::-webkit-scrollbar, .captions::-webkit-scrollbar { width: 6px; }
  .transcript-box::-webkit-scrollbar-thumb, .session-list::-webkit-scrollbar-thumb, .captions::-webkit-scrollbar-thumb {
    background: var(--border); border-radius: 3px;
  }
</style>
</head>
<body>

<div class="main-col">
  <header class="topbar">
    <span class="brand">ChamberVoice</span>
    <div class="topbar-right">
      <div class="pill" id="statusPill">
        <span class="dot"></span>
        <span id="statusText">Starting</span>
      </div>
      <button id="btnCostDetails" class="cost-pill-btn" type="button" aria-label="View Cost & Usage Details">
        <span class="call-duration" id="callDuration" style="font-family: var(--mono); font-size: 12px; font-weight: 600; color: var(--txt-muted);">00:00</span>
        <span class="pill-divider" id="pillDivider" style="opacity: 0.4; margin: 0 4px; font-family: var(--mono); font-size: 11px; color: var(--txt-muted);">·</span>
        <span class="cost" id="cost"></span>
      </button>
    </div>
  </header>

  <div class="subbar">
    <div class="project-selector-wrap">
      <svg class="proj-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
      </svg>
      <select id="projectSelect" class="project-select" aria-label="Select Project">
        <option value="">Current Project</option>
      </select>
    </div>
    <div class="subbar-actions">
      <button id="linkTaskboard" class="subbar-btn" type="button" title="Open Task Board">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        <span>Tasks</span>
      </button>
      <button id="btnCloseWindow" class="subbar-btn btn-close" type="button" title="Close Window" style="display:none;">
        <span>Close</span>
      </button>
    </div>
  </div>

  <main class="stage">
    <div class="stage-hero">
      <div class="orb-wrap">
        <canvas id="orb"></canvas>
      </div>

      <div class="stage-text">
        <h1 class="voice-state" id="voiceState">Requesting microphone</h1>
        <p class="voice-hint" id="voiceHint">Allow access when your browser asks</p>
      </div>
    </div>

    <div class="captions" id="captions"></div>

    <div class="error-card" id="errorCard" role="alert" aria-live="assertive">
      <div class="error-card-header">
        <span class="error-card-title">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="8" x2="12" y2="12"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span id="errorTitle">Connection error</span>
        </span>
        <button class="btn-dismiss-error" id="btnDismissError" type="button" aria-label="Dismiss error">&times;</button>
      </div>
      <div class="error-card-text" id="errorText"></div>
      <div class="error-card-actions">
        <button class="btn-copy-error" id="btnCopyError" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span id="btnCopyErrorLabel">Copy error</span>
        </button>
      </div>
    </div>
  </main>

  <div class="controls">
    <button class="sheet-handle" id="sheetOpen" type="button">
      Sessions <span class="count" id="sessionCount">0</span>
    </button>

    <div class="control-row">
      <div class="cbtn-cell" id="muteCell">
        <button class="cbtn" id="btnMute" type="button" disabled aria-label="Mute microphone">
          <svg class="mic-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
            <line x1="12" y1="19" x2="12" y2="23"/>
            <line class="mic-slash" x1="2" y1="2" x2="22" y2="22" stroke="currentColor" stroke-width="2.5" />
          </svg>
        </button>
        <span class="cbtn-label" id="muteLabel">Mute</span>
      </div>

      <div class="cbtn-cell" id="hangCell">
        <button class="cbtn hang" id="btnHangUp" type="button" disabled aria-label="End call">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
            <line x1="23" y1="1" x2="1" y2="23"/>
          </svg>
        </button>
        <span class="cbtn-label">End</span>
      </div>

      <div class="cbtn-cell" id="standbyCell">
        <button class="cbtn" id="btnStandby" type="button" aria-label="Enter standby">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
          </svg>
        </button>
        <span class="cbtn-label">Standby</span>
      </div>

      <div class="cbtn-cell" id="wakeCell" style="display:none;">
        <button class="cbtn go" id="btnWake" type="button" aria-label="Wake the call">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
            <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
            <line x1="12" y1="19" x2="12" y2="23"/>
          </svg>
        </button>
        <span class="cbtn-label">Wake</span>
      </div>

      <button class="action-btn" id="btnReset" type="button" style="display:none;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 2v6h6"/>
          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L3 8"/>
        </svg>
        Reset Conversation
      </button>
      <button class="action-btn primary" id="btnResume" type="button" style="display:none;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/>
          <path d="M23 1l-9 9"/>
          <path d="M17 1h6v6"/>
        </svg>
        Resume Call
      </button>
    </div>
  </div>
</div>

<div class="scrim" id="scrim"></div>

<aside class="sheet" id="sheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title">Active sessions</span>
    <button class="sheet-close" id="sheetClose" type="button">Done</button>
  </div>
  <div class="session-list" id="sessionList">
    <div class="empty">No sessions yet.</div>
  </div>
</aside>

<aside class="sheet" id="taskSheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title" id="taskSheetTitle">Task Board</span>
    <button class="sheet-close" id="taskSheetClose" type="button">Done</button>
  </div>
  <div class="task-list" id="taskList">
    <div class="empty">No tasks yet.</div>
  </div>
</aside>

<aside class="sheet" id="costSheet">
  <div class="sheet-grip"></div>
  <div class="sheet-head">
    <span class="sheet-title">Cost & Usage Telemetry</span>
    <button class="sheet-close" id="costSheetClose" type="button">Done</button>
  </div>
  <div class="cost-sheet-body">
    <div class="cost-summary-card">
      <div class="cost-summary-label">Estimated Total Cost</div>
      <div class="cost-summary-val" id="csTotalCost">$0.0000</div>
      <div class="cost-summary-sub" id="csModelName">&mdash;</div>
    </div>

    <div class="cost-grid" style="margin-bottom: 2px;">
      <div class="cost-grid-item" style="grid-column: 1 / -1;">
        <div class="cost-item-label">Call Duration</div>
        <div class="cost-item-val" id="csCallDurationVal">00:00</div>
        <div class="cost-item-sub" id="csCallDurationSub">0s active</div>
      </div>
    </div>

    <div class="cost-grid">
      <div class="cost-grid-item">
        <div class="cost-item-label">Input Audio</div>
        <div class="cost-item-val" id="csAudioInVal">$0.0000</div>
        <div class="cost-item-sub" id="csAudioInTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Output Audio</div>
        <div class="cost-item-val" id="csAudioOutVal">$0.0000</div>
        <div class="cost-item-sub" id="csAudioOutTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Context (Input Text)</div>
        <div class="cost-item-val" id="csTextInVal">$0.0000</div>
        <div class="cost-item-sub" id="csTextInTok">0 tokens</div>
      </div>
      <div class="cost-grid-item">
        <div class="cost-item-label">Model Thinking</div>
        <div class="cost-item-val" id="csThinkVal">$0.0000</div>
        <div class="cost-item-sub" id="csThinkTok">0 tokens</div>
      </div>
    </div>

    <div class="cost-section-title">Optimization & Savings</div>
    <div class="savings-card">
      <div class="savings-row">
        <span>Cold Standby Saved</span>
        <strong id="csStandbySaved" style="color: var(--succ);">$0.0000</strong>
      </div>
      <div class="savings-sub" id="csStandbyTime">0s cold sleep ($0 token burn)</div>
      <div class="savings-divider"></div>
      <div class="savings-row">
        <span>Compaction Status</span>
        <strong id="csCompactionStatus" style="color: var(--txt-muted);">Monitoring</strong>
      </div>
      <div class="savings-sub" id="csCompactionSaved">Preserving recent verbatim turns</div>
    </div>
  </div>
</aside>

<div class="notice" id="notice"></div>

<div id="authModal" class="auth-modal" style="display:none;">
  <div class="auth-card">
    <div class="auth-title">Unlock ChamberVoice</div>
    <p class="auth-desc">Enter your OpenChamber password to connect</p>
    <form id="authForm" onsubmit="return false;">
      <input type="password" id="authPassword" class="auth-input" placeholder="Password" autocomplete="current-password" required />
      <div id="authError" class="auth-error" style="display:none;"></div>
      <button type="submit" id="btnAuthSubmit" class="btn-auth">Connect</button>
    </form>
  </div>
</div>

<script>${renderOrbScript()}</script>
<script>${renderAudioScript()}</script>
<script>
(function () {
  'use strict';

  var TOKEN = '${token}';
  var WS_PATH = '${wsPath}';
  var NEEDS_AUTH = ${options.needsAuth ? 'true' : 'false'};

  var statusPill = document.getElementById('statusPill');
  var statusText = document.getElementById('statusText');
  var voiceState = document.getElementById('voiceState');
  var voiceHint = document.getElementById('voiceHint');
  var captions = document.getElementById('captions');
  var costEl = document.getElementById('cost');
  var callDurationEl = document.getElementById('callDuration');
  var callStartedAtClient = 0;
  var standbySavedSecondsClient = 0;

  function formatDurationClock(totalSecs) {
    if (!totalSecs || totalSecs <= 0 || isNaN(totalSecs)) return '00:00';
    var sec = Math.max(0, Math.floor(totalSecs));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    var mm = m < 10 ? '0' + m : '' + m;
    var ss = s < 10 ? '0' + s : '' + s;
    return mm + ':' + ss;
  }
  var sessionList = document.getElementById('sessionList');
  var sessionCount = document.getElementById('sessionCount');
  var btnMute = document.getElementById('btnMute');
  var muteLabel = document.getElementById('muteLabel');
  var muteCell = document.getElementById('muteCell');
  var btnHangUp = document.getElementById('btnHangUp');
  var hangCell = document.getElementById('hangCell');
  var standbyCell = document.getElementById('standbyCell');
  var btnStandby = document.getElementById('btnStandby');
  var wakeCell = document.getElementById('wakeCell');
  var btnWake = document.getElementById('btnWake');
  var btnReset = document.getElementById('btnReset');
  var btnResume = document.getElementById('btnResume');
  var sheet = document.getElementById('sheet');
  var scrim = document.getElementById('scrim');
  var noticeEl = document.getElementById('notice');

  var projectSelect = document.getElementById('projectSelect');
  var btnCloseWindow = document.getElementById('btnCloseWindow');
  var authModal = document.getElementById('authModal');
  var authPassword = document.getElementById('authPassword');
  var authError = document.getElementById('authError');
  var btnAuthSubmit = document.getElementById('btnAuthSubmit');
  var taskSheet = document.getElementById('taskSheet');
  var taskList = document.getElementById('taskList');
  var taskSheetClose = document.getElementById('taskSheetClose');
  var linkTaskboard = document.getElementById('linkTaskboard');
  var costSheet = document.getElementById('costSheet');
  var costSheetClose = document.getElementById('costSheetClose');
  var btnCostDetails = document.getElementById('btnCostDetails');

  var errorCard = document.getElementById('errorCard');
  var errorTitle = document.getElementById('errorTitle');
  var errorText = document.getElementById('errorText');
  var btnDismissError = document.getElementById('btnDismissError');
  var btnCopyError = document.getElementById('btnCopyError');
  var btnCopyErrorLabel = document.getElementById('btnCopyErrorLabel');
  var lastErrorDetail = '';

  var isDesktopWindow = Boolean(window.opener || (window.innerWidth > 800 && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)));
  if (isDesktopWindow && btnCloseWindow) {
    btnCloseWindow.style.display = 'inline-flex';
  }
  if (btnCloseWindow) {
    btnCloseWindow.addEventListener('click', function () {
      try { window.close(); } catch (e) {}
      setStage('Window closed', 'You can safely close this browser tab');
    });
  }

  var ws = null;
  var muted = false;
  var stopped = false;
  var standby = false;
  var speaking = false;
  var turns = {};
  var noticeTimer = null;

  var orb = window.ChamberVoiceOrb.create(document.getElementById('orb'));
  orb.setStatus('connecting');

  // ---------- presentation ----------

  function setStatus(cls, text) {
    statusPill.className = 'pill' + (cls ? ' ' + cls : '');
    statusText.textContent = text;
  }

  function setStage(state, hint) {
    voiceState.textContent = state;
    if (hint !== undefined) voiceHint.textContent = hint;
  }

  /**
   * The call row holds two mutually exclusive sets: the live call controls
   * (mute / end) while connected, and the stopped actions (reset / resume)
   * after a call ends. Only one set is display:flex at a time, so the row
   * always has exactly the visible children it centres.
   */
  function setCallControls(mode) {
    var active = mode === 'active';
    var sleeping = mode === 'standby';
    var stoppedMode = mode === 'stopped';
    if (muteCell) muteCell.style.display = active ? 'flex' : 'none';
    if (hangCell) hangCell.style.display = (active || sleeping) ? 'flex' : 'none';
    if (standbyCell) standbyCell.style.display = active ? 'flex' : 'none';
    if (wakeCell) wakeCell.style.display = sleeping ? 'flex' : 'none';
    if (btnReset) btnReset.style.display = stoppedMode ? 'inline-flex' : 'none';
    if (btnResume) btnResume.style.display = stoppedMode ? 'inline-flex' : 'none';
  }

  /** Wipe the on-screen conversation so a fresh call starts visually clean. */
  function resetTranscript() {
    turns = {};
    captions.innerHTML = '';
    captions.scrollTop = 0;
    document.body.classList.remove('has-captions');
  }

  function setMuteVisual(isMuted) {
    if (btnMute) {
      btnMute.classList.toggle('muted-active', isMuted);
      btnMute.classList.toggle('on', isMuted);
    }
    if (muteCell) muteCell.classList.toggle('is-muted', isMuted);
    if (muteLabel) muteLabel.textContent = isMuted ? 'Muted' : 'Mute';
  }

  /**
   * Standby keeps the call connected but mutes the microphone, so room speech
   * and side conversations trigger nothing. The server holds spoken alerts
   * until wakeFromStandby reports the chime has played, so the agent never
   * talks over the cue.
   */
  function enterStandby(reason) {
    if (standby || stopped) return;
    standby = true;
    muted = true;
    audio.setMuted(true);
    setMuteVisual(true);
    orb.setStatus('paused');
    setStatus('standby', 'Standby');
    setStage('Standby', reason || 'Waiting for a session to finish or need attention');
    setCallControls('standby');
    send({ type: 'control', action: 'standby' });
  }

  function wakeFromStandby(source) {
    if (!standby) return;
    standby = false;
    setStage('Waking up...', '');
    var finish = function () {
      if (stopped) return;
      muted = false;
      audio.setMuted(false);
      setMuteVisual(false);
      orb.setStatus('connected');
      setStatus('live', 'Listening');
      setStage('Listening', 'Say what you need');
      setCallControls('active');
      send({ type: 'control', action: 'wake' });
      if (source === 'alert') notify('A session needs attention');
    };
    if (typeof audio.playWakeChime === 'function') audio.playWakeChime(finish);
    else finish();
  }

  function copyText(text, onCopied) {
    if (!text) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(onCopied).catch(fallback);
    } else {
      fallback();
    }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        onCopied();
      } catch (e) {}
    }
  }

  function showError(title, detail) {
    if (!errorCard || !detail) return;
    lastErrorDetail = String(detail);
    if (errorTitle) errorTitle.textContent = title || 'Error';
    if (errorText) errorText.textContent = lastErrorDetail;
    if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
    errorCard.classList.add('visible');
  }

  function hideError() {
    if (!errorCard) return;
    errorCard.classList.remove('visible');
    lastErrorDetail = '';
  }

  if (btnDismissError) {
    btnDismissError.addEventListener('click', hideError);
  }

  if (btnCopyError) {
    btnCopyError.addEventListener('click', function () {
      copyText(lastErrorDetail, function () {
        if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copied';
        notify('Copied error to clipboard');
        setTimeout(function () {
          if (btnCopyErrorLabel) btnCopyErrorLabel.textContent = 'Copy error';
        }, 2000);
      });
    });
  }

  function notify(text, kind) {
    noticeEl.textContent = text;
    noticeEl.className = 'notice show' + (kind ? ' ' + kind : '');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      noticeEl.className = 'notice' + (kind ? ' ' + kind : '');
    }, 5200);
  }

  function clearEmpty(node) {
    var empty = node.querySelector('.empty');
    if (empty) empty.remove();
  }

  /**
   * Render a turn. Model speech animates word by word so the caption tracks
   * the voice; a log line appears at once because nobody is speaking it.
   */
  function appendCaption(role, text, turnId, isFinal) {
    if (role === 'user') noteUserActivity();
    var isNearBottom = (captions.scrollHeight - captions.scrollTop - captions.clientHeight) < 100;

    if (turnId && turns[turnId]) {
      var open = turns[turnId];
      if (text) appendWords(open, text, role === 'model');
      if (isFinal) {
        open.classList.remove('streaming');
        delete turns[turnId];
      }
      if (isNearBottom) captions.scrollTop = captions.scrollHeight;
      return;
    }
    if (!text) return;

    clearEmpty(captions);
    // The first caption switches the stage from a centred orb to a
    // transcript-led layout, so the conversation gets the space.
    document.body.classList.add('has-captions');

    var p = document.createElement('p');
    var cls = role === 'tool' ? 'log' : role;
    p.className = 'caption ' + cls;
    if (role === 'tool') {
      if (text.indexOf('[Error]') === 0) {
        p.classList.add('err');
        p.title = 'Tap to copy error';
        p.addEventListener('click', function () {
          copyText(text.slice(7).trim(), function () {
            notify('Copied error to clipboard');
          });
        });
        showError('Tool error', text.slice(7).trim());
      }
      else if (text.indexOf('[Success]') === 0 || text.indexOf('[Connected]') === 0) p.classList.add('ok');
      else if (text.indexOf('[Tool]') === 0) p.classList.add('tool');
      else if (text.indexOf('[Supervisor]') === 0) p.classList.add('supervisor');
    }

    appendWords(p, text, role === 'model');
    captions.appendChild(p);

    if (turnId && !isFinal) {
      p.classList.add('streaming');
      turns[turnId] = p;
    }

    // Keep full history (up to 500 entries) so the user can scroll up and view turns
    while (captions.children.length > 500) captions.removeChild(captions.firstChild);
    if (isNearBottom) captions.scrollTop = captions.scrollHeight;
  }

  function appendWords(node, text, animate) {
    if (!animate) {
      node.appendChild(document.createTextNode(text));
      return;
    }
    var words = text.split(/(\\s+)/);
    for (var i = 0; i < words.length; i++) {
      if (!words[i]) continue;
      if (/^\\s+$/.test(words[i])) {
        node.appendChild(document.createTextNode(words[i]));
        continue;
      }
      var span = document.createElement('span');
      span.className = 'w';
      span.textContent = words[i];
      span.style.animationDelay = Math.min(i * 28, 400) + 'ms';
      node.appendChild(span);
    }
  }

  // ---------- sessions ----------

  function formatDuration(ms) {
    if (ms === null || ms === undefined) return '';
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h';
    return Math.floor(h / 24) + 'd';
  }

  function renderSessions(list) {
    sessionList.innerHTML = '';
    sessionCount.textContent = String(list.length);

    var needing = 0;
    for (var n = 0; n < list.length; n++) {
      var a = list[n].activity;
      if (a === 'waiting-permission' || a === 'waiting-question') needing++;
    }
    sessionCount.className = needing > 0 ? 'count alert' : 'count';

    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No sessions yet.';
      sessionList.appendChild(empty);
      return;
    }

    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var activity = s.activity || 'unknown';
      var item = document.createElement('div');
      item.className = 'session s-' + String(activity).replace(/[^a-z-]/gi, '');

      var top = document.createElement('div');
      top.className = 'session-top';

      var name = document.createElement('div');
      name.className = 'session-name';
      name.textContent = s.title || s.id;

      var when = document.createElement('span');
      var busy = activity === 'busy' || activity === 'running';
      var waiting = activity === 'waiting-permission' || activity === 'waiting-question';
      when.className = 'session-when' + (busy ? ' busy' : waiting ? ' waiting' : '');
      when.textContent = busy ? 'working' : waiting ? 'needs you' : formatDuration(s.idleMs);

      top.appendChild(name);
      top.appendChild(when);
      item.appendChild(top);

      var sub = document.createElement('div');
      sub.className = 'session-sub';
      sub.textContent = s.worktree ? s.worktree : activity;
      item.appendChild(sub);

      sessionList.appendChild(item);
    }
  }

  // ---------- sheet ----------

  function openSheet() {
    closeTaskSheet();
    closeCostSheet();
    sheet.style.height = '';
    sheet.classList.add('open');
    scrim.classList.add('open');
  }
  function closeSheet() {
    sheet.classList.remove('open');
    if ((!taskSheet || !taskSheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  function openTaskSheet() {
    closeSheet();
    closeCostSheet();
    if (taskSheet) {
      taskSheet.style.height = '';
      taskSheet.classList.add('open');
    }
    scrim.classList.add('open');
    loadTasks();
  }

  function closeTaskSheet() {
    if (taskSheet) taskSheet.classList.remove('open');
    if ((!sheet || !sheet.classList.contains('open')) && (!costSheet || !costSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  function openCostSheet() {
    closeSheet();
    closeTaskSheet();
    if (costSheet) {
      costSheet.style.height = '';
      costSheet.classList.add('open');
    }
    scrim.classList.add('open');
  }

  function closeCostSheet() {
    if (costSheet) costSheet.classList.remove('open');
    if ((!sheet || !sheet.classList.contains('open')) && (!taskSheet || !taskSheet.classList.contains('open'))) {
      scrim.classList.remove('open');
    }
  }

  document.getElementById('sheetOpen').addEventListener('click', openSheet);
  document.getElementById('sheetClose').addEventListener('click', closeSheet);
  if (taskSheetClose) taskSheetClose.addEventListener('click', closeTaskSheet);
  if (costSheetClose) costSheetClose.addEventListener('click', closeCostSheet);
  if (btnCostDetails) {
    btnCostDetails.addEventListener('click', function (e) {
      e.preventDefault();
      openCostSheet();
    });
  }
  if (linkTaskboard) {
    linkTaskboard.addEventListener('click', function (e) {
      e.preventDefault();
      openTaskSheet();
    });
  }
  scrim.addEventListener('click', function () {
    closeSheet();
    closeTaskSheet();
    closeCostSheet();
  });

  // ---------- sheet drag (touch) ----------

  // Three snap heights. 75dvh is the CSS default, so an un-dragged sheet
  // lands exactly where it always did; 35 is a glance and 95 is full.
  var SHEET_SNAPS = ['35dvh', '75dvh', '95dvh'];

  function attachSheetDrag(el) {
    if (!el) return;
    var grip = el.querySelector('.sheet-grip');
    var head = el.querySelector('.sheet-head');
    var startY = 0;
    var startH = 0;
    var lastY = 0;
    var lastT = 0;
    var velocity = 0;
    var dragging = false;

    function onStart(e) {
      if (!el.classList.contains('open')) return;
      // Let the Done button receive its own tap.
      if (e.target && e.target.closest && e.target.closest('button')) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      dragging = true;
      startY = t.clientY;
      lastY = t.clientY;
      lastT = Date.now();
      velocity = 0;
      startH = el.getBoundingClientRect().height;
      el.classList.add('dragging');
      el.style.height = startH + 'px';
    }

    function onMove(e) {
      if (!dragging) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      var next = startH + (startY - t.clientY);
      var max = window.innerHeight;
      if (next < 90) next = 90;
      if (next > max) next = max;
      el.style.height = next + 'px';
      var now = Date.now();
      var dt = now - lastT;
      if (dt > 0) velocity = (lastY - t.clientY) / dt;
      lastY = t.clientY;
      lastT = now;
      if (e.cancelable) e.preventDefault();
    }

    function onEnd() {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      var vh = window.innerHeight / 100;
      var current = el.getBoundingClientRect().height / vh;
      // Released below the compact point, or flicked down hard from near it,
      // dismisses rather than bouncing back to a snap.
      if (current < 25 || (current < 45 && velocity < -0.6)) {
        el.style.height = '';
        if (el === taskSheet) closeTaskSheet(); else if (el === costSheet) closeCostSheet(); else closeSheet();
        return;
      }
      var projected = current + velocity * 90;
      var snap = SHEET_SNAPS[1];
      var best = Infinity;
      for (var i = 0; i < SHEET_SNAPS.length; i++) {
        var d = Math.abs(parseFloat(SHEET_SNAPS[i]) - projected);
        if (d < best) { best = d; snap = SHEET_SNAPS[i]; }
      }
      el.style.height = snap;
    }

    function onDoubleTap(e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      var vh = window.innerHeight / 100;
      var current = el.getBoundingClientRect().height / vh;
      var idx = 0;
      for (var i = 0; i < SHEET_SNAPS.length; i++) {
        if (parseFloat(SHEET_SNAPS[i]) <= current + 2) idx = i;
      }
      el.style.height = SHEET_SNAPS[(idx + 1) % SHEET_SNAPS.length];
    }

    var handles = grip ? [grip, head] : [head];
    for (var h = 0; h < handles.length; h++) {
      var node = handles[h];
      if (!node) continue;
      node.addEventListener('touchstart', onStart, { passive: true });
      node.addEventListener('touchmove', onMove, { passive: false });
      node.addEventListener('touchend', onEnd);
      node.addEventListener('touchcancel', onEnd);
      node.addEventListener('dblclick', onDoubleTap);
    }
  }

  attachSheetDrag(sheet);
  attachSheetDrag(taskSheet);
  attachSheetDrag(costSheet);

  function loadTasks() {
    if (!taskList) return;
    taskList.innerHTML = '<div class="empty">Loading tasks...</div>';
    var url = '/live/tasks' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : '');
    fetch(url)
      .then(function (res) { return res.json(); })
      .then(function (data) {
        renderTasks(data && data.tasks ? data.tasks : [], data && data.repo ? data.repo : '');
      })
      .catch(function (err) {
        taskList.innerHTML = '<div class="empty">Unable to load tasks: ' + (err.message || 'Error') + '</div>';
      });
  }

  // /live/tasks ships label names, not GitHub colours, so the labels people
  // actually use are mapped, and a hash keeps unknown labels distinct instead
  // of all sharing one grey.
  var TASK_LABEL_COLORS = {
    bug: '#f85149',
    critical: '#f85149',
    urgent: '#f85149',
    'priority:critical': '#f85149',
    feature: '#58a6ff',
    enhancement: '#58a6ff',
    'priority:high': '#f0883e',
    high: '#f0883e',
    'priority:medium': '#d29922',
    priority: '#d29922',
    good: '#3fb950',
    documentation: '#3fb950',
    docs: '#3fb950',
    question: '#a371f7',
    design: '#db61a2',
    frontend: '#39c5cf'
  };
  var TASK_FALLBACK_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#f85149', '#a371f7', '#db61a2', '#39c5cf'];

  function taskLabelColor(name) {
    var key = String(name || '').toLowerCase().trim();
    if (TASK_LABEL_COLORS[key]) return TASK_LABEL_COLORS[key];
    var hash = 0;
    for (var i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    return TASK_FALLBACK_COLORS[hash % TASK_FALLBACK_COLORS.length];
  }

  function taskLabelName(label) {
    if (!label) return '';
    return typeof label === 'string' ? label : (label.name || '');
  }

  function taskLabelHex(label) {
    if (label && typeof label === 'object' && label.color) {
      var raw = String(label.color).replace('#', '').trim();
      if (/^[0-9a-fA-F]{6}$/.test(raw)) return '#' + raw;
      if (/^[0-9a-fA-F]{3}$/.test(raw)) return '#' + raw;
    }
    return taskLabelColor(taskLabelName(label));
  }

  function renderTasks(tasks, repo) {
    if (!taskList) return;
    taskList.innerHTML = '';
    var titleEl = document.getElementById('taskSheetTitle');
    if (titleEl) {
      titleEl.textContent = repo ? 'Tasks (' + repo + ')' : 'Task Board';
    }
    if (!tasks || !tasks.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No open tasks on the board.';
      taskList.appendChild(empty);
      return;
    }

    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      var card = document.createElement('div');
      card.className = 'task-card';

      var top = document.createElement('div');
      top.className = 'task-card-top';

      var idWrap = document.createElement('div');
      idWrap.className = 'task-id-wrap';

      var num = document.createElement('span');
      num.className = 'task-num';
      num.textContent = '#' + t.number;
      idWrap.appendChild(num);

      if (repo) {
        var repoTag = document.createElement('span');
        repoTag.className = 'task-repo';
        repoTag.textContent = repo;
        idWrap.appendChild(repoTag);
      }

      var state = document.createElement('span');
      var isClosed = String(t.state || '').toLowerCase() === 'closed';
      state.className = 'task-state' + (isClosed ? ' closed' : '');
      state.textContent = isClosed ? 'CLOSED' : 'OPEN';

      top.appendChild(idWrap);
      top.appendChild(state);
      card.appendChild(top);

      var title = document.createElement('div');
      title.className = 'task-title';
      title.textContent = t.title;
      card.appendChild(title);

      if (Array.isArray(t.labels) && t.labels.length) {
        var labelsWrap = document.createElement('div');
        labelsWrap.className = 'task-labels';
        for (var j = 0; j < t.labels.length; j++) {
          var name = taskLabelName(t.labels[j]);
          if (!name) continue;
          var hex = taskLabelHex(t.labels[j]);
          var chip = document.createElement('span');
          chip.className = 'task-label';
          chip.textContent = name;
          chip.style.background = hex + '22';
          chip.style.color = hex;
          chip.style.border = '1px solid ' + hex + '55';
          labelsWrap.appendChild(chip);
        }
        if (labelsWrap.children.length) card.appendChild(labelsWrap);
      }

      taskList.appendChild(card);
    }
  }

  // ---------- audio ----------

  var audio = window.ChamberVoiceAudio.create({
    onChunk: function (pcmBase64) {
      send({ type: 'audioInput', pcmBase64: pcmBase64 });
    },
    onLevel: function (rms) {
      // While the assistant speaks, the orb follows its voice instead of the
      // room, so the two never fight over the same indicator.
      if (speaking) return;
      orb.setVolume(Math.min(1, rms * 5));
      orb.setSpeaker(muted ? 'none' : (rms > 0.04 ? 'client' : 'none'));
    },
    onPlaybackState: function (isPlaying) {
      speaking = isPlaying;
      if (isPlaying) {
        orb.setSpeaker('model');
        orb.setVolume(0.55);
        setStatus('speaking', 'Speaking');
        setStage('Speaking', 'Interrupt any time by talking');
      } else {
        orb.setSpeaker('none');
        orb.setVolume(0);
        if (stopped) return;
        if (muted) {
          setStatus('muted', 'Muted');
          setStage('Muted', 'Tap the microphone to speak again');
        } else {
          setStatus('live', 'Listening');
          setStage('Listening', 'Say what you need');
        }
      }
    },
    onNotice: function (text) { notify(text); }
  });

  // ---------- socket ----------

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }

  function formatCompact(num) {
    if (!num || num <= 0) return '0';
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\\.0$/, '') + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
    return String(num);
  }

  function updateCost(costData, usageData, compactionData) {
    if (!costData && !usageData && !compactionData) return;
    if (costData) {
      var text = (costData.formatted && costData.formatted.total)
        || (typeof costData.totalCost === 'number' ? '$' + costData.totalCost.toFixed(4) : '');
      if (text) costEl.textContent = text;

      var elCsTotal = document.getElementById('csTotalCost');
      if (elCsTotal && text) elCsTotal.textContent = text;

      // Name the model the figures were actually billed against, rather than a
      // name baked into the markup that never changes.
      var elCsModel = document.getElementById('csModelName');
      if (elCsModel && costData.model) elCsModel.textContent = costData.model;

      if (costData.formatted) {
        var elAudioIn = document.getElementById('csAudioInVal');
        if (elAudioIn && costData.formatted.inputAudio) elAudioIn.textContent = costData.formatted.inputAudio;
        var elAudioOut = document.getElementById('csAudioOutVal');
        if (elAudioOut && costData.formatted.outputAudio) elAudioOut.textContent = costData.formatted.outputAudio;
        var elTextIn = document.getElementById('csTextInVal');
        if (elTextIn && costData.formatted.inputText) elTextIn.textContent = costData.formatted.inputText;
        var elThink = document.getElementById('csThinkVal');
        if (elThink && costData.formatted.outputText) elThink.textContent = costData.formatted.outputText;
      }

      var elStandbySaved = document.getElementById('csStandbySaved');
      var elStandbyTime = document.getElementById('csStandbyTime');
      if (elStandbySaved && typeof costData.standbySavedUsd === 'number') {
        elStandbySaved.textContent = '$' + costData.standbySavedUsd.toFixed(4);
      }
      if (elStandbyTime && typeof costData.standbySavedSeconds === 'number') {
        var mins = Math.floor(costData.standbySavedSeconds / 60);
        var secs = Math.round(costData.standbySavedSeconds % 60);
        elStandbyTime.textContent = (mins > 0 ? mins + 'm ' : '') + secs + 's cold sleep ($0 token burn)';
      }

      if (typeof costData.callStartedAt === 'number' && costData.callStartedAt > 0) {
        callStartedAtClient = costData.callStartedAt;
      }
      if (typeof costData.standbySavedSeconds === 'number') {
        standbySavedSecondsClient = costData.standbySavedSeconds;
      }
      var durSecs = typeof costData.callDurationSeconds === 'number' ? costData.callDurationSeconds : (callStartedAtClient > 0 ? (Date.now() - callStartedAtClient) / 1000 : 0);
      var clockText = formatDurationClock(durSecs);
      if (callDurationEl) callDurationEl.textContent = clockText;
      var elCsCallDurVal = document.getElementById('csCallDurationVal');
      if (elCsCallDurVal) elCsCallDurVal.textContent = clockText;
      var elCsCallDurSub = document.getElementById('csCallDurationSub');
      if (elCsCallDurSub) {
        var actSecs = typeof costData.activeCallSeconds === 'number' ? costData.activeCallSeconds : Math.max(0, durSecs - standbySavedSecondsClient);
        elCsCallDurSub.textContent = formatDurationClock(actSecs) + ' active';
      }
    }

    if (usageData) {
      var elAudioInTok = document.getElementById('csAudioInTok');
      if (elAudioInTok) elAudioInTok.textContent = formatCompact(usageData.inputAudioTokens || 0) + ' tokens';
      var elAudioOutTok = document.getElementById('csAudioOutTok');
      if (elAudioOutTok) elAudioOutTok.textContent = formatCompact(usageData.outputAudioTokens || 0) + ' tokens';
      var elTextInTok = document.getElementById('csTextInTok');
      if (elTextInTok) elTextInTok.textContent = formatCompact(usageData.inputTextTokens || usageData.promptTokens || 0) + ' tokens';
      var elThinkTok = document.getElementById('csThinkTok');
      if (elThinkTok) elThinkTok.textContent = formatCompact(usageData.thoughtsTokens || 0) + ' tokens';
    }

    if (compactionData) {
      var elCompStatus = document.getElementById('csCompactionStatus');
      var elCompSaved = document.getElementById('csCompactionSaved');
      if (elCompStatus) {
        elCompStatus.textContent = compactionData.compacted ? 'Active (Compacted)' : 'Monitoring';
        elCompStatus.style.color = compactionData.compacted ? 'var(--succ)' : 'var(--txt-muted)';
      }
      if (elCompSaved && compactionData.savedTokens) {
        elCompSaved.textContent = 'Saved ~' + formatCompact(compactionData.savedTokens) + ' context tokens';
      }
    }
  }

  setInterval(function () {
    if (callStartedAtClient > 0 && ws && ws.readyState === WebSocket.OPEN) {
      var elapsed = (Date.now() - callStartedAtClient) / 1000;
      var clock = formatDurationClock(elapsed);
      if (callDurationEl) callDurationEl.textContent = clock;
      var elCsCallDurVal = document.getElementById('csCallDurationVal');
      if (elCsCallDurVal) elCsCallDurVal.textContent = clock;
      var elCsCallDurSub = document.getElementById('csCallDurationSub');
      if (elCsCallDurSub) {
        var act = Math.max(0, elapsed - standbySavedSecondsClient);
        elCsCallDurSub.textContent = formatDurationClock(act) + ' active';
      }
    }
  }, 1000);

  var heartbeatTimer = null;
  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(function () {
      if (ws && ws.readyState === WebSocket.OPEN) {
        send({ type: 'heartbeat' });
      }
    }, 15000);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function openSocket() {
    if (ws) {
      try { ws.close(1000, 'reopening'); } catch (e) {}
      ws = null;
    }

    var scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(scheme + '//' + window.location.host + WS_PATH + '?token=' + encodeURIComponent(TOKEN));

    ws.onopen = function () {
      btnMute.disabled = false;
      btnHangUp.disabled = false;
      setCallControls('active');
      startHeartbeat();
      if (!audio.isUsingWorklet()) {
        notify('This browser uses the older audio path. Keep the page open during the call.', 'warn');
      }
    };

    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        if (Array.isArray(msg.sessions)) renderSessions(msg.sessions);
        if (msg.cost || msg.usage || msg.compaction) updateCost(msg.cost, msg.usage, msg.compaction);
        setCallControls('active');
        if (msg.standby === true) {
          enterStandby('Standby active');
        } else {
          standby = false;
          setMuteVisual(muted);
        }
        if (msg.connected) {
          orb.setStatus(standby ? 'paused' : 'connected');
          setStatus(standby ? 'standby' : 'live', standby ? 'Standby' : 'Listening');
          setStage(standby ? 'Standby' : 'Listening', standby ? 'Waiting for a session to finish or need attention' : 'Say what you need');
        } else {
          orb.setStatus('connecting');
          setStatus('connecting', 'Connecting...');
          setStage('Connecting to Gemini...', 'Holding call while Gemini Live connects');
        }
        return;
      }
      if (msg.type === 'heartbeat') return;
      if (msg.type === 'compaction') {
        updateCost(null, null, msg);
        notify('Context compacted (saved ~' + formatCompact(msg.savedTokens) + ' tokens)');
        return;
      }
      if (msg.type === 'cost' || msg.type === 'usage') { updateCost(msg.cost, msg.usage, null); return; }
      if (msg.type === 'audioChunk' && msg.data) { audio.playPcmChunk(msg.data); return; }
      if (msg.type === 'interrupted') { audio.stopPlayback(); return; }
      if (msg.type === 'transcript' && msg.data) {
        appendCaption(msg.data.role === 'tool' ? 'tool' : (msg.data.role === 'user' ? 'user' : 'model'), msg.data.text || '', msg.data.turnId, msg.data.final === true);
        return;
      }
      if (msg.type === 'toolCallStart') {
        setStatus('tool', 'Using ' + (msg.name || 'tool') + '...');
        return;
      }
      if (msg.type === 'toolCallEnd') {
        setStatus('live', 'Listening');
        return;
      }
      if (msg.type === 'sessions' && Array.isArray(msg.sessions)) { renderSessions(msg.sessions); return; }
      if (msg.type === 'sessionAlert') {
        // A session finished or needs attention: wake first, so the chime
        // plays and the mic comes back before the agent starts talking.
        if (standby) wakeFromStandby('alert');
        return;
      }
      if (msg.type === 'control') {
        if (msg.action === 'standby') enterStandby((msg.payload && msg.payload.reason) || '');
        else if (msg.action === 'wake') wakeFromStandby('agent');
        // A mute issued from the panel: the panel holds no microphone, so it
        // can only take effect here. Applied without echoing a control back,
        // which would loop.
        else if (msg.action === 'mute') applyMute(!!(msg.payload && msg.payload.muted));
        return;
      }
      if (msg.type === 'status') {
        if (msg.connected === true) {
          orb.setStatus('connected');
          setStatus('live', 'Listening');
          setStage('Listening', 'Say what you need');
          hideError();
        } else if (msg.connecting === true) {
          orb.setStatus('connecting');
          setStatus('connecting', 'Connecting...');
          setStage('Connecting to Gemini...', 'Holding call while Gemini connects');
        } else {
          if (standby || msg.standby === true) {
            orb.setStatus('paused');
            setStatus('standby', 'Standby');
            setStage('Standby', 'Waiting for a session to finish or need attention');
            hideError();
            return;
          }
          orb.setStatus('paused');
          setStatus('', 'Disconnected');
          var detail = msg.error || msg.reason || 'Gemini disconnected';
          setStage('Call ended', detail);
          if (msg.error || (msg.reason && msg.reason !== 'client ended' && msg.reason !== 'normal closure' && msg.reason !== 'Client requested disconnect' && msg.reason !== 'standby')) {
            showError('Gemini disconnected', detail);
          }
          showReconnect(detail);
        }
        return;
      }
      if (msg.type === 'error') {
        orb.setStatus('paused');
        setStatus('error', 'Error');
        var errDetail = msg.error || 'Connection error';
        setStage('Gemini error', errDetail);
        showError('Gemini error', errDetail);
        showReconnect(errDetail);
        return;
      }
      if (msg.type === 'callEnded') { endCall('The call ended.'); return; }
    };

    ws.onclose = function (event) {
      stopHeartbeat();
      if (stopped) return;
      orb.setStatus('paused');
      setStatus('', 'Disconnected');
      setStage('Call ended', event.reason || 'Tap Resume Call to start again');
      teardown();
      showReconnect(event.reason);
    };

    ws.onerror = function () {
      stopHeartbeat();
      if (stopped) return;
      orb.setStatus('paused');
      setStatus('error', 'Connection error');
      setStage('Connection lost', 'Could not reach the ChamberVoice service');
      showReconnect('Connection lost');
    };
  }

  // ---------- lifecycle ----------

  function teardown() {
    stopped = true;
    stopHeartbeat();
    orb.setSpeaker('none');
    orb.setStatus('paused');
    audio.teardown();
    if (ws) {
      try { ws.close(1000, 'client ended'); } catch (e) {}
      ws = null;
    }
    btnMute.disabled = true;
    btnHangUp.disabled = true;
    standby = false;
    muted = false;
    setMuteVisual(false);
    setCallControls('stopped');
  }

  function showReconnect(reason) {
    setCallControls('stopped');
    setStage('Call ended', reason || 'Tap Resume Call to start again');
  }

  function endCall(reason) {
    teardown();
    setStatus('', 'Call ended');
    showReconnect(reason);
    if (isDesktopWindow) {
      setTimeout(function () { try { window.close(); } catch (e) {} }, 1200);
    }
  }

  function loadProjects(token) {
    fetch('/live/projects' + (token ? '?token=' + encodeURIComponent(token) : ''))
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (data && Array.isArray(data.projects) && projectSelect) {
          projectSelect.innerHTML = '<option value="">Current Project</option>';
          for (var i = 0; i < data.projects.length; i++) {
            var p = data.projects[i];
            var opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = p.label;
            projectSelect.appendChild(opt);
          }
        }
      }).catch(function () {});
  }

  if (projectSelect) {
    projectSelect.addEventListener('change', function () {
      var projectId = projectSelect.value;
      if (!projectId) return;
      notify('Switching project...');
      fetch('/live/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId, token: TOKEN })
      }).then(function (res) { return res.json(); })
        .then(function (data) {
          if (data && data.token) {
            TOKEN = data.token;
            reconnectCall();
          }
        }).catch(function (err) {
          notify('Project switch failed: ' + err.message, 'err');
        });
    });
  }

  if (btnResume) {
    btnResume.addEventListener('click', function () {
      hideError();
      reconnectCall();
    });
  }

  if (btnReset) {
    btnReset.addEventListener('click', function () {
      resetTranscript();
      hideError();
      teardown();
      notify('Conversation reset');
      reconnectCall();
    });
  }

  function reconnectCall() {
    setCallControls('active');
    var savedAuth = localStorage.getItem('chambervoice_password');
    var audioPromise = audio.start();

    fetch('/live/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: TOKEN || undefined,
        password: savedAuth || undefined,
        projectId: projectSelect ? projectSelect.value || undefined : undefined
      })
    }).then(function (res) {
      if (res.status === 401) {
        showAuthModal();
        throw new Error('Authentication required');
      }
      return res.json();
    }).then(function (data) {
      if (data && data.token) {
        TOKEN = data.token;
        stopped = false;
        return audioPromise.then(function () {
          openSocket();
        }).catch(function (err) {
          setStatus('error', 'Microphone error');
          setStage('Microphone error', err.message);
          showReconnect('Microphone access needed');
        });
      }
    }).catch(function (err) {
      if (err.message !== 'Authentication required') {
        notify('Failed to reconnect: ' + err.message, 'err');
        showReconnect('Connection failed');
      }
    });
  }

  function showAuthModal() {
    if (authModal) {
      authModal.style.display = 'flex';
      if (authPassword) {
        authPassword.value = '';
        authPassword.focus();
      }
      if (authError) authError.style.display = 'none';
    }
  }

  if (btnAuthSubmit) {
    btnAuthSubmit.addEventListener('click', function (e) {
      e.preventDefault();
      var pwd = authPassword ? authPassword.value : '';
      if (!pwd) return;
      btnAuthSubmit.disabled = true;
      if (authError) authError.style.display = 'none';

      fetch('/live/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pwd })
      }).then(function (res) {
        btnAuthSubmit.disabled = false;
        if (!res.ok) throw new Error('Incorrect password');
        return res.json();
      }).then(function (data) {
        localStorage.setItem('chambervoice_password', pwd);
        if (authModal) authModal.style.display = 'none';
        TOKEN = data.token;
        if (data.projects) loadProjects(TOKEN);
        stopped = false;
        audio.start().then(function () {
          openSocket();
        });
      }).catch(function (err) {
        btnAuthSubmit.disabled = false;
        if (authError) {
          authError.textContent = err.message || 'Incorrect password';
          authError.style.display = 'block';
        }
      });
    });
  }

  /**
   * Put the microphone into the given state and show it.
   *
   * Shared by the button here and by a mute relayed from the service, so a
   * mute issued from the panel takes exactly the same path as a local tap and
   * the two surfaces cannot drift into disagreeing about the mic.
   */
  function applyMute(next) {
    if (muted === next) return;
    muted = next;
    audio.setMuted(muted);
    setMuteVisual(muted);
    btnMute.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
    if (!speaking) {
      if (muted) { setStatus('muted', 'Muted'); setStage('Muted', 'Tap the microphone to speak again'); }
      else { setStatus('live', 'Listening'); setStage('Listening', 'Say what you need'); }
    }
  }

  btnMute.addEventListener('click', function () {
    applyMute(!muted);
    send({ type: 'control', action: 'mute', payload: { muted: muted } });
  });

  btnHangUp.addEventListener('click', function () {
    send({ type: 'control', action: 'disconnect' });
    endCall('You ended the call');
  });

  if (btnStandby) {
    btnStandby.addEventListener('click', function () {
      enterStandby('Standing by. Waiting for a session to finish or need attention');
    });
  }

  if (btnWake) {
    btnWake.addEventListener('click', function () {
      wakeFromStandby('manual');
    });
  }

  var lastUserActivity = Date.now();
  var INACTIVITY_STANDBY_MS = 90000;

  function noteUserActivity() {
    lastUserActivity = Date.now();
  }

  window.addEventListener('pointerdown', noteUserActivity, { passive: true });
  window.addEventListener('keydown', noteUserActivity, { passive: true });

  setInterval(function () {
    if (stopped || standby || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (speaking) {
      noteUserActivity();
      return;
    }
    if (Date.now() - lastUserActivity >= INACTIVITY_STANDBY_MS) {
      enterStandby('Microphone idle after 90 seconds of inactivity');
      appendCaption('tool', '[Notice] Standby: microphone idle after 90 seconds of inactivity.');
    }
  }, 3000);

  window.addEventListener('beforeunload', function () {
    send({ type: 'control', action: 'disconnect' });
    teardown();
  });

  // Until a call is live, the row shows the live controls disabled. A failed
  // connection flips it to the reset/resume pair.
  setCallControls('active');

  if (NEEDS_AUTH || !TOKEN) {
    var stored = localStorage.getItem('chambervoice_password');
    if (stored) {
      fetch('/live/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: stored })
      }).then(function (r) {
        if (!r.ok) throw new Error('Auth failed');
        return r.json();
      }).then(function (d) {
        if (d && d.ok && d.token) {
          TOKEN = d.token;
          loadProjects(TOKEN);
          audio.start().then(function () {
            openSocket();
          }).catch(function () {
            setStatus('error', 'Microphone standby');
            setStage('Ready to connect', 'Tap Resume Call and allow microphone access');
            setCallControls('stopped');
          });
        } else {
          showAuthModal();
        }
      }).catch(function () { showAuthModal(); });
    } else {
      showAuthModal();
    }
  } else {
    loadProjects(TOKEN);
    audio.start().then(function () {
      openSocket();
    }).catch(function (err) {
      var name = (err && err.name) || (err && err.message) || 'Error';
      orb.setStatus('paused');
      setStatus('error', 'Blocked');
      setCallControls('stopped');
      if (name === 'NotAllowedError') {
        setStage('Microphone blocked', 'Tap Resume Call and allow microphone access');
      } else if (name === 'NotFoundError') {
        setStage('No microphone', 'This device has no microphone available');
      } else if (name === 'NO_MEDIA_DEVICES') {
        setStage('Microphone unavailable', 'This browser exposes no microphone on this page');
      } else {
        setStage('Microphone unavailable', (err && err.message) || name);
      }
    });
  }
})();
</script>
</body>
</html>`;
}
