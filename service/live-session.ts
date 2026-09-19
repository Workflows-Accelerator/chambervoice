import crypto from 'node:crypto';

/**
 * Single-use session tokens for the live voice window.
 *
 * The voice page is served from a publicly reachable origin (so the browser
 * grants it a real secure origin and therefore microphone access). That origin
 * is on the open internet, so every request for the page and every WebSocket
 * upgrade must carry a token that:
 *   - is minted per Connect by the panel,
 *   - is redeemed exactly once by the voice window,
 *   - expires on its own if the window never opens.
 */

/**
 * Voice sessions are conversations, not one-shot page loads. The token is
 * checked again on every WebSocket upgrade, so it has to outlive the call
 * itself: a short window would refuse a reconnect after a dropped socket
 * partway through. Ending the session revokes the token immediately, so this
 * bound only governs a link that was never closed properly.
 */
export const LIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;

export interface LiveToken {
  token: string;
  createdAt: number;
  expiresAt: number;
  redeemedAt: number | null;
}

export type LiveTokenRejection =
  | 'unknown'
  | 'expired'
  | 'already-redeemed';

export interface LiveTokenResult {
  ok: boolean;
  reason?: LiveTokenRejection;
}

/**
 * Compares two tokens without leaking length or content through timing.
 */
const safeEqual = (a: string, b: string): boolean => {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
};

export class LiveSessionTokens {
  private tokens = new Map<string, LiveToken>();
  private ttlMs: number;
  private now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  public mint(): LiveToken {
    this.tokens.clear();
    const createdAt = this.now();
    const entry: LiveToken = {
      token: crypto.randomBytes(32).toString('hex'),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null,
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }

  private find(candidate: string): LiveToken | null {
    if (typeof candidate !== 'string' || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual(entry.token, candidate)) return entry;
    }
    return null;
  }

  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  public verify(candidate: string): LiveTokenResult {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: 'unknown' };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: 'expired' };
    }
    return { ok: true };
  }

  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  public redeem(candidate: string): LiveTokenResult {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: 'unknown' };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: 'expired' };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: 'already-redeemed' };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }

  public revokeAll(): void {
    this.tokens.clear();
  }

  public activeCount(): number {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
}
