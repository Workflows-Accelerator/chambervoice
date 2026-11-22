import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './helpers/load.js';

const {
  PRICING_SCHEDULE,
  calculateLiveSessionCost,
  LiveCostTracker,
  formatUsd,
} = await loadSource('service/cost.ts');

describe('Gemini Live Pricing & Cost Engine', () => {
  describe('Pricing schedule rates', () => {
    test('gemini-3.8-live rates match specification', () => {
      const pricing = PRICING_SCHEDULE['gemini-3.8-live'];
      assert.ok(pricing, 'Pricing schedule for gemini-3.8-live must exist');
      assert.equal(pricing.inputTextPerMillion, 0.75);
      assert.equal(pricing.inputAudioPerMillion, 3.00);
      assert.equal(pricing.inputImagePerMillion, 1.00);
      assert.equal(pricing.outputTextPerMillion, 4.50);
      assert.equal(pricing.outputAudioPerMillion, 12.00);
      assert.equal(pricing.groundingSearchPerThousand, 14.00);
    });

    test('gemini-3.8-live-extended-thinking and gemini-3.1-flash-live-preview exist', () => {
      const thinking = PRICING_SCHEDULE['gemini-3.8-live-extended-thinking'];
      assert.ok(thinking, 'Pricing schedule for extended thinking must exist');
      assert.equal(thinking.inputTextPerMillion, 0.75);
      assert.equal(thinking.outputTextPerMillion, 4.50);

      const flash = PRICING_SCHEDULE['gemini-3.1-flash-live-preview'];
      assert.ok(flash, 'Pricing schedule for 3.1 flash live preview must exist');
      assert.equal(flash.inputTextPerMillion, 0.75);
      assert.equal(flash.outputAudioPerMillion, 12.00);
    });
  });

  describe('calculateLiveSessionCost per modality', () => {
    test('computes exact cost for 1M text input tokens ($0.75)', () => {
      const cost = calculateLiveSessionCost({
        inputTextTokens: 1_000_000,
      });
      assert.equal(cost.inputTextCost, 0.75);
      assert.equal(cost.totalCost, 0.75);
      assert.equal(cost.formatted.total, '$0.7500');
    });

    test('computes exact cost for 1M audio input tokens ($3.00)', () => {
      const cost = calculateLiveSessionCost({
        inputAudioTokens: 1_000_000,
      });
      assert.equal(cost.inputAudioCost, 3.00);
      assert.equal(cost.totalCost, 3.00);
      assert.equal(cost.formatted.total, '$3.0000');
    });

    test('computes exact cost for 1M image/video input tokens ($1.00)', () => {
      const cost = calculateLiveSessionCost({
        inputImageTokens: 1_000_000,
      });
      assert.equal(cost.inputImageCost, 1.00);
      assert.equal(cost.totalCost, 1.00);
    });

    test('computes exact cost for 1M output text tokens including thoughts ($4.50)', () => {
      const cost = calculateLiveSessionCost({
        outputTextTokens: 500_000,
        thoughtsTokens: 500_000,
      });
      assert.equal(cost.outputTextCost, 4.50);
      assert.equal(cost.totalCost, 4.50);
    });

    test('computes exact cost for 1M output audio tokens ($12.00)', () => {
      const cost = calculateLiveSessionCost({
        outputAudioTokens: 1_000_000,
      });
      assert.equal(cost.outputAudioCost, 12.00);
      assert.equal(cost.totalCost, 12.00);
      assert.equal(cost.formatted.total, '$12.0000');
    });

    test('computes grounding search requests ($14.00 per 1k requests after threshold)', () => {
      const cost = calculateLiveSessionCost({
        searchQueriesCount: 1_000,
      });
      assert.equal(cost.groundingCost, 14.00);
    });

    test('parses promptTokensDetails and candidatesTokensDetails arrays', () => {
      const cost = calculateLiveSessionCost({
        promptTokensDetails: [
          { modality: 'TEXT', tokenCount: 100_000 },
          { modality: 'AUDIO', tokenCount: 200_000 },
        ],
        candidatesTokensDetails: [
          { modality: 'TEXT', tokenCount: 50_000 },
          { modality: 'AUDIO', tokenCount: 100_000 },
        ],
      });

      // 100k text in = 0.075, 200k audio in = 0.60
      // 50k text out = 0.225, 100k audio out = 1.20
      // total = 0.075 + 0.60 + 0.225 + 1.20 = 2.10
      assert.equal(Math.round(cost.inputTextCost * 1000) / 1000, 0.075);
      assert.equal(Math.round(cost.inputAudioCost * 1000) / 1000, 0.60);
      assert.equal(Math.round(cost.outputTextCost * 1000) / 1000, 0.225);
      assert.equal(Math.round(cost.outputAudioCost * 1000) / 1000, 1.20);
      assert.equal(Math.round(cost.totalCost * 1000) / 1000, 2.10);
      assert.equal(cost.formatted.total, '$2.1000');
    });

    test('normalizes models with models/ prefix or variants', () => {
      const cost1 = calculateLiveSessionCost({ inputTextTokens: 1_000_000 }, 'models/gemini-3.8-live');
      assert.equal(cost1.totalCost, 0.75);

      const cost2 = calculateLiveSessionCost({ inputTextTokens: 1_000_000 }, 'gemini-3.8-live-extended-thinking');
      assert.equal(cost2.totalCost, 0.75);

      const cost3 = calculateLiveSessionCost({ outputAudioTokens: 1_000_000 }, 'models/gemini-3.1-flash-live-preview');
      assert.equal(cost3.totalCost, 12.00);
    });

    test('handles zero tokens and missing fields safely', () => {
      const cost = calculateLiveSessionCost({});
      assert.equal(cost.totalCost, 0);
      assert.equal(cost.inputTextCost, 0);
      assert.equal(cost.inputAudioCost, 0);
      assert.equal(cost.outputTextCost, 0);
      assert.equal(cost.outputAudioCost, 0);
      assert.equal(cost.formatted.total, '$0.0000');
    });
  });

  describe('formatUsd helper', () => {
    test('formats zero as $0.0000', () => {
      assert.equal(formatUsd(0), '$0.0000');
    });

    test('formats small fractions with 4 decimals', () => {
      assert.equal(formatUsd(0.00125), '$0.0013');
    });

    test('formats micro amounts without rounding to 0 if non-zero', () => {
      assert.equal(formatUsd(0.00004), '$0.00004');
    });

    test('formats dollar amounts cleanly', () => {
      assert.equal(formatUsd(1.2345), '$1.2345');
    });
  });

  describe('LiveCostTracker', () => {
    test('accumulates incremental and cumulative Gemini usage frames', () => {
      const tracker = new LiveCostTracker({ model: 'gemini-3.8-live' });

      // Frame 1: First turn
      const update1 = tracker.recordUsage({
        promptTokenCount: 500,
        candidatesTokenCount: 150,
        totalTokenCount: 650,
        promptTokensDetails: [
          { modality: 'TEXT', tokenCount: 200 },
          { modality: 'AUDIO', tokenCount: 300 },
        ],
        candidatesTokensDetails: [
          { modality: 'TEXT', tokenCount: 50 },
          { modality: 'AUDIO', tokenCount: 100 },
        ],
      });

      assert.equal(update1.usage.promptTokens, 500);
      assert.equal(update1.usage.candidatesTokens, 150);
      assert.equal(update1.usage.inputTextTokens, 200);
      assert.equal(update1.usage.inputAudioTokens, 300);
      assert.equal(update1.usage.outputTextTokens, 50);
      assert.equal(update1.usage.outputAudioTokens, 100);
      assert.ok(update1.cost.totalCost > 0);

      // Frame 2: Cumulative frame from Gemini
      const update2 = tracker.recordUsage({
        promptTokenCount: 1000,
        candidatesTokenCount: 350,
        totalTokenCount: 1350,
        promptTokensDetails: [
          { modality: 'TEXT', tokenCount: 400 },
          { modality: 'AUDIO', tokenCount: 600 },
        ],
        candidatesTokensDetails: [
          { modality: 'TEXT', tokenCount: 100 },
          { modality: 'AUDIO', tokenCount: 250 },
        ],
      });

      assert.equal(update2.usage.promptTokens, 1000);
      assert.equal(update2.usage.candidatesTokens, 350);
      assert.equal(update2.usage.inputTextTokens, 400);
      assert.equal(update2.usage.inputAudioTokens, 600);
      assert.equal(update2.usage.outputTextTokens, 100);
      assert.equal(update2.usage.outputAudioTokens, 250);
      assert.ok(update2.cost.totalCost > update1.cost.totalCost);

      // Reset clears state
      tracker.reset();
      const resetState = tracker.getSnapshot();
      assert.equal(resetState.usage.totalTokens, 0);
      assert.equal(resetState.cost.totalCost, 0);
    });

    test('handles fallback when modality details are missing and defaults to audio for live models', () => {
      const tracker = new LiveCostTracker({ model: 'gemini-3.8-live' });
      const snap = tracker.recordUsage({
        promptTokenCount: 1000,
        candidatesTokenCount: 500,
      });

      assert.equal(snap.usage.promptTokens, 1000);
      assert.equal(snap.usage.candidatesTokens, 500);
      assert.equal(snap.usage.outputAudioTokens, 500, 'For gemini-3.8-live, missing candidates details must default to output audio');
      assert.equal(snap.usage.outputTextTokens, 0);
      assert.equal(snap.usage.totalTokens, 1500);
      assert.ok(snap.cost.totalCost > 0);
      assert.equal(snap.cost.outputAudioCost, (500 / 1_000_000) * 12.0);
    });

    test('prevents prompt compounding latch when candidate tokens drop on subsequent turns', () => {
      const tracker = new LiveCostTracker({ model: 'gemini-3.8-live' });

      // Turn 1: Initial context ~4,500 tokens, model speaks 200 tokens
      const turn1 = tracker.recordUsage({
        promptTokenCount: 4500,
        candidatesTokenCount: 200,
      });
      assert.equal(turn1.usage.promptTokens, 4500);
      assert.equal(turn1.usage.candidatesTokens, 200);

      // Turn 2: Context grew slightly to 5,000, but model gives short 40-token response
      const turn2 = tracker.recordUsage({
        promptTokenCount: 5000,
        candidatesTokenCount: 40,
      });

      // Context should NOT compound 4500 + 5000 = 9500! Context is 5000 tokens.
      assert.equal(turn2.usage.promptTokens, 5000, 'Prompt context must reflect current context size, not compounded sum');
      // Total candidates across turns should accumulate: 200 + 40 = 240
      assert.equal(turn2.usage.candidatesTokens, 240, 'Candidate tokens should accumulate across turns');

      // Turn 3: Context is 5,500, model speaks 60 tokens
      const turn3 = tracker.recordUsage({
        promptTokenCount: 5500,
        candidatesTokenCount: 60,
      });
      assert.equal(turn3.usage.promptTokens, 5500, 'Prompt context must be 5500, not 15000');
      assert.equal(turn3.usage.candidatesTokens, 300, 'Candidate tokens should be 200 + 40 + 60 = 300');
    });

    test('parses protobuf snake_case usage metadata fields correctly', () => {
      const tracker = new LiveCostTracker({ model: 'gemini-3.8-live' });
      const snap = tracker.recordUsage({
        prompt_token_count: 800,
        candidates_token_count: 240,
        total_token_count: 1040,
        thoughts_token_count: 40,
        prompt_tokens_details: [
          { modality: 'AUDIO', token_count: 700 },
          { modality: 'TEXT', token_count: 100 },
        ],
        candidates_tokens_details: [
          { modality: 'AUDIO', token_count: 200 },
          { modality: 'TEXT', token_count: 40 },
        ],
      });

      assert.equal(snap.usage.promptTokens, 800);
      assert.equal(snap.usage.candidatesTokens, 240);
      assert.equal(snap.usage.thoughtsTokens, 40);
      assert.equal(snap.usage.totalTokens, 1040);
      assert.equal(snap.usage.inputAudioTokens, 700);
      assert.equal(snap.usage.inputTextTokens, 100);
      assert.equal(snap.usage.outputAudioTokens, 200);
      assert.equal(snap.usage.outputTextTokens, 40);
      assert.ok(snap.cost.totalCost > 0);
    });
  });
});
