/**
 * Transcript assembly shared by the panel and the voice window.
 *
 * Gemini streams spoken transcription in fragments: a single sentence arrives
 * as "One... two... ", "three...", " four..." and so on. Rendering each
 * fragment as its own message shreds the conversation, so fragments carrying
 * the same turn id are appended into one growing entry, which is sealed when
 * the turn completes.
 */

export type TranscriptRole = 'user' | 'model' | 'tool';

export interface TranscriptFragment {
  role: TranscriptRole | string;
  text: string;
  timestamp?: number;
  turnId?: string;
  final?: boolean;
}

export interface TranscriptEntry {
  id: string;
  role: TranscriptRole;
  text: string;
  timestamp: number;
  /** False while more fragments may still arrive for this turn. */
  complete: boolean;
}

const normalizeRole = (role: string): TranscriptRole => {
  if (role === 'user') return 'user';
  if (role === 'tool') return 'tool';
  return 'model';
};

export class TranscriptLog {
  private entries: TranscriptEntry[] = [];
  private openTurns = new Map<string, TranscriptEntry>();
  private counter = 0;
  private limit: number;

  constructor(options: { limit?: number } = {}) {
    this.limit = options.limit ?? 400;
  }

  /**
   * Apply one fragment. Returns the entry it belongs to, so a caller can
   * update just that element instead of re-rendering the whole log.
   */
  public apply(fragment: TranscriptFragment): TranscriptEntry | null {
    const role = normalizeRole(fragment.role);
    const text = typeof fragment.text === 'string' ? fragment.text : '';
    const timestamp = fragment.timestamp ?? Date.now();

    // A sealing marker carries no text; it only closes the open turn.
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
      const entry: TranscriptEntry = {
        id: `${fragment.turnId}`,
        role,
        text,
        timestamp,
        complete: fragment.final === true,
      };
      this.entries.push(entry);
      if (!entry.complete) this.openTurns.set(fragment.turnId, entry);
      this.trim();
      return entry;
    }

    // Notices and tool output are standalone lines with no turn to join.
    this.counter += 1;
    const entry: TranscriptEntry = {
      id: `entry-${this.counter}`,
      role,
      text,
      timestamp,
      complete: true,
    };
    this.entries.push(entry);
    this.trim();
    return entry;
  }

  private trim(): void {
    while (this.entries.length > this.limit) {
      const dropped = this.entries.shift();
      if (dropped) {
        for (const [key, value] of this.openTurns) {
          if (value === dropped) this.openTurns.delete(key);
        }
      }
    }
  }

  public all(): TranscriptEntry[] {
    return this.entries.slice();
  }

  public clear(): void {
    this.entries = [];
    this.openTurns.clear();
  }

  /** Close every open turn, for when a call ends mid-sentence. */
  public sealAll(): void {
    for (const entry of this.openTurns.values()) entry.complete = true;
    this.openTurns.clear();
  }
}
