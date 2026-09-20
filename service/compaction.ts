import { TranscriptEntry } from '../shared/transcript.js';
import { HostClient } from './host-client.js';
import { getLogger } from './logger.js';

export interface CompactionOptions {
  /** Minimum total turns (user + model) required to trigger compaction. Default: 8 */
  minTurns?: number;
  /** Minimum estimated tokens in history to trigger compaction. Default: 3000 */
  minTokens?: number;
  /** Number of recent turns to preserve verbatim. Default: 6 */
  verbatimTurns?: number;
}

export interface CompactionResult {
  compacted: boolean;
  summary?: string;
  verbatimEntries: TranscriptEntry[];
  compactedCount: number;
  tokensBefore: number;
  tokensAfter: number;
  savedTokens: number;
}

export class ConversationCompactor {
  private hostClient: HostClient;
  private minTurns: number;
  private minTokens: number;
  private verbatimTurns: number;
  private inFlightController: AbortController | null = null;
  private activeSummary: string | null = null;
  private lastCompactedIndex = 0;
  private log = getLogger();

  constructor(hostClient: HostClient, options: CompactionOptions = {}) {
    this.hostClient = hostClient;
    this.minTurns = options.minTurns ?? 8;
    this.minTokens = options.minTokens ?? 3000;
    this.verbatimTurns = options.verbatimTurns ?? 6;
  }

  /**
   * Estimate token count of text or transcript entries (~4 characters per token heuristic).
   */
  public estimateTokens(entries: TranscriptEntry[], extraText = ''): number {
    let charCount = extraText.length;
    for (const e of entries) {
      charCount += (e.text || '').length + 15;
    }
    return Math.ceil(charCount / 4);
  }

  /**
   * Evaluates whether the accumulated entries exceed the minimum turns AND token threshold.
   */
  public shouldCompact(entries: TranscriptEntry[], promptTokens?: number): boolean {
    if (typeof promptTokens === 'number' && promptTokens >= 24000 && entries.length >= this.verbatimTurns + 2) {
      return true;
    }
    const conversational = entries.filter((e) => e.role === 'user' || e.role === 'model');
    const totalEligible = entries.filter((e) => e.role === 'user' || e.role === 'model' || e.role === 'tool');
    if (conversational.length < this.minTurns && totalEligible.length < this.minTurns * 2) {
      return false;
    }
    const estimatedTokens = this.estimateTokens(entries, this.activeSummary || '');
    return estimatedTokens >= this.minTokens;
  }

  /**
   * Immediately abort any in-flight background compaction if user speaks or an alert arrives.
   */
  public cancelInFlight(): void {
    if (this.inFlightController) {
      this.log.info('compaction.cancelled', { reason: 'interrupted by user or alert' });
      try {
        this.inFlightController.abort();
      } catch (err) {
        this.log.debug('compaction.abort_failed', { message: (err as Error)?.message });
      }
      this.inFlightController = null;
    }
  }

  public isCompacting(): boolean {
    return this.inFlightController !== null;
  }

  public getActiveSummary(): string | null {
    return this.activeSummary;
  }

  public setActiveSummary(summary: string | null): void {
    this.activeSummary = summary;
  }

  public getLastCompactedIndex(): number {
    return this.lastCompactedIndex;
  }

  public reset(): void {
    this.cancelInFlight();
    this.activeSummary = null;
    this.lastCompactedIndex = 0;
  }

  /**
   * Run background compaction on transcript entries using dynamic small-model resolution.
   */
  public async compact(
    entries: TranscriptEntry[],
    options: { directory?: string | null; force?: boolean } = {},
  ): Promise<CompactionResult> {
    if (!options.force && !this.shouldCompact(entries)) {
      const currentTokens = this.estimateTokens(entries, this.activeSummary || '');
      return {
        compacted: false,
        summary: this.activeSummary || undefined,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0,
      };
    }

    this.cancelInFlight();

    const controller = new AbortController();
    this.inFlightController = controller;

    try {
      const totalEntries = entries.length;
      // Retain the last `verbatimTurns`
      const cutoff = Math.max(0, totalEntries - this.verbatimTurns);
      const toCompact = entries.slice(0, cutoff);
      const verbatim = entries.slice(cutoff);

      if (toCompact.length === 0) {
        const currentTokens = this.estimateTokens(entries, this.activeSummary || '');
        return {
          compacted: false,
          summary: this.activeSummary || undefined,
          verbatimEntries: entries,
          compactedCount: 0,
          tokensBefore: currentTokens,
          tokensAfter: currentTokens,
          savedTokens: 0,
        };
      }

      const tokensBefore = this.estimateTokens(entries, this.activeSummary || '');

      let conversationText = '';
      if (this.activeSummary) {
        conversationText += `Previous Context Summary:\n${this.activeSummary}\n\n`;
      }
      conversationText += `Recent Conversation Turns to Compact:\n`;
      for (const e of toCompact) {
        const prefix = e.role === 'user' ? 'User' : (e.role === 'model' ? 'Voice Supervisor' : 'Tool');
        conversationText += `${prefix}: ${e.text}\n`;
      }

      const prompt =
        `Condense the following conversation history into a dense, structured context summary (under 250 words) for a voice coding assistant.\n` +
        `Preserve:\n` +
        `1. The active user goal, project, and worktree branches discussed.\n` +
        `2. Technical decisions made, instructions given, and agent session outcomes.\n` +
        `3. Any unresolved questions, blockers, or pending next steps.\n` +
        `Omit filler, greetings, and conversational banter.\n\n` +
        `${conversationText}`;

      const system =
        'You are an expert technical assistant. Output only a dense, bulleted summary of technical conversation state.';

      const result = await this.hostClient.generateSmallModelText({
        prompt,
        system,
        maxOutputTokens: 500,
        directory: options.directory,
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        throw new Error('Compaction aborted');
      }

      this.activeSummary = result.text.trim();
      this.lastCompactedIndex = cutoff;

      const tokensAfter = this.estimateTokens(verbatim, this.activeSummary);
      const savedTokens = Math.max(0, tokensBefore - tokensAfter);

      this.log.info('compaction.completed', {
        provider: result.providerID,
        model: result.modelID,
        compactedEntries: toCompact.length,
        verbatimEntries: verbatim.length,
        tokensBefore,
        tokensAfter,
        savedTokens,
      });

      return {
        compacted: true,
        summary: this.activeSummary,
        verbatimEntries: verbatim,
        compactedCount: toCompact.length,
        tokensBefore,
        tokensAfter,
        savedTokens,
      };
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.message?.includes('aborted')) {
        this.log.debug('compaction.aborted');
      } else {
        this.log.warn('compaction.failed', { error: err?.message || String(err) });
      }
      const currentTokens = this.estimateTokens(entries, this.activeSummary || '');
      return {
        compacted: false,
        summary: this.activeSummary || undefined,
        verbatimEntries: entries,
        compactedCount: 0,
        tokensBefore: currentTokens,
        tokensAfter: currentTokens,
        savedTokens: 0,
      };
    } finally {
      if (this.inFlightController === controller) {
        this.inFlightController = null;
      }
    }
  }
}
