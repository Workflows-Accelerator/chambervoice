// service/live-session.ts
import crypto from "node:crypto";
var LIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1e3;
var safeEqual = (a, b) => {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
};
var LiveSessionTokens = class {
  tokens = /* @__PURE__ */ new Map();
  ttlMs;
  now;
  constructor(options = {}) {
    this.ttlMs = options.ttlMs ?? LIVE_TOKEN_TTL_MS;
    this.now = options.now ?? Date.now;
  }
  /**
   * Mint a fresh token. Any previously minted token is dropped: one voice
   * window at a time, so a stale link cannot be used later.
   */
  mint() {
    this.tokens.clear();
    const createdAt = this.now();
    const entry = {
      token: crypto.randomBytes(32).toString("hex"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      redeemedAt: null
    };
    this.tokens.set(entry.token, entry);
    return entry;
  }
  find(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    for (const entry of this.tokens.values()) {
      if (safeEqual(entry.token, candidate)) return entry;
    }
    return null;
  }
  /**
   * Validate without consuming. Used for the WebSocket upgrade, which happens
   * after the page itself has already redeemed the token.
   */
  verify(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    return { ok: true };
  }
  /**
   * Validate and mark as redeemed. The page may be fetched only once; a
   * second fetch of the same URL (a shared or leaked link) is refused.
   */
  redeem(candidate) {
    const entry = this.find(candidate);
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.now() >= entry.expiresAt) {
      this.tokens.delete(entry.token);
      return { ok: false, reason: "expired" };
    }
    if (entry.redeemedAt !== null) {
      return { ok: false, reason: "already-redeemed" };
    }
    entry.redeemedAt = this.now();
    return { ok: true };
  }
  revokeAll() {
    this.tokens.clear();
  }
  activeCount() {
    const now = this.now();
    let count = 0;
    for (const entry of this.tokens.values()) {
      if (now < entry.expiresAt) count++;
    }
    return count;
  }
};
export {
  LIVE_TOKEN_TTL_MS,
  LiveSessionTokens
};
