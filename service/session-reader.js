import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
function formatDurationHuman(ms) {
  if (ms === null || ms === void 0 || isNaN(ms)) return "unknown";
  if (ms < 5e3) return "just now";
  const totalSeconds = Math.floor(ms / 1e3);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}
class SessionReader {
  dbPath;
  db = null;
  constructor(options) {
    this.dbPath = options?.dbPath || this.resolveDefaultDbPath();
  }
  resolveDefaultDbPath() {
    if (process.env.OPENCODE_DB_PATH && fs.existsSync(process.env.OPENCODE_DB_PATH)) {
      return process.env.OPENCODE_DB_PATH;
    }
    const candidates = [
      "/workspace/.local/share/opencode/opencode.db",
      path.join(os.homedir(), ".local", "share", "opencode", "opencode.db")
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }
  getDb() {
    if (this.db) return this.db;
    if (!this.dbPath || !fs.existsSync(this.dbPath)) return null;
    try {
      this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }
  getSessionDetails(sessionId) {
    const db = this.getDb();
    if (!db) return null;
    try {
      const sessionRow = db.prepare("SELECT id, title, time_created, time_updated, directory FROM session WHERE id = ?").get(sessionId);
      if (!sessionRow) return null;
      const now = Date.now();
      const created = typeof sessionRow.time_created === "number" ? sessionRow.time_created : now;
      const updated = typeof sessionRow.time_updated === "number" ? sessionRow.time_updated : created;
      const runningDurationMs = Math.max(0, now - created);
      const idleDurationMs = Math.max(0, now - updated);
      const countRow = db.prepare("SELECT COUNT(*) as count FROM message WHERE session_id = ?").get(sessionId);
      const messageCount = countRow && typeof countRow.count === "number" ? countRow.count : 0;
      let lastMessage = null;
      const messageRows = db.prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 10").all(sessionId);
      if (Array.isArray(messageRows)) {
        for (const m of messageRows) {
          let role = "assistant";
          try {
            const parsedData = JSON.parse(m.data);
            if (parsedData.role === "user" || parsedData.role === "assistant") {
              role = parsedData.role;
            }
          } catch {
          }
          const partRows = db.prepare("SELECT data FROM part WHERE message_id = ? ORDER BY id ASC").all(m.id);
          if (Array.isArray(partRows)) {
            const textParts = [];
            for (const p of partRows) {
              try {
                const parsedPart = JSON.parse(p.data);
                if (parsedPart.type === "text" && typeof parsedPart.text === "string" && parsedPart.text.trim()) {
                  textParts.push(parsedPart.text);
                }
              } catch {
              }
            }
            if (textParts.length > 0) {
              const fullText = textParts.join("\n").trim();
              lastMessage = {
                messageId: m.id,
                role,
                text: fullText.length > 600 ? fullText.slice(0, 600) + "..." : fullText,
                createdAt: typeof m.time_created === "number" ? m.time_created : void 0
              };
              break;
            }
          }
        }
      }
      return {
        id: sessionRow.id,
        title: sessionRow.title || sessionRow.id,
        directory: sessionRow.directory || null,
        runningDuration: formatDurationHuman(runningDurationMs),
        idleDuration: formatDurationHuman(idleDurationMs),
        runningDurationMs,
        idleDurationMs,
        messageCount,
        lastMessage
      };
    } catch {
      return null;
    }
  }
  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
      }
      this.db = null;
    }
  }
}
export {
  SessionReader,
  formatDurationHuman
};
