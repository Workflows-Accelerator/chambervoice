/**
 * The composed call provider: speech in, model, speech out.
 *
 * It implements the frozen `CallProvider` contract from `../types.ts` with
 * the same events and methods the realtime adapters use, so the service does
 * not branch on provider shape. What differs is underneath:
 *
 *   mic → Fish realtime ASR → chat completions with tools → Fish live TTS → panel
 *
 * The state machine is small: `closed → connecting → ready`, `degraded` when
 * a sub-provider reports a recoverable failure. A call is one ASR socket for
 * its lifetime; each assistant turn opens one TTS socket and makes one or more
 * chat requests (a tool call ends one request and starts the next).
 *
 * Four invariants hold every other rule in this file:
 *
 *   1. Every request carries exactly one system message built from
 *      `instructions` and `compactedContext`, and a history bounded by
 *      messages and characters. A composed call is not a bare chat completion.
 *   2. `history` is always a valid chat transcript. An assistant message that
 *      announces tool calls is written only together with one `tool` message
 *      per call id, in the same synchronous step, so no cancellation can leave
 *      a pair half-written — the failure that used to 400 every later request.
 *   3. History stays alternating: a user message is always answered by exactly
 *      one assistant message, including when the turn was cancelled.
 *   4. One utterance is answered once. The ASR utterance id, not its text,
 *      decides whether an eager turn and a late `committed` frame are the same
 *      words.
 *
 * Barge-in is inferred, not delivered. Fish gives `user_turn_taken`, which this
 * adapter treats as the interruption signal while the agent is audible; on that
 * signal it bumps the playout generation, drops the queued text, aborts the
 * chat request, stops synthesis, and clears `agent_speaking`.
 *
 * What this adapter cannot do, and therefore does not claim:
 *   - an interruption latency: Fish publishes none and it is not measured;
 *   - stop playback from the last sample: the panel owns playback and the
 *     contract has no "played to the end" callback. `agent_speaking` therefore
 *     outlives synthesis by an estimate of the queued audio's playout time
 *     (bytes ÷ output rate), which is closer to the truth than clearing when
 *     the server drains, and still only an estimate;
 *   - duck the model's own voice acoustically; Fish only classifies turns.
 */
import { capabilitiesFor, type ProviderDeps } from '../registry.js';
import {
  CallProviderError,
  type CallConfig,
  type CallEvents,
  type CallProvider,
  type CallTurnDetection,
  type CallUsage,
} from '../types.js';
import { assertEndpoint, redactMessage } from './endpoint.js';
import {
  createLlmEngine,
  usageOfError,
  type LlmEngine,
  type LlmEngineFactory,
  type LlmMessage,
  type LlmToolCall,
  type LlmTurn,
  type LlmTurnResult,
} from './llm.js';
import { createSttEngine, type SttEngine, type SttEngineFactory, type SttEvent, type SttState } from './stt.js';
import { createTtsEngine, type TtsEngine, type TtsEngineFactory, type TtsEvent } from './tts.js';

/**
 * Extra seams for a proof harness. Every field is optional, so this is
 * structurally a `ProviderDeps`: the registry may pass its own object.
 */
export interface ComposedProviderDeps extends ProviderDeps {
  createStt?: SttEngineFactory;
  createLlm?: LlmEngineFactory;
  createTts?: TtsEngineFactory;
  /** How long a tool result may take before the turn is closed; 30 s by default. */
  toolTimeoutMs?: number;
}

/** Clause flush: send a partial clause after this long without punctuation. */
const CLAUSE_FLUSH_MS = 400;
/** Hard flush: never let the assembler hold more than this many characters. */
const SENTENCE_MAX_CHARS = 180;
/** A tool result that never arrives must not hold the turn open for the call. */
const TOOL_RESULT_TIMEOUT_MS = 30_000;
/** Requests one turn may make before it is closed instead of looping. */
const MAX_TOOL_ROUNDS = 4;
/** Bound on the replayed conversation, so prompt cost cannot grow with the call. */
const HISTORY_MAX_MESSAGES = 24;
const HISTORY_MAX_CHARS = 6_000;
/** How many answered utterances are remembered for deduplication. */
const ANSWERED_UTTERANCE_MEMORY = 64;
/** Announcements held while a turn answers; the oldest goes first. */
const QUEUED_ANNOUNCEMENT_LIMIT = 8;
/**
 * How long `tts.startTurn` may take before the turn ends without audio.
 *
 * A socket that never opens is not a slow socket; without this bound the turn
 * never reaches `finishTurn`, so it never emits `turnComplete` or `usage` and
 * the panel's bubble streams forever.
 */
const SYNTHESIS_OPEN_TIMEOUT_MS = 5_000;
/**
 * How long a `finalize` commit may take before the frame is reported as
 * unsupported. `finalize` is UNVERIFIED on Fish's wire (see `stt.ts`), so the
 * silence has to become an error instead of a dead turn.
 */
const FINALIZE_ACK_TIMEOUT_MS = 1_500;
/** Speech energy that counts as talk, matching the batch recognizer's gate. */
const VAD_THRESHOLD = 350;
/** Silence that ends a turn in a client-detected mode. */
const VAD_SILENCE_MS = 700;
/**
 * List prices, R3 §2.4, used for a running estimate only.
 *
 * The composition of the number they feed is documented at `usageSnapshot`,
 * which is the function that spends them.
 */
const ASR_USD_PER_SECOND = 0.36 / 3600;
const TTS_USD_PER_BYTE = 15 / 1_000_000;

/**
 * One assistant turn. It spans one or more chat requests (a tool call ends one
 * request and starts the next) but is a single turn id and a single transcript
 * bubble on the panel.
 */
interface AssistantTurn {
  id: string;
  /** Playout generation this turn's audio belongs to. */
  generation: number;
  /** Started from `eager_end_of_turn`; its words may still be corrected. */
  provisional: boolean;
  /** The recognised utterance this turn answers, when the ASR numbered one. */
  utteranceId: number | null;
  /** The panel's id for the user's line, so a duplicate frame seals the same bubble. */
  userTurnId: string;
  userText: string;
  userMessageCommitted: boolean;
  /** Text of the request currently streaming; reset between tool rounds. */
  text: string;
  /** Sentence assembler buffer for the current clause. */
  buffer: string;
  flushTimer: NodeJS.Timeout | null;
  /** The synthesis socket for this turn accepts text. */
  synthesisOpen: boolean;
  /** `startTurn` is in flight; text sent now is queued by the engine. */
  synthesisPending: boolean;
  /** Bound on `synthesisPending`: a socket that never opens must not hang the turn. */
  synthesisTimer: NodeJS.Timeout | null;
  llm: LlmTurn | null;
  toolCalls: LlmToolCall[];
  toolResults: Map<string, Record<string, unknown>>;
  toolTimer: NodeJS.Timeout | null;
  awaitingTool: boolean;
  toolRounds: number;
  /** Assistant text announced with the pending calls, held out of history. */
  pendingToolText: string | null;
  /** `turn_resumed`: the answer is void, the words are not. */
  paused: boolean;
  /** Audio handed to the panel for this turn, for the playout estimate. */
  audioBytes: number;
  firstAudioAt: number | null;
  playoutTimer: NodeJS.Timeout | null;
  /** The assistant transcript for this turn id has been sealed. */
  sealed: boolean;
  /** This turn's assistant message is already in `history`. */
  assistantCommitted: boolean;
  closed: boolean;
}

interface UsageCounters {
  asrSeconds: number;
  ttsBytes: number;
  promptTokens: number;
  completionTokens: number;
}

export function createComposedProvider(config: CallConfig, deps: ComposedProviderDeps = {}): CallProvider {
  // The frozen `CallCapabilities.interruptionSignal` union has no `inferred`
  // member, so the honest available value is `asr-turn-taken`: that is where
  // the signal comes from. `nativeInterruption` is false and the latency is
  // null because Fish publishes neither a server interruption event nor a
  // measured latency for this path.
  const capabilities = capabilitiesFor('composed');
  const log = deps.log;
  const toolTimeoutMs = deps.toolTimeoutMs ?? TOOL_RESULT_TIMEOUT_MS;

  let currentConfig: CallConfig = config;
  let state: 'closed' | 'connecting' | 'ready' | 'degraded' = 'closed';
  let stt: SttEngine | null = null;
  let llm: LlmEngine | null = null;
  let tts: TtsEngine | null = null;
  let closing = false;
  let connectedAt = 0;

  /** Playback generation. Bumped on every new assistant turn and on barge-in. */
  let generation = 0;
  let turnCounter = 0;
  let userTurnCounter = 0;
  let turn: AssistantTurn | null = null;
  let agentSpeaking = false;
  /** The recognizer's own state; `sendAudio` depends on this, not on `state`. */
  let sttState: SttState = 'closed';
  /** The turn whose audio outlives its `turnComplete`, so `interrupted` can name it. */
  let speakingTurnId: string | null = null;

  const history: LlmMessage[] = [];
  const counters: UsageCounters = { asrSeconds: 0, ttsBytes: 0, promptTokens: 0, completionTokens: 0 };
  /** Utterance id → the panel's id for that utterance's user line. */
  const userTurnIds = new Map<number, string>();
  /** Utterances whose turn ran to completion; a late frame for one is not a new turn. */
  const answeredUtterances = new Set<number>();
  /** Lines an announcement asked to speak while a turn was still answering. */
  const queuedAnnouncements: string[] = [];
  /** Client-side end-of-turn tracking for the `client`/`none` detection modes. */
  let vadSpeaking = false;
  let vadSilenceMs = 0;
  /** A `finalize` commit is awaited and no final transcript has arrived yet. */
  let finalizeAck: NodeJS.Timeout | null = null;
  let awaitingFinalize = false;
  /** The "finalize did not commit" error is surfaced once per call. */
  let finalizeUnsupportedReported = false;

  type AnyListener = (payload: unknown) => void;
  const listeners = new Map<keyof CallEvents, Set<AnyListener>>();

  function emit<E extends keyof CallEvents>(event: E, payload: CallEvents[E]): void {
    const bucket = listeners.get(event);
    if (!bucket) return;
    for (const listener of [...bucket]) {
      try {
        listener(payload);
      } catch (error) {
        log?.('composed listener threw', { event, detail: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  function on<E extends keyof CallEvents>(event: E, fn: (payload: CallEvents[E]) => void): () => void {
    let bucket = listeners.get(event);
    if (!bucket) {
      bucket = new Set<AnyListener>();
      listeners.set(event, bucket);
    }
    const listener = fn as AnyListener;
    bucket.add(listener);
    return () => {
      bucket?.delete(listener);
    };
  }

  function usageSnapshot(): CallUsage {
    const totalTokens = counters.promptTokens + counters.completionTokens;
    const freeTts = /free/i.test(currentConfig.tts?.model ?? '');
    const ttsCost = freeTts ? 0 : counters.ttsBytes * TTS_USD_PER_BYTE;
    const asrCost = counters.asrSeconds * ASR_USD_PER_SECOND;
    return {
      inputTextTokens: counters.promptTokens,
      inputAudioTokens: 0,
      outputTextTokens: counters.completionTokens,
      outputAudioTokens: 0,
      totalTokens,
      // `costUsd` excludes the LLM leg: it is ASR seconds + TTS bytes and
      // nothing else, because this build has no chat-model price table. The
      // tokens it did use are in `breakdown.llmPromptTokens` and
      // `llmCompletionTokens` beside it, priced at 0 — which is how this object
      // says "used, not priced" at all. The panel must render this figure as
      // "ASR and TTS only, LLM not priced", never as the cost of the call.
      costUsd: Number((asrCost + ttsCost).toFixed(6)),
      durationMs: connectedAt === 0 ? 0 : Date.now() - connectedAt,
      breakdown: {
        asrSeconds: Number(counters.asrSeconds.toFixed(3)),
        ttsBytes: counters.ttsBytes,
        llmPromptTokens: counters.promptTokens,
        llmCompletionTokens: counters.completionTokens,
      },
    };
  }

  function emitUsage(): void {
    emit('usage', usageSnapshot());
  }

  function fail(error: unknown, retryable?: boolean): void {
    const providerError =
      error instanceof CallProviderError
        ? error
        : new CallProviderError(error instanceof Error ? error.message : String(error), {
            code: 'UNKNOWN',
            provider: 'composed',
            retryable: retryable ?? false,
            cause: error,
          });
    emit('error', {
      // A sub-provider's own error can quote a URL (which may hold a key) or an
      // upstream body (which may echo the Authorization header). Both shapes
      // are stripped at this boundary, not at each call site.
      message: redactMessage(providerError.message),
      code: providerError.code,
      retryable: retryable ?? providerError.retryable,
    });
    if (state === 'ready') state = 'degraded';
  }

  /**
   * Everything that belongs to one call and must not leak into the next.
   *
   * `history`, the usage counters, both utterance maps and the client-VAD and
   * playback state are per call. `generation`, `turnCounter` and
   * `userTurnCounter` deliberately are not: they are identities that must stay
   * monotone across a reconnect. A reset generation would make a late audio
   * frame from the old socket indistinguishable from the new call's first turn,
   * and a repeated turn id would make the panel join two different turns.
   */
  function resetCallState(): void {
    const openTurn = turn;
    turn = null;
    if (openTurn !== null) {
      openTurn.closed = true;
      openTurn.awaitingTool = false;
      clearTurnTimers(openTurn);
      openTurn.llm?.abort();
      openTurn.llm = null;
    }
    history.length = 0;
    counters.asrSeconds = 0;
    counters.ttsBytes = 0;
    counters.promptTokens = 0;
    counters.completionTokens = 0;
    userTurnIds.clear();
    answeredUtterances.clear();
    queuedAnnouncements.length = 0;
    vadSpeaking = false;
    vadSilenceMs = 0;
    agentSpeaking = false;
    speakingTurnId = null;
    sttState = 'closed';
    clearFinalizeAck();
    finalizeUnsupportedReported = false;
    connectedAt = 0;
  }

  /**
   * `degraded` is not a life sentence: a request that completed, audio that
   * arrived, or a recognizer that reconnected is evidence the path works
   * again. Without this one transient TTS error left the call permanently
   * deaf — `sendAudio` refuses audio while degraded.
   */
  function recover(): void {
    if (state === 'degraded') state = 'ready';
  }

  function markAgentSpeaking(speaking: boolean): void {
    // The turn that owned the audio keeps its id until the audio is done, so a
    // barge-in during the playback tail can name the bubble it stops.
    if (!speaking) speakingTurnId = null;
    if (agentSpeaking === speaking) return;
    agentSpeaking = speaking;
    stt?.setAgentSpeaking(speaking);
  }

  function isCurrent(candidate: AssistantTurn): boolean {
    return turn === candidate && !candidate.closed && !closing;
  }

  function turnMode(): CallTurnDetection['mode'] {
    return currentConfig.turnDetection?.mode ?? 'server-asr';
  }

  /** Fish's own turn boundaries drive the call. */
  function serverDetects(mode: CallTurnDetection['mode']): boolean {
    return mode === 'server' || mode === 'server-asr';
  }

  /**
   * `turnDetection.eager` decides whether an early end-of-turn guess may start
   * or advance a turn. Absent means yes, which is the behaviour every mode had
   * before the flag was read at all.
   */
  function eagerEnabled(): boolean {
    return currentConfig.turnDetection?.eager !== false;
  }

  // --- Playback accounting -------------------------------------------------

  /** Milliseconds of audio handed to the panel for this turn. */
  function playoutMs(candidate: AssistantTurn): number {
    return (candidate.audioBytes / (2 * capabilities.outputAudio.sampleRate)) * 1000;
  }

  function noteAudio(candidate: AssistantTurn, pcmBase64: string): void {
    if (candidate.firstAudioAt === null) candidate.firstAudioAt = Date.now();
    candidate.audioBytes += Math.floor((pcmBase64.length * 3) / 4);
    markAgentSpeaking(true);
  }

  /**
   * Clears `agent_speaking` when the queued audio has had time to play, not
   * when the server finished synthesising. Fish's `finish` means "I drained my
   * buffer"; the panel is still playing the last chunks then, and clearing
   * earlier means a user talking over the tail is not heard as barge-in.
   *
   * The contract has no "played to the end" callback, so this is an estimate
   * from bytes and the output sample rate. A panel that reports real playback
   * would make it exact; until then it is the closest available truth.
   */
  function schedulePlayoutEnd(candidate: AssistantTurn): void {
    if (candidate.playoutTimer) {
      clearTimeout(candidate.playoutTimer);
      candidate.playoutTimer = null;
    }
    const total = playoutMs(candidate);
    if (total <= 0) {
      markAgentSpeaking(false);
      return;
    }
    const elapsed = candidate.firstAudioAt === null ? 0 : Date.now() - candidate.firstAudioAt;
    const remaining = Math.max(0, total - elapsed);
    if (remaining <= 0) {
      markAgentSpeaking(false);
      return;
    }
    const timer = setTimeout(() => {
      if (candidate.playoutTimer !== timer) return;
      candidate.playoutTimer = null;
      // A newer turn owns the channel now; it clears speaking when its own
      // audio has played.
      if ((turn !== null && turn !== candidate) || speakingTurnId !== candidate.id) return;
      markAgentSpeaking(false);
    }, remaining);
    timer.unref?.();
    candidate.playoutTimer = timer;
  }

  // --- Transcript events ---------------------------------------------------

  function emitAssistantDelta(candidate: AssistantTurn, delta: string): void {
    emit('transcript', {
      role: 'assistant',
      text: delta,
      turnId: candidate.id,
      final: false,
      timestamp: Date.now(),
    });
  }

  /**
   * One `final` per turn id, carrying no text.
   *
   * Partials are fragments a surface appends; a final that repeated the text
   * would double it, and a turn that spans a tool call used to emit the
   * pre-tool sentence twice. The seal also closes a cancelled turn's bubble
   * instead of leaving it streaming forever.
   */
  function sealAssistantTranscript(candidate: AssistantTurn): void {
    if (candidate.sealed) return;
    candidate.sealed = true;
    emit('transcript', {
      role: 'assistant',
      text: '',
      turnId: candidate.id,
      final: true,
      timestamp: Date.now(),
    });
  }

  function userTurnIdFor(utteranceId: number | null | undefined): string {
    if (utteranceId === null || utteranceId === undefined) {
      userTurnCounter += 1;
      return `user-${userTurnCounter}`;
    }
    const known = userTurnIds.get(utteranceId);
    if (known) return known;
    userTurnCounter += 1;
    const id = `user-${userTurnCounter}`;
    userTurnIds.set(utteranceId, id);
    if (userTurnIds.size > ANSWERED_UTTERANCE_MEMORY * 2) {
      const oldest = userTurnIds.keys().next();
      if (!oldest.done) userTurnIds.delete(oldest.value);
    }
    return id;
  }

  function rememberAnswered(utteranceId: number | null): void {
    if (utteranceId === null) return;
    answeredUtterances.add(utteranceId);
    if (answeredUtterances.size > ANSWERED_UTTERANCE_MEMORY) {
      const oldest = answeredUtterances.values().next();
      if (!oldest.done) answeredUtterances.delete(oldest.value);
    }
  }

  // --- Prompt and history --------------------------------------------------

  /**
   * The one system message every request starts with. Instructions and the
   * compacted earlier conversation go in the same message, the latter behind a
   * delimiter so the model can tell the two apart.
   */
  function systemMessage(): LlmMessage {
    const parts: string[] = [];
    const instructions = currentConfig.instructions?.trim() ?? '';
    if (instructions.length > 0) parts.push(instructions);
    const compacted = currentConfig.compactedContext?.trim() ?? '';
    if (compacted.length > 0) parts.push(`[Earlier in this call, compacted]\n${compacted}`);
    return { role: 'system', content: parts.join('\n\n') };
  }

  /**
   * The replayed conversation, trimmed from the oldest end to
   * `HISTORY_MAX_MESSAGES` / `HISTORY_MAX_CHARS`.
   *
   * Trimming happens in units, never in single messages: an assistant message
   * that announced tool calls travels with its `tool` replies, so a trimmed
   * history is still a valid transcript. The head is dropped until a user
   * message leads, because a request must not open on an assistant turn.
   */
  function boundedHistory(): LlmMessage[] {
    const units: LlmMessage[][] = [];
    for (const message of history) {
      const current = units[units.length - 1];
      if (message.role === 'tool' && current !== undefined && current[0].role === 'assistant' && current[0].toolCalls) {
        current.push(message);
      } else {
        units.push([message]);
      }
    }
    const kept: LlmMessage[][] = [];
    let messages = 0;
    let characters = 0;
    for (let index = units.length - 1; index >= 0; index -= 1) {
      const unit = units[index];
      const size = unit.reduce((total, message) => total + (message.content?.length ?? 0) + 24, 0);
      if (kept.length > 0 && (messages + unit.length > HISTORY_MAX_MESSAGES || characters + size > HISTORY_MAX_CHARS)) {
        break;
      }
      kept.unshift(unit);
      messages += unit.length;
      characters += size;
    }
    while (kept.length > 0 && kept[0][0].role !== 'user') kept.shift();
    return kept.flat();
  }

  function historyFor(candidate: AssistantTurn): LlmMessage[] {
    const messages: LlmMessage[] = [systemMessage(), ...boundedHistory()];
    // A provisional turn's words are not committed until the ASR confirms
    // them, but the request still has to carry them.
    if (!candidate.userMessageCommitted) messages.push({ role: 'user', content: candidate.userText });
    return messages;
  }

  function commitUserMessage(candidate: AssistantTurn): void {
    if (candidate.userMessageCommitted) return;
    candidate.userMessageCommitted = true;
    history.push({ role: 'user', content: candidate.userText });
  }

  /**
   * Puts the assistant side of a turn into history exactly once, and the user
   * side first if it is not there yet.
   *
   * This is what keeps the transcript valid when a turn is cancelled: a user
   * message is always answered, with the text that was actually produced (`''`
   * when none was), and history never opens on an assistant message.
   *
   * It deliberately does not write assistant `tool_calls`: those wait for their
   * results in `commitToolRound`, so a cancel mid-tool leaves nothing
   * half-written.
   */
  function sealHistory(candidate: AssistantTurn): void {
    if (candidate.assistantCommitted) return;
    commitUserMessage(candidate);
    candidate.assistantCommitted = true;
    const content = candidate.awaitingTool ? candidate.pendingToolText ?? candidate.text : candidate.text;
    history.push({ role: 'assistant', content });
    candidate.pendingToolText = null;
  }

  /**
   * Puts an unsolicited assistant line into history without ever creating two
   * assistant messages in a row.
   *
   * A proactive line can follow the assistant message a cancelled turn just
   * sealed, or another proactive line; either way it is the same voice speaking,
   * so it joins that message instead of opening a second one — which every
   * server that checks alternation rejects, and the rest simply read as two
   * assistant turns.
   */
  function appendAssistantLine(text: string): void {
    const last = history[history.length - 1];
    if (last !== undefined && last.role === 'assistant' && !(last.toolCalls && last.toolCalls.length > 0)) {
      const existing = (last.content ?? '').trim();
      last.content = existing.length > 0 ? `${existing}\n\n${text}` : text;
      return;
    }
    history.push({ role: 'assistant', content: text });
  }

  /**
   * Writes one tool round into history as a unit: the assistant message that
   * announced the calls, then one `tool` message per call id.
   *
   * Both halves are pushed in one synchronous step. Nothing — not a barge-in, a
   * typed turn, a timeout or a close — can be scheduled between them, which is
   * the whole reason a cancelled tool turn no longer poisons every later
   * request with an unbalanced `tool_calls`.
   */
  function commitToolRound(candidate: AssistantTurn, calls: LlmToolCall[]): void {
    const announced = candidate.pendingToolText ?? '';
    history.push({
      role: 'assistant',
      content: announced.trim().length > 0 ? announced : null,
      toolCalls: calls,
    });
    for (const call of calls) {
      history.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(candidate.toolResults.get(call.id) ?? {}),
      });
    }
    candidate.pendingToolText = null;
  }

  // --- STT -----------------------------------------------------------------

  /**
   * The recognizer's health, which is what `sendAudio` follows.
   *
   * `connecting` is a reconnect in flight, not a dead call: audio keeps being
   * accepted and the engine buffers it. `degraded` is what `getState()` reports
   * meanwhile, so the panel never sees a ready-looking call that refuses audio.
   */
  function handleSttState(next: SttState): void {
    sttState = next;
    if (next !== 'ready' && !closing && state === 'ready') state = 'degraded';
    if (next === 'ready') recover();
  }

  function clearFinalizeAck(): void {
    if (finalizeAck) {
      clearTimeout(finalizeAck);
      finalizeAck = null;
    }
    awaitingFinalize = false;
  }

  /**
   * `finalize` is UNVERIFIED on Fish's wire (see `stt.ts`). If the server
   * ignores the frame, no committed transcript ever arrives and a `client` or
   * push-to-talk call would wait forever with nothing said about it. One error,
   * once per call, turns that silence into something the panel can render.
   */
  function armFinalizeAck(): void {
    clearFinalizeAck();
    awaitingFinalize = true;
    const timer = setTimeout(() => {
      if (finalizeAck !== timer) return;
      finalizeAck = null;
      if (!awaitingFinalize) return;
      awaitingFinalize = false;
      if (finalizeUnsupportedReported || closing || state === 'closed') return;
      finalizeUnsupportedReported = true;
      emit('error', {
        message:
          'The speech-to-text server did not commit the utterance after `finalize`; this endpoint may not support the finalize frame, so client and push-to-talk turn detection cannot work with it.',
        code: 'UPSTREAM_UNAVAILABLE',
        retryable: true,
      });
    }, FINALIZE_ACK_TIMEOUT_MS);
    timer.unref?.();
    finalizeAck = timer;
  }

  /**
   * The call cannot continue: one `error` the panel can render, then `closed`.
   *
   * A transient ASR failure never reaches here — the engine reconnects inside
   * its bounded window. This is the exhausted window, and keeping the call in
   * `degraded` (the old latch) would leave `sendAudio` refusing audio with no
   * way back and nothing said about it.
   */
  function endCall(message: string, code: string): void {
    if (state === 'closed') return;
    emit('error', { message, code, retryable: true });
    queuedAnnouncements.length = 0;
    const openTurn = turn;
    if (openTurn !== null) cancelTurn(openTurn);
    tts?.close();
    stt?.close();
    tts = null;
    stt = null;
    llm = null;
    sttState = 'closed';
    markAgentSpeaking(false);
    state = 'closed';
    emitUsage();
    emit('closed', { code: 1011, reason: message, willReconnect: false });
    listeners.clear();
  }

  function handleSttEvent(event: SttEvent): void {
    if (closing || state === 'closed') return;
    const mode = turnMode();
    switch (event.type) {
      case 'transcript': {
        const utteranceId = event.utteranceId ?? null;
        const userTurnId = userTurnIdFor(utteranceId);
        if (!event.final) {
          emit('transcript', {
            role: 'user',
            text: event.text,
            turnId: userTurnId,
            final: false,
            timestamp: event.timestamp,
          });
          return;
        }
        emit('transcript', {
          role: 'user',
          text: event.text,
          turnId: userTurnId,
          final: true,
          timestamp: event.timestamp,
        });
        // A committed transcript is evidence the recognizer does commit turns,
        // which is exactly what `finalize` is waiting to see.
        clearFinalizeAck();

        // A backchannel is only a backchannel while the agent is audible. With
        // no audio yet the user is not interrupting anything, and dropping
        // their words would answer a question they never finished asking.
        if (agentSpeaking && (event.userTurn === false || event.turnKind === 'backchannel' || event.turnKind === 'other')) {
          return;
        }
        if (!event.text.trim()) return;

        const openTurn = turn;
        if (openTurn !== null && utteranceId !== null && openTurn.utteranceId === utteranceId) {
          // The ASR committed the utterance an eager turn already started.
          openTurn.provisional = false;
          if (openTurn.userText.trim() !== event.text.trim()) {
            // Different words than the eager guess: the running answer is for
            // the wrong sentence, so it is retracted and asked again under the
            // same turn id.
            openTurn.userText = event.text;
            openTurn.paused = false;
            retractAnswer(openTurn);
            startLlmRequest(openTurn);
            return;
          }
          commitUserMessage(openTurn);
          return;
        }
        if (openTurn !== null && openTurn.paused && (utteranceId === null || openTurn.utteranceId === utteranceId)) {
          // The utterance that interrupted its own eager turn has been committed.
          resumeTurn(openTurn, event.text, true);
          return;
        }
        if (utteranceId !== null && answeredUtterances.has(utteranceId)) {
          // This utterance was already answered to completion: the eager turn
          // beat Fish's `committed` frame. The panel's user line is sealed
          // above; no second turn, no second answer, no double billing.
          return;
        }

        if (openTurn !== null) {
          // A new utterance while an answer is running: the user took the turn.
          interruptTurn();
        }
        beginTurn(event.text, false, true, utteranceId);
        return;
      }
      case 'user-turn-taken':
        // In a client-detected mode the client's own speech edge is the signal,
        // so acting on both would interrupt twice for one utterance.
        if (serverDetects(mode) && agentSpeaking) interruptTurn();
        return;
      case 'speech-start':
        if (mode === 'client' && agentSpeaking) interruptTurn();
        return;
      case 'backchannel':
        // "mm-hm" while the agent talks: keep talking.
        return;
      case 'eager-end-of-turn': {
        // An eager guess only exists where a turn may start from the server's
        // guess; `client` and `none` commit through `finalize()` instead.
        if (!serverDetects(mode)) return;
        // The configured flag decides, not the mode alone: `eager: false` must
        // neither start nor advance a turn from the guess.
        if (!eagerEnabled()) return;
        if (!event.text.trim()) return;
        const eagerId = event.utteranceId ?? null;
        const openTurn = turn;
        if (openTurn !== null && openTurn.paused) {
          resumeTurn(openTurn, event.text, false);
          return;
        }
        if (openTurn !== null) {
          if (eagerId === null || openTurn.utteranceId === eagerId) return; // already answering it
          interruptTurn();
        }
        if (eagerId !== null && answeredUtterances.has(eagerId)) return;
        beginTurn(event.text, true, false, eagerId);
        return;
      }
      case 'turn-resumed': {
        const candidate = turn;
        if (candidate === null || !candidate.provisional || candidate.paused) return;
        // The user is still talking: the eager answer is void. Stop the
        // request, stop the audio, tell the recognizer the agent is silent —
        // and keep the turn, because its words are about to be committed to
        // this same turn id.
        candidate.paused = true;
        retractAnswer(candidate);
        return;
      }
      case 'error':
        fail(event.error, event.retryable);
        return;
      case 'unrecoverable':
        // The recognizer's bounded reconnect window closed. This one event ends
        // the call, so the panel gets an error it can render and a `closed`
        // instead of a `degraded` call that silently refuses audio.
        endCall(
          `The speech recognizer could not be recovered: ${redactMessage(event.error.message)}`,
          'UPSTREAM_UNAVAILABLE',
        );
        return;
      case 'closed':
        if (!closing) {
          fail(
            new CallProviderError(`Speech input closed (${event.code}${event.reason ? `: ${event.reason}` : ''}).`, {
              code: 'SESSION_EXPIRED',
              provider: 'composed',
              retryable: true,
            }),
            true,
          );
        }
        return;
      default:
        return;
    }
  }

  /**
   * Client-side end of turn for the `client` and `none` detection modes.
   *
   * Neither mode can start a turn from a server guess, and `none` is
   * push-to-talk where the panel gates the microphone, so the only signal the
   * frozen contract leaves is the audio itself: `silenceTimeoutMs` of quiet
   * commits what is buffered.
   */
  function trackClientVad(pcmBase64: string): void {
    const mode = turnMode();
    if (mode !== 'client' && mode !== 'none') return;
    const frame = Buffer.from(pcmBase64, 'base64');
    if (frame.length === 0) return;
    if (frameRms16(frame) >= VAD_THRESHOLD) {
      vadSpeaking = true;
      vadSilenceMs = 0;
      return;
    }
    if (!vadSpeaking) return;
    vadSilenceMs += (frame.length / (capabilities.inputAudio.sampleRate * 2)) * 1000;
    if (vadSilenceMs < (currentConfig.turnDetection?.silenceTimeoutMs ?? VAD_SILENCE_MS)) return;
    vadSpeaking = false;
    vadSilenceMs = 0;
    stt?.finalize();
    // `finalize` is unverified on the wire: wait for a commit, and say so once
    // if none comes instead of waiting for a turn that will never start.
    armFinalizeAck();
  }

  // --- Turns ---------------------------------------------------------------

  function clearTurnTimers(candidate: AssistantTurn): void {
    if (candidate.flushTimer) {
      clearTimeout(candidate.flushTimer);
      candidate.flushTimer = null;
    }
    if (candidate.toolTimer) {
      clearTimeout(candidate.toolTimer);
      candidate.toolTimer = null;
    }
    if (candidate.synthesisTimer) {
      clearTimeout(candidate.synthesisTimer);
      candidate.synthesisTimer = null;
    }
  }

  function beginTurn(
    userText: string,
    provisional: boolean,
    commitNow: boolean,
    utteranceId: number | null,
  ): void {
    if (turn !== null) {
      const previous = turn;
      cancelTurn(previous);
      // A cancelled turn can already have opened a synthesis socket. Its audio
      // is dead because the generation moved, so end that session.
      if (previous.synthesisOpen || previous.synthesisPending) tts?.stop();
    }
    generation += 1;
    turnCounter += 1;
    const next: AssistantTurn = {
      id: `turn-${turnCounter}`,
      generation,
      provisional,
      utteranceId,
      userTurnId: userTurnIdFor(utteranceId),
      userText,
      userMessageCommitted: false,
      text: '',
      buffer: '',
      flushTimer: null,
      synthesisOpen: false,
      synthesisPending: false,
      synthesisTimer: null,
      llm: null,
      toolCalls: [],
      toolResults: new Map(),
      toolTimer: null,
      awaitingTool: false,
      toolRounds: 0,
      pendingToolText: null,
      paused: false,
      audioBytes: 0,
      firstAudioAt: null,
      playoutTimer: null,
      sealed: false,
      assistantCommitted: false,
      closed: false,
    };
    turn = next;
    if (commitNow) commitUserMessage(next);
    // `agent_speaking` is not set here: nothing is audible yet, and telling the
    // recognizer otherwise makes it read the user's next sentence as a
    // backchannel during the model's thinking time.
    startLlmRequest(next);
  }

  function startLlmRequest(candidate: AssistantTurn): void {
    const engine = llm;
    if (!engine || !isCurrent(candidate)) return;
    const request = engine.startTurn({
      messages: historyFor(candidate),
      tools: currentConfig.tools,
      onTextDelta: (delta) => handleDelta(candidate, delta),
    });
    candidate.llm = request;
    request.done.then(
      (result) => handleLlmDone(candidate, result),
      (error: unknown) => handleLlmError(candidate, error),
    );
  }

  /**
   * Abandons everything the turn has said or is saying, keeping the turn
   * object: the generation moves so no queued audio plays, the request is
   * aborted so no more tokens are billed, synthesis is stopped and the
   * recognizer is told the agent is silent so the next words are transcribed as
   * a user turn rather than suppressed as a backchannel.
   */
  function retractAnswer(candidate: AssistantTurn): void {
    generation += 1;
    candidate.generation = generation;
    candidate.llm?.abort();
    candidate.llm = null;
    candidate.awaitingTool = false;
    candidate.toolCalls = [];
    candidate.toolResults = new Map();
    candidate.pendingToolText = null;
    clearTurnTimers(candidate);
    candidate.text = '';
    candidate.buffer = '';
    candidate.synthesisOpen = false;
    candidate.synthesisPending = false;
    candidate.audioBytes = 0;
    candidate.firstAudioAt = null;
    if (candidate.playoutTimer) {
      clearTimeout(candidate.playoutTimer);
      candidate.playoutTimer = null;
    }
    tts?.stop();
    markAgentSpeaking(false);
  }

  function resumeTurn(candidate: AssistantTurn, userText: string, commit: boolean): void {
    candidate.paused = false;
    candidate.userText = userText;
    // `provisional` is left alone: the turn is still an early answer until the
    // ASR commits its words, so a second `turn_resumed` can pause it again.
    if (commit) commitUserMessage(candidate);
    retractAnswer(candidate);
    startLlmRequest(candidate);
  }

  function handleDelta(candidate: AssistantTurn, delta: string): void {
    if (!isCurrent(candidate) || delta.length === 0) return;
    candidate.text += delta;
    emitAssistantDelta(candidate, delta);
    // A tool call pauses speech: text after the call waits for the result.
    if (candidate.awaitingTool) return;
    feedAssembler(candidate, delta);
  }

  // --- Sentence assembler --------------------------------------------------

  function feedAssembler(candidate: AssistantTurn, delta: string): void {
    candidate.buffer += delta;
    drainClauses(candidate);
    if (candidate.buffer.length > 0 && candidate.flushTimer === null) {
      candidate.flushTimer = setTimeout(() => {
        candidate.flushTimer = null;
        flushBuffer(candidate);
      }, CLAUSE_FLUSH_MS);
    }
  }

  function drainClauses(candidate: AssistantTurn): void {
    for (;;) {
      const next = nextClause(candidate.buffer, false);
      if (next === null) return;
      candidate.buffer = next.rest;
      const clause = next.clause.trim();
      if (clause.length > 0) speakClause(candidate, clause);
    }
  }

  function flushBuffer(candidate: AssistantTurn): void {
    if (candidate.flushTimer) {
      clearTimeout(candidate.flushTimer);
      candidate.flushTimer = null;
    }
    const remainder = candidate.buffer;
    candidate.buffer = '';
    if (!isCurrent(candidate)) return;
    const clause = remainder.trim();
    if (clause.length === 0) return;
    speakClause(candidate, clause);
  }

  /**
   * Opens a synthesis socket for this turn when one is not already accepting
   * text. "Started" is not "open": the engine closes its socket when Fish
   * answers `finish`, which can happen while the turn waits for a tool result,
   * and the continuation then has to reopen or it is spoken into nothing.
   */
  function ensureSynthesis(candidate: AssistantTurn): void {
    const engine = tts;
    if (!engine || candidate.synthesisOpen || candidate.synthesisPending) return;
    candidate.synthesisPending = true;
    const generationAtStart = candidate.generation;
    // A socket that never opens must not hang the turn: `handleLlmDone` waits
    // for `synthesisOpen || synthesisPending`, so without this bound the turn
    // never reaches `finishTurn` and the panel never gets `turnComplete`.
    const timer = setTimeout(() => {
      if (candidate.synthesisTimer !== timer) return;
      candidate.synthesisTimer = null;
      if (!isCurrent(candidate) || candidate.generation !== generationAtStart) return;
      if (candidate.awaitingTool) {
        // A tool round is open. The turn is not waiting on this socket — it is
        // waiting for the result — so a socket that is slow to open says
        // nothing about whether the turn is stuck. Ending it here cleared
        // `awaitingTool` before the pre-tool sentence was sealed (`assistant:
        // ""` in history) and left the round unanswered. The tool timeout owns
        // the end of a turn that is waiting for a tool.
        return;
      }
      candidate.synthesisPending = false;
      candidate.llm?.abort();
      candidate.llm = null;
      // Close the socket this turn abandoned: leaving it open bills audio
      // nobody ever hears.
      tts?.stop();
      // Documented failure: the turn ends without audio, still exactly once,
      // rather than being cancelled (a cancel emits neither `turnComplete` nor
      // `usage`, so the panel would be left with an unsealed bubble).
      emit('error', {
        message: `Text-to-speech did not open within ${SYNTHESIS_OPEN_TIMEOUT_MS / 1000} s; the turn ended without audio.`,
        code: 'UPSTREAM_UNAVAILABLE',
        retryable: true,
      });
      finishTurn(candidate);
    }, SYNTHESIS_OPEN_TIMEOUT_MS);
    timer.unref?.();
    candidate.synthesisTimer = timer;

    engine.startTurn(generationAtStart).then(
      () => {
        candidate.synthesisPending = false;
        if (candidate.synthesisTimer) {
          clearTimeout(candidate.synthesisTimer);
          candidate.synthesisTimer = null;
        }
        if (!isCurrent(candidate) || candidate.generation !== generationAtStart) return;
        candidate.synthesisOpen = true;
      },
      (error: unknown) => {
        candidate.synthesisPending = false;
        if (candidate.synthesisTimer) {
          clearTimeout(candidate.synthesisTimer);
          candidate.synthesisTimer = null;
        }
        const code = error instanceof CallProviderError ? error.code : 'UNKNOWN';
        if (code === 'ABORTED') return;
        if (!isCurrent(candidate)) return;
        fail(error);
      },
    );
  }

  function speakClause(candidate: AssistantTurn, clause: string): void {
    const engine = tts;
    if (!engine) return;
    ensureSynthesis(candidate);
    if (!candidate.synthesisOpen && !candidate.synthesisPending) return;
    const text = `${clause} `;
    engine.speak(text);
    engine.flush();
    // Counted only once the engine has the text: text spoken into a closed
    // socket is not billed by anyone and must not be billed here either.
    counters.ttsBytes += Buffer.byteLength(text, 'utf8');
  }

  // --- Chat completion results --------------------------------------------

  function handleLlmDone(candidate: AssistantTurn, result: LlmTurnResult): void {
    if (!isCurrent(candidate)) return;
    candidate.llm = null;
    counters.promptTokens += result.usage.promptTokens;
    counters.completionTokens += result.usage.completionTokens;
    recover();

    // Some servers send the whole text only in the final message; keep the
    // longer of the streamed text and the reported text for this segment.
    if (result.text.length > candidate.text.length) candidate.text = result.text;

    if (result.toolCalls.length > 0) {
      handleToolCalls(candidate, result.toolCalls);
      return;
    }

    const spoken = candidate.synthesisOpen || candidate.synthesisPending;
    flushBuffer(candidate);
    if (spoken) {
      // One snapshot for the request that just finished. The tokens are counted
      // above, but Fish has not drained yet, so the turn is not over: without
      // this the panel's price froze for the whole turn and jumped at the end.
      // `finishTurn` reports the turn's own snapshot; this is not a duplicate of
      // it, it is the mid-turn reading.
      emitUsage();
      // End the synthesis session normally. Fish answers `finish` after it
      // drains the buffer, and that event closes the turn.
      tts?.flush();
      tts?.stop();
      return;
    }
    finishTurn(candidate);
  }

  /**
   * A tool call ends the current request. The assistant message that announced
   * it is held in `pendingToolText` and is not written to history until the
   * results are in, which is what makes a cancel here harmless.
   *
   * A call to a tool that was never declared is answered with an error the
   * model can read, instead of being emitted to a service that cannot fulfil it
   * and leaving the turn open forever.
   */
  function handleToolCalls(candidate: AssistantTurn, requested: LlmToolCall[]): void {
    // Every call id is namespaced with the turn and the round that announced
    // it. The panel's `sendToolResult` carries no turn argument and
    // OpenAI-compatible servers reuse ids such as `call_0` per response, so a
    // turn-scoped namespace alone re-issued `turn-1_call_0` on the second round:
    // the service refused it as already answered, no result was sent, and the
    // turn hung until TOOL_FAILED.
    candidate.toolRounds += 1;
    const round = candidate.toolRounds;
    const calls: LlmToolCall[] = requested.map((call, index) => ({
      ...call,
      id: toolCallId(candidate.id, round, index),
    }));
    flushBuffer(candidate);
    if (candidate.toolRounds > MAX_TOOL_ROUNDS) {
      emit('error', {
        message: `The model asked for tools ${candidate.toolRounds} times in one turn; the turn was closed.`,
        code: 'TOOL_FAILED',
        retryable: false,
      });
      if (candidate.synthesisOpen || candidate.synthesisPending) {
        tts?.flush();
        tts?.stop();
        emitUsage();
        return;
      }
      finishTurn(candidate);
      return;
    }

    const declared = new Set(currentConfig.tools.map((tool) => tool.name));
    candidate.pendingToolText = candidate.text;
    candidate.text = '';
    candidate.toolCalls = calls;
    candidate.toolResults = new Map();

    const unanswerable = calls.filter((call) => !declared.has(call.name));
    for (const call of unanswerable) {
      candidate.toolResults.set(call.id, { error: `No tool named "${call.name}" is declared.` });
      emit('error', {
        message: `The model called an undeclared tool (${call.name}); it was answered with an error.`,
        code: 'TOOL_FAILED',
        retryable: true,
      });
    }

    const pending = calls.filter((call) => declared.has(call.name));
    for (const call of pending) {
      emit('toolCall', { callId: call.id, name: call.name, args: call.args });
    }

    if (pending.length === 0) {
      // Every call was unanswerable and already answered: continue at once.
      commitToolRound(candidate, calls);
      candidate.toolCalls = [];
      emitUsage();
      startLlmRequest(candidate);
      return;
    }

    candidate.awaitingTool = true;
    emitUsage();
    const timer = setTimeout(() => {
      if (candidate.toolTimer !== timer) return;
      candidate.toolTimer = null;
      if (!isCurrent(candidate) || !candidate.awaitingTool) return;
      const missing = candidate.toolCalls
        .filter((call) => !candidate.toolResults.has(call.id))
        .map((call) => call.name);
      // The announced calls were never written to history, so closing the turn
      // here leaves it valid: the user hears why nothing followed, and the next
      // turn is an ordinary request instead of a permanently open one.
      emit('error', {
        message: `No result for ${missing.join(', ') || 'your request'} within ${Math.round(
          toolTimeoutMs / 1000,
        )} s, so the answer was stopped.`,
        code: 'TOOL_FAILED',
        retryable: true,
      });
      finishTurn(candidate);
    }, toolTimeoutMs);
    timer.unref?.();
    candidate.toolTimer = timer;
  }

  function handleLlmError(candidate: AssistantTurn, error: unknown): void {
    // A failed request was still billed for what the server had sent before it
    // failed, so its usage is counted even when the turn is abandoned.
    const partial = usageOfError(error);
    if (partial !== null) {
      counters.promptTokens += partial.promptTokens;
      counters.completionTokens += partial.completionTokens;
    }
    if (!isCurrent(candidate)) return;
    const code = error instanceof CallProviderError ? error.code : 'UNKNOWN';
    if (code === 'ABORTED') return;
    candidate.llm = null;
    fail(error);
    cancelTurn(candidate);
  }

  function finishTurn(candidate: AssistantTurn): void {
    if (!isCurrent(candidate)) return;
    clearTurnTimers(candidate);
    candidate.closed = true;
    turn = null;
    sealAssistantTranscript(candidate);
    // Seal the words before `awaitingTool` is cleared. While it is true
    // `sealHistory` writes the sentence that was announced with the tool calls;
    // clearing it first wrote `assistant: ""` and lost the pre-tool text.
    sealHistory(candidate);
    candidate.awaitingTool = false;
    rememberAnswered(candidate.utteranceId);
    // The turn is over, but its audio may still be playing: keep the id so a
    // barge-in during the tail names the bubble it interrupts instead of null.
    speakingTurnId = candidate.id;
    // `agent_speaking` clears when the queued audio has played, not now.
    schedulePlayoutEnd(candidate);
    emit('turnComplete', { role: 'assistant', turnId: candidate.id });
    emitUsage();
    speakNextAnnouncement();
  }

  function cancelTurn(candidate: AssistantTurn, options: { seal?: boolean } = {}): void {
    if (candidate.closed) return;
    const seal = options.seal ?? true;
    candidate.closed = true;
    candidate.awaitingTool = false;
    clearTurnTimers(candidate);
    candidate.llm?.abort();
    candidate.llm = null;
    if (candidate.playoutTimer) {
      clearTimeout(candidate.playoutTimer);
      candidate.playoutTimer = null;
    }
    if (seal) {
      // The panel stops appending to this bubble, and the user's words still
      // get exactly one answer in history.
      sealAssistantTranscript(candidate);
      sealHistory(candidate);
    }
    if (turn === candidate) turn = null;
  }

  /**
   * Barge-in, in the order R3 §3.4 requires: invalidate the generation, drop
   * the prepared text, abort the chat request, stop synthesis, then tell the
   * recognizer the agent is silent. `source` is `provider` because the signal
   * is inferred from the ASR turn, not delivered by a realtime provider.
   *
   * An operator stop with nothing audible and no open turn is a no-op: it does
   * not invent an `interrupted` event for state that was never set.
   */
  function interruptTurn(announce = true): void {
    if (state === 'closed') return;
    const openTurn = turn;
    if (openTurn === null && !agentSpeaking) return;
    // Read before `markAgentSpeaking(false)` clears it: during the playback tail
    // `turn` is already null, and the panel still needs the bubble's id.
    const interruptedId = openTurn?.id ?? speakingTurnId;
    generation += 1;
    if (openTurn !== null) cancelTurn(openTurn);
    tts?.stop();
    markAgentSpeaking(false);
    // §4.5: a control-initiated stop is echoed by the service's own
    // `handleInterrupt`; the adapter must stay silent or one Stop bumps twice.
    // A provider-initiated interruption (ASR turn-taken, server VAD) caused no
    // control request, so it emits its own.
    if (!announce) return;
    emit('interrupted', {
      source: 'provider',
      atMs: Date.now(),
      turnId: interruptedId,
    });
  }

  // --- TTS -----------------------------------------------------------------

  /**
   * Speaks one unsolicited line, without the model.
   *
   * It is its own turn — so the panel gets a bubble and a `turnComplete` — but
   * it joins the previous assistant message in history rather than opening a
   * second one, which every server that checks alternation rejects.
   *
   * The caller has already checked that no turn is open: a line that arrives
   * mid-answer is queued by `sendText`, never spoken over the answer.
   */
  function speakAnnouncement(text: string): void {
    generation += 1;
    turnCounter += 1;
    const next: AssistantTurn = {
      id: `turn-${turnCounter}`,
      generation,
      provisional: false,
      utteranceId: null,
      userTurnId: '',
      userText: '',
      userMessageCommitted: true,
      text,
      buffer: '',
      flushTimer: null,
      synthesisOpen: false,
      synthesisPending: false,
      synthesisTimer: null,
      llm: null,
      toolCalls: [],
      toolResults: new Map(),
      toolTimer: null,
      awaitingTool: false,
      toolRounds: 0,
      pendingToolText: null,
      paused: false,
      audioBytes: 0,
      firstAudioAt: null,
      playoutTimer: null,
      sealed: false,
      assistantCommitted: false,
      closed: false,
    };
    turn = next;
    appendAssistantLine(text);
    next.assistantCommitted = true;
    emitAssistantDelta(next, text);
    speakClause(next, text.trim());
    // One proactive line is a whole session: drain it so `finish` closes the
    // turn instead of leaving the socket open.
    tts?.stop();
  }

  /**
   * Speaks the oldest queued announcement, if the call is idle.
   *
   * Called only where a turn has just completed, which is what makes a
   * mid-answer announcement wait instead of truncating the answer. One line is
   * spoken per completion; its own `finishTurn` drains the next.
   */
  function speakNextAnnouncement(): void {
    if (closing || state === 'closed' || state === 'connecting') return;
    if (turn !== null) return;
    const next = queuedAnnouncements.shift();
    if (next !== undefined) speakAnnouncement(next);
  }

  function handleTtsEvent(event: TtsEvent): void {
    if (event.type === 'state') {
      // The engine reports its socket closing. A turn that continues after a
      // tool result then reopens instead of speaking into a closed socket.
      if (event.state === 'closed') {
        const candidate = turn;
        if (candidate !== null && event.generation === candidate.generation) {
          candidate.synthesisOpen = false;
          candidate.synthesisPending = false;
        }
      }
      return;
    }
    if (event.generation !== generation) return;
    if (event.type === 'audio') {
      const owner = turn;
      if (!owner || owner.closed) return;
      noteAudio(owner, event.pcmBase64);
      recover();
      emit('audio', {
        pcmBase64: event.pcmBase64,
        sampleRate: event.sampleRate,
        turnId: owner.id,
      });
      return;
    }
    if (!turn) return; // Late error after the turn closed: nothing to degrade.
    if (event.type === 'finish') {
      const owner = turn;
      if (!owner || owner.closed) return;
      owner.synthesisOpen = false;
      owner.synthesisPending = false;
      // A turn waiting for a tool result has not finished speaking yet; its
      // continuation opens a new socket when more text arrives.
      if (owner.awaitingTool) return;
      finishTurn(owner);
      return;
    }
    fail(event.error, event.retryable);
  }

  // --- CallProvider --------------------------------------------------------

  function assertComposedConfig(candidate: CallConfig): void {
    if (!candidate.asr || !candidate.tts || !candidate.llm) {
      throw new CallProviderError('The composed provider needs asr, tts and llm settings; one is missing.', {
        code: 'INVALID_CONFIG',
        provider: 'composed',
      });
    }
    if (!candidate.asr.apiKey) {
      throw new CallProviderError('Speech-to-text has no API key.', { code: 'MISSING_KEY', provider: 'composed' });
    }
    if (!candidate.tts.apiKey) {
      throw new CallProviderError('Text-to-speech has no API key.', { code: 'MISSING_KEY', provider: 'composed' });
    }
    if (!candidate.llm.apiKey) {
      throw new CallProviderError('The chat model has no API key.', { code: 'MISSING_KEY', provider: 'composed' });
    }
    if (!candidate.llm.baseUrl || !candidate.llm.baseUrl.trim() || !candidate.llm.model) {
      throw new CallProviderError('The chat model needs a base URL and a model id.', {
        code: 'INVALID_CONFIG',
        provider: 'composed',
      });
    }
    // A configured endpoint carries an API key, so it is validated before a
    // socket or request is opened: the scheme, the absence of embedded
    // credentials, and (further down) no redirects.
    if (candidate.asr.baseUrl) {
      assertEndpoint(candidate.asr.baseUrl, {
        label: 'The speech-to-text base URL',
        kind: candidate.asr.provider === 'fish' ? 'websocket' : 'http',
      });
    }
    assertEndpoint(candidate.llm.baseUrl, { label: 'The chat model base URL', kind: 'http' });
  }

  const provider: CallProvider = {
    id: 'composed',
    capabilities,

    async connect(): Promise<void> {
      if (state === 'ready' || state === 'connecting') return;
      assertComposedConfig(currentConfig);
      state = 'connecting';
      closing = false;
      // A second call starts clean: no previous transcript, no answered ids, no
      // carried-over cost. `close()` does the same, so neither path depends on
      // the other having run.
      resetCallState();

      stt = createSttEngine(
        currentConfig.asr!,
        {
          sampleRate: capabilities.inputAudio.sampleRate,
          turnDetection: turnMode(),
          eager: currentConfig.turnDetection?.eager ?? true,
          onEvent: handleSttEvent,
          onState: handleSttState,
        },
        deps.createStt,
      );
      llm = createLlmEngine(currentConfig.llm!, deps.createLlm);
      tts = createTtsEngine(
        currentConfig.tts!,
        { sampleRate: capabilities.outputAudio.sampleRate, onEvent: handleTtsEvent },
        deps.createTts,
      );

      try {
        await stt.start();
      } catch (error) {
        state = 'closed';
        throw error;
      }
      if (closing) {
        // `close()` won the race while the recognizer was connecting.
        state = 'closed';
        return;
      }
      state = 'ready';
      connectedAt = Date.now();
      emit('ready', {
        provider: 'composed',
        model: currentConfig.llm!.model,
        voice: currentConfig.tts!.voiceId ?? null,
      });
    },

    async close(reason?: string): Promise<void> {
      if (state === 'closed') return;
      closing = true;
      const openTurn = turn;
      // Closing is not a cancellation the panel should render: it is about to
      // receive `closed`, and a seal here would be an event after the close.
      if (openTurn) cancelTurn(openTurn, { seal: false });
      tts?.close();
      stt?.close();
      tts = null;
      stt = null;
      llm = null;
      markAgentSpeaking(false);
      // The call's last usage is reported from its own counters; the reset that
      // follows clears them so the next call cannot re-report them.
      emitUsage();
      resetCallState();
      state = 'closed';
      emit('closed', { code: 1000, reason: reason ?? 'call closed', willReconnect: false });
      listeners.clear();
    },

    updateConfig(next: Partial<CallConfig>): void {
      // Instructions, tools and the compacted context are read per request, so
      // a change lands on the next turn. A key, socket or model change needs a
      // new call: the sub-provider connections are opened once in `connect()`,
      // and so is the turn-detection mode the recognizer was configured with.
      currentConfig = { ...currentConfig, ...next };
    },

    sendAudio(pcmBase64: string): boolean {
      // Audio acceptance follows the recognizer, not the provider's health
      // flag. A degraded call whose ASR socket is up still hears the user, and
      // during a reconnect the engine buffers for the next socket.
      if (!stt || sttState === 'closed') return false;
      // `true` means "this audio reached a usable recognizer". Audio pushed
      // while the socket is down is held by the engine and flushed when one
      // comes back — but until it does, it has reached nothing, so it is
      // reported as refused and stays out of `asrSeconds`. A `true` that means
      // "billed and dropped" is worse than a `false`.
      const usable = sttState === 'ready';
      stt.pushAudio(pcmBase64);
      if (!usable) return false;
      counters.asrSeconds += Buffer.byteLength(pcmBase64, 'base64') / 2 / capabilities.inputAudio.sampleRate;
      trackClientVad(pcmBase64);
      return true;
    },

    sendText(text: string, opts?: { role?: 'user' | 'assistant'; endTurn?: boolean }): boolean {
      if (state === 'closed' || state === 'connecting' || !text.trim()) return false;
      if (opts?.role === 'assistant') {
        // A proactive line the user did not ask for: speak it without the LLM.
        if (turn !== null) {
          // The answer is still being spoken. This used to `cancelTurn`, which
          // aborted the request and cut the sentence the user was hearing. An
          // announcement is not urgent: it waits for `turnComplete`, the way the
          // Gemini and OpenAI adapters queue it.
          if (queuedAnnouncements.length >= QUEUED_ANNOUNCEMENT_LIMIT) queuedAnnouncements.shift();
          queuedAnnouncements.push(text);
          return true;
        }
        speakAnnouncement(text);
        return true;
      }

      if (agentSpeaking) interruptTurn();
      const userTurnId = userTurnIdFor(null);
      emit('transcript', {
        role: 'user',
        text,
        turnId: userTurnId,
        final: true,
        timestamp: Date.now(),
      });
      // Composed has no partial text turn: `endTurn: false` is still treated
      // as a complete typed turn, because there is no server-side buffer to
      // which a later fragment could be appended.
      beginTurn(text, false, true, null);
      return true;
    },

    sendToolResult(callId: string, output: Record<string, unknown>): boolean {
      const candidate = turn;
      if (!candidate || candidate.closed || !candidate.awaitingTool) return false;
      const call = candidate.toolCalls.find((entry) => entry.id === callId);
      if (!call) return false;
      // A second answer for the same call is ignored rather than overwriting:
      // the round is committed once, with the first result.
      if (candidate.toolResults.has(callId)) return true;
      candidate.toolResults.set(callId, output);

      const missing = candidate.toolCalls.filter((entry) => !candidate.toolResults.has(entry.id));
      if (missing.length > 0) return true;

      if (candidate.toolTimer) {
        clearTimeout(candidate.toolTimer);
        candidate.toolTimer = null;
      }
      candidate.awaitingTool = false;
      commitToolRound(candidate, candidate.toolCalls);
      candidate.toolCalls = [];
      startLlmRequest(candidate);
      return true;
    },

    interrupt(_reason: 'user-speech' | 'operator'): void {
      // A control-initiated stop: the service owns the `interrupted` echo.
      interruptTurn(false);
    },

    noteStoppedPlayback(turnId: string): void {
      if (turn === null && speakingTurnId === turnId) markAgentSpeaking(false);
    },

    ownsTurn(turnId: string): boolean {
      // `interrupt()` cancels the open turn, or stops the tail of the last
      // finished one. During that tail `turn` is already null while
      // `speakingTurnId` still names the reply the audio belongs to, so the
      // null turn alone is not proof that interrupting is harmless: it would
      // silence the tail of a reply the Stop never named.
      const owner = turn?.id ?? speakingTurnId;
      return owner === turnId;
    },

    getState(): 'closed' | 'connecting' | 'ready' | 'degraded' {
      return state;
    },

    getUsage(): CallUsage {
      return usageSnapshot();
    },

    on,
  };

  return provider;
}

// --- clause splitting ------------------------------------------------------

/**
 * The service-facing id of one tool call: `turn-N_round-M_call-X`.
 *
 * Round-scoped so two rounds in one turn cannot collide, and minted here rather
 * than taken from the vendor: the vendor's `call_0` repeats per response and
 * has been seen to contain `.`, `:` and `/`. Everything outside
 * `[A-Za-z0-9_-]` is replaced, so the id stays inside the set strict gateways
 * accept in a tool-call id no matter what arrived.
 */
function toolCallId(turnId: string, round: number, index: number): string {
  return `${turnId}_round-${round}_call_${index}`.replace(/[^A-Za-z0-9_-]/g, '_');
}

interface Clause {
  clause: string;
  /** The text after the clause, with the separating whitespace trimmed. */
  rest: string;
}

/**
 * Abbreviations whose trailing dot does not end a sentence. Deliberately small:
 * a word that is missed costs an early pause, not a wrong word.
 */
const ABBREVIATIONS = new Set([
  'e.g',
  'i.e',
  'eg',
  'ie',
  'etc',
  'vs',
  'cf',
  'al',
  'approx',
  'ca',
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'st',
  'fig',
  'no',
  'jr',
  'sr',
  'inc',
  'ltd',
  'co',
]);

/**
 * Splits off one speakable clause, or `null` when the buffer holds none yet.
 *
 * Boundaries are `.`, `!`, `?`, `…` and newline. A dot is a boundary only when
 * whitespace (or nothing) follows it, so a decimal point never is; and not when
 * it closes a known abbreviation or a dotted initial, so "e.g." and "Dr." do
 * not split. A boundary at the very end of the buffer waits one delta when the
 * character before it is a digit, which is the "3." of a "3.14" that has not
 * finished arriving.
 *
 * If the buffer is over `SENTENCE_MAX_CHARS` the split is made at the last
 * whitespace inside the limit, so a long unpunctuated answer is spoken in
 * whole words instead of being held to the end or cut mid-word.
 *
 * This is a heuristic, not a parser. A wrong split costs a pause in the
 * prosody; never splitting costs silence until the model finishes.
 */
function nextClause(text: string, atEnd: boolean): Clause | null {
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\n') {
      return { clause: text.slice(0, index + 1), rest: text.slice(index + 1).replace(/^\s+/, '') };
    }
    if (character !== '.' && character !== '!' && character !== '?' && character !== '…') continue;
    const following = text[index + 1];
    const before = text.slice(0, index);
    if (character === '.') {
      if (closesAbbreviation(before)) continue;
      if (following === undefined && /\d$/.test(before) && !atEnd) continue; // "3." of "3.14"
    }
    if (following !== undefined && !/\s/.test(following)) continue;
    return { clause: text.slice(0, index + 1), rest: text.slice(index + 1).replace(/^\s+/, '') };
  }
  if (text.length > SENTENCE_MAX_CHARS) return hardSplit(text);
  return null;
}

/** `true` when the dot at the end of `prefix` closes an abbreviation or an initial. */
function closesAbbreviation(prefix: string): boolean {
  const match = /([A-Za-z][A-Za-z.]*)$/.exec(prefix);
  if (!match) return false;
  const token = match[1].toLowerCase().replace(/\.+$/, '');
  if (token.length === 0) return false;
  if (token.length === 1) return true; // "J. Smith"
  if (/^([a-z]\.)+[a-z]$/.test(token)) return true; // "U.S"
  return ABBREVIATIONS.has(token);
}

/** Cuts at the last whitespace inside the limit; a single long word is cut at the limit. */
function hardSplit(text: string): Clause {
  const limit = Math.min(SENTENCE_MAX_CHARS, text.length);
  let cut = -1;
  for (let index = limit; index > 0; index -= 1) {
    if (/\s/.test(text[index - 1])) {
      cut = index - 1;
      break;
    }
  }
  if (cut <= 0) cut = limit;
  return { clause: text.slice(0, cut), rest: text.slice(cut).replace(/^\s+/, '') };
}

/** Root-mean-square of signed 16-bit little-endian samples, 0..32767. */
function frameRms16(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const sample = pcm.readInt16LE(index * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
}
