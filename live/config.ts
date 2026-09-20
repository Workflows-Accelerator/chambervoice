/**
 * Page configuration, read as data.
 *
 * The token, socket path and auth flag used to be interpolated straight into
 * the client program's source:
 *
 *   var TOKEN = '${token}';
 *
 * That made every page value part of the program text, so a value containing a
 * quote or a `</script>` could break out of the string and run as code. It also
 * meant the program could not exist as a static file at all, which is what kept
 * ~1265 lines outside every gate.
 *
 * The service now emits a `<script type="application/json">` block, which the
 * browser never executes, and this reads it. Values are data on both sides.
 */

export interface LiveConfig {
  /** Single-use token for opening the live socket. */
  token: string;
  /** Path the live WebSocket listens on. */
  wsPath: string;
  /** True when the page must ask for the host password before connecting. */
  needsAuth: boolean;
}

const DEFAULTS: LiveConfig = {
  token: '',
  wsPath: '/live/ws',
  needsAuth: false,
};

/**
 * Read the config block the service embedded.
 *
 * Falls back to safe defaults rather than throwing: a missing block should
 * leave the page able to show an auth prompt, not a blank screen.
 */
export function readLiveConfig(): LiveConfig {
  const el = document.getElementById('live-config');
  if (!el || !el.textContent) return { ...DEFAULTS };

  try {
    const parsed = JSON.parse(el.textContent) as Partial<LiveConfig>;
    return {
      token: typeof parsed.token === 'string' ? parsed.token : DEFAULTS.token,
      wsPath: typeof parsed.wsPath === 'string' ? parsed.wsPath : DEFAULTS.wsPath,
      needsAuth: parsed.needsAuth === true,
    };
  } catch {
    // A malformed block means the page cannot authenticate itself. Treat that
    // as needing auth rather than silently attempting an unauthorised socket.
    return { ...DEFAULTS, needsAuth: true };
  }
}
