import { getLogger } from './logger.js';
import fs from 'node:fs';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

import { LiveSessionTokens } from './live-session.js';
import { renderLivePage, readLiveStyles, readLiveScript, readLiveWorklet } from './live-page.js';
import { generateSilentWav } from './silence-wav.js';

/**
 * The client program is an external module now, so no inline script needs
 * permitting and 'unsafe-inline' is gone from script-src. Styles keep it for
 * the handful of inline style attributes in the markup.
 *
 * script-src stays 'self' because the bundle is served from this origin. The
 * page carries no sandbox directive: capture is refused on an opaque origin, so
 * a real origin is exactly what makes the microphone work.
 */
const LIVE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; manifest-src 'self' data:; img-src 'self' data:; media-src 'self' data: blob:; worker-src 'self' blob:;";

export function reclaimStalePort(port: number): boolean {
  if (process.platform !== 'linux' || !port || port <= 0) return false;
  try {
    const hexPort = port.toString(16).toUpperCase().padStart(4, '0');
    let targetInode: string | null = null;

    const parseTcp = (filePath: string) => {
      if (!fs.existsSync(filePath)) return;
      const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n').slice(1);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const local = parts[1];
        const state = parts[3];
        if (state === '0A' && local.endsWith(':' + hexPort)) {
          targetInode = parts[9];
          break;
        }
      }
    };

    parseTcp('/proc/net/tcp');
    if (!targetInode) parseTcp('/proc/net/tcp6');
    if (!targetInode) return false;

    let reclaimed = false;
    const pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p));
    for (const pidStr of pids) {
      if (pidStr === String(process.pid) || pidStr === '1') continue;
      const pid = parseInt(pidStr, 10);
      try {
        const fds = fs.readdirSync(`/proc/${pid}/fd`);
        for (const fd of fds) {
          try {
            const link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
            if (link === `socket:[${targetInode}]`) {
              const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
              if (
                cmdline.includes('service/main.js') ||
                cmdline.includes('chambervoice') ||
                cmdline.includes('gemini-live')
              ) {
                console.log(`[ChamberVoice Service] Terminating stale instance PID ${pid} holding port ${port}...`);
                process.kill(pid, 'SIGTERM');
                setTimeout(() => {
                  // The process may exit between SIGTERM and now.
                  try { process.kill(pid, 'SIGKILL'); } catch {
                    getLogger().debug('port.reclaim_sigkill_missed', { pid, port });
                  }
                }, 200);
                reclaimed = true;
              }
            }
          } catch (err) {
            // A /proc row can vanish mid-read; that is the scan racing an exit.
            getLogger().debug('port.reclaim_proc_row_unread', { message: (err as Error)?.message });
          }
        }
      } catch (outerErr) {
        getLogger().debug('port.reclaim_scan_failed', { message: (outerErr as Error)?.message });
      }
    }
    return reclaimed;
  } catch {
    return false;
  }
}

/**
 * The public-origin voice listener.
 *
 * The extension panel cannot capture audio: its iframe is sandboxed without
 * allow-same-origin, so its origin is opaque and the browser refuses
 * getUserMedia outright ("Invalid security origin"). This listener serves a
 * standalone voice page on a routable port, so the browser gives that page a
 * real secure origin and grants the microphone normally.
 *
 * It is deliberately separate from the loopback control server: the host
 * assigns that one a random 127.0.0.1 port on every start, which cannot be
 * mapped by a reverse proxy.
 */

export interface LiveServerOptions {
  /** Fixed port the reverse proxy maps to. */
  port: number;
  /** Interface to bind. Defaults to all interfaces so the proxy can reach it. */
  host?: string;
  /** Receives each base64 PCM16 16kHz chunk from the voice window. */
  onAudioChunk: (pcmBase64: string) => void;
  /** Notified when the voice window connects or disconnects. */
  onLinkChange?: (linked: boolean) => void;
  /** Control messages sent by the voice window (mute, stop, interrupt). */
  onControl?: (action: string, payload: Record<string, unknown>) => void;
  /** Snapshot sent to a voice window as soon as it connects. */
  buildHello?: () => Record<string, unknown>;
  tokens?: LiveSessionTokens;
  /** Verify password against host credentials or secret. */
  verifyPassword?: (password: string) => Promise<boolean> | boolean;
  /** List configured projects for PWA project selector. */
  listProjects?: () => Promise<Array<{ id: string; label: string; path: string }>>;
  /** List active taskboard tasks for PWA task board sheet. */
  listTasks?: () => Promise<any>;
  /** Called when a user switches projects from PWA. */
  onSelectProject?: (projectId: string) => Promise<{ ok: boolean; error?: string } | void>;
  /** Called when PWA requests a voice session start/reconnect. */
  onStartCall?: (projectId?: string) => Promise<{ ok: boolean; token?: string; error?: string } | void>;
}

const PAGE_PATH = '/live';
const WS_PATH = '/live/ws';

export class ChamberVoiceLiveServer {
  private options: LiveServerOptions;
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private tokens: LiveSessionTokens;
  private linked = false;
  private listening = false;
  private boundPort: number | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  /**
   * True only when the listener actually holds its port.
   *
   * The object exists whether or not the bind succeeded, so callers must ask
   * this before handing out a link. Minting a URL for a port nothing is
   * listening on sends the user to a proxy error instead of the voice window.
   */
  public isListening(): boolean {
    return this.listening;
  }

  public getBoundPort(): number | null {
    return this.boundPort;
  }

  constructor(options: LiveServerOptions) {
    this.options = options;
    this.tokens = options.tokens ?? new LiveSessionTokens();
  }

  /** Mint a one-time token and return the path the panel should open. */
  public mintSessionPath(): { token: string; path: string; expiresAt: number } {
    const entry = this.tokens.mint();
    return {
      token: entry.token,
      path: `${PAGE_PATH}?token=${encodeURIComponent(entry.token)}`,
      expiresAt: entry.expiresAt,
    };
  }

  public isLinked(): boolean {
    return this.linked;
  }

  /**
   * Push an event to every connected voice window.
   *
   * Playback belongs on the surface that owns the microphone: the browser's
   * echo canceller can only subtract audio played by the same page, so routing
   * Gemini's voice anywhere else feeds the speakers straight back into the mic.
   */
  public broadcast(message: Record<string, unknown>): void {
    if (!this.wss) return;
    const text = JSON.stringify(message);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(text);
        } catch {
          // a failing socket is cleaned up by its own close handler
        }
      }
    }
  }

  /**
   * End the call: tell the windows to close themselves, then revoke.
   * The notice goes first so the page can shut down cleanly rather than
   * treating the drop as a connection failure.
   */
  /**
   * End the call: tell the windows to close themselves, then drop the links.
   *
   * Tokens are revoked at once rather than on a timer, because a deferred
   * revoke would also invalidate a token minted for the next call if the user
   * reconnects quickly. Only the sockets open at this moment are closed, and
   * they are given a beat to deliver the notice so the page shuts down
   * cleanly instead of reporting a dropped connection.
   */
  public endCall(): void {
    this.broadcast({ type: 'callEnded' });
    this.tokens.revokeAll();

    const openNow = this.wss ? Array.from(this.wss.clients) : [];
    setTimeout(() => {
      for (const client of openNow) {
        try {
          client.close(1000, 'session ended');
        } catch {
          // closing a dead socket is not an error worth surfacing
        }
      }
    }, 150);
  }

  public revokeSessions(): void {
    this.tokens.revokeAll();
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.close(1000, 'session ended');
        } catch {
          // closing a dead socket is not an error worth surfacing
        }
      }
    }
  }

  private setLinked(next: boolean): void {
    if (this.linked === next) return;
    this.linked = next;
    this.options.onLinkChange?.(next);
  }

  private readJsonBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 1_000_000) {
          req.destroy();
          reject(new Error('Payload too large'));
        }
      });
      req.on('end', () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === '/health' && req.method === 'GET') {
      const body = JSON.stringify({ status: 'ok', surface: 'live', linked: this.linked });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }

    if (url.pathname === '/live/auth' && req.method === 'POST') {
      try {
        const body = await this.readJsonBody(req);
        const password = typeof body?.password === 'string' ? body.password : '';
        const valid = await this.options.verifyPassword?.(password);
        if (!valid) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid password' }));
          return;
        }

        const entry = this.tokens.mint();
        const projects = (await this.options.listProjects?.()) ?? [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt, projects }));
        return;
      } catch (err: any) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Bad request' }));
        return;
      }
    }

    if (url.pathname === '/live/projects' && req.method === 'GET') {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : (url.searchParams.get('token') || '');
      const authOk = token ? this.tokens.verify(token).ok : false;
      if (!authOk) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }

      const projects = (await this.options.listProjects?.()) ?? [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, projects }));
      return;
    }

    if (url.pathname === '/live/tasks' && req.method === 'GET') {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : (url.searchParams.get('token') || '');
      const authOk = token ? this.tokens.verify(token).ok : false;
      if (!authOk) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }

      const tasksResult = (await this.options.listTasks?.()) ?? { enabled: false, tasks: [] };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(tasksResult));
      return;
    }

    if (url.pathname === '/live/session/start' && req.method === 'POST') {
      try {
        const body = await this.readJsonBody(req);
        const authHeader = req.headers.authorization || '';
        const token = authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : (body?.token || '');
        let authOk = token ? this.tokens.verify(token).ok : false;

        if (!authOk && typeof body?.password === 'string') {
          authOk = Boolean(await this.options.verifyPassword?.(body.password));
        }

        if (!authOk) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }

        if (body?.projectId && typeof body.projectId === 'string') {
          await this.options.onSelectProject?.(body.projectId);
        }

        await this.options.onStartCall?.(body?.projectId);
        const entry = this.tokens.mint();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, token: entry.token, expiresAt: entry.expiresAt }));
        return;
      } catch (err: any) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Bad request' }));
        return;
      }
    }

    if (url.pathname === '/live/worklet.js' && req.method === 'GET') {
      const code = readLiveWorklet();
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(code);
      return;
    }

    // The page's own assets. Deliberately not behind the one-time token: the
    // page redeems its token once, and requiring one per asset would break
    // every reload - which on a phone means a dropped call. They contain no
    // secrets, only the same program shipped inside the extension.
    if (url.pathname === '/live/styles.css' && req.method === 'GET') {
      const css = readLiveStyles();
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(css);
      return;
    }

    if (url.pathname === '/live/main.js' && req.method === 'GET') {
      const code = readLiveScript();
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(code);
      return;
    }

    if (url.pathname === '/live/silence.wav' && req.method === 'GET') {
      const wav = generateSilentWav(1);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': wav.length,
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(wav);
      return;
    }

    if (url.pathname !== PAGE_PATH || req.method !== 'GET') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const token = url.searchParams.get('token') || '';
    const result = this.tokens.redeem(token);
    if (!result.ok) {
      const html = renderLivePage({
        token: '',
        wsPath: WS_PATH,
        needsAuth: true,
      });
      res.writeHead(403, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': LIVE_CSP,
      });
      res.end(html);
      return;
    }

    const html = renderLivePage({
      token,
      wsPath: WS_PATH,
    });

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      // This page must keep a real origin to hold the microphone permission,
      // so it carries no sandbox directive. It loads no third-party code.
      'Content-Security-Policy': LIVE_CSP,
    });
    res.end(html);
  }

  public start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleRequest(req, res));
      this.wss = new WebSocketServer({ noServer: true });

      this.wss.on('connection', (socket: WebSocket) => {
        // Enforce single voice client invariant to eliminate audio duplication and feedback loops
        if (this.wss) {
          for (const other of this.wss.clients) {
            if (other !== socket && (other.readyState === WebSocket.OPEN || other.readyState === WebSocket.CONNECTING)) {
              try {
                other.close(1000, 'superseded by new voice connection');
              } catch (err) {
                // If this fails a stale window stays open and can double-play.
                getLogger().warn('live.superseded_close_failed', { message: (err as Error)?.message });
              }
            }
          }
        }
        this.setLinked(true);
        try {
          socket.send(JSON.stringify({
            type: 'ready',
            ...(this.options.buildHello?.() ?? {}),
          }));
        } catch {
          // the close handler performs cleanup
        }

        socket.on('message', (raw, isBinary) => {
          if (isBinary) return;
          let message: any;
          try {
            message = JSON.parse(raw.toString('utf8'));
          } catch {
            return;
          }
          if (!message || typeof message !== 'object') return;

          if (message.type === 'heartbeat' || message.type === 'ping') {
            try {
              socket.send(JSON.stringify({ type: 'heartbeat' }));
            } catch (err) {
              // Best-effort reply: the asking socket often closes first.
            }
            return;
          }

          if (message.type === 'audioInput' && typeof message.pcmBase64 === 'string') {
            this.options.onAudioChunk(message.pcmBase64);
            return;
          }

          if (message.type === 'control' && typeof message.action === 'string') {
            const payload =
              message.payload && typeof message.payload === 'object' ? message.payload : {};
            this.options.onControl?.(message.action, payload);
          }
        });

        socket.on('close', () => {
          const stillOpen = this.wss
            ? Array.from(this.wss.clients).some((client) => client.readyState === WebSocket.OPEN)
            : false;
          if (!stillOpen) this.setLinked(false);
        });

        socket.on('error', () => {
          // 'close' follows and performs cleanup
        });
      });

      this.server.on('upgrade', (req, socket, head) => {
        const url = new URL(req.url || '/', 'http://localhost');
        if (url.pathname !== WS_PATH) {
          socket.destroy();
          return;
        }
        // Verify without consuming: the page already redeemed this token when
        // it was fetched, and it may reconnect if the socket drops.
        const result = this.tokens.verify(url.searchParams.get('token') || '');
        if (!result.ok) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        this.wss?.handleUpgrade(req, socket, head, (ws) => {
          this.wss?.emit('connection', ws, req);
        });
      });

      const onStartupError = (err: NodeJS.ErrnoException) => {
        this.listening = false;
        reject(err);
      };

      this.server.on('error', onStartupError);
      this.server.listen(this.options.port, this.options.host ?? '0.0.0.0', () => {
        const address = this.server?.address();
        const actual = typeof address === 'object' && address ? address.port : this.options.port;
        this.listening = true;
        this.boundPort = actual;
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (this.wss) {
            for (const client of this.wss.clients) {
              if (client.readyState === WebSocket.OPEN) {
                try {
                  client.send(JSON.stringify({ type: 'heartbeat' }));
                } catch {
                  // Half-closed clients fail here routinely; not a fault signal.
                }
              }
            }
          }
        }, 20000);
        this.heartbeatTimer.unref?.();
        // Past startup a socket error must not reject a settled promise, and
        // must not leave the listener marked live once it has gone away.
        this.server?.off('error', onStartupError);
        this.server?.on('error', () => {
          this.listening = false;
        });
        this.server?.on('close', () => {
          this.listening = false;
        });
        resolve(actual);
      });
    });
  }

  /**
   * Keep trying to take the port.
   *
   * A previous process can still hold it for a moment during a restart, and a
   * listener that lost that race stayed down until the next restart, sending
   * the user to a proxy error with no way back. Retrying recovers on its own.
   */
  public async startWithRetry(options: { attempts?: number; delayMs?: number } = {}): Promise<number | null> {
    const attempts = options.attempts ?? 12;
    const delayMs = options.delayMs ?? 5000;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        if (this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
        return await this.start();
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        await this.discardServer();
        if (code === 'EADDRINUSE' && this.options.port > 0) {
          reclaimStalePort(this.options.port);
        }
        if (attempt === attempts) {
          throw err;
        }
        console.error(
          `[ChamberVoice Service] Voice listener could not take port ${this.options.port} (${code || 'error'}). Retry ${attempt} of ${attempts - 1} in ${Math.round(delayMs / 1000)}s.`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    return null;
  }

  /** Drop a half-built server so the next attempt starts clean. */
  private discardServer(): Promise<void> {
    return new Promise((resolve) => {
      this.listening = false;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.wss) {
        try {
          this.wss.close();
        } catch {
          // a server that never listened has nothing to close
        }
        this.wss = null;
      }
      if (this.server) {
        const server = this.server;
        this.server = null;
        server.removeAllListeners();
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
        return;
      }
      resolve();
    });
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      this.tokens.revokeAll();
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.wss) {
        for (const client of this.wss.clients) client.terminate();
        this.wss.close();
        this.wss = null;
      }
      if (this.server) {
        this.server.close(() => resolve());
        this.server = null;
      } else {
        resolve();
      }
    });
  }
}
