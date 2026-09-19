const PRICING_SCHEDULE = {
  "gemini-3.8-live": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.8-live-extended-thinking": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  },
  "gemini-3.1-flash-live-preview": {
    inputTextPerMillion: 0.75,
    inputAudioPerMillion: 3,
    inputImagePerMillion: 1,
    outputTextPerMillion: 4.5,
    outputAudioPerMillion: 12,
    groundingSearchPerThousand: 14
  }
};
const DEFAULT_MODEL_PRICING = PRICING_SCHEDULE["gemini-3.8-live"];
function resolvePricing(model) {
  if (!model || typeof model !== "string") {
    return DEFAULT_MODEL_PRICING;
  }
  const clean = model.toLowerCase().replace(/^models\//, "").trim();
  if (PRICING_SCHEDULE[clean]) {
    return PRICING_SCHEDULE[clean];
  }
  if (clean.includes("thinking")) {
    return PRICING_SCHEDULE["gemini-3.8-live-extended-thinking"];
  }
  if (clean.includes("3.1") || clean.includes("flash")) {
    return PRICING_SCHEDULE["gemini-3.1-flash-live-preview"];
  }
  return DEFAULT_MODEL_PRICING;
}
function formatUsd(amount) {
  if (!amount || amount <= 0 || !Number.isFinite(amount)) {
    return "$0.0000";
  }
  if (amount < 1e-4) {
    const str = amount.toFixed(5);
    return `$${str.replace(/(\.[0-9]*[1-9])0+$/, "$1")}`;
  }
  return `$${amount.toFixed(4)}`;
}
function calculateLiveSessionCost(usage, model) {
  const pricing = resolvePricing(model);
  let inputText = usage.inputTextTokens ?? 0;
  let inputAudio = usage.inputAudioTokens ?? 0;
  let inputImage = usage.inputImageTokens ?? 0;
  let outputText = usage.outputTextTokens ?? 0;
  let outputAudio = usage.outputAudioTokens ?? 0;
  const thoughts = usage.thoughtsTokens ?? usage.thoughtsTokenCount ?? usage.thoughts_token_count ?? 0;
  const searchQueries = usage.searchQueriesCount ?? usage.search_queries_count ?? 0;
  const pDetails = usage.promptTokensDetails ?? usage.prompt_tokens_details;
  if (Array.isArray(pDetails) && pDetails.length > 0) {
    let pText = 0;
    let pAudio = 0;
    let pImage = 0;
    for (const d of pDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") pText += count;
      else if (mod === "AUDIO") pAudio += count;
      else if (mod === "IMAGE" || mod === "VIDEO") pImage += count;
    }
    if (pText > 0 || pAudio > 0 || pImage > 0) {
      inputText = pText;
      inputAudio = pAudio;
      inputImage = pImage;
    }
  } else if (!usage.inputTextTokens && !usage.inputAudioTokens && !usage.inputImageTokens) {
    const promptCount = usage.promptTokens ?? usage.promptTokenCount ?? usage.prompt_token_count ?? 0;
    inputText = promptCount;
  }
  const cDetails = usage.candidatesTokensDetails ?? usage.candidates_tokens_details;
  if (Array.isArray(cDetails) && cDetails.length > 0) {
    let cText = 0;
    let cAudio = 0;
    for (const d of cDetails) {
      const mod = (d.modality || "").toUpperCase();
      const count = Number(d.tokenCount ?? d.token_count) || 0;
      if (mod === "TEXT") cText += count;
      else if (mod === "AUDIO") cAudio += count;
    }
    if (cText > 0 || cAudio > 0) {
      outputText = cText;
      outputAudio = cAudio;
    }
  } else if (!usage.outputTextTokens && !usage.outputAudioTokens) {
    const candCount = usage.candidatesTokens ?? usage.candidatesTokenCount ?? usage.responseTokenCount ?? usage.candidates_token_count ?? usage.response_token_count ?? 0;
    outputText = candCount;
  }
  const totalOutputTextTokens = outputText + thoughts;
  const inputTextCost = inputText / 1e6 * pricing.inputTextPerMillion;
  const inputAudioCost = inputAudio / 1e6 * pricing.inputAudioPerMillion;
  const inputImageCost = inputImage / 1e6 * pricing.inputImagePerMillion;
  const inputCostTotal = inputTextCost + inputAudioCost + inputImageCost;
  const outputTextCost = totalOutputTextTokens / 1e6 * pricing.outputTextPerMillion;
  const outputAudioCost = outputAudio / 1e6 * pricing.outputAudioPerMillion;
  const outputCostTotal = outputTextCost + outputAudioCost;
  const groundingCost = searchQueries / 1e3 * pricing.groundingSearchPerThousand;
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
    currency: "USD",
    formatted: {
      total: formatUsd(totalCost),
      inputText: formatUsd(inputTextCost),
      inputAudio: formatUsd(inputAudioCost),
      outputText: formatUsd(outputTextCost),
      outputAudio: formatUsd(outputAudioCost),
      grounding: formatUsd(groundingCost)
    }
  };
}
class LiveCostTracker {
  model;
  usage;
  lastPromptTokens = 0;
  lastCandidatesTokens = 0;
  constructor(options = {}) {
    this.model = options.model || "gemini-3.8-live";
    this.usage = this.createEmptyUsage();
  }
  createEmptyUsage() {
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
      searchQueriesCount: 0
    };
  }
  setModel(model) {
    this.model = model;
  }
  recordUsage(metadata) {
    const rawPrompt = Number(metadata.promptTokenCount ?? metadata.prompt_token_count) || 0;
    const rawCandidates = Number(
      metadata.candidatesTokenCount ?? metadata.candidates_token_count ?? metadata.responseTokenCount ?? metadata.response_token_count
    ) || 0;
    const rawThoughts = Number(metadata.thoughtsTokenCount ?? metadata.thoughts_token_count) || 0;
    const rawTotal = Number(metadata.totalTokenCount ?? metadata.total_token_count) || rawPrompt + rawCandidates;
    const searchCount = Number(metadata.searchQueriesCount ?? metadata.search_queries_count) || 0;
    const isCumulative = rawPrompt >= this.lastPromptTokens && rawCandidates >= this.lastCandidatesTokens && (rawPrompt > 0 || rawCandidates > 0);
    let currentInputText = 0;
    let currentInputAudio = 0;
    let currentInputImage = 0;
    let currentOutputText = 0;
    let currentOutputAudio = 0;
    const promptDetails = metadata.promptTokensDetails ?? metadata.prompt_tokens_details;
    if (Array.isArray(promptDetails)) {
      for (const d of promptDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentInputText += c;
        else if (m === "AUDIO") currentInputAudio += c;
        else if (m === "IMAGE" || m === "VIDEO") currentInputImage += c;
      }
    } else {
      currentInputText = rawPrompt;
    }
    const candidatesDetails = metadata.candidatesTokensDetails ?? metadata.candidates_tokens_details;
    if (Array.isArray(candidatesDetails)) {
      for (const d of candidatesDetails) {
        const m = (d.modality || "").toUpperCase();
        const c = Number(d.tokenCount ?? d.token_count) || 0;
        if (m === "TEXT") currentOutputText += c;
        else if (m === "AUDIO") currentOutputAudio += c;
      }
    } else {
      currentOutputText = rawCandidates;
    }
    if (isCumulative) {
      this.usage.promptTokens = rawPrompt;
      this.usage.candidatesTokens = rawCandidates;
      this.usage.thoughtsTokens = rawThoughts;
      this.usage.totalTokens = rawTotal;
      this.usage.inputTextTokens = currentInputText;
      this.usage.inputAudioTokens = currentInputAudio;
      this.usage.inputImageTokens = currentInputImage;
      this.usage.outputTextTokens = currentOutputText;
      this.usage.outputAudioTokens = currentOutputAudio;
      this.usage.searchQueriesCount = Math.max(this.usage.searchQueriesCount, searchCount);
    } else {
      this.usage.promptTokens += rawPrompt;
      this.usage.candidatesTokens += rawCandidates;
      this.usage.thoughtsTokens += rawThoughts;
      this.usage.totalTokens += rawTotal;
      this.usage.inputTextTokens += currentInputText;
      this.usage.inputAudioTokens += currentInputAudio;
      this.usage.inputImageTokens += currentInputImage;
      this.usage.outputTextTokens += currentOutputText;
      this.usage.outputAudioTokens += currentOutputAudio;
      this.usage.searchQueriesCount += searchCount;
    }
    this.lastPromptTokens = this.usage.promptTokens;
    this.lastCandidatesTokens = this.usage.candidatesTokens;
    if (metadata.promptTokensDetails) {
      this.usage.promptTokensDetails = metadata.promptTokensDetails;
    }
    if (metadata.candidatesTokensDetails) {
      this.usage.candidatesTokensDetails = metadata.candidatesTokensDetails;
    }
    const cost = calculateLiveSessionCost(this.usage, this.model);
    return {
      usage: { ...this.usage },
      cost
    };
  }
  getSnapshot() {
    return {
      usage: { ...this.usage },
      cost: calculateLiveSessionCost(this.usage, this.model)
    };
  }
  reset() {
    this.usage = this.createEmptyUsage();
    this.lastPromptTokens = 0;
    this.lastCandidatesTokens = 0;
  }
}
export {
  DEFAULT_MODEL_PRICING,
  LiveCostTracker,
  PRICING_SCHEDULE,
  calculateLiveSessionCost,
  formatUsd,
  resolvePricing
};
