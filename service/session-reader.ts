import { getLogger } from './logger.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  formatDurationHuman,
  formatRelativeTime,
  formatRunningSince,
  formatLastActive,
} from '../shared/duration.js';

export {
  formatDurationHuman,
  formatRelativeTime,
  formatRunningSince,
  formatLastActive,
};

export interface SessionLastMessage {
  messageId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: number;
  relativeTime: string;
}

export interface DetailedSessionMetadata {
  id: string;
  title: string;
  directory?: string | null;
  runningDuration: string;
  idleDuration: string;
  runningSince: string;
  lastActive: string;
  runningDurationMs: number;
  idleDurationMs: number;
  messageCount: number;
  lastMessage: SessionLastMessage | null;
}

export interface SessionReaderOptions {
  dbPath?: string;
}

export class SessionReader {
  private dbPath: string | null;
  private db: DatabaseSync | null = null;

  constructor(options?: SessionReaderOptions) {
    this.dbPath = options?.dbPath || this.resolveDefaultDbPath();
  }

  private resolveDefaultDbPath(): string | null {
    if (process.env.OPENCODE_DB_PATH && fs.existsSync(process.env.OPENCODE_DB_PATH)) {
      return process.env.OPENCODE_DB_PATH;
    }
    const candidates = [
      '/workspace/.local/share/opencode/opencode.db',
      path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private getDb(): DatabaseSync | null {
    if (this.db) return this.db;
    if (!this.dbPath || !fs.existsSync(this.dbPath)) return null;
    try {
      this.db = new DatabaseSync(this.dbPath, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }

  public getSessionDetails(sessionId: string): DetailedSessionMetadata | null {
    const db = this.getDb();
    if (!db) return null;

    try {
      const sessionRow: any = db
        .prepare('SELECT id, title, time_created, time_updated, directory FROM session WHERE id = ?')
        .get(sessionId);

      if (!sessionRow) return null;

      const now = Date.now();
      const created = typeof sessionRow.time_created === 'number' ? sessionRow.time_created : now;
      const updated = typeof sessionRow.time_updated === 'number' ? sessionRow.time_updated : created;

      const runningDurationMs = Math.max(0, now - created);
      const idleDurationMs = Math.max(0, now - updated);

      const countRow: any = db
        .prepare('SELECT COUNT(*) as count FROM message WHERE session_id = ?')
        .get(sessionId);
      const messageCount = countRow && typeof countRow.count === 'number' ? countRow.count : 0;

      // Find the last text message
      let lastMessage: SessionLastMessage | null = null;
      const messageRows: any = db
        .prepare('SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 10')
        .all(sessionId);

      if (Array.isArray(messageRows)) {
        for (const m of messageRows) {
          let role: 'user' | 'assistant' = 'assistant';
          try {
            const parsedData = JSON.parse(m.data);
          } catch (err) {
            // A row that cannot be parsed is a gap in what the supervisor sees.
            getLogger().debug('host.message_row_unparsed', { message: (err as Error)?.message });
          }

          const partRows: any = db
            .prepare('SELECT data FROM part WHERE message_id = ? ORDER BY id ASC')
            .all(m.id);

          if (Array.isArray(partRows)) {
            const textParts: string[] = [];
            for (const p of partRows) {
              try {
                const parsedPart = JSON.parse(p.data);
                if (parsedPart.type === 'text' && typeof parsedPart.text === 'string' && parsedPart.text.trim()) {
                  textParts.push(parsedPart.text);
                }
              } catch (err) {
                getLogger().debug('host.part_row_unparsed', { message: (err as Error)?.message });
              }
            }

            if (textParts.length > 0) {
              const fullText = textParts.join('\n').trim();
              const msgCreatedMs = typeof m.time_created === 'number' ? m.time_created : undefined;
              const msgAgeMs = msgCreatedMs ? Math.max(0, now - msgCreatedMs) : undefined;
              lastMessage = {
                messageId: m.id,
                role,
                text: fullText.length > 600 ? fullText.slice(0, 600) + '...' : fullText,
                createdAt: msgCreatedMs,
                relativeTime: formatRelativeTime(msgAgeMs),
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
        runningSince: formatRunningSince(runningDurationMs),
        lastActive: formatLastActive(idleDurationMs),
        runningDurationMs,
        idleDurationMs,
        messageCount,
        lastMessage,
      };
    } catch {
      return null;
    }
  }

  public close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch (err) {
        getLogger().debug('host.db_close_failed', { message: (err as Error)?.message });
      }
      this.db = null;
    }
  }
}
