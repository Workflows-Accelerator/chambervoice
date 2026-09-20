export interface ModelPricing {
  inputTextPerMillion: number;
  inputAudioPerMillion: number;
  inputImagePerMillion: number;
  outputTextPerMillion: number;
  outputAudioPerMillion: number;
  groundingSearchPerThousand: number;
}

export const PRICING_SCHEDULE: Record<string, ModelPricing> = {
  'gemini-3.8-live': {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3.00,
    inputImagePerMillion: 1.00,
    outputTextPerMillion: 4.50,
    outputAudioPerMillion: 12.00,
    groundingSearchPerThousand: 14.00,
  },
  'gemini-3.8-live-extended-thinking': {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3.00,
    inputImagePerMillion: 1.00,
    outputTextPerMillion: 4.50,
    outputAudioPerMillion: 12.00,
    groundingSearchPerThousand: 14.00,
  },
  'gemini-3.1-flash-live-preview': {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3.00,
    inputImagePerMillion: 1.00,
    outputTextPerMillion: 4.50,
    outputAudioPerMillion: 12.00,
    groundingSearchPerThousand: 14.00,
  },
};

export const DEFAULT_MODEL_PRICING = PRICING_SCHEDULE['gemini-3.8-live'];

export function resolvePricing(model?: string): ModelPricing {
  if (!model || typeof model !== 'string') {
    return DEFAULT_MODEL_PRICING;
  }
  const clean = model.toLowerCase().replace(/^models\//, '').trim();
  if (PRICING_SCHEDULE[clean]) {
    return PRICING_SCHEDULE[clean];
  }
  if (clean.includes('thinking')) {
    return PRICING_SCHEDULE['gemini-3.8-live-extended-thinking'];
  }
  if (clean.includes('3.1') || clean.includes('flash')) {
    return PRICING_SCHEDULE['gemini-3.1-flash-live-preview'];
  }
  return DEFAULT_MODEL_PRICING;
}

export interface ModalityDetail {
  modality: string;
  tokenCount: number;
}

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  responseTokenCount?: number;
  totalTokenCount?: number;
  thoughtsTokenCount?: number;
  promptTokensDetails?: ModalityDetail[];
  candidatesTokensDetails?: ModalityDetail[];
  searchQueriesCount?: number;
}

export interface SessionUsage {
  promptTokens: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  totalTokens: number;
  inputTextTokens: number;
  inputAudioTokens: number;
  inputImageTokens: number;
  outputTextTokens: number;
  outputAudioTokens: number;
  searchQueriesCount: number;
  promptTokensDetails?: ModalityDetail[];
  candidatesTokensDetails?: ModalityDetail[];
}

export interface CostBreakdown {
  inputTextCost: number;
  inputAudioCost: number;
  inputImageCost: number;
  inputCostTotal: number;
  outputTextCost: number;
  outputAudioCost: number;
  outputCostTotal: number;
  groundingCost: number;
  totalCost: number;
  currency: 'USD';
  formatted: {
    total: string;
    inputText: string;
    inputAudio: string;
    outputText: string;
    outputAudio: string;
    grounding: string;
  };
}

export function formatUsd(amount: number): string {
  if (!amount || amount <= 0 || !Number.isFinite(amount)) {
    return '$0.0000';
  }
  if (amount < 0.0001) {
    // For very small fractions (e.g. 0.00004), display up to 5 decimals
    const str = amount.toFixed(5);
    return `$${str.replace(/(\.[0-9]*[1-9])0+$/, '$1')}`;
  }
  return `$${amount.toFixed(4)}`;
}

export function calculateLiveSessionCost(
  usage: Partial<SessionUsage> & Partial<GeminiUsageMetadata>,
  model?: string,
): CostBreakdown {
  const pricing = resolvePricing(model);

  let inputText = usage.inputTextTokens ?? 0;
  let inputAudio = usage.inputAudioTokens ?? 0;
  let inputImage = usage.inputImageTokens ?? 0;
  let outputText = usage.outputTextTokens ?? 0;
  let outputAudio = usage.outputAudioTokens ?? 0;
  const thoughts =
    usage.thoughtsTokens ??
    usage.thoughtsTokenCount ??
    (usage as any).thoughts_token_count ??
    0;
  const searchQueries =
    usage.searchQueriesCount ?? (usage as any).search_queries_count ?? 0;

  // Extract from promptTokensDetails if available
  const pDetails =
    usage.promptTokensDetails ?? (usage as any).prompt_tokens_details;
  if (Array.isArray(pDetails) && pDetails.length > 0) {
    let pText = 0;
    let pAudio = 0;
    let pImage = 0;
    for (const d of pDetails) {
      const mod = (d.modality || '').toUpperCase();
      const count = Number(d.tokenCount ?? (d as any).token_count) || 0;
      if (mod === 'TEXT') pText += count;
      else if (mod === 'AUDIO') pAudio += count;
      else if (mod === 'IMAGE' || mod === 'VIDEO') pImage += count;
    }
    if (pText > 0 || pAudio > 0 || pImage > 0) {
      inputText = pText;
      inputAudio = pAudio;
      inputImage = pImage;
    }
  } else if (!usage.inputTextTokens && !usage.inputAudioTokens && !usage.inputImageTokens) {
    const promptCount =
      usage.promptTokens ??
      usage.promptTokenCount ??
      (usage as any).prompt_token_count ??
      0;
    // In absence of modality breakdown, treat flat prompt as input text
    inputText = promptCount;
  }

  // Extract from candidatesTokensDetails if available
  const cDetails =
    usage.candidatesTokensDetails ?? (usage as any).candidates_tokens_details;
  if (Array.isArray(cDetails) && cDetails.length > 0) {
    let cText = 0;
    let cAudio = 0;
    for (const d of cDetails) {
      const mod = (d.modality || '').toUpperCase();
      const count = Number(d.tokenCount ?? (d as any).token_count) || 0;
      if (mod === 'TEXT') cText += count;
      else if (mod === 'AUDIO') cAudio += count;
    }
    if (cText > 0 || cAudio > 0) {
      outputText = cText;
      outputAudio = cAudio;
    }
  } else if (!usage.outputTextTokens && !usage.outputAudioTokens) {
    const candCount =
      usage.candidatesTokens ??
      usage.candidatesTokenCount ??
      usage.responseTokenCount ??
      (usage as any).candidates_token_count ??
      (usage as any).response_token_count ??
      0;
    const isLiveAudio = !model || model.toLowerCase().includes('live');
    if (isLiveAudio) {
      outputAudio = candCount;
    } else {
      outputText = candCount;
    }
  }

  // Thoughts tokens are billed as output text
  const totalOutputTextTokens = outputText + thoughts;

  const inputTextCost = (inputText / 1_000_000) * pricing.inputTextPerMillion;
  const inputAudioCost = (inputAudio / 1_000_000) * pricing.inputAudioPerMillion;
  const inputImageCost = (inputImage / 1_000_000) * pricing.inputImagePerMillion;
  const inputCostTotal = inputTextCost + inputAudioCost + inputImageCost;

  const outputTextCost = (totalOutputTextTokens / 1_000_000) * pricing.outputTextPerMillion;
  const outputAudioCost = (outputAudio / 1_000_000) * pricing.outputAudioPerMillion;
  const outputCostTotal = outputTextCost + outputAudioCost;

  const groundingCost = (searchQueries / 1_000) * pricing.groundingSearchPerThousand;
  const totalCost = inputCostTotal + outputCostTotal + groundingCost;

  return {
    inputTextCost,
    inputAudioCost,
    inputImageCost,
    inputCostTotal,
    outputTextCost,
    outputAudioCost,
    outputCostTotal,
    groundingCost,
    totalCost,
    currency: 'USD',
    formatted: {
      total: formatUsd(totalCost),
      inputText: formatUsd(inputTextCost),
      inputAudio: formatUsd(inputAudioCost),
      outputText: formatUsd(outputTextCost),
      outputAudio: formatUsd(outputAudioCost),
      grounding: formatUsd(groundingCost),
    },
  };
}

export class LiveCostTracker {
  private model: string;
  private usage: SessionUsage;
  private lastPromptTokens = 0;
  private lastCandidatesTokens = 0;

  constructor(options: { model?: string } = {}) {
    this.model = options.model || 'gemini-3.8-live';
    this.usage = this.createEmptyUsage();
  }

  private createEmptyUsage(): SessionUsage {
    return {
      promptTokens: 0,
      candidatesTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      inputTextTokens: 0,
      inputAudioTokens: 0,
      inputImageTokens: 0,
      outputTextTokens: 0,
      outputAudioTokens: 0,
      searchQueriesCount: 0,
    };
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public recordUsage(metadata: GeminiUsageMetadata & Record<string, any>): { usage: SessionUsage; cost: CostBreakdown } {
    const rawPrompt =
      Number(metadata.promptTokenCount ?? metadata.prompt_token_count) || 0;
    const rawCandidates =
      Number(
        metadata.candidatesTokenCount ??
        metadata.candidates_token_count ??
        metadata.responseTokenCount ??
        metadata.response_token_count
      ) || 0;
    const rawThoughts =
      Number(metadata.thoughtsTokenCount ?? metadata.thoughts_token_count) || 0;
    const rawTotal =
      Number(metadata.totalTokenCount ?? metadata.total_token_count) ||
      (rawPrompt + rawCandidates);
    const searchCount =
      Number(metadata.searchQueriesCount ?? metadata.search_queries_count) || 0;

    const isLiveAudio = !this.model || this.model.toLowerCase().includes('live');

    let currentInputText = 0;
    let currentInputAudio = 0;
    let currentInputImage = 0;
    let currentOutputText = 0;
    let currentOutputAudio = 0;

    const promptDetails =
      metadata.promptTokensDetails ?? metadata.prompt_tokens_details;
    if (Array.isArray(promptDetails) && promptDetails.length > 0) {
      for (const d of promptDetails) {
        const m = (d.modality || '').toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === 'TEXT') currentInputText += c;
        else if (m === 'AUDIO') currentInputAudio += c;
        else if (m === 'IMAGE' || m === 'VIDEO') currentInputImage += c;
      }
    } else {
      currentInputText = rawPrompt;
    }

    const candidatesDetails =
      metadata.candidatesTokensDetails ?? metadata.candidates_tokens_details;
    if (Array.isArray(candidatesDetails) && candidatesDetails.length > 0) {
      for (const d of candidatesDetails) {
        const m = (d.modality || '').toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === 'TEXT') currentOutputText += c;
        else if (m === 'AUDIO') currentOutputAudio += c;
      }
    } else {
      if (isLiveAudio) {
        currentOutputAudio = rawCandidates;
      } else {
        currentOutputText = rawCandidates;
      }
    }

    // In Gemini Live, promptTokenCount represents the instantaneous context window
    // (conversation history + system prompt + tools). It is never compounded additively.
    this.usage.promptTokens = rawPrompt;
    this.usage.inputTextTokens = currentInputText;
    this.usage.inputAudioTokens = currentInputAudio;
    this.usage.inputImageTokens = currentInputImage;

    // For candidates, detect if incoming frame is cumulative or a new turn delta
    const isCumulativeCandidates =
      rawCandidates >= this.lastCandidatesTokens &&
      (rawCandidates > 0 || this.lastCandidatesTokens === 0);

    if (isCumulativeCandidates) {
      this.usage.candidatesTokens = rawCandidates;
      this.usage.outputTextTokens = currentOutputText;
      this.usage.outputAudioTokens = currentOutputAudio;
      this.lastCandidatesTokens = rawCandidates;
    } else {
      // New turn reporting turn-specific candidate tokens
      this.usage.candidatesTokens += rawCandidates;
      this.usage.outputTextTokens += currentOutputText;
      this.usage.outputAudioTokens += currentOutputAudio;
      this.lastCandidatesTokens = this.usage.candidatesTokens;
    }

    this.usage.thoughtsTokens = Math.max(this.usage.thoughtsTokens, rawThoughts);
    this.usage.totalTokens = this.usage.promptTokens + this.usage.candidatesTokens;
    this.usage.searchQueriesCount = Math.max(this.usage.searchQueriesCount, searchCount);

    this.lastPromptTokens = rawPrompt;

    if (metadata.promptTokensDetails) {
      this.usage.promptTokensDetails = metadata.promptTokensDetails;
    }
    if (metadata.candidatesTokensDetails) {
      this.usage.candidatesTokensDetails = metadata.candidatesTokensDetails;
    }

    const cost = calculateLiveSessionCost(this.usage, this.model);
    return {
      usage: { ...this.usage },
      cost,
    };
  }

  public getSnapshot(): { usage: SessionUsage; cost: CostBreakdown } {
    return {
      usage: { ...this.usage },
      cost: calculateLiveSessionCost(this.usage, this.model),
    };
  }

  public reset(): void {
    this.usage = this.createEmptyUsage();
    this.lastPromptTokens = 0;
    this.lastCandidatesTokens = 0;
  }
}
