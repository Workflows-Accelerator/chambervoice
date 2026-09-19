var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// shared/transcript.ts
var normalizeRole = (role) => {
  if (role === "user") return "user";
  if (role === "tool") return "tool";
  return "model";
};
var TranscriptLog = class {
  constructor(options = {}) {
    __publicField(this, "entries", []);
    __publicField(this, "openTurns", /* @__PURE__ */ new Map());
    __publicField(this, "counter", 0);
    __publicField(this, "limit");
    this.limit = options.limit ?? 400;
  }
  /**
   * Apply one fragment. Returns the entry it belongs to, so a caller can
   * update just that element instead of re-rendering the whole log.
   */
  apply(fragment) {
    const role = normalizeRole(fragment.role);
    const text = typeof fragment.text === "string" ? fragment.text : "";
    const timestamp = fragment.timestamp ?? Date.now();
    if (fragment.turnId && fragment.final && text.length === 0) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.complete = true;
        this.openTurns.delete(fragment.turnId);
        return open;
      }
      return null;
    }
    if (text.length === 0) return null;
    if (fragment.turnId) {
      const open = this.openTurns.get(fragment.turnId);
      if (open) {
        open.text += text;
        open.timestamp = timestamp;
        if (fragment.final) {
          open.complete = true;
          this.openTurns.delete(fragment.turnId);
        }
        return open;
      }
      this.counter += 1;
      const entry2 = {
        id: `${fragment.turnId}`,
        role,
        text,
        timestamp,
        complete: fragment.final === true
      };
      this.entries.push(entry2);
      if (!entry2.complete) this.openTurns.set(fragment.turnId, entry2);
      this.trim();
      return entry2;
    }
    this.counter += 1;
    const entry = {
      id: `entry-${this.counter}`,
      role,
      text,
      timestamp,
      complete: true
    };
    this.entries.push(entry);
    this.trim();
    return entry;
  }
  trim() {
    while (this.entries.length > this.limit) {
      const dropped = this.entries.shift();
      if (dropped) {
        for (const [key, value] of this.openTurns) {
          if (value === dropped) this.openTurns.delete(key);
        }
      }
    }
  }
  all() {
    return this.entries.slice();
  }
  clear() {
    this.entries = [];
    this.openTurns.clear();
  }
  /** Close every open turn, for when a call ends mid-sentence. */
  sealAll() {
    for (const entry of this.openTurns.values()) entry.complete = true;
    this.openTurns.clear();
  }
};
export {
  TranscriptLog
};
