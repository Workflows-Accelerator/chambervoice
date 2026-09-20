import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { ConversationCompactor } from '../service/main.js';

describe('ConversationCompactor & Dynamic Background Compaction', () => {
  const makeMockHostClient = (overrides = {}) => ({
    generateSmallModelText: async (options) => {
      if (overrides.throwError) throw new Error('Generation failed');
      if (overrides.abortSignal && options.signal?.aborted) throw new Error('Aborted');
      return {
        text: overrides.responseText || '- Active task: fix auth flow\n- Branch: feat-auth\n- Status: in progress',
        providerID: '9router',
        modelID: 'intern',
      };
    },
  });

  const generateTurns = (count, charsPerTurn = 200) => {
    const entries = [];
    for (let i = 1; i <= count; i++) {
      entries.push({
        id: `turn-${i}`,
        role: i % 2 === 1 ? 'user' : 'model',
        text: `Turn ${i}: ` + 'X'.repeat(charsPerTurn),
        timestamp: Date.now() + i * 1000,
        complete: true,
      });
    }
    return entries;
  };

  test('shouldCompact returns false when under minTurns (8) or minTokens (3000)', () => {
    const host = makeMockHostClient();
    const compactor = new ConversationCompactor(host, { minTurns: 8, minTokens: 3000, verbatimTurns: 6 });

    // 4 turns
    const fewTurns = generateTurns(4, 500);
    assert.equal(compactor.shouldCompact(fewTurns), false, 'Must not compact with only 4 turns');

    // 8 turns but short text (< 3000 tokens = ~12,000 chars)
    const shortTurns = generateTurns(8, 50);
    assert.equal(compactor.shouldCompact(shortTurns), false, 'Must not compact when tokens are under threshold');

    // 8 turns and long text (> 12,000 chars)
    const eligibleTurns = generateTurns(10, 1500);
    assert.equal(compactor.shouldCompact(eligibleTurns), true, 'Must compact when >= 8 turns and >= 3000 tokens');
  });

  test('shouldCompact returns true when promptTokens exceeds high context threshold', () => {
    const host = makeMockHostClient();
    const compactor = new ConversationCompactor(host, { minTurns: 8, minTokens: 3000, verbatimTurns: 6 });

    // 8 entries and high promptTokens (e.g. 25,000)
    const entries = generateTurns(8, 100);
    assert.equal(compactor.shouldCompact(entries, 25000), true, 'Must compact when promptTokens >= 24000');
    assert.equal(compactor.shouldCompact(entries, 5000), false, 'Must not compact when under threshold');
  });

  test('compacts older turns while preserving the last 6 turns verbatim', async () => {
    const host = makeMockHostClient({
      responseText: '- Working on payment integration\n- Completed stripe webhook validation',
    });
    const compactor = new ConversationCompactor(host, { minTurns: 8, minTokens: 3000, verbatimTurns: 6 });

    const entries = generateTurns(12, 1200); // 12 turns
    const result = await compactor.compact(entries, { force: true });

    assert.equal(result.compacted, true);
    assert.equal(result.verbatimEntries.length, 6, 'Must preserve exactly 6 verbatim turns');
    assert.equal(result.compactedCount, 6, 'Must have compacted 6 older turns (12 - 6 = 6)');
    assert.ok(result.summary?.includes('payment integration'));
    assert.ok(result.savedTokens > 0, 'Saved tokens must be positive');
    assert.ok(result.tokensAfter < result.tokensBefore, 'Tokens after must be lower than before');
  });

  test('cancelInFlight immediately aborts running small-model call', async () => {
    let callAborted = false;
    const host = {
      generateSmallModelText: async (options) => {
        return new Promise((resolve, reject) => {
          options.signal?.addEventListener('abort', () => {
            callAborted = true;
            reject(new Error('AbortError'));
          });
        });
      },
    };

    const compactor = new ConversationCompactor(host, { minTurns: 8, minTokens: 3000, verbatimTurns: 6 });
    const entries = generateTurns(10, 1500);

    const promise = compactor.compact(entries, { force: true });
    assert.equal(compactor.isCompacting(), true);

    // User speaks or alert arrives
    compactor.cancelInFlight();
    assert.equal(compactor.isCompacting(), false);

    const result = await promise;
    assert.equal(callAborted, true);
    assert.equal(result.compacted, false, 'Aborted compaction must report compacted: false');
    assert.equal(result.verbatimEntries.length, entries.length, 'Original entries must remain untouched');
  });

  test('survives small model generation failure gracefully', async () => {
    const host = makeMockHostClient({ throwError: true });
    const compactor = new ConversationCompactor(host, { minTurns: 8, minTokens: 3000, verbatimTurns: 6 });

    const entries = generateTurns(10, 1500);
    const result = await compactor.compact(entries, { force: true });

    assert.equal(result.compacted, false);
    assert.equal(result.verbatimEntries.length, entries.length);
  });
});
