/**
 * The panel's call controller: every rule the contract makes about a call,
 * with no DOM in it.
 *
 * `main.ts` binds this to the page. Everything that has to be true regardless
 * of markup lives here — the attach/status boot order, the single-consumer poll
 * loop, the playback generation, the two panel tools, the config push, and the
 * mapping from a failure to the sentence a person reads. That split is what
 * makes those rules provable against a stubbed host instead of by eye.
 *
 * Contract references are to `explore/panel-service-contract.md`; where §13
 * (manager rulings) says something else, §13 is followed and named.
 */

import {
  LIMITS,
  POSITION_REPAIR_CAPABILITY,
  PROVIDER_IDS,
  SAFE_SPEECH_STOP_CAPABILITY,
  SCOPE_CONFIRMATION_CAPABILITY,
  TOOL_SETTLEMENT_CAPABILITY,
  defaultSessionScope,
  sameScope,
  validateCallScope,
} from '../shared/protocol.js';
import type {
  AttachResponseBody,
  CallScope,
  CallScopeMode,
  CallState,
  ControlResponse,
  DownlinkBatch,
  KeyPresence,
  Limits,
  MicGate,
  PanelConfig,
  PanelError,
  PanelRole,
  ServiceEvent,
  StatusResponse,
  ToolCallEvent,
  ToolOutput,
} from '../shared/protocol.js';
import type { CallCapabilities, CallUsage } from '../service/providers/types.js';
import { AudioPlayer } from './audio-player.js';
import type { PlaybackContextLike } from './audio-player.js';
import {
  PANEL_COPY,
  PANEL_UPDATE_REQUIRED_SENTENCE,
  SERVICE_UPDATE_REQUIRED_SENTENCE,
  micErrorCopy,
  providerErrorCopy,
} from './copy.js';
import type { ErrorCopy } from './copy.js';
import { MicSession, toAudioInputRequest } from './mic.js';
import type { CaptureContextLike, MicHandleLike, UplinkChunk } from './mic.js';
import { ApiError, TransportError } from './protocol.js';
import type { PanelApi } from './protocol.js';

/** The badge tone the view paints. `speaking` is owned by playback, not by phase. */
export type StatusTone = 'idle' | 'connecting' | 'live' | 'speaking' | 'error';

/** Everything the controller needs from the page. One method per visible fact. */
export interface SessionView {
  /** The status badge: `phase` decides the text, `tone` the colour. */
  setPhase(phase: StatusTone, text: string): void;
  /** The one-line activity strip ("Model: X | Standby" is gone; this is free text). */
  setActivity(text: string): void;
  /** The larger line under the waveform. */
  setStatusLine(text: string): void;
  /** Append or extend one transcript bubble. */
  transcript(entry: {
    role: PanelRole;
    text: string;
    turnId?: string;
    final: boolean;
    /** A backchannel: rendered dimmed, not as its own turn (§3.1). */
    dim?: boolean;
  }): void;
  /** Close the bubble for `turnId` without adding text. */
  closeTurn(turnId: string): void;
  setMicGate(gate: MicGate): void;
  /** Cost and duration, recomputed every second between `usage` events (§9 G5). */
  setUsage(usage: CallUsage | null, displayedDurationMs: number): void;
  /** The service's config, so the settings drawer shows the truth. */
  setConfig(config: PanelConfig): void;
  /**
   * What this call may reach, and the target it names. Painted on every change:
   * the boundary is per call and the person must see it without asking.
   *
   * `scope` is always the boundary the service confirmed — the last value that
   * is a fact, not necessarily a guarantee for this instant. `pendingMode` is a
   * choice the person made that no answer has confirmed yet, so the control may
   * show it, but only as a request. `unconfirmed` says a write may have applied
   * without any answer arriving: then the boundary is explicitly not a
   * guarantee, and the control falls back to the confirmed mode.
   */
  setScope(
    scope: CallScope,
    target: string,
    pendingMode?: CallScopeMode,
    unconfirmed?: boolean,
  ): void;
  /**
   * The service cannot enforce a per-call boundary. The panel shows no
   * confirmed scope and offers no choice: `reason` is the sentence that says
   * why, and the control is disabled for the life of this page load, because
   * only replacing the service can change the answer.
   */
  setScopeUnenforceable(reason: string): void;
  setCapabilities(capabilities: CallCapabilities | null): void;
  /**
   * Connect/Disconnect button. `danger` paints it as the stop action.
   * `connected` is the call's state, passed explicitly: inferring it from the
   * label made every copy change a silent behaviour change (§R2 L2).
   */
  setConnect(label: string, enabled: boolean, danger: boolean, connected: boolean): void;
  /** Provider and model are fixed while a call is live (§4.5 `CONFIG_LOCKED`). */
  setSettingsLocked(locked: boolean): void;
  /** A service refusal: §8.1's headline, plus a Retry where the table offers one. */
  showError(error: PanelError, headline: string, retry: (() => void) | null): void;
  /** A microphone rejection: §8.2's exact sentence, nothing else. */
  showMicError(sentence: string, retry: boolean, onRetry: (() => void) | null): void;
  /** A transient line: reconnecting, audio gap, network slow. */
  notice(text: string, level: 'info' | 'warn'): void;
  /** Hide the current notice. Called only at a defined recovery or end. */
  clearNotice(): void;
  /** §4.5: another panel took the lease. Terminal. */
  superseded(): void;
  /** §13.1 F1: no provider configured — reveal the picker instead of calling. */
  showProviderPicker(): void;
  /** Input level for the orb, 0..1. */
  setLevel(level: number): void;
  /** Output level for the orb, 0..1. Kept apart from the microphone's own level. */
  setPlaybackLevel(level: number): void;
  /** True while the assistant's audio is playing. */
  setPlayback(playing: boolean): void;
}

export interface SessionStorage {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
}

export interface SessionDeps {
  api: PanelApi;
  /** `host.openMicrophone`. Injected so §8.2's seven rejections are drivable. */
  openMicrophone: () => Promise<MicHandleLike>;
  storage: SessionStorage;
  /** `host.openSession`: the only way a panel can move the user's screen. */
  openSession: (sessionId: string) => Promise<void>;
  view: SessionView;
  /** Test seams; the frame supplies none of them. */
  createPlayer?: () => AudioPlayer;
  createCaptureContext?: () => CaptureContextLike;
  createPlaybackContext?: () => PlaybackContextLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  panelId?: string;
  pollTimeoutMs?: number;
  pollBackoffMs?: number;
  statusIntervalMs?: number;
  /** §8.1's schedule for `RATE_LIMITED`; the panel owns the timing. */
  retryDelaysMs?: number[];
  /**
   * §13.2 G3: how long to wait before re-sending an `interrupt` whose echo is
   * still behind the panel's generation.
   */
  interruptRetryMs?: number;
  /** `host.dispose`: release the frame's microphone when the page goes away. */
  onDispose?: () => void;
}

/** The storage keys the panel owns. Key values live under `key:<provider>`. */
export const STORAGE_KEYS = {
  config: 'chambervoice.config',
  keyPrefix: 'key:',
} as const;

/** The instance-storage id a provider's key lives under. Never shared between providers. */
export function keyStorageKey(provider: PanelConfig['provider']): string {
  return `${STORAGE_KEYS.keyPrefix}${provider}`;
}

/**
 * §13.2 G9: the build id the panel reports must be `package.json`'s version.
 * `panel/build.mjs` reads that file and injects this constant, so there is no
 * second copy of the number to drift from it — and no fallback: a build that
 * forgets the define throws `ReferenceError` at load instead of reporting a
 * version nobody shipped.
 */
declare const __PANEL_APP_VERSION__: string;
export const PANEL_APP_VERSION = __PANEL_APP_VERSION__;

/** §4.4: the panel's poll timeout, kept from v1 (`main.ts:425`). */
export const POLL_TIMEOUT_MS = 1_000;
/** §4.4: back off on a transport error instead of spinning. */
export const POLL_BACKOFF_MS = 250;
/** §9 G5: re-read `/status` in the background this often. */
export const STATUS_INTERVAL_MS = 15_000;
/** §13.2 G3: how soon a stale `interrupt` echo is re-sent. */
export const INTERRUPT_RETRY_MS = 500;

/** Distinguishes two panels a person opened in the same millisecond. */
let panelSequence = 0;

/**
 * §13.2 G1: a panel id names *this window*, so it is minted here and never
 * written to storage. A persisted id would be handed to every window of the
 * frame, and two windows sharing one id is exactly the ambiguity this id
 * exists to prevent: the service routes a call by its owner, so a shared id
 * would put two windows behind one call.
 */
function defaultPanelId(): string {
  panelSequence += 1;
  const random = Math.random().toString(36).slice(2, 9);
  return `panel-${Date.now().toString(36)}-${panelSequence.toString(36)}-${random}`.slice(0, 64);
}

/** Phase to badge. The one place the panel decides what a phase looks like. */
export function phasePresentation(phase: CallState['phase']): { tone: StatusTone; text: string } {
  switch (phase) {
    case 'idle':
      return { tone: 'idle', text: 'Disconnected' };
    case 'connecting':
      return { tone: 'connecting', text: 'Connecting…' };
    case 'ready':
      return { tone: 'live', text: 'Connected' };
    case 'degraded':
      return { tone: 'error', text: 'Connection degraded' };
    case 'closed':
      // A `closed` phase is not proof that the call ended: Gemini and OpenAI
      // reconnect inside the adapter after emitting it. The provider socket is
      // gone, so say that much; the terminal check below decides whether the
      // call is over.
      return { tone: 'error', text: 'Connection lost' };
    default:
      return { tone: 'idle', text: 'Disconnected' };
  }
}

/**
 * A short message for an error the contract does not give a sentence to.
 *
 * §13.2 G8: the fallback is a sentence, never `err.code`. A protocol code is an
 * identifier, and the poll's 4xx notice is the one place this text is shown.
 */
function apiErrorMessage(err: ApiError): string {
  return err.message && err.message.length > 0 ? err.message : 'ChamberVoice could not read the call.';
}

/** §13.1 F5: the status line for a gate the service reported, not one we predicted. */
function gateSentence(gate: MicGate): string {
  if (gate === 'standby') return PANEL_COPY.standby;
  if (gate === 'muted') return PANEL_COPY.muted;
  return PANEL_COPY.listening;
}

/**
 * One desktop call, from attach to close.
 *
 * States: `booting` (attach + status), `idle` (attached, no call), `live`
 * (microphone open and posting), `stopped` (superseded, unauthenticated, or
 * disposed). Only `booting` and `idle` may start a call.
 */
export class CallSession {
  private readonly deps: SessionDeps;
  private readonly api: PanelApi;
  private readonly view: SessionView;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly player: AudioPlayer;

  private cursor = 0;
  /**
   * Call ids this window has left behind, newest calls included. A
   * `/audio/events` answer that was already in flight when the user hung up or
   * a new call was adopted describes the call whose id it carries: its cursor
   * still belongs to the window, but its events (an old reply chunk included)
   * must never be dispatched into the successor. Cursors are shared across a
   * window's calls, so neither the cursor nor the generation can tell those
   * batches apart; the id in the batch's own snapshot can. Only the last few
   * matter — the poll loop is serial, so an answer older than that cannot still
   * be in flight — and the set is cleared before it can grow.
   */
  private retiredCallIds = new Set<string>();
  private limits: Limits = LIMITS;
  private capabilities: CallCapabilities | null = null;
  /**
   * The service refused this window as out of date. Connect must not read the
   * unset capability matrix that follows as "no provider is configured": the
   * action is a reload, not opening the setup sheet.
   */
  private updateRequired = false;
  /**
   * The service answered the read-only proof without the scope-enforcement
   * literal. Nothing in this frame may attach, connect, upload a key, open the
   * microphone or adopt its config; reloading this window cannot repair a
   * bundle the service is missing. Sticky for this page load.
   */
  private serviceUnsupported = false;
  private config: PanelConfig | null = null;
  /** Presence only, from the last attach/status; a key's value never reaches here. */
  private keys: KeyPresence | null = null;
  private call: CallState | null = null;

  private panelId = '';
  private directory: string | null = null;
  /**
   * The coding session this window has open, as the host last reported it.
   * `null` is "none is known", which the scope treats as no access — never as
   * "the most recent one somewhere else".
   */
  private hostSessionId: string | null = null;
  private hostSessionTitle: string | null = null;
  /**
   * This call's boundary. `scope` is what the service holds; `scopeMode` is the
   * person's choice, so a navigation can refresh the id without losing it. Both
   * are per call: a new call starts again at the session.
   */
  private scope: CallScope = defaultSessionScope();
  private scopeMode: CallScopeMode = 'session';
  /** The service's epoch for this call; a panel tool from an older one is void. */
  private scopeEpoch = 0;
  /**
   * This window's position in the live call: incremented for every local
   * navigation and every boundary choice, and carried on the `scope` write.
   * The service stamps each panel decision with the value it has seen, and a
   * `show` runs only under the value the window holds now. That is a different
   * question from the scope epoch: the reach can be identical (project and
   * workspace scope) while the move the person asked for is no longer current.
   */
  private navRevision = 0;
  /**
   * The newest position the service has proved it accepted. A write refused
   * before the service saw it leaves `navRevision` ahead of this; the panel
   * then re-sends the position at the boundary the service still enforces, so
   * later decisions are stamped with where the window is rather than being
   * refused forever. The refused *choice* is never re-sent.
   */
  private confirmedNavRevision = 0;
  /** Non-zero while a scope write is in flight, so a status read cannot regress it. */
  private scopePushInFlight = 0;
  /**
   * The newest scope intent the service has proved it processed for this call.
   * A pointer, event, or status reply carrying an intent at least this high
   * settles every write up to it: the service ignores an older arrival, so an
   * unacknowledged write below this line cannot still land.
   */
  private scopeAckedIntent = 0;
  /**
   * A write whose fate is unknown: its intent number, or `null`. It stays until
   * evidence covers that intent. A later scope value or a fresh epoch is not
   * evidence: a status computed before the write reached the service can arrive
   * after it, and says nothing about whether the write can still land.
   */
  private scopeDoubtIntent: number | null = null;
  /** Corrective writes spent on the current choice; one is enough, no loops. */
  private scopeRetry = 0;
  /** Orders overlapping scope writes; only the newest reply is adopted. */
  private scopeSeq = 0;
  /**
   * Panel tool records this window has already acted on. A replayed batch (a
   * reconnect whose cursor lags) must not open the same session twice.
   */
  private readonly handledToolCalls = new Set<string>();

  private mic: MicSession | null = null;
  private micOpening = false;
  /** One notice per episode of accepted-but-unforwarded uplink audio. */
  private uplinkUnforwarded = false;
  /** True while the activity line is this panel's own uplink-congestion text. */
  private slowUplink = false;

  private polling = false;
  private pollGeneration = 0;
  private stopped = false;
  private connected = false;
  private connecting = false;
  /** True between the player's start and end callbacks. */
  private playing = false;
  /**
   * The call is ending and its audio must stay silent: set the instant Hang up
   * is pressed, a terminal close is proven, or the session stops, and cleared
   * only when a new call starts. It is not `!connected`: a call being opened
   * may legitimately emit its greeting before the connect reply lands, and a
   * reconnect keeps both the call and its queued audio.
   */
  private closing = false;
  /**
   * §R2 M2: the microphone sentence is the explanation of the panel's state, and
   * a later `/status` or batch would repaint the badge from the call state
   * ("Disconnected") within milliseconds. Pinned until the next Connect.
   */
  private micUnavailable = false;

  private playbackGeneration = 0;
  private openTurns = new Map<string, PanelRole>();
  /**
   * Reply ids a Stop or a provider interruption cut off. A generation bump only
   * says "after the Stop"; it cannot tell the stopped sentence's late tail from
   * the next reply, because the service stamps every record it emits with the
   * live generation. The reply id does. Which replies the Stop cut is read from
   * the player while the audio is still queued or sounding, because the
   * provider can finish a turn before playback does. A late chunk for a stopped
   * id never starts again, for the life of the call.
   */
  private stoppedTurns = new Set<string>();
  /**
   * Every assistant reply this call has named, whether by transcript or by
   * audio. A repeat Stop needs it to tell "nothing new since the reply I already
   * stopped" from "a reply appeared after that Stop".
   */
  private seenAssistantTurns = new Set<string>();
  /**
   * The replies the last Stop observed. A second Stop on the same set repeats
   * that Stop instead of naming whatever the panel knows now: a reply that was
   * already streaming when the user pressed Stop must not become the target of
   * a later press that saw nothing new.
   */
  private lastStop: { callId: string | null; seen: ReadonlySet<string> } | null = null;

  private disposed = false;
  private interruptTimer: ReturnType<typeof setTimeout> | null = null;
  private interruptInFlight = false;
  private interruptQueued = false;
  /** A Stop that arrived while `connect` was in flight; sent once the call is adopted. */
  private pendingInterruptReason: 'operator' | null = null;
  /** The reply that held Stop named, kept across the held/queued re-send. */
  private pendingInterruptTarget: string | null = null;

  private usage: CallUsage | null = null;
  private usageAt = 0;
  private usageTimer: ReturnType<typeof setInterval> | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private warnedSessionLimit = false;
  /** §R2 B3: the `at` of the last snapshot error rendered, so one is one line. */
  private lastErrorAt = 0;
  /** §R5: the last notice sentence delivered, so one condition is one notice. */
  private lastNotice: string | null = null;
  /**
   * One terminal check at a time. A `closed` band can produce several reads
   * (the event, the 15 s status, a reconnect's second close); they all ask the
   * same question, and the latest answer decides.
   */
  private terminalCheckInFlight = false;
  /**
   * True between a socket loss/degradation and the next authoritative `ready`.
   * The batch's inline `call` is often applied before the authoritative
   * `call_state` that follows it, so `previous.phase` alone cannot tell the
   * recovery branch that the panel is still showing "Connection lost".
   */
  private connectionTrouble = false;

  private retryAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Bumped whenever the panel writes setup (Save, or a restored stored key). A
   * `/status` read that started before the write describes the old setup;
   * applying it would repaint the provider the user already replaced.
   */
  private setupEpoch = 0;
  /**
   * One exclusion boundary for setup writes and connect preparation. A restore
   * dispatched before a Save, or a Save dispatched before Connect, must commit
   * in that order: a control reply that lands later must not overwrite the
   * operator's newer choice.
   */
  private setupQueue: Promise<void> = Promise.resolve();
  /**
   * The last sentence handed to `setStatusLine`. The view exposes no read for
   * it, and one repair (a successful Save answering a failed restore) needs to
   * know which sentence is currently on the single announced line.
   */
  private statusSentence: string | null = null;

  constructor(deps: SessionDeps) {
    this.deps = deps;
    this.api = deps.api;
    this.view = deps.view;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.player =
      deps.createPlayer?.() ??
      new AudioPlayer({
        createContext: deps.createPlaybackContext,
        onVolumeChange: (volume) => this.view.setPlaybackLevel(volume),
        onPlaybackStateChange: (isPlaying) => {
          this.playing = isPlaying;
          this.view.setPlayback(isPlaying);
          if (this.stopped) return;
          if (isPlaying) {
            this.view.setPhase('speaking', 'Speaking');
          } else if (this.connected && !this.connecting && !this.micUnavailable && this.call) {
            // Playback ending is not a call-state change. The phase keeps its
            // own tone (a degraded call stays an error, a reconnect stays
            // lost), and the sentence below comes from the call, never from
            // "not playing".
            const presentation = phasePresentation(this.call.phase);
            this.view.setPhase(presentation.tone, presentation.text);
          }
          this.renderCallSentence();
        },
      });
  }

  // ---------- boot ----------

  /**
   * Serialises the operations that write setup or prepare a dial. The queue is
   * a promise chain, not a flag: an operation already dispatched cannot be
   * cancelled, so the next one waits for it instead of racing it. Every path
   * releases in `finally`, including a stop or a transport failure, so a dead
   * operation cannot hold the boundary forever.
   */
  private async runSetupExclusive<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.setupQueue;
    let release!: () => void;
    this.setupQueue = previous.then(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }

  /**
   * §11 C2 item 2, in order: attach, one `/status`, then the poll loop. Nothing
   * else happens on load: the microphone is opened only from a Connect click.
   *
   * `context` is the host's per-window truth: the directory this window shows
   * and the coding session that is open in it. The scope starts at that session
   * — not at a global "most recent", which is what a second window would then
   * silently inherit.
   */
  async start(
    input:
      | string
      | null
      | { directory: string | null; sessionId: string | null; sessionTitle?: string | null },
  ): Promise<void> {
    // A bare directory is the pre-scope call shape: it is how the older panel
    // and the direct-service fixtures describe a window, and a named directory
    // there has always meant "this project", not "the session in it". The panel
    // itself always passes the object, so its default stays the open session.
    const legacy = input === null || typeof input === 'string';
    const context = legacy
      ? { directory: input as string | null, sessionId: null, sessionTitle: null }
      : input;
    this.directory = context.directory;
    this.hostSessionId = context.sessionId;
    this.hostSessionTitle = context.sessionTitle ?? null;
    this.scopeMode = legacy && context.directory !== null ? 'project' : 'session';
    this.scope = this.scopeFor(this.scopeMode);
    // No scope is painted before the service proves it can enforce one. The
    // attach reply is the first confirmed boundary; painting the window's own
    // choice here would show access the service never agreed to, and an older
    // service is precisely the one that never can.
    // §13.2 G1: one id per window, minted here, never read back from storage.
    this.panelId = this.deps.panelId ?? defaultPanelId();
    // §13.2 G13: the SDK envelope has no headers, so the same id rides the query
    // of every route that has to name this window.
    this.api.setPanelId(this.panelId);

    // The read-only proof, before the lease-changing handshake. A service that
    // predates scope enforcement answers this and nothing else; the panel then
    // refuses locally instead of sending an attach it cannot constrain.
    let proven: boolean;
    try {
      proven = await this.proveServiceSupport();
    } catch (err) {
      if (!this.stopped) this.handleApiError(err, 'health');
      return;
    }
    if (this.stopped) return;
    if (!proven) {
      this.refuseUnsupportedService();
      return;
    }

    try {
      // `attach-confirmed`, not `attach`: a service that swaps back to a build
      // without this action refuses it before touching presence, context,
      // provider or ownership. A payload field cannot make that promise.
      const attached = await this.api.control({
        v: 2,
        action: 'attach-confirmed',
        payload: {
          panelId: this.panelId,
          appVersion: PANEL_APP_VERSION,
          directory: context.directory,
          scope: this.scope,
          scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
          toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
          positionRepair: POSITION_REPAIR_CAPABILITY,
          safeSpeechStop: SAFE_SPEECH_STOP_CAPABILITY,
        },
      });
      this.serviceAnswered();
      this.applyAttach(attached);
      await this.runSetupExclusive(async () => {
        await this.restoreStoredSetup(attached.keys);
        if (this.stopped) return;
        await this.refreshStatus();
      });
    } catch (err) {
      // The proof held a moment ago, but the service may have changed before
      // this request. `attach-confirmed` is refused by a historical service as
      // an unknown action; read the proof again before reporting a generic
      // failure, so the screen names the mismatch rather than a bad request.
      if (await this.confirmServiceMismatch()) return;
      if (this.stopped) return;
      this.handleApiError(err, 'attach');
      return;
    }

    // `applyStatus` can stop the session on a terminal close; nothing else
    // should start in that case.
    if (this.stopped) return;
    this.startPoll();
    this.startStatusTimer();
    this.startUsageTimer();
  }

  private applyAttach(reply: AttachResponseBody): void {
    this.applyCall(reply.call, true);
    this.adoptScope(reply.scope, this.scopeEpoch);
    this.capabilities = reply.capabilities;
    this.config = reply.config;
    this.keys = reply.keys;
    this.cursor = reply.cursor;
    this.limits = reply.limits;
    this.view.setConfig(reply.config);
    this.view.setCapabilities(reply.capabilities);
  }

  // ---------- scope ----------

  /** The boundary this window's next call would use, from its own choice. */
  currentScope(): CallScope {
    return this.scopeFor(this.scopeMode);
  }

  /** A mode resolved against the host's current context. */
  private scopeFor(mode: CallScopeMode): CallScope {
    if (mode === 'session') {
      return { mode, sessionId: this.hostSessionId, directory: this.directory };
    }
    // Project and workspace name no session: the project is the window's
    // directory, and workspace needs none at all.
    return { mode, sessionId: null, directory: this.directory };
  }

  /** The visible target under a scope: a title, a folder, or "everything". */
  private scopeTarget(scope: CallScope): string {
    if (scope.mode === 'workspace') return PANEL_COPY.scopeEverything;
    if (scope.mode === 'project') {
      return folderOf(scope.directory) ?? PANEL_COPY.scopeNoProject;
    }
    if (scope.sessionId === null) return PANEL_COPY.scopeNoSession;
    return this.hostSessionId === scope.sessionId && this.hostSessionTitle
      ? this.hostSessionTitle
      : scope.sessionId;
  }

  /**
   * Record the newest intent the service says it processed. This is the only
   * evidence that settles a write whose reply was lost: a scope value on its
   * own cannot distinguish "applied" from "the snapshot predates the write".
   * An older intent never lowers the mark.
   */
  private acknowledgeScopeIntent(intent: number | undefined): void {
    if (typeof intent !== 'number' || !Number.isFinite(intent)) return;
    if (intent > this.scopeAckedIntent) this.scopeAckedIntent = intent;
    if (
      this.scopeDoubtIntent !== null &&
      this.scopeAckedIntent >= this.scopeDoubtIntent
    ) {
      this.scopeDoubtIntent = null;
    }
  }

  /** Paint the boundary the service confirmed, with its epoch and acknowledged intent. */
  private adoptScope(
    scope: CallScope | undefined,
    epoch: number | undefined,
    intent?: number,
  ): void {
    // An older service answers without a scope. It enforces nothing per call,
    // so the panel keeps the boundary it has rather than painting `undefined`
    // or widening itself on a field that never arrived.
    if (!scope) return;
    if (scope.mode !== 'session' && scope.mode !== 'project' && scope.mode !== 'workspace') return;
    this.scope = scope;
    this.scopeMode = scope.mode;
    if (typeof epoch === 'number') {
      // The newest reach this window has painted. Whether a move is still
      // current is answered by the position revision on the record, not by
      // this value: the reach can be identical after a navigation.
      this.scopeEpoch = epoch;
    }
    // Evidence without an intent (attach, connect) is the call's starting
    // point, not an answer to a write this panel is waiting on.
    this.acknowledgeScopeIntent(intent);
    this.paintScope();
  }

  /**
   * Paint the scope bar from the two facts it must never merge: the boundary
   * last confirmed (`scope`) and whether a newer choice is still unanswered.
   *
   * While a write is on its way the control shows the request. Once its fate is
   * unknown — it may have applied, and no reply or read says which — the
   * control falls back to the confirmed mode and the target line is marked as
   * not guaranteed. The target always names the confirmed boundary, never the
   * request: a narrower request must not look like access already granted.
   */
  private paintScope(): void {
    const target = this.scopeTarget(this.scope);
    const inFlight = this.scopePushInFlight > 0;
    const unsettled = this.scopeDoubtIntent !== null;
    if (!inFlight && !unsettled) {
      this.view.setScope(this.scope, target);
      return;
    }
    this.view.setScope(this.scope, target, inFlight ? this.scopeMode : undefined, !inFlight);
  }

  /**
   * The host's per-window context changed: a second `ready`, a `directory`
   * message, a `session` message, or a close.
   *
   * This is the only source of "which session is open here". The panel never
   * asks the service for "the latest session": that answer is global, and a
   * second window would adopt another window's work. While a call is live in
   * session mode the new id is pushed to the service, which bumps the epoch so
   * a `show` resolved against the old one cannot still move the screen. A null
   * session narrows to no access; it never widens to the project.
   */
  async applyHostContext(context: {
    directory: string | null;
    sessionId: string | null;
    sessionTitle?: string | null;
  }): Promise<void> {
    // A `ready` that repeats the same window (a theme change) is not a
    // navigation: it must not invalidate a request or write anything.
    const navigation =
      context.directory !== this.directory || context.sessionId !== this.hostSessionId;
    this.directory = context.directory;
    this.hostSessionId = context.sessionId;
    this.hostSessionTitle = context.sessionTitle ?? null;
    // No boundary is confirmed against this service, so a navigation must not
    // repaint one. Keep the host context above for the note the refusal shows,
    // but leave the scope bar in its explicit unavailable state.
    if (this.serviceUnsupported) return;
    const next = this.scopeFor(this.scopeMode);
    if (!this.connected) {
      // With no live call there is nothing to confirm: this is the next
      // call's choice, not an uncertain boundary.
      this.scope = next;
      this.scopeDoubtIntent = null;
      this.view.setScope(this.scope, this.scopeTarget(this.scope));
      // A move made while the call is connecting is still carried to the
      // service once it exists. Only a real navigation advances the position;
      // a repaint with the same window must not reset it, or a theme change
      // during the dial would erase that move and let a pre-move `show` look
      // current. The position is reset at the call boundary instead
      // (`resetScopeForNextCall`).
      if (navigation) this.navRevision += 1;
      return;
    }
    if (!navigation) {
      // A live call's repaint is not a confirmation. If a write's fate is
      // still unknown, this must keep saying so rather than washing the
      // doubt off the bar with an unrelated `ready`.
      this.paintScope();
      return;
    }
    // The person has moved this window. The revision is local and immediate:
    // a record decided under the previous one is stale before any reply
    // lands, even when the reach is identical. Send the write even when the
    // boundary value did not change, so the service learns the position.
    this.navRevision += 1;
    await this.pushScope(next);
  }

  /**
   * The person's scope choice in this window. An explicit action, never
   * something the model can ask for: a tool cannot widen the call it runs in.
   */
  async setScopeMode(mode: CallScopeMode): Promise<void> {
    // The service cannot enforce any choice, so none may be painted as if it
    // could. The control is disabled; a programmatic dispatch gets silence.
    if (this.serviceUnsupported) return;
    if (mode === 'project' && (this.directory === null || this.directory.trim() === '')) {
      this.notify(PANEL_COPY.scopeProjectUnavailable, 'warn');
      return;
    }
    const next = this.scopeFor(mode);
    const changed = !sameScope(next, this.scope);
    this.scopeMode = mode;
    this.scopeRetry = 0;
    if (!this.connected) {
      this.scope = next;
      this.scopeDoubtIntent = null;
      this.view.setScope(this.scope, this.scopeTarget(this.scope));
      return;
    }
    // A live call is enforced by the service. Choosing the boundary already
    // confirmed is still a write when something older may be on its way: it is
    // how the person overrules a change that has not settled. Dropping it would
    // let that older write win and leave more access than the last choice.
    const outstanding = this.scopePushInFlight > 0 || this.scopeDoubtIntent !== null;
    if (!changed && !outstanding) {
      this.paintScope();
      return;
    }
    // A boundary choice is a position change too: a `show` decided under the
    // reach the person is leaving is no longer current, even before the
    // service confirms the new boundary.
    this.navRevision += 1;
    await this.pushScope(next);
  }

  /**
   * Tell the service about a live boundary change.
   *
   * Each write carries this window's intent number. The service ignores an
   * intent older than the one it already applied, so two writes that arrive in
   * the opposite order from the one they were made in cannot leave access on
   * the choice the person replaced. Locally only the newest answer is adopted:
   * a navigation during an earlier push must not let the older one land last.
   *
   * A definite refusal repaints the confirmed boundary and re-reads `/status`.
   * A write that may have applied is reconciled against the service before the
   * screen claims anything: a reply lost on the way back is not a refusal.
   */
  /**
   * The service answered this write with a refusal that proves it was not
   * applied: a structured 4xx from the scope route. A 5xx, or a body that is
   * not the contract, may be a proxy or a service that failed *after* applying
   * the change; those leave the write's fate unknown, not refused.
   */
  private isDefiniteScopeRefusal(err: unknown): boolean {
    if (!(err instanceof ApiError)) return false;
    if (err.status >= 500) return false;
    return (
      err.code === 'BAD_REQUEST' ||
      err.code === 'NO_CALL' ||
      err.code === 'UNAUTHENTICATED' ||
      err.code === 'PANEL_UPDATE_REQUIRED'
    );
  }

  private async pushScope(scope: CallScope): Promise<void> {
    const seq = ++this.scopeSeq;
    const sentRevision = this.navRevision;
    this.scopePushInFlight += 1;
    // Show the request at once; the target keeps naming the confirmed boundary.
    this.paintScope();
    let outcome: 'confirmed' | 'refused' | 'unknown' = 'unknown';
    let refusal: ApiError | null = null;
    try {
      const reply = await this.api.control({
        v: 2,
        action: 'scope',
        payload: { scope, intent: seq, navRevision: sentRevision, ...this.callBinding() },
      });
      this.serviceAnswered();
      if (this.stopped || seq !== this.scopeSeq) return;
      // This reply names the call that asked. A push parked across a redial
      // belongs to the call that ended, even if no newer push has run: adopting
      // it would repaint the new call with access nobody chose. An older epoch
      // is the same staleness within one call.
      if (reply.callId !== null && reply.callId !== (this.call?.callId ?? null)) return;
      if (reply.scopeEpoch < this.scopeEpoch) return;
      this.adoptScope(reply.scope, reply.scopeEpoch, reply.scopeIntent);
      // The acknowledged intent, not the scope value, proves this write was
      // processed: a same-value choice is a real write the service must answer,
      // and validation may trim the value it stores.
      if (reply.scopeIntent >= seq) outcome = 'confirmed';
    } catch (err) {
      if (this.stopped || seq !== this.scopeSeq) return;
      outcome = this.isDefiniteScopeRefusal(err) ? 'refused' : 'unknown';
      if (outcome === 'refused' && err instanceof ApiError) refusal = err;
    } finally {
      this.scopePushInFlight -= 1;
      // A push can end without a verdict this panel may adopt (superseded by a
      // newer write, a reply from the ended call, an older epoch). The bar must
      // not keep showing a request once none is in flight: that marker is a
      // statement about *now*, and it would otherwise outlive its write.
      if (!this.stopped && this.scopePushInFlight === 0) this.paintScope();
    }
    if (this.stopped || seq !== this.scopeSeq) return;
    if (outcome === 'confirmed') {
      // `adoptScope` clears the doubt this write's reply covers. The service
      // proved it processed this intent, so the position it now stamps is the
      // one this write carried.
      this.confirmedNavRevision = Math.max(this.confirmedNavRevision, sentRevision);
      this.paintScope();
      return;
    }
    if (outcome === 'refused') {
      // This write is settled: it was not applied and must not be resent. A
      // refusal that names a stale panel gets the reload sentence, not the
      // generic "kept its previous scope" line.
      if (refusal?.code === 'PANEL_UPDATE_REQUIRED') {
        this.updateRequired = true;
        this.announceUpdateRequired();
      } else {
        this.notify(PANEL_COPY.scopeRefused, 'warn');
      }
      // The service kept the boundary it had. Show that one again before the
      // read: a refusal names no scope, and a read is the authority.
      this.scopeMode = this.scope.mode;
      // A refusal settles *this* write only. If an earlier write's fate is
      // still unknown, the boundary on screen may still move when it lands, so
      // the marker stays: one write being refused says nothing about another.
      this.paintScope();
      // The refused choice is not re-sent, but the window may have moved. If
      // this write was the one that would have told the service where, every
      // later decision would be stamped with the older position and refused by
      // this panel for the rest of the call. Repair the *position* and nothing
      // else: the service answers with the boundary it already enforces, so no
      // access changes and a cached broader boundary can never be replayed.
      // Records decided before the move keep the older stamp and stay refused;
      // the recovery must not resurrect them. An earlier write whose fate is
      // still unknown is settled only when the repair reply's intent covers it:
      // the reply is a snapshot, not proof that a delayed write cannot still
      // land, so the marker stays otherwise.
      if (refusal?.code === 'BAD_REQUEST') await this.repairPosition();
      await this.refreshStatus();
      return;
    }
    // Neither its reply nor its refusal arrived. A `scope` record for this
    // intent may already have arrived while the request was on the wire; that
    // is proof, so only an uncovered intent becomes doubt.
    if (this.scopeAckedIntent >= seq) {
      this.paintScope();
      return;
    }
    this.scopeDoubtIntent = seq;
    this.paintScope();
    await this.reconcileScope(seq, scope);
  }

  /**
   * Repair this window's position, without touching the boundary.
   *
   * Used after a definite refusal: that write did not apply, but the person may
   * have moved, and every later decision is stamped with the newer position.
   * Without a repair, later legitimate moves are refused for the rest of the
   * call, and an earlier write whose repair read was lost stays in doubt.
   *
   * The request names no boundary. The service raises the revision it stamps on
   * this call's decisions (never lowering it) and answers with the boundary,
   * epoch and human intent it already enforces, which is painted here. So a
   * cached broader boundary is never replayed, an applied narrowing whose
   * acknowledgement was lost is never undone, and a newer human choice is never
   * replaced. The reply's intent, not its position, is the evidence that can
   * settle an earlier write whose fate was unknown; a position tells nothing
   * about a request that may still be on the wire. One request only; a newer
   * scope write already on its way is not superseded. If the answer is
   * unavailable or incompatible, the call stays unconfirmed: no scope write is
   * sent as a fallback.
   */
  private async repairPosition(): Promise<void> {
    if (!this.connected) return;
    if (this.scopePushInFlight > 0) return;
    if (this.navRevision <= this.confirmedNavRevision) return;
    const sentRevision = this.navRevision;
    // A scope write that starts during the repair owns the outcome; this reply
    // describes the boundary before it and must not repaint over it.
    const sentSeq = this.scopeSeq;
    try {
      const reply = await this.api.control({
        v: 2,
        action: 'position',
        payload: { navRevision: sentRevision, ...this.callBinding() },
      });
      this.serviceAnswered();
      if (this.stopped || reply.action !== 'position') return;
      if (sentSeq !== this.scopeSeq) return;
      if (this.scopePushInFlight > 0) return;
      // A reply that names another call is not this window's evidence, and an
      // older reach cannot describe the call this window holds now.
      if (reply.callId !== null && reply.callId !== (this.call?.callId ?? null)) return;
      if (typeof reply.scopeEpoch !== 'number' || !Number.isInteger(reply.scopeEpoch)) return;
      if (reply.scopeEpoch < this.scopeEpoch) return;
      // The service answers with the position it now stamps. One below the one
      // sent is not a repair, so it is not evidence of anything.
      if (typeof reply.navRevision !== 'number' || !Number.isInteger(reply.navRevision)) return;
      if (reply.navRevision < sentRevision) return;
      const scope = validateCallScope(reply.scope);
      if (!scope.ok) return;
      // The boundary painted is the service's own, never this window's cached
      // one: an acknowledgement lost after an applied narrowing is recovered as
      // the narrowing, not undone. The reply's intent, not the position, is the
      // evidence that settles an earlier unknown write: it is the service's
      // own ordered intent, and only an answer that covers that write proves it
      // was processed. A position reply is a snapshot; the write it does not
      // mention may still be on the wire and may still land, so the marker
      // stays unless `adoptScope` can acknowledge the covering intent. This is
      // the same rule `reconcileScope` applies to a status read.
      this.adoptScope(
        scope.scope,
        reply.scopeEpoch,
        typeof reply.scopeIntent === 'number' && Number.isInteger(reply.scopeIntent)
          ? reply.scopeIntent
          : undefined,
      );
      this.confirmedNavRevision = Math.max(this.confirmedNavRevision, reply.navRevision);
      this.paintScope();
    } catch {
      // Unavailable, refused or incompatible. Fail closed: keep whatever doubt
      // exists marked, send no scope, and never replay the refused choice.
      if (this.scopeDoubtIntent !== null) this.notify(PANEL_COPY.scopeUnconfirmed, 'warn');
      this.paintScope();
    }
  }

  /**
   * After a write whose fate is unknown, ask the service what it enforces now.
   * The read is issued only after the push stops counting as in flight, so the
   * status gate can adopt it — the point of the read is to be believed.
   *
   * A snapshot only settles the write when its acknowledged intent covers that
   * write. A snapshot read later but computed before the write reached the
   * service carries a lower intent; it is not proof the write cannot still land.
   * In that case the newest choice is sent once more with a newer intent, which
   * is the only bounded way to settle it without guessing. When no answer
   * comes, the bar keeps saying the boundary is not guaranteed.
   */
  private async reconcileScope(seq: number, scope: CallScope): Promise<void> {
    const status = await this.readStatus();
    if (this.stopped || seq !== this.scopeSeq) return;
    const liveCallId = this.call?.callId ?? null;
    const authoritative =
      this.connected &&
      status !== null &&
      liveCallId !== null &&
      status.call.callId === liveCallId;
    if (!authoritative) {
      this.paintScope();
      this.notify(PANEL_COPY.scopeUnconfirmed, 'warn');
      return;
    }
    // The write itself is proven processed and its value adopted. The intent
    // alone is not enough: it is recorded only together with the painted value.
    if (this.scopeAckedIntent >= seq) {
      this.paintScope();
      return;
    }
    if (this.scopeRetry < 1) {
      this.scopeRetry += 1;
      // The read may have adopted the service's older boundary into `scopeMode`;
      // the retry is the person's choice, and the bar must show that request.
      this.scopeMode = scope.mode;
      await this.pushScope(scope);
      return;
    }
    this.paintScope();
  }

  /** A call's widened boundary ends with the call: the next one starts at the session. */
  private resetScopeForNextCall(): void {
    // A push still in flight belongs to the call that just ended. Bumping the
    // sequence voids its reply before it can land in the next call.
    this.scopeSeq += 1;
    this.scopeMode = 'session';
    this.scopeEpoch = 0;
    // The position belongs to the call that ended; the next call starts at the
    // same zero the service's new context will.
    this.navRevision = 0;
    this.confirmedNavRevision = 0;
    this.scopeAckedIntent = 0;
    this.scopeDoubtIntent = null;
    this.scopeRetry = 0;
    this.scope = this.scopeFor('session');
    // Painted without the pending marker: the write that is still outstanding
    // belongs to the call that ended, not to this one.
    this.view.setScope(this.scope, this.scopeTarget(this.scope));
  }

  /**
   * Push what this window saved last time. The service keeps keys in memory
   * only, so a restarted service starts with none; the panel is the durable
   * copy. Only the active provider's key is sent, and only when the service
   * says it has none — the panel never re-sends a key over one it did not set.
   *
   * Returns `failed` only when something was attempted and did not land; an
   * absent or already-current stored setup is `ok` and says nothing.
   */
  private async restoreStoredSetup(keys: KeyPresence | undefined): Promise<'ok' | 'failed'> {
    let stored: unknown;
    try {
      stored = await this.deps.storage.get(STORAGE_KEYS.config);
    } catch {
      return 'failed';
    }
    if (!isStoredConfig(stored)) return 'ok';
    const provider = stored.provider;
    if (!(PROVIDER_IDS as readonly string[]).includes(provider)) return 'ok';

    const current = this.config;
    const differs =
      !current ||
      current.provider !== provider ||
      current.model !== stored.model ||
      (current.voice ?? null) !== stored.voice;

    let apiKey: string | undefined;
    if (keys && keys[provider as keyof KeyPresence] === false) {
      try {
        const raw = await this.deps.storage.get(keyStorageKey(provider));
        if (typeof raw === 'string' && raw.trim().length > 0) apiKey = raw.trim();
      } catch {
        // No readable key; the user can paste one in Settings.
      }
    }
    if (!differs && apiKey === undefined) return 'ok';

    try {
      const reply = await this.api.control({
        v: 2,
        action: 'config',
        payload: { provider, model: stored.model, voice: stored.voice, ...(apiKey ? { apiKey } : {}) },
      });
      this.serviceAnswered();
      this.config = reply.config;
      this.view.setConfig(reply.config);
      this.setupEpoch += 1;
      if (!this.capabilities || reply.config.provider !== this.call?.provider) {
        await this.refreshStatus();
      }
      return 'ok';
    } catch {
      // The drawer still shows the stored values; Save repairs the service.
      return 'failed';
    }
  }

  private async refreshStatus(): Promise<void> {
    await this.readStatus();
  }

  /** One `/status` read, applied under its own staleness gates, or `null`. */
  private async readStatus(): Promise<StatusResponse | null> {
    const epoch = this.setupEpoch;
    const callIdAtRead = this.call?.callId ?? null;
    try {
      const status = await this.api.status();
      // §R4: a read that resolves after the session ended describes a window
      // that no longer exists. Adopting it would repaint over the reason the
      // session stopped. A refused service is the same: its snapshot cannot
      // describe a boundary this window may rely on.
      if (this.stopped || this.serviceUnsupported) return null;
      this.serviceAnswered();
      // A Save or a restored key landed while this read was in flight. Its
      // config and keys predate that write, so applying them would regress the
      // setup the user just saved; the write's own reply is the newer truth.
      // The rest of the snapshot (call, usage) is still applied.
      this.applyStatus(status, epoch !== this.setupEpoch, callIdAtRead);
      return status;
    } catch (err) {
      this.handleApiError(err, 'status');
      return null;
    }
  }

  private applyStatus(
    status: StatusResponse,
    setupIsStale = false,
    callIdAtRead: string | null = this.call?.callId ?? null,
  ): void {
    // A batch or a read can land after the refusal; neither may adopt a call,
    // config or scope from a service that cannot enforce the boundary.
    if (this.serviceUnsupported) return;
    // §R4: `/status` is caller-scoped, so a snapshot can only describe this
    // window's own call. Ownership is a property of the call (who started it),
    // not of the reply, so there is nothing here to compare and nothing to stop
    // over: a second window's call is simply not in this response.

    // A status read dispatched before a call was adopted describes the state
    // before that call. It may still fill config and usage, but it must not
    // replace the newer call identity with `null` (the parked-idle snapshot
    // after Connect). A snapshot that names the adopted call, or a panel that
    // adopted nothing during the read, is still adopted normally — including a
    // current terminal close.
    const adoptedCallId = this.call?.callId ?? null;
    const adoptCall =
      adoptedCallId === null ||
      adoptedCallId === callIdAtRead ||
      status.call.callId === adoptedCallId;
    if (adoptCall) {
      this.applyCall(status.call, true);
      // `/status` can also be the first place a live panel learns the provider
      // closed (the 15 s refresh). Ask the same terminal question; the event path
      // and this one share the in-flight guard.
      if (this.connected && status.call.phase === 'closed') {
        void this.confirmTerminalClose(status.call.callId);
      }
    }
    if (!setupIsStale) {
      this.capabilities = status.capabilities;
      this.config = status.config;
      this.keys = status.keys;
      this.view.setConfig(status.config);
      this.view.setCapabilities(status.capabilities);
    }
    this.limits = status.limits;
    // The service's boundary is the enforced one; a status read is also the
    // repair when a scope write failed. A read that started before a newer
    // choice must not regress it, so no adoption while one is in flight.
    //
    // A read while no call is live describes the *next* call's standing state,
    // which after a hang-up is still the scope the ended call had. Adopting it
    // would undo `resetScopeForNextCall` and let the 15 s poll silently re-widen
    // the next call. Only a live call's boundary is this window's to adopt; an
    // idle one is painted by the person's own choice and the attach reply.
    //
    // The reply must also describe *this* call, at its current revision. A reply
    // parked across a redial names the call that ended; adopting its scope
    // repaints access the new call never had, and the next navigation pushes
    // that repainted boundary to the service. Within one call an older epoch is
    // older truth: a reply computed before the person narrowed must not undo it.
    const liveCallId = this.call?.callId ?? null;
    const describesLiveCall = liveCallId !== null && status.call.callId === liveCallId;
    // Acknowledgement rides with adoption: `adoptScope` records the intent only
    // when it also paints the value. A read that cannot be adopted yet (a push
    // still in flight, an older revision) therefore confirms nothing, and an
    // acknowledged number can never certify a boundary older than its value.
    if (
      this.connected &&
      describesLiveCall &&
      this.scopePushInFlight === 0 &&
      status.scopeEpoch >= this.scopeEpoch
    ) {
      this.adoptScope(status.scope, status.scopeEpoch, status.scopeIntent);
    }
    if (status.usage) {
      this.usage = status.usage;
      this.usageAt = status.now;
      this.renderUsage();
    }
    // §R2 B3: the service keeps `lastError` until the next successful connect, so
    // one failure would be re-rendered on every 15 s read. Same `at`, same
    // failure: already said. An older snapshot than one already shown is history.
    if (status.lastError && status.lastError.at > this.lastErrorAt) {
      this.renderServiceError(status.lastError);
    }
  }

  // ---------- notices ----------

  /** Paint and remember the one announced line; nothing else writes it here. */
  private setStatusLine(text: string): void {
    this.statusSentence = text;
    this.view.setStatusLine(text);
  }

  /**
   * §R5: a notice is a condition, not an attempt. While the same sentence keeps
   * describing the same condition it is delivered once; a different sentence
   * replaces the guard, so distinct failures are never collapsed into one. The
   * first notice of a condition always shows — silence is not the fix.
   */
  private notify(text: string, level: 'info' | 'warn'): void {
    if (this.lastNotice === text) return;
    this.lastNotice = text;
    this.view.notice(text, level);
  }

  /**
   * §R5: a request the service answered proves the condition behind an outage
   * notice has cleared, so a later, separate outage notifies again. This is the
   * clearing path; without it the guard would be a muffle.
   */
  private serviceAnswered(): void {
    this.lastNotice = null;
  }

  // ---------- connect / disconnect ----------

  /**
   * A call can only start once the selected provider has a key. Presence is the
   * service's memory, never the panel's storage: a surviving panel after a
   * service restart may hold a stored key the service has never seen, and
   * reading storage alone would open the microphone for a call the service
   * refuses.
   */
  private hasServiceKey(): boolean {
    const provider = this.config?.provider;
    if (!provider) return false;
    return this.keys?.[provider] === true;
  }

  /**
   * Push the durable setup to a service whose memory is empty, then read back
   * presence. `failed` means a write was attempted and did not land; `missing`
   * means nothing was stored or the service still has no key. Both keep the
   * device closed, but only one is an absent key.
   */
  private async restoreServiceSetup(): Promise<'restored' | 'missing' | 'failed'> {
    const push = await this.restoreStoredSetup(this.keys ?? undefined);
    if (this.stopped) return 'failed';
    await this.refreshStatus();
    if (this.stopped) return 'failed';
    if (this.hasServiceKey()) return 'restored';
    return push === 'failed' ? 'failed' : 'missing';
  }

  /**
   * §13 R5, and the order is not negotiable: the microphone is opened at the
   * device rate first, so a rejection happens before `connect` is ever sent and
   * the service stays at `phase:'idle'`. Only after the service names the input
   * rate does the panel start posting.
   *
   * Setup preparation and the dial share the setup boundary, so a Save that is
   * already in flight lands before this dial and a Save that starts during it
   * waits for the call. Once the service has the call, `CONFIG_LOCKED` is the
   * service's own refusal, not a race here.
   */
  async connect(): Promise<void> {
    if (this.stopped || this.connecting || this.connected) return;
    await this.runSetupExclusive(() => this.connectNow());
  }

  private async connectNow(): Promise<void> {
    if (this.stopped || this.connecting || this.connected) return;

    // The service could not prove it enforces a scope. That is not a missing
    // provider or key: no action here can repair the service bundle, so Call
    // stays blocked and the sentence names the service, not setup.
    if (this.serviceUnsupported) {
      this.announceUnsupportedService();
      return;
    }

    // A refused handshake leaves `capabilities` null. That is not the same as
    // "no provider chosen": the service already said the action is a reload,
    // and opening Settings here would blame a setup that was never the problem.
    if (this.updateRequired) {
      this.announceUpdateRequired();
      return;
    }

    // The proof is read again here, not only at start. A service can be
    // replaced while this window stays open; its `/status` then arrives from a
    // build with no scope and no keys, and the capability matrix below would
    // read that as "no key set" and open setup. That is a false setup prompt
    // for a service mismatch, and it would also open the microphone on a
    // request that cannot be enforced. `/health` is free, so ask again before
    // any device or provider decision.
    try {
      if (!(await this.proveServiceSupport())) {
        if (this.stopped) return;
        this.refuseUnsupportedService();
        return;
      }
    } catch (err) {
      if (!this.stopped) this.handleApiError(err, 'health');
      return;
    }
    if (this.stopped) return;

    if (!this.capabilities) {
      // §13.1 F1: `capabilities: null` means no provider is configured. Show the
      // picker and stop — a call cannot be opened without one, and nothing is
      // sent to the service.
      this.view.showProviderPicker();
      this.notify(PANEL_COPY.chooseProvider, 'warn');
      this.setStatusLine(PANEL_COPY.chooseProvider);
      return;
    }

    // No key means no call: open the setup sheet before touching the device.
    // A restarted service starts with no keys in memory even though this window
    // survives; the durable copy is pushed first, and only service presence
    // authorises the microphone. Without this the panel asked for the device
    // and the service then answered `MISSING_KEY`.
    if (!this.hasServiceKey()) {
      const restored = await this.restoreServiceSetup();
      if (restored !== 'restored') {
        if (this.stopped) return;
        const sentence =
          restored === 'failed'
            ? PANEL_COPY.restoreFailed
            : providerErrorCopy('MISSING_KEY', this.config?.provider ?? null).headline;
        this.view.showProviderPicker();
        this.notify(sentence, 'warn');
        this.setStatusLine(sentence);
        return;
      }
    }

    this.connecting = true;
    this.micUnavailable = false;
    // A new call starts with no inherited trouble and no sentence from the
    // previous one: the notice belongs to the call that raised it.
    this.closing = false;
    this.connectionTrouble = false;
    this.uplinkUnforwarded = false;
    this.slowUplink = false;
    this.playing = false;
    this.view.clearNotice();
    this.clearRetry();
    this.view.setConnect(PANEL_COPY.connecting, false, false, false);
    this.view.setPhase('connecting', 'Connecting…');
    this.setStatusLine(PANEL_COPY.connecting);

    try {
      await this.ensureMicrophone();
    } catch (err) {
      this.connecting = false;
      this.renderMicFailure(err);
      return;
    }

    // §R4: a dispose, or a stop from an older service's supersede, can land
    // while the microphone is opening. The session is over, and nothing below
    // may adopt a call for it.
    if (this.stopped) return;

    try {
      // The same compatibility-gated action as attach: a service that changed
      // to a build without scope enforcement refuses it before allocating.
      const reply = await this.api.control({
        v: 2,
        action: 'connect-confirmed',
        payload: {
          directory: this.directory,
          scope: this.currentScope(),
          scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY,
          toolSettlement: TOOL_SETTLEMENT_CAPABILITY,
          positionRepair: POSITION_REPAIR_CAPABILITY,
          safeSpeechStop: SAFE_SPEECH_STOP_CAPABILITY,
        },
      });
      // §R4: the session can end while this request is in flight (a Dispose, or
      // a Hang up that already took the microphone down). This window is over;
      // it must not paint a live call or start an uplink against one.
      if (this.stopped) return;
      // A Hang up can land while this reply is parked (a slow network, or the
      // device ending the call while the microphone opens). The service already
      // owns a call, but this window is over: adopt nothing, or the panel revives
      // as "Hang up" with no microphone and every later chunk refused.
      if (this.closing) {
        await this.releaseMicrophone(true);
        return;
      }
      this.serviceAnswered();
      this.connected = true;
      this.warnedSessionLimit = false;
      this.retryAttempt = 0;
      this.capabilities = reply.capabilities;
      this.view.setCapabilities(reply.capabilities);
      this.adoptScope(reply.scope, reply.scopeEpoch, 0);
      this.applyCall(reply.call, true);

      const callId = reply.call.callId;
      if (!callId) {
        throw new ApiError('INTERNAL', 'The service did not mint a call id.', false, 500);
      }
      // A navigation can land while this reply is in flight. The panel already
      // holds the newer host context, but the call was created with the scope
      // the request carried; re-push so the live call matches the window it
      // belongs to instead of staying on the session it had when it dialled.
      const latest = this.scopeFor(this.scopeMode);
      // A navigation can land before the connect reply. `sameScope` covers a
      // boundary change; the revision covers a move that kept the reach (a
      // project-scope session switch), which the service must still learn.
      if (this.navRevision > 0 || !sameScope(latest, this.scope)) await this.pushScope(latest);
      if (!callId) {
        throw new ApiError('INTERNAL', 'The service did not mint a call id.', false, 500);
      }
      this.mic?.start({ callId, sampleRate: reply.capabilities.inputAudio.sampleRate });
      this.view.setConnect(PANEL_COPY.hangUp, true, true, true);
      this.view.setSettingsLocked(true);
      this.connecting = false;
      this.view.setActivity(PANEL_COPY.listening);
      // The service held this call's uplink: another live call already has the
      // microphone. The call is fully live — playback, text and tools work —
      // but nothing is captured until the person unmutes, which is the consent.
      if (reply.captureInUse) this.notify(PANEL_COPY.microphoneShared, 'warn');
      this.renderCallSentence();
      // A Stop pressed while this reply was in flight is sent now: the call
      // exists, so its echo cannot be refused `NO_CALL` (B4).
      this.flushPendingInterrupt();
    } catch (err) {
      this.connecting = false;
      this.connected = false;
      // The call was never adopted, so a held Stop has nothing to echo into.
      this.pendingInterruptReason = null;
      this.pendingInterruptTarget = null;
      await this.releaseMicrophone(true);
      // A stopped or hung-up session has already rendered its reason; a failure
      // from an abandoned connect must not repaint it (§R4).
      if (this.stopped || this.closing) return;
      // A historical service refuses the gated action; the proof read names the
      // mismatch. Do not re-enable Call or blame the provider for it.
      if (await this.confirmServiceMismatch()) {
        this.view.setSettingsLocked(false);
        this.view.setConnect(PANEL_COPY.call, false, false, false);
        return;
      }
      this.handleApiError(err, 'connect');
      this.view.setConnect(PANEL_COPY.call, true, false, false);
      this.view.setSettingsLocked(false);
    }
  }

  /**
   * §4.3: the service accepted the chunk, but `forwarded: false` means it never
   * reached the provider (a degraded reconnect). That is silent by contract, so
   * the panel says it once per episode and re-arms when audio flows again.
   */
  private noteUplinkReply(reply: { accepted: boolean; forwarded: boolean }): void {
    // A reply that outlived the call it belongs to says nothing about the live
    // call, and must not put a warning in front of the person after Stop.
    if (!this.connected) return;
    if (!reply.accepted) return;
    if (reply.forwarded) {
      this.uplinkUnforwarded = false;
      return;
    }
    if (this.uplinkUnforwarded) return;
    this.uplinkUnforwarded = true;
    this.notify(PANEL_COPY.micNotForwarded, 'warn');
  }

  /** Open the host microphone and build the capture graph. Posts nothing yet. */
  private async ensureMicrophone(): Promise<void> {
    if (this.mic || this.micOpening) return;
    this.micOpening = true;

    const session = new MicSession({
      open: this.deps.openMicrophone,
      createContext: this.deps.createCaptureContext ?? defaultCaptureContext,
      send: (chunk: UplinkChunk, call) =>
        this.api.audioInput(toAudioInputRequest(chunk, call)).then((reply) => {
          // §R5: a forwarded chunk is a request the service answered.
          this.serviceAnswered();
          // A zero-sample final chunk carries no audio: an adapter that refuses
          // it (the Gemini path refuses empty base64) has lost nothing, so it
          // must not raise the "not reaching the model" notice.
          if (chunk.samples > 0) this.noteUplinkReply(reply);
          return reply;
        }),
      onLevel: (level) => this.view.setLevel(level),
      onEnded: (reason) => this.onMicrophoneEnded(reason),
      onOverflow: () => {
        this.slowUplink = true;
        this.view.setActivity(PANEL_COPY.networkSlow);
      },
      onRecovered: () => {
        if (!this.slowUplink) return;
        this.slowUplink = false;
        this.view.setActivity(gateSentence(this.call?.micGate ?? 'open'));
      },
      onDropped: (count, ms) => this.notify(PANEL_COPY.uplinkDropped(count, ms), 'warn'),
      onCaptureStalled: () => this.notify(PANEL_COPY.micStalled, 'warn'),
      onSilentCapture: () => this.notify(PANEL_COPY.micSilent, 'warn'),
      onLost: () => {
        // The service reports the gap itself (`notice`), so nothing is added here.
      },
      onBug: (chunk, err) => {
        // §13.1 F2: our own framing was refused. Log it, keep the call open,
        // and put no retry in front of the user.
        console.error('[panel] uplink chunk refused:', chunk.samples, (err as Error)?.message);
      },
      // `onGap` is deliberately not wired. The service turns the same missing
      // sequence numbers into one `notice` on the downlink (`Microphone audio
      // gap`), so notifying from this acknowledgement too would put two sentences
      // in front of the user for one lost chunk. The notice is also the reliable
      // half: a POST whose reply is lost is retried as `duplicate` and would
      // never report the gap here, while the notice is already in the ring.
      onFatal: (err) => this.onUplinkFatal(err),
      onSuperseded: () => this.handleSuperseded('audio/input'),
    });

    // §R2 M1: the handle is published before `open()` resolves, so a host that
    // never answers still leaves a microphone this controller can release.
    this.mic = session;

    try {
      await session.open();
      // §R4: the session can end while the host is opening the device. Publish
      // nothing and release what the open produced.
      if (this.stopped) {
        try {
          session.abort();
        } catch {
          // Releasing a failed open never needs to succeed twice.
        }
        if (this.mic === session) this.mic = null;
        return;
      }
      this.view.setMicGate('open');
    } catch (err) {
      // `abort()` closes the handle the host did open, even a partly built graph.
      try {
        session.abort();
      } catch {
        // Releasing a failed open never needs to succeed twice.
      }
      this.mic = null;
      throw err;
    } finally {
      this.micOpening = false;
    }
  }

  /** §8.2: render the exact sentence. `connect` is never sent on this path. */
  private renderMicFailure(err: unknown): void {
    const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : null;
    const copy = micErrorCopy(code);
    this.micUnavailable = true;
    this.view.setPhase('error', 'Microphone unavailable');
    this.setStatusLine(copy.sentence);
    this.view.setActivity(copy.sentence);
    // §R2: a retryable rejection hands the view a real callback, so its Retry is
    // not a button that does nothing.
    this.view.showMicError(copy.sentence, copy.retry, copy.retry ? () => void this.connect() : null);
    this.view.setConnect(PANEL_COPY.call, copy.retry, false, false);
    void this.releaseMicrophone(false);
  }

  /**
   * §13.2 G1: name the call this control is about.
   *
   * A request can outlive the call it was made for — a Stop still in flight
   * when the window reconnects — and the service answers `NO_CALL` for an id it
   * no longer holds instead of applying it to the call this window holds now.
   */
  private callBinding(): { callId?: string } {
    const callId = this.call?.callId ?? null;
    return callId === null ? {} : { callId };
  }

  async disconnect(): Promise<void> {
    if (!this.connected && !this.mic) return;

    // The call ends when the user ends it, not when the service answers: stop
    // the room before the first await. `closing` keeps the boundary shut for
    // the rest of teardown, so a poll batch already in flight cannot schedule
    // a source behind the discard. Retiring the id invalidates it outright:
    // Connect reopens `closing`, and the reply may land after that.
    this.closing = true;
    if (this.call?.callId) this.retiredCallIds.add(this.call.callId);
    this.playing = false;
    this.player.stopAndDiscard();
    this.setStatusLine(PANEL_COPY.disconnecting);
    // The call's condition ends with the call: a degraded or reconnecting
    // warning beside "Ending call…" describes a call nobody is keeping. The
    // transcript keeps what happened.
    this.view.clearNotice();
    this.view.setConnect(PANEL_COPY.disconnecting, false, true, false);
    // §7.6: flush the tail with `final: true` before the provider closes.
    await this.releaseMicrophone(true);

    let reply: ControlResponse | null = null;
    try {
      reply = await this.api.control({ v: 2, action: 'disconnect', payload: this.callBinding() });
    } catch (err) {
      // `NO_CALL` means the call already ended. `SUPERSEDED` means another
      // window owns it now and this one must not stop it: the local teardown
      // below is all that is left to do, and neither is an error to report.
      if (!(err instanceof ApiError) || (err.code !== 'NO_CALL' && err.code !== 'SUPERSEDED')) {
        this.handleApiError(err, 'disconnect');
      }
    }

    // §R4: if the session stopped (or the frame is going away) while the
    // request was in flight, the reason is already on screen. Adopting the reply
    // or running the local teardown would repaint "Disconnected" over it and
    // re-enable a button on a dead session.
    if (this.stopped) return;
    if (reply) {
      this.serviceAnswered();
      this.applyCall(reply.call, true);
    }

    this.connected = false;
    this.connecting = false;
    this.connectionTrouble = false;
    this.closeOpenTurns();
    this.view.setMicGate('muted');
    this.view.setConnect(PANEL_COPY.call, true, false, false);
    this.view.setSettingsLocked(false);
    this.view.clearNotice();
    this.view.setPhase('idle', 'Disconnected');
    this.setStatusLine(PANEL_COPY.idle);
    this.view.setActivity(PANEL_COPY.idle);
    this.resetScopeForNextCall();
  }

  private async releaseMicrophone(flush: boolean): Promise<void> {
    const mic = this.mic;
    this.mic = null;
    if (!mic) return;
    try {
      if (flush) await mic.stop();
      else mic.abort();
    } catch {
      // Releasing the device never needs to succeed twice.
    }
  }

  // ---------- terminal close ----------

  /**
   * Decide whether a provider close ended the call.
   *
   * The wire record for a close is identical in both cases: `call_state` with
   * `phase:'closed'` and the call id still attached (the service nulls it only
   * after emitting). `willReconnect` is adapter-internal and never appears in a
   * panel event. The documented state after the service has really let go is
   * `callId: null` — `CallState.callId` is nullable for exactly that — while a
   * reconnect keeps the id because the service still owns the call.
   *
   * So: re-read `/status`, which has no side effect and does not renew the
   * lease, and tear down only when it reports no call id. A failed read decides
   * nothing: the panel stays live around a lost socket, which is true, and the
   * user can still hang up.
   */
  private async confirmTerminalClose(closedCallId: string | null): Promise<void> {
    if (this.stopped || !this.connected || this.terminalCheckInFlight) return;
    this.terminalCheckInFlight = true;
    try {
      let status: StatusResponse;
      try {
        status = await this.api.status();
      } catch {
        // An unreachable service cannot prove the call ended. Say what is true
        // and leave the Hang up action in place.
        if (!this.stopped && this.connected && this.call?.phase === 'closed') {
          this.notify(PANEL_COPY.connectionUnknown, 'warn');
        }
        return;
      }
      this.serviceAnswered();
      if (this.stopped) return;
      // The panel moved on while the read was in flight: a new call, a user
      // hang-up or a reconnect that already painted `ready`. Any of these owns
      // the state now, and a late snapshot must not tear it down. This is the
      // stale-async guard, not a second guess at the socket.
      if (!this.connected || this.call?.phase !== 'closed') return;
      if ((this.call?.callId ?? null) !== closedCallId) return;
      if (status.call.callId !== null) {
        // Reconnect in progress, or already joined. If it is already back, the
        // status snapshot is newer than the close and may be adopted.
        if (status.call.phase !== 'closed') this.applyCall(status.call, true);
        return;
      }
      // Adopt the service's terminal state (phase `closed`, no call id) before
      // the teardown paints idle: the panel's own copy must not keep describing
      // a call it has just proven is over.
      this.applyCall(status.call, true);
      this.finishTerminalClose();
    } finally {
      this.terminalCheckInFlight = false;
    }
  }

  /**
   * The service has no call left. Release everything locally; never send
   * `disconnect`, because there is nothing to disconnect and the terminal close
   * already ended the provider on the service side.
   */
  private finishTerminalClose(): void {
    this.connected = false;
    this.connecting = false;
    this.closing = true;
    this.connectionTrouble = false;
    this.playing = false;
    this.clearRetry();
    this.clearInterruptRetry();
    void this.releaseMicrophone(false);
    this.player.stopAndDiscard();
    this.closeOpenTurns();
    this.stoppedTurns.clear();
    this.seenAssistantTurns.clear();
    this.lastStop = null;
    this.view.setMicGate('muted');
    this.view.setConnect(PANEL_COPY.call, true, false, false);
    this.view.setSettingsLocked(false);
    this.view.clearNotice();
    this.view.setPhase('idle', 'Disconnected');
    this.setStatusLine(PANEL_COPY.idle);
    this.view.setActivity(PANEL_COPY.idle);
    this.resetScopeForNextCall();
    this.notify(PANEL_COPY.callEnded, 'info');
  }

  // ---------- barge-in ----------

  /**
   * An explicit Stop press. This is the only caller: the panel's capture path
   * keeps no volume trigger, because a rising RMS edge cannot prove which reply
   * the person is talking over — the reply it can see may already be the answer
   * to quieter speech in the same utterance. An automatic Stop therefore comes
   * from the provider naming the turn it interrupted, never from this method.
   *
   * The press has four steps, in this order and no other:
   *   1. bump the panel's playback generation (only when nothing can be named),
   *   2. read which replies the player still holds (queued or sounding),
   *   3. stop every scheduled source and drop the queued chunks of the reply it
   *      names, including the tail that has not been scheduled yet,
   *   4. tell the service, so the provider cancels too and the bump is echoed.
   *
   * Actual playback ownership decides who is cut, because the press is about
   * the state the person saw and heard. A reply whose transcript opened but
   * whose audio has not reached this panel is not audible and is not a target;
   * one audible reply with a newer open transcript is still an unambiguous
   * Stop, not a reason to fall back to a blind floor.
   *
   * When one audible reply can be named, its id is the fence and the blind
   * generation bump is skipped: the provider may already be generating a newer
   * reply this panel has not received, and the floor would hide it. The same
   * request still tells the service (step 4), naming that reply.
   *
   * Step 4 is not optional: a bump the service never echoes leaves the panel
   * ahead of the authority, and every later chunk is dropped — a call that
   * looks alive and sounds dead.
   */
  bargeIn(reason: 'operator'): void {
    // Step 4 cannot be skipped, so a Stop is refused only when no call exists
    // at all: `connected` (the panel adopted a live call) or `connecting` (a
    // connect is in flight and the service may already have the call open — a
    // greeting can be playing before the reply lands). Keying on `!connected`
    // swallowed a Stop during that first second. A Stop during `connecting`
    // cannot leave an un-echoable bump: `echoInterrupt` holds the request until
    // the connect reply adopts the call, then sends it; it is never posted
    // against a call the service does not have yet.
    if (!this.connected && !this.connecting) return;

    // 1. Read actual playback ownership *before* stopping. The player names the
    // replies it is still holding (queued or sounding); the provider's
    // `turn_complete` is not this set — it can arrive while the audio is still
    // buffered. An empty id is not an identity and is never used.
    const held = new Set<string>();
    for (const turnId of this.player.heldTurns()) {
      if (turnId) held.add(turnId);
    }
    const openAssistant = new Set<string>();
    for (const [turnId, role] of this.openTurns) {
      if (role === 'assistant' && turnId) openAssistant.add(turnId);
    }

    // A Stop is an instruction about the state the user saw when pressing it.
    // A second press before any reply has appeared or become audible must not
    // re-aim at a newer reply the panel does not hold: the service would cancel
    // what it now has in flight, which this press never named. The set grows
    // only on a reply observed after the earlier Stop (new transcript id, or
    // audio the player accepted), so genuinely new activity still gets a fresh
    // Stop while the stopped reply's own late records change nothing.
    const known = new Set(this.seenAssistantTurns);
    for (const turnId of held) known.add(turnId);
    for (const turnId of openAssistant) known.add(turnId);
    const callId = this.call?.callId ?? null;
    const priorStop = this.lastStop;
    if (
      priorStop !== null &&
      priorStop.callId === callId &&
      held.size === 0 &&
      [...known].every((turnId) => priorStop.seen.has(turnId))
    ) {
      // Same observation as the last Stop: it already cut what it could see and
      // named it to the service. Deriving a target again here would pick a reply
      // that Stop never named.
      return;
    }
    this.lastStop = { callId, seen: known };

    // 2. Audible replies are authoritative. Cut only what is audible and
    // close only those bubbles; a newer reply known only by its transcript
    // stays open. One audible reply names the Stop for the service. With more
    // than one, the local cut is the whole stop: the protocol names one reply,
    // and a blind provider cancel could silence one the Stop did not choose.
    if (held.size > 0) {
      for (const turnId of held) this.stoppedTurns.add(turnId);
      this.player.stopTurns(held);
      for (const turnId of held) this.closeTurn(turnId, 'assistant');
      if (held.size === 1) {
        const [target] = held;
        void this.echoInterrupt(reason, target);
      }
      return;
    }

    // 3. Nothing is audible. A transcript-only reply is the only identity the
    // panel has; name it and let the service validate ownership. Several such
    // replies are genuinely ambiguous: close and fence each locally, but send
    // no untargeted cancel.
    if (openAssistant.size > 0) {
      for (const turnId of openAssistant) {
        this.stoppedTurns.add(turnId);
        this.closeTurn(turnId, 'assistant');
      }
      if (openAssistant.size === 1) {
        const [target] = openAssistant;
        void this.echoInterrupt(reason, target);
      }
      return;
    }

    // 4. No identity at all: keep the service-resolved early Stop. The floor
    // rises, every held reply is fenced by id as well, and the service stamps
    // the reply it actually interrupted.
    this.playbackGeneration = Math.max(this.playbackGeneration, this.call?.generation ?? 0) + 1;
    this.player.stopPlayback();
    this.player.dropBelow(this.playbackGeneration);
    this.closeAssistantTurns();
    // 4
    void this.echoInterrupt(reason, null);
  }

  /**
   * §13.2 G3. The local bump is ahead of the service until the service echoes a
   * generation at least as high. One that comes back lower is not accepted and
   * not announced: the interrupt is re-sent until the echo catches up, because
   * a panel left ahead of the authority drops every later chunk and looks alive
   * while sounding dead.
   *
   * A failed echo is retried too, and for the same reason: G3 says a bump the
   * service never echoed is re-sent until an echo with `gen >= playbackGeneration`
   * arrives or the call id changes. The failures that stop the loop are the ones
   * that end the call under us: `SUPERSEDED` and `UNAUTHENTICATED` end the
   * session, and `NO_CALL` says the service has no call left to echo into. The
   * retry is one timer and one request in flight at a time, so it cannot storm;
   * it ends when the call ends. A retry re-sends the reply the Stop named: without
   * it the service would fall back to cancelling whatever it now has in flight.
   */
  private async echoInterrupt(reason: 'operator', target: string | null): Promise<void> {
    if (this.stopped) return;
    if (!this.connected) {
      // B4: a Stop during `connecting`. The service may already have the call
      // open and the greeting playing, but a request sent now could still land
      // before it and be answered `NO_CALL` — the one answer that disarms the
      // retry, stranding the bump for good. Hold it until the connect reply
      // adopts the call; `connect()` flushes it. Nothing is lost: `bargeIn`
      // has already silenced the room and moved the floor.
      if (this.connecting) {
        this.pendingInterruptReason = reason;
        this.pendingInterruptTarget = target;
      }
      return;
    }
    if (this.interruptInFlight) {
      this.interruptQueued = true;
      this.pendingInterruptReason = reason;
      this.pendingInterruptTarget = target;
      return;
    }
    this.interruptInFlight = true;
    try {
      const reply = await this.api.control({
        v: 2,
        action: 'interrupt',
        payload: {
          reason,
          ...this.callBinding(),
          ...(target === null ? {} : { turnId: target }),
          // A named Stop does not raise the floor itself. Sending the current
          // one lets a service that lost an earlier echo catch up to the
          // panel instead of re-sending forever.
          generation: this.playbackGeneration,
        },
      });
      this.serviceAnswered();
      const echoed = typeof reply.generation === 'number' ? reply.generation : 0;
      if (echoed > this.playbackGeneration) {
        this.playbackGeneration = echoed;
        this.player.dropBelow(echoed);
      }
      if (echoed < this.playbackGeneration) this.scheduleInterruptRetry(reason, target);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'SUPERSEDED') {
          this.stop('superseded');
          return;
        }
        if (err.code === 'UNAUTHENTICATED') {
          this.onFatalAuth(err);
          return;
        }
        if (err.code === 'NO_CALL') {
          // §13.2 G3: `NO_CALL` is the service saying it has no provider and the
          // call phase is `idle` or `closed`. No echo can ever come from that
          // state, so the bump is un-echoable by definition and the retry ends
          // here. That is still safe while the panel believes it is live: a
          // terminal provider close repaints the phase through `call_state` and
          // `/status`, but this session stays "connected" and the microphone
          // keeps posting into a call the service no longer has (`NO_CALL`
          // again). The next `/status` does not clear that lie; only Disconnect
          // (or a supersede) tears the session down, and neither is this
          // path's job.
          this.clearInterruptRetry();
          return;
        }
      }
      // No notice: the panel stops the room locally, which is what the user
      // asked for; the service's own state is read again on the next poll.
      // §13.2 G3: the bump is still unechoed, so re-send the interrupt until it
      // is. A transport failure is the normal case for this clause, not an
      // exceptional one: without the retry the panel stays ahead of the service
      // and drops every later chunk while the badge still says Connected. The
      // target travels with the retry: dropping it would turn a named Stop into
      // a service-resolved one, which could cancel the newer reply.
      this.scheduleInterruptRetry(reason, target);
    } finally {
      this.interruptInFlight = false;
      if (this.interruptQueued) {
        this.interruptQueued = false;
        const queuedReason = this.pendingInterruptReason;
        const queuedTarget = this.pendingInterruptTarget;
        this.pendingInterruptReason = null;
        this.pendingInterruptTarget = null;
        if (queuedReason !== null) void this.echoInterrupt(queuedReason, queuedTarget);
      }
    }
  }

  private scheduleInterruptRetry(reason: 'operator', target: string | null): void {
    if (this.interruptTimer || !this.connected || this.stopped) return;
    const delay = this.deps.interruptRetryMs ?? INTERRUPT_RETRY_MS;
    this.interruptTimer = setTimeout(() => {
      this.interruptTimer = null;
      void this.echoInterrupt(reason, target);
    }, delay);
  }

  private clearInterruptRetry(): void {
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer);
      this.interruptTimer = null;
    }
    this.interruptQueued = false;
    this.pendingInterruptReason = null;
    this.pendingInterruptTarget = null;
  }

  /** B4: send the Stop that was held while the connect reply was in flight. */
  private flushPendingInterrupt(): void {
    const reason = this.pendingInterruptReason;
    if (reason === null) return;
    const target = this.pendingInterruptTarget;
    this.pendingInterruptReason = null;
    this.pendingInterruptTarget = null;
    void this.echoInterrupt(reason, target);
  }

  // ---------- poll loop ----------

  /**
   * §4.4. One request at a time, `cursor` advanced before dispatch, 250 ms
   * backoff on a transport error. `SUPERSEDED` and `UNAUTHENTICATED` end the
   * loop for good (§13 R9).
   */
  private startPoll(): void {
    if (this.polling || this.stopped) return;
    this.polling = true;
    const generation = ++this.pollGeneration;
    void this.pollLoop(generation);
  }

  private async pollLoop(generation: number): Promise<void> {
    while (this.polling && !this.stopped && generation === this.pollGeneration) {
      let batch: DownlinkBatch;
      // The cursor this window held before the batch. A service that answers
      // with a lower one has restarted or forgotten this window's call; that is
      // a discontinuity to name, not a silent rewind.
      const previousCursor = this.cursor;
      try {
        batch = await this.api.events(this.cursor, this.deps.pollTimeoutMs ?? POLL_TIMEOUT_MS);
        // §R5: the poll is the panel's liveness proof; a batch means reachable.
        this.serviceAnswered();
      } catch (err) {
        if (!this.handlePollFailure(err)) return;
        await this.sleep(this.deps.pollBackoffMs ?? POLL_BACKOFF_MS);
        continue;
      }

      // §R4: a batch that arrives after the session ended (a supersede or a
      // dispose) is history. Its inline call would repaint the panel over the
      // reason it stopped, and its events would be rendered for a dead call.
      if (this.stopped || generation !== this.pollGeneration) return;

      // The cursor moves before dispatch: a re-entrant poll can never re-deliver
      // an event this one is about to handle. It moves even when the batch is
      // discarded below: the window did receive that range, and asking for it
      // again would be a replay by another name.
      this.cursor = batch.cursor;

      // §R2 L1: an answer that describes a call this window has already hung up
      // or replaced is history. Its snapshot may not repaint the successor and
      // a chunk of the old reply must not sound over it. This is checked here
      // because `closing` is deliberately reset at the start of Connect, which
      // is exactly when such a batch lands; the call id in the batch's own
      // snapshot is what tells it apart from the new call's first records.
      const batchCallId = batch.call.callId;
      if (batchCallId !== null && this.retiredCallIds.has(batchCallId)) continue;

      // The inline `call` is the batch's snapshot and is context for the events,
      // not a correction to them: a `microphone` or `call_state` record inside
      // this batch was produced after the snapshot, so the snapshot is applied
      // first and those records win. (It is also non-authoritative for the
      // generation — §6.1 — so it can never undo a local bump.)
      this.applyCall(batch.call, false);

      // One place decides what to say about missing audio: `onTruncated`. A
      // loss raises the watermark, so `truncated` is already true for it, and
      // splitting the sentence across two call sites is how the same gap used
      // to be announced twice. A cursor below the one this window held is a
      // discontinuity even when the service reports no truncation: a restarted
      // service answers an unknown panel from an empty idle context, which is
      // `truncated: false, cursor: 0` and would otherwise be a silent rewind.
      if (batch.truncated || batch.cursor < previousCursor) {
        this.onTruncated(batch, previousCursor);
      }
      try {
        for (const event of batch.events) this.dispatch(event);
      } catch (err) {
        // §R2: a view that throws must not leave a live poll loop dead beside an
        // open microphone. Close the call; the user can Connect again.
        console.error('[panel] event dispatch failed:', (err as Error)?.message ?? err);
        this.stop('dispose');
        return;
      }
    }
  }

  /** Returns false when the loop must end. */
  private handlePollFailure(err: unknown): boolean {
    if (err instanceof ApiError) {
      if (err.code === 'SUPERSEDED') {
        // §13.2 G1/B1: a 409 is a claim. `/status` decides. Keep polling (with
        // the caller's backoff) until the recheck confirms or contradicts it, so
        // an artefact does not leave a live call with a dead poll loop.
        this.handleSuperseded('poll');
        return !this.stopped;
      }
      if (err.code === 'UNAUTHENTICATED') {
        this.onFatalAuth(err);
        return false;
      }
    }
    if (err instanceof TransportError) return true;
    if (err instanceof ApiError) {
      // A 4xx on the poll is a bug on one side; report once and back off rather
      // than hot-looping the service.
      this.notify(apiErrorMessage(err), 'warn');
      return true;
    }
    return true;
  }

  /**
   * §7.4 + §13.2 G3: the next record this panel expected is no longer
   * replayable — audio evicted under pressure, or every record (control ones
   * included) cleared by a disconnect or a replaced call — so it cannot know
   * what it missed.
   *
   * Two things happen here, and keeping them apart is the point:
   *
   *  - the generation floor rises to `max(panel, service)`, exactly as before.
   *    A truncated read never lowers it (G3); lowering would leave the panel
   *    deaf at the service's live generation while the screen still said
   *    Connected.
   *  - the audio already received and scheduled keeps playing. It belongs to
   *    this call and this generation; a hole in the records does not make it
   *    stale. Cutting it here is what turned one recoverable gap into a second,
   *    audible gap. Only a floor that actually rises (a barge-in, or a new call
   *    that now owns the generation) or a teardown may stop it; `closing`
   *    already discarded the queue.
   *
   * What gets said is decided here, once, from three distinct facts:
   *
   *  - `dropped > 0`: reply audio this window can never receive, counted by the
   *    service from the records it evicted above this window's own cursor.
   *  - `dropped === null`: speech was lost, but the count is not known (a
   *    deliberate teardown abandoned it, or the backlog outgrew the service's
   *    memory). "Some", never a fabricated number.
   *  - a batch whose cursor is below the one this window held: the service
   *    restarted or forgot this call. Nothing in the ring is replayable and
   *    nothing can be counted, so it is named as a discontinuity rather than as
   *    lost speech.
   *
   * A same-generation truncation that lost no audio record is silent: the reader
   * may have missed a `call_state` or a transcript, and saying "speech was lost"
   * for that is the false warning this repair removes.
   */
  private onTruncated(batch: DownlinkBatch, previousCursor: number): void {
    const next = Math.max(this.playbackGeneration, batch.call.generation);
    const generationRose = next > this.playbackGeneration;
    this.playbackGeneration = next;
    if (generationRose) this.player.stopPlayback();
    this.player.resetGeneration(this.playbackGeneration);
    if (!this.audioWarningsApply()) return;

    if (typeof batch.dropped === 'number' && batch.dropped > 0) {
      this.notify(PANEL_COPY.audioGap(batch.dropped), 'warn');
      return;
    }
    if (generationRose) {
      this.notify('Audio restarted: this window moved to a newer generation and could not replay what it missed.', 'warn');
      return;
    }
    if (batch.dropped === null || batch.cursor < previousCursor) {
      this.notify(PANEL_COPY.audioGapUnknown, 'warn');
    }
  }

  /**
   * An audio-loss warning is about a call the user still holds or is opening.
   * On an idle panel, or behind a teardown that already discarded the queue, it
   * describes bytes nobody is going to hear; showing it after Hang up is a
   * stale alarm. The cursor and generation bookkeeping still runs either way.
   */
  private audioWarningsApply(): boolean {
    return !this.closing && (this.connected || this.connecting);
  }

  private dispatch(event: ServiceEvent): void {
    switch (event.type) {
      case 'audio': {
        // A record that arrives after the call was ended must not schedule a
        // source, even if the ring still holds it. `closing` is the lifecycle
        // boundary, not `!connected`: a greeting may arrive before the connect
        // reply, and a reconnect keeps the call.
        if (this.closing) return;
        // `stoppedTurns` decides whether this reply is already cut. Its late
        // tail is not new activity for the next Stop; a new id is. The
        // generation gate below cannot see the tail: the service stamps it with
        // the new generation. An id-less record is left alone rather than
        // guessed at, so a provider that cannot name a turn can never make this
        // gate hide the next one.
        if (event.turnId && this.stoppedTurns.has(event.turnId)) return;
        if (event.gen < this.playbackGeneration) return;
        const accepted = this.player.play({
          gen: event.gen,
          pcmBase64: event.pcmBase64,
          sampleRate: event.sampleRate,
          ...(event.turnId ? { turnId: event.turnId } : {}),
        });
        // Only audio the player accepted counts as a reply the user observed.
        // A record the floor rejected above, a decode failure, or a padding
        // chunk shorter than a frame was never heard, so it must not arm a
        // repeat Stop — that would cancel a newer reply this press never saw.
        if (accepted && event.turnId) this.seenAssistantTurns.add(event.turnId);
        return;
      }
      case 'transcript': {
        this.renderTranscript(event);
        return;
      }
      case 'tool_call': {
        // §13 R8: only panel-executed tools are emitted. A service tool that
        // arrives here is not the panel's to run.
        if (event.executor !== 'panel') return;
        // The record belongs to the call it was decided for. A provider may
        // reuse a tool id in a fresh call, so the id alone cannot answer this;
        // the service call id can. A record from an earlier call is not this
        // window's to act on, even if its tool id looks current.
        const incarnation = this.call?.callId ?? null;
        if (event.callIncarnation !== incarnation) return;
        // One record is one decision, per call incarnation. A replayed batch
        // must not open a session twice or toggle the microphone twice, while
        // the same provider tool id in a fresh call is a new decision.
        const handledKey = `${event.callIncarnation}:${event.callId}`;
        if (this.handledToolCalls.has(handledKey)) return;
        this.handledToolCalls.add(handledKey);
        if (this.handledToolCalls.size > 200) {
          const oldest = this.handledToolCalls.values().next().value;
          if (oldest !== undefined) this.handledToolCalls.delete(oldest);
        }
        // Two different questions, two different checks.
        //
        // The reach: a record resolved under a boundary this window no longer
        // paints is not its to act on. The position: a record decided before
        // the person moved this window is stale even when the reach did not
        // change (project and workspace scope). Both must be the values this
        // window holds *now*: an older one is a boundary or position the
        // person left, and a newer or missing one is a reach or position this
        // window has not confirmed, so neither can authorize a side effect.
        // The copy names only what is actually known: a missing or future
        // position is not proof that the person's window moved.
        const revisionKnown =
          typeof event.navRevision === 'number' &&
          Number.isInteger(event.navRevision) &&
          event.navRevision >= 0;
        const positionCurrent = revisionKnown && event.navRevision === this.navRevision;
        const positionOlder = revisionKnown && event.navRevision < this.navRevision;
        const reachCurrent =
          typeof event.scopeEpoch === 'number' &&
          Number.isInteger(event.scopeEpoch) &&
          event.scopeEpoch === this.scopeEpoch;
        const reachOlder =
          typeof event.scopeEpoch === 'number' && event.scopeEpoch < this.scopeEpoch;
        if (event.name === 'show' && (!positionCurrent || !reachCurrent)) {
          const say = reachOlder
            ? PANEL_COPY.scopeChanged
            : positionOlder
              ? PANEL_COPY.windowMoved
              : PANEL_COPY.toolUnconfirmed;
          void this.postToolResult(event.callId, { ok: false, say });
          return;
        }
        void this.runPanelTool(event);
        return;
      }
      case 'scope': {
        // A scope record belongs to the call that produced it. A batch can be
        // parked across a redial, and the new call starts at a lower epoch than
        // the ended one's Workspace; comparing revisions first would let the
        // older call repaint the new one. Ownership is checked first, then the
        // revision within that call. A record from another window never
        // arrives here: the downlink is caller-scoped.
        const liveCallId = this.call?.callId ?? null;
        if (this.connected && liveCallId !== null && event.callId === liveCallId) {
          if (event.scopeEpoch >= this.scopeEpoch) {
            this.adoptScope(event.scope, event.scopeEpoch, event.scopeIntent);
          }
        }
        return;
      }
      case 'tool_result': {
        // The two `[Tool]` lines are synthesized by the service (§5.5); the
        // panel must not invent a third. Only the activity line follows.
        // §13.2 G8: the line is true for any executor — `tool_result` carries no
        // executor (shared/protocol.ts:411), so it cannot say the screen did it —
        // and it never prints the action's name. The name stays in the console
        // for whoever is debugging.
        console.debug('[panel] tool_result', event.name, event.ok ? 'ok' : 'failed');
        this.view.setActivity(event.ok ? 'That action finished.' : 'That action failed.');
        return;
      }
      case 'interrupted': {
        // A confirmation that names a reply cuts only that reply. The panel's
        // own Stop already cut locally; its echo can arrive after the next
        // reply has started, and a delayed confirmation for the stopped reply
        // must not silence its successor. Nor may it stop a newer reply that
        // is queued behind the one it names.
        const floor = this.playbackGeneration;
        this.playbackGeneration = Math.max(floor, event.gen);
        // An absent id (an older service omits the field) is "no named reply",
        // never a target: `undefined` must behave exactly like `null`.
        const target = event.turnId ?? null;
        if (target !== null) {
          this.stoppedTurns.add(target);
          // The named reply ended. Close its bubble even when its audio already
          // drained and there is no source left to stop: leaving it open strands
          // the surface in "streaming" and makes the next short user line look
          // like a backchannel. A newer reply's turn is never touched.
          this.closeTurn(target, 'assistant');
          if (this.player.heldTurns().has(target)) {
            this.player.stopTurns(new Set([target]));
          }
          return;
        }
        // No reply was named, so a raised floor is the only evidence of what
        // ended: cut the room as the legacy contract says.
        if (event.gen <= floor) return;
        this.player.stopPlayback();
        this.player.dropBelow(this.playbackGeneration);
        this.closeAssistantTurns();
        return;
      }
      case 'turn_complete': {
        // A completed turn stays in `stoppedTurns` if a Stop cut it: the tail
        // may still arrive late. Completion only closes its transcript. It is
        // not proof the user saw the reply: an unseen reply can complete
        // without ever being rendered or heard, so it must not enter
        // `seenAssistantTurns` and re-arm a repeat Stop.
        this.closeTurn(event.turnId, event.role);
        return;
      }
      case 'usage': {
        this.usage = event.usage;
        this.usageAt = this.now();
        this.renderUsage();
        return;
      }
      case 'call_state': {
        const wasConnected = this.connected;
        this.applyCall(event.call, true);
        // A provider socket close is not automatically the end of the call:
        // Gemini and OpenAI reconnect inside the adapter. The contract exposes
        // no `willReconnect` to the panel, so the only non-invented
        // discriminator is the service's own state: after a terminal close it
        // has no call id, while a reconnect keeps the call id. Re-read
        // `/status` (side-effect free) instead of guessing from the socket.
        if (wasConnected && event.call.phase === 'closed') {
          void this.confirmTerminalClose(event.call.callId);
        }
        return;
      }
      case 'microphone': {
        this.view.setMicGate(event.gate);
        this.mic?.setGate(event.gate);
        // The sentence reads the call's gate, so the call must hold the gate the
        // service just reported; otherwise "Listening." could describe a muted
        // microphone until the next `/status`.
        if (this.connected && this.call !== null) this.call = { ...this.call, micGate: event.gate };
        this.renderCallSentence();
        return;
      }
      case 'error': {
        this.renderServiceError({
          code: event.code,
          message: event.message,
          retryable: event.retryable,
          at: this.now(),
        });
        return;
      }
      case 'notice': {
        this.notify(event.text, event.level);
        return;
      }
      default:
        return;
    }
  }

  // ---------- transcript ----------

  private renderTranscript(event: Extract<ServiceEvent, { type: 'transcript' }>): void {
    const role = event.role;
    if (role === 'assistant' && event.turnId && !this.stoppedTurns.has(event.turnId)) {
      this.seenAssistantTurns.add(event.turnId);
    }
    const dim = this.isBackchannel(role, event.text);
    this.view.transcript({
      role,
      text: event.text,
      turnId: event.turnId,
      final: event.final,
      dim,
    });
    if (event.final) this.openTurns.delete(event.turnId);
    else this.openTurns.set(event.turnId, role);
  }

  /**
   * §3.1: with `backchannelDetection`, a one- or two-word user line inside the
   * model's turn is an acknowledgement, not a turn. It is rendered dimmed.
   */
  private isBackchannel(role: PanelRole, text: string): boolean {
    if (role !== 'user' || !this.capabilities?.backchannelDetection) return false;
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0 || words.length > 2) return false;
    for (const [turnId, openRole] of this.openTurns) {
      if (openRole === 'assistant' && turnId) return true;
    }
    return false;
  }

  private closeTurn(turnId: string, role?: PanelRole): void {
    this.openTurns.delete(turnId);
    this.view.closeTurn(turnId);
    // A newer reply may still be streaming. Say "Listening" only when this was
    // the last assistant turn open, so closing an older bubble does not repaint
    // the activity of one that is still talking.
    if (role === 'assistant' && !this.hasOpenAssistantTurn()) {
      this.view.setActivity(PANEL_COPY.listening);
    }
  }

  private hasOpenAssistantTurn(): boolean {
    for (const [turnId, role] of this.openTurns) {
      if (role === 'assistant' && turnId) return true;
    }
    return false;
  }

  private closeAssistantTurns(): void {
    for (const [turnId, role] of Array.from(this.openTurns)) {
      if (role !== 'assistant') continue;
      this.openTurns.delete(turnId);
      this.view.closeTurn(turnId);
    }
  }

  private closeOpenTurns(): void {
    for (const turnId of Array.from(this.openTurns.keys())) this.view.closeTurn(turnId);
    this.openTurns.clear();
  }

  // ---------- panel tools ----------

  /**
   * §5.2/§5.4: `show` and `standby`, and nothing else. Both end with one
   * `tool_result`, including the failure case — a tool the model never hears
   * back from is a tool that hangs the conversation.
   */
  private async runPanelTool(event: ToolCallEvent): Promise<void> {
    let output: ToolOutput;
    try {
      if (event.name === 'show') {
        if (!event.resolved) {
          output = { ok: false, say: 'I could not tell which session you meant.' };
        } else {
          await this.deps.openSession(event.resolved.sessionId);
          // The open was authorized before the host was asked, and it ran.
          // This is the outcome report, not a second authorization, so it is
          // never reopened or retried. The title may be named while the same
          // call still has the same reach and the screen is on the session
          // this record asked for. That includes the show's own host `ready`,
          // which advances the position before `openSession` resolves: the
          // move is the one that was requested, and the target is covered.
          // This is not a claim about who moved the screen, and a narrowing
          // (a reach change) or a different final session still withholds the
          // title. Otherwise the open still happened, so report only that.
          const currentIncarnation = this.call?.callId ?? null;
          const sameCall = currentIncarnation === event.callIncarnation;
          const sameReach = event.scopeEpoch === this.scopeEpoch;
          const landed = this.hostSessionId === event.resolved.sessionId;
          const named =
            sameCall && sameReach && (event.navRevision === this.navRevision || landed);
          output = {
            ok: true,
            say: named
              ? truncateSay(PANEL_COPY.toolMoved(event.resolved.title))
              : truncateSay(PANEL_COPY.toolOpened),
          };
        }
      } else if (event.name === 'standby') {
        output = await this.runStandby(event);
      } else {
        output = { ok: false, say: PANEL_COPY.unsupportedTool };
      }
    } catch {
      output = { ok: false, say: event.name === 'show' ? PANEL_COPY.toolMoveFailed : PANEL_COPY.standbyFailed };
    }
    await this.postToolResult(event.callId, output);
  }

  private async runStandby(event: ToolCallEvent): Promise<ToolOutput> {
    // `args.on` is the state the model asked for — "true to go quiet, false to
    // listen again" (`service/tools.ts:209`). The record's frozen `standby.on`
    // is the service's *current* gate (§4.5), not the request; inverting it
    // would turn a redundant request into its opposite: `on:false` while open
    // would go quiet, and a second `on:true` would wake the call.
    const on = event.args['on'] === true;
    const minutes = readMinutes(event.args);

    const reply = await this.api.control({
      v: 2,
      action: 'standby',
      payload: { ...(on && minutes !== undefined ? { on, minutes } : { on }), ...this.callBinding() },
    });
    this.serviceAnswered();
    // §13.1 F5: the reply's gate wins over the panel's guess — `standby{on:true}`
    // while muted reports `'standby'`, `standby{on:false}` reports `'open'`.
    this.view.setMicGate(reply.micGate);
    this.mic?.setGate(reply.micGate);
    this.renderCallSentence();

    // The sentence follows the gate the service actually set, so a request that
    // lost a race does not claim a state the panel is not in.
    const say =
      reply.micGate === 'standby'
        ? minutes === undefined
          ? PANEL_COPY.standby
          : PANEL_COPY.standbyOn(minutes)
        : PANEL_COPY.standbyOff;
    return { ok: true, say };
  }

  private async postToolResult(callId: string, output: ToolOutput): Promise<void> {
    try {
      await this.api.control({ v: 2, action: 'tool_result', payload: { callId, output } });
      this.serviceAnswered();
    } catch (err) {
      // §13.2 G8: `TOOL_UNKNOWN_CALL` is the tail of a `TOOL_TIMEOUT` the user
      // has already been told about. Its own sentence is empty, so it adds no
      // second line for the same abandoned call.
      this.handleApiError(err, 'tool_result');
    }
  }

  // ---------- config ----------

  /**
   * §4.5 `config`: provider, model, voice. The panel stores its own copy and
   * pushes it; the service's reply is the truth shown afterwards. Nothing about
   * a key travels in either direction (§10 S4).
   */
  async saveConfig(next: PanelConfig, apiKey?: string): Promise<boolean> {
    // Settings is still open on a refused window, so Save must not be the one
    // control that still writes to the service: it carries the typed key, and a
    // service that cannot confine a call is not a place to send one. The sheet
    // cannot repair the mismatch either - only a replacement service can - so
    // the refusal is repeated instead of the settings being stored.
    if (this.serviceUnsupported) {
      this.announceUnsupportedService();
      return false;
    }
    return this.runSetupExclusive(async () => {
      if (this.stopped) return false;
      return this.saveConfigNow(next, apiKey);
    });
  }

  private async saveConfigNow(next: PanelConfig, apiKey?: string): Promise<boolean> {
    // Checked again here: a Save queued behind a setup step whose refusal lands
    // while it waits must not be the write that reaches the service. The public
    // guard answers the common case without queueing; this one covers the wait.
    if (this.serviceUnsupported) {
      this.announceUnsupportedService();
      return false;
    }
    try {
      const payload = apiKey && apiKey.length > 0 ? { ...next, apiKey } : next;
      const reply = await this.api.control({ v: 2, action: 'config', payload });
      this.serviceAnswered();
      this.config = reply.config;
      this.view.setConfig(reply.config);
      this.setupEpoch += 1;
      try {
        await this.deps.storage.set(STORAGE_KEYS.config, reply.config as unknown as Record<string, unknown>);
        if (apiKey && apiKey.length > 0) {
          // One provider's key, under one provider's id. The next provider
          // reads a different entry, so a paste can never cross vendors.
          await this.deps.storage.set(keyStorageKey(reply.config.provider), apiKey);
        }
      } catch {
        // The service holds the live config and key; storage only prefills.
      }
      if (!this.capabilities || reply.config.provider !== this.call?.provider) {
        // Re-attach the capability matrix to the newly chosen provider.
        await this.refreshStatus();
      }
      // A Connect that failed to restore the stored setup left the announced
      // line asking the operator to open Settings and save again. Retire it only
      // when this Save actually repaired the setup: the service must now hold a
      // key for the saved provider. A keyless Save cannot start a call, so
      // keeping the sentence is the honest state until the next Connect.
      if (
        !this.connected &&
        this.statusSentence === PANEL_COPY.restoreFailed &&
        this.hasServiceKey()
      ) {
        this.setStatusLine(PANEL_COPY.idle);
      }
      this.notify(
        reply.appliedToLive ? 'Applied to the live call.' : 'Settings saved.',
        'info',
      );
      return true;
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'CONFIG_FIELD_REFUSED' || err.code === 'CONFIG_LOCKED')) {
        this.view.showError(
          {
            code: err.code,
            message: err.field ? `${err.code}: ${err.field}` : err.code,
            retryable: false,
            at: this.now(),
          },
          providerErrorCopy(err.code, this.config?.provider ?? null).headline,
          null,
        );
        return false;
      }
      this.handleApiError(err, 'config');
      return false;
    }
  }

  // ---------- text ----------

  async sendText(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (!this.connected) {
      this.notify(PANEL_COPY.stopNoCall, 'warn');
      return;
    }
    try {
      await this.api.control({ v: 2, action: 'text', payload: { text: trimmed, ...this.callBinding() } });
      this.serviceAnswered();
    } catch (err) {
      this.handleApiError(err, 'text');
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    try {
      const reply = await this.api.control({ v: 2, action: 'mute', payload: { muted, ...this.callBinding() } });
      this.serviceAnswered();
      // §13.1 F5: render the gate the service reports, never a predicted one.
      this.view.setMicGate(reply.micGate);
      this.mic?.setGate(reply.micGate);
      if (this.call !== null) this.call = { ...this.call, micGate: reply.micGate };
      this.renderCallSentence();
    } catch (err) {
      // A reconnect keeps the call id while the provider is down, but the
      // service has no open call to change and answers `NO_CALL`. That is the
      // condition the Reconnecting notice already describes: repainting the
      // badge with "There is no call to change." would contradict the call the
      // user is still holding, so the sentence and the notice stay put.
      if (err instanceof ApiError && err.code === 'NO_CALL' && this.connected && this.call?.phase === 'closed') {
        return;
      }
      this.handleApiError(err, 'mute');
    }
  }

  // ---------- failures ----------

  /** Re-state the only recovery a cached panel has; Connect must not mask it. */
  private announceUpdateRequired(): void {
    const sentence = PANEL_UPDATE_REQUIRED_SENTENCE;
    this.notify(sentence, 'warn');
    this.setStatusLine(sentence);
  }

  /**
   * The read-only proof, before any lease-changing request: does this service
   * enforce the boundary this window states, and settle a dispatched panel tool
   * truthfully? `/health` is free of side effects, and both literals are
   * protocol revisions, not a version.
   *
   * A malformed body is not proof. `ok`, `v`, `service` and both literals are
   * checked so a proxy's error page or a partial body cannot pass. A service
   * that advertises only the older literal can still move a screen and then
   * report that it did not, so it is refused before attach and before any key.
   */
  private async proveServiceSupport(): Promise<boolean> {
    const health = await this.api.health();
    this.serviceAnswered();
    // A JSON body of `null` parses but is not an object; the typed client
    // cannot see that, so read it as an absent proof instead of throwing.
    if (health === null || typeof health !== 'object') return false;
    return (
      health.ok === true &&
      health.v === 2 &&
      health.service === 'chambervoice' &&
      health.scopeConfirmation === SCOPE_CONFIRMATION_CAPABILITY &&
      health.toolSettlement === TOOL_SETTLEMENT_CAPABILITY &&
      health.positionRepair === POSITION_REPAIR_CAPABILITY &&
      health.safeSpeechStop === SAFE_SPEECH_STOP_CAPABILITY
    );
  }

  /**
   * After a gated handshake failed, read the proof again. `true` means the
   * service cannot enforce scope and the screen has been repainted; `false`
   * leaves the original failure to its normal handling.
   */
  private async confirmServiceMismatch(): Promise<boolean> {
    if (this.serviceUnsupported) {
      this.announceUnsupportedService();
      return true;
    }
    if (this.stopped) return false;
    let proven: boolean;
    try {
      proven = await this.proveServiceSupport();
    } catch {
      // The service is unreachable: that is the original failure, not a
      // capability verdict. Let `handleApiError` describe it.
      return false;
    }
    if (proven) return false;
    if (this.stopped) return true;
    this.refuseUnsupportedService();
    return true;
  }

  /**
   * A service too old to enforce the boundary. Nothing can be attached or
   * called, so no scope is painted as confirmed and no provider setup is
   * offered: the only fact on screen is which half must change.
   */
  private refuseUnsupportedService(): void {
    this.serviceUnsupported = true;
    // A service that cannot enforce a boundary must not keep feeding this
    // window: its downlink can carry another call's tool records and its
    // snapshot can adopt a config. Stop both, discard a batch already in
    // flight, and leave the refusal as the only thing on screen. The page
    // stays reload-only from here.
    this.polling = false;
    this.pollGeneration += 1;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = null;
    const sentence = SERVICE_UPDATE_REQUIRED_SENTENCE;
    this.view.setScopeUnenforceable(sentence);
    this.announceUnsupportedService();
  }

  private announceUnsupportedService(): void {
    const sentence = SERVICE_UPDATE_REQUIRED_SENTENCE;
    this.notify(sentence, 'warn');
    this.setStatusLine(sentence);
  }

  private renderServiceError(error: PanelError): void {
    // §R2 B3: remember what the snapshot has already shown, whatever this
    // failure renders, so the next `/status` with the same `at` stays silent.
    this.lastErrorAt = Math.max(this.lastErrorAt, error.at);
    const copy: ErrorCopy = providerErrorCopy(error.code, this.config?.provider ?? null);
    // The refusal is sticky until a reload. Remember it even when it arrives in
    // a snapshot rather than as the reply to this window's own request.
    if (error.code === 'PANEL_UPDATE_REQUIRED') {
      this.updateRequired = true;
      this.notify(copy.headline, 'warn');
    }

    // §13.2 G8: a failure whose sentence is the model's own, or the tail of one
    // already said, gets no banner. `ABORTED` has an empty headline and renders
    // nothing at all — the provider's raw message is never shown.
    if (copy.silent) {
      if (copy.headline) this.view.setActivity(copy.headline);
      return;
    }

    // §13.2 G7: a screen action the service abandoned is one durable line. It
    // is not a banner and it gets no Retry: the panel cannot re-issue it, and
    // the model has already been told.
    if (copy.logOnly) {
      this.notify(copy.headline, 'warn');
      return;
    }

    // One bubble, from `showError`, plus the badge. The panel never speaks an
    // error through the model and never adds a second line for the same failure.
    this.view.showError(error, copy.headline, this.retryHandler(copy));
    this.view.setPhase('error', copy.headline);
    this.setStatusLine(copy.headline);
  }

  private handleApiError(err: unknown, where: string): void {
    if (err instanceof ApiError) {
      if (err.code === 'SUPERSEDED') {
        this.handleSuperseded(where);
        return;
      }
      if (err.code === 'UNAUTHENTICATED') {
        this.onFatalAuth(err);
        return;
      }
      this.renderServiceError({
        code: err.code,
        message: apiErrorMessage(err),
        retryable: err.retryable,
        at: this.now(),
      });
      return;
    }

    // A transport failure is not the service's refusal: it is the panel failing
    // to reach it. Say so, and offer the same action again.
    console.warn(`[panel] ${where} failed:`, (err as Error)?.message);
    this.notify('Could not reach ChamberVoice.', 'warn');
    this.view.setPhase('error', 'ChamberVoice unreachable');
    this.setStatusLine('Could not reach ChamberVoice.');
    const unavailable = providerErrorCopy('SERVICE_UNAVAILABLE', null);
    this.view.showError(
      {
        code: 'SERVICE_UNAVAILABLE',
        message: (err as Error)?.message || 'The service did not answer.',
        retryable: true,
        at: this.now(),
      },
      unavailable.headline,
      this.connectRetryHandler(),
    );
  }

  /**
   * A `409 SUPERSEDED`.
   *
   * The current service never sends one: a call belongs to the window that
   * started it, so another window cannot take it over, and an ownership
   * mismatch is answered `NO_CALL` for the other caller. A panel bundled against
   * an older service can still see it, and the only safe reading of the old
   * service's verdict is that this window must stop: it would otherwise keep a
   * microphone open and post into a call that is no longer its own.
   *
   * This is deliberately a local stop. There is no lease to re-read and no
   * artifact 409 to re-issue: both belonged to the removed one-window model.
   */
  private handleSuperseded(_where?: string): void {
    this.stop('superseded');
  }

  /**
   * §8.1: Retry is offered only where the table offers it, and `RATE_LIMITED`
   * names its own schedule (2 s / 4 s / 8 s). After the schedule is spent the
   * button stops being offered.
   */
  private retryHandler(copy: ErrorCopy): (() => void) | null {
    if (!copy.retry) return null;
    return this.connectRetryHandler();
  }

  /**
   * §R2: a live call has nothing for Retry to re-issue — an interrupt is not a
   * retry — so the button is absent while connected and during a connect that
   * is already under way.
   */
  private connectRetryHandler(): (() => void) | null {
    if (this.connected || this.connecting || this.stopped) return null;
    return () => void this.retryLastAction();
  }

  private async retryLastAction(): Promise<void> {
    if (this.connected || this.connecting || this.stopped) return;
    const delays = this.deps.retryDelaysMs ?? [2_000, 4_000, 8_000];
    if (this.retryAttempt >= delays.length) {
      this.notify('Retry is not available for this failure.', 'warn');
      return;
    }
    const delay = delays[Math.min(this.retryAttempt, delays.length - 1)];
    this.retryAttempt += 1;
    this.view.setConnect(`Retrying in ${Math.round(delay / 1000)}s…`, false, false, false);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private onFatalAuth(err: ApiError): void {
    this.stop('unauthenticated');
    this.view.setPhase('error', providerErrorCopy('UNAUTHENTICATED', null).headline);
    this.setStatusLine(providerErrorCopy('UNAUTHENTICATED', null).headline);
    this.view.showError(
      { code: 'UNAUTHENTICATED', message: apiErrorMessage(err), retryable: false, at: this.now() },
      providerErrorCopy('UNAUTHENTICATED', null).headline,
      null,
    );
    this.view.setConnect(PANEL_COPY.call, false, false, false);
  }

  private onUplinkFatal(err: unknown): void {
    if (err instanceof ApiError) {
      this.onFatalAuth(err);
      return;
    }
    this.handleApiError(err, 'audio/input');
  }

  private onMicrophoneEnded(reason: string): void {
    // §8.2: a revoked grant or a lost device is never a half-open call. The
    // SDK's reason is not a sentence, so it never reaches the user.
    const copy = micErrorCopy(reason === 'revoked' ? 'DENIED' : 'NOT_FOUND');
    // §R2 M2: `disconnect()` ends by painting "Disconnected". Rendering the
    // microphone sentence first let that tail overwrite the only line that
    // explains what happened, so the sentence is painted after it settles.
    void this.disconnect().finally(() => {
      this.micUnavailable = true;
      this.view.showMicError(
        copy.sentence,
        copy.retry,
        copy.retry ? () => void this.connect() : null,
      );
      this.view.setPhase('error', 'Microphone unavailable');
      this.setStatusLine(copy.sentence);
    });
  }

  // ---------- call state ----------

  /**
   * `authoritative` is true only for a `call_state` record and a `/status`
   * reply. §13.2 G3: those two may *raise* the panel's generation but never
   * lower it — a stale snapshot arriving after a local barge-in would otherwise
   * leave the player deaf at the service's live number. The one case allowed to
   * lower the floor is a different `callId` (the old number describes a call
   * that no longer exists); truncation keeps `max(panel, service)` too.
   */
  private applyCall(call: CallState, authoritative: boolean): void {
    const previous = this.call;
    const previousCallId = previous?.callId ?? null;
    // §13.2 G3: a batch's inline `call` is context for its events, not a
    // correction to identity. A snapshot can be older than the events beside it
    // (or produced before a connect landed), so it may describe phase and gate
    // but never rewinds the call id or the generation. `call_state` records and
    // `/status` are the authoritative carriers of a call change.
    const state: CallState =
      !authoritative && previous !== null
        ? {
            ...call,
            callId: previous.callId,
            generation: previous.generation,
            startedAt: previous.startedAt,
          }
        : call;
    // A *new* call is a non-null id that is not the one we had.
    const replaced = state.callId !== null && state.callId !== previousCallId;
    if (previousCallId !== null && state.callId !== previousCallId) {
      this.retiredCallIds.add(previousCallId);
      if (this.retiredCallIds.size > 64) this.retiredCallIds.clear();
    }
    this.call = state;

    if (replaced) {
      // §R2 L1: the audio already scheduled belongs to the call that just ended,
      // and must not overlap its successor. §13.2 G3's one allowed lowering: the
      // old generation described a call that no longer exists.
      this.player.stopPlayback();
      this.playbackGeneration = state.generation;
      this.player.resetGeneration(this.playbackGeneration);
      // A fresh adapter restarts its own turn counter; an id remembered from
      // the ended call would hide the new call's first reply.
      this.stoppedTurns.clear();
      this.seenAssistantTurns.clear();
      this.lastStop = null;
    } else if (authoritative && state.generation > this.playbackGeneration) {
      this.playbackGeneration = state.generation;
      this.player.dropBelow(this.playbackGeneration);
    }

    // A snapshot with no call left must not repaint the hidden mic control as
    // open after the teardown set it to muted; there is no gate without a call.
    if (state.callId !== null || this.connected || this.connecting) {
      this.view.setMicGate(call.micGate);
      this.mic?.setGate(call.micGate);
    }

    const hadConnectionTrouble = this.connectionTrouble;
    if (authoritative && (call.phase === 'closed' || call.phase === 'degraded')) {
      this.connectionTrouble = true;
    }

    if (authoritative && call.phase === 'degraded' && !hadConnectionTrouble && this.connected) {
      this.notify(PANEL_COPY.degraded, 'warn');
    }

    // Without a live call a stale snapshot must not repaint the badge over the
    // teardown's "Disconnected"; the poll loop keeps running across calls and
    // the service's last state is still `closed`.
    if (!this.connecting && this.connected && !this.micUnavailable) {
      const presentation = phasePresentation(call.phase);
      this.view.setPhase(presentation.tone, presentation.text);
    }

    // A reconnect or a recovered provider is a defined transition: the
    // condition the notice described is over, so the sentence and the notice
    // both return to live. This is not a generic repaint — it needs an
    // authoritative `ready` after real trouble.
    const recovered =
      authoritative &&
      call.phase === 'ready' &&
      this.connected &&
      !this.micUnavailable &&
      (this.connectionTrouble || previous?.phase === 'closed' || previous?.phase === 'degraded');
    if (recovered) {
      this.connectionTrouble = false;
      this.view.clearNotice();
      this.view.setActivity(PANEL_COPY.listening);
    }

    if (this.connected && !this.micUnavailable && (call.phase === 'idle' || call.phase === 'closed')) {
      // `closed` is not an ended call until the terminal check says so. The
      // microphone is still open and Hang up is still the action, so the line
      // must not claim it is off.
      this.view.setActivity(call.phase === 'closed' ? PANEL_COPY.connectionLost : PANEL_COPY.idle);
    }

    this.renderCallSentence();
  }

  /**
   * The one source of the sentence under the orb. Every writer goes through
   * here (phase snapshots, playback start/end, mute and standby replies) so a
   * playback ending or a mute reply can never replace a connection sentence,
   * and so the visible line and the single live region always agree.
   *
   * Teardown, connect and the microphone failure own their own sentences; this
   * function stays silent while they do.
   */
  private renderCallSentence(): void {
    if (this.stopped || this.closing || this.connecting || !this.connected || this.micUnavailable) return;
    const phase = this.call?.phase;
    let text: string;
    if (phase === 'closed') text = PANEL_COPY.connectionLost;
    else if (phase === 'degraded') text = PANEL_COPY.degradedStatus;
    else if (phase === 'idle') text = PANEL_COPY.idle;
    else if (this.playing) text = PANEL_COPY.speaking;
    else text = gateSentence(this.call?.micGate ?? 'open');
    this.setStatusLine(text);
  }

  // ---------- cost ----------

  private startStatusTimer(): void {
    if (this.statusTimer || this.stopped) return;
    this.statusTimer = setInterval(() => {
      if (this.stopped) return;
      void this.refreshStatus();
    }, this.deps.statusIntervalMs ?? STATUS_INTERVAL_MS);
    // Node keeps a process alive for a pending interval; the frame does not care.
    (this.statusTimer as unknown as { unref?: () => void })?.unref?.();
  }

  /**
   * §9 G5: `usage` has no fixed cadence, so the panel advances the clock itself
   * between events: `durationMs + (now - usageReceivedAt)`.
   */
  private startUsageTimer(): void {
    if (this.usageTimer || this.stopped) return;
    this.usageTimer = setInterval(() => {
      if (this.stopped) return;
      this.renderUsage();
      this.checkSessionWarning();
    }, 1_000);
    (this.usageTimer as unknown as { unref?: () => void })?.unref?.();
  }

  private renderUsage(): void {
    if (!this.usage) {
      this.view.setUsage(null, 0);
      return;
    }
    const elapsed = Math.max(0, this.now() - this.usageAt);
    this.view.setUsage(this.usage, this.usage.durationMs + elapsed);
  }

  /** §3.1: warn at 80 % of the provider's ceiling; never refuse a call over it. */
  private checkSessionWarning(): void {
    const max = this.capabilities?.maxSessionMs;
    if (!max || this.warnedSessionLimit || !this.usage) return;
    const elapsed = this.usage.durationMs + Math.max(0, this.now() - this.usageAt);
    if (elapsed >= max * 0.8) {
      this.warnedSessionLimit = true;
      this.notify('This call is close to the provider session limit.', 'warn');
    }
  }

  // ---------- lifecycle ----------

  /** True while a call is open (microphone posting and the service connected). */
  get isConnected(): boolean {
    return this.connected;
  }

  /**
   * The service refused this window as out of date, so nothing in this frame
   * can start a call. The page uses it to keep Call's own explanation from
   * claiming the provider is unconfigured.
   */
  get needsReload(): boolean {
    return this.updateRequired;
  }

  /**
   * The opposite mismatch: this window is current and the service is too old
   * to enforce a scope. The page uses it to keep Call disabled with the
   * service sentence, rather than the reload or provider-setup explanation.
   */
  get needsServiceUpdate(): boolean {
    return this.serviceUnsupported;
  }

  get state(): CallState | null {
    return this.call;
  }

  get currentConfig(): PanelConfig | null {
    return this.config;
  }

  get currentCapabilities(): CallCapabilities | null {
    return this.capabilities;
  }

  get currentLimits(): Limits {
    return this.limits;
  }

  get generation(): number {
    return this.playbackGeneration;
  }

  /** True while a host microphone is held, whether or not a call is live. */
  get microphoneOpen(): boolean {
    return this.mic !== null;
  }

  /**
   * §R2: the page is going away. Release the device, stop every loop, and let
   * the host close the microphone it opened for this frame. Idempotent: two
   * lifecycle events for one teardown are normal.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hangUpOnUnload();
    this.stop('dispose');
    this.deps.onDispose?.();
  }

  /**
   * §R2: the frame is going away, so this window's call must not outlive it by
   * the orphan bound. Best effort and fire-and-forget: nothing can be awaited
   * during unload, and the host may drop the request. The call id is the point
   * — a late delivery can only ever end the call this window is ending, never
   * the one it starts next.
   */
  private hangUpOnUnload(): void {
    const callId = this.call?.callId ?? null;
    if (callId === null || this.closing || this.stopped) return;
    void this.api.control({ v: 2, action: 'disconnect', payload: { callId } }).catch(() => undefined);
  }

  /** Stop polling and everything else. `reason` only decides what is rendered. */
  stop(reason: 'superseded' | 'unauthenticated' | 'dispose'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.closing = true;
    this.polling = false;
    this.pollGeneration += 1;
    this.connected = false;
    this.connecting = false;
    this.clearRetry();
    this.clearInterruptRetry();
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.statusTimer = null;
    this.usageTimer = null;
    void this.releaseMicrophone(false);
    this.player.stopAndDiscard();
    this.stoppedTurns.clear();
    this.seenAssistantTurns.clear();
    this.lastStop = null;
    // This window is over, whatever condition it was showing. Leaving the
    // notice up next to "Another ChamberVoice window took over." would describe
    // a call nobody is holding any more.
    this.view.clearNotice();
    if (reason === 'superseded') {
      this.view.superseded();
      this.view.setPhase('error', 'Another ChamberVoice window took over.');
      this.setStatusLine('Another ChamberVoice window took over.');
      this.view.setConnect(PANEL_COPY.call, false, false, false);
    }
  }
}

/** §8.1 lets the panel own the say limit; the service rejects past 500. */
export function truncateSay(say: string): string {
  return say.length <= 400 ? say : `${say.slice(0, 397)}...`;
}

/** The last path segment of a project directory: the name a person recognises. */
function folderOf(directory: string | null): string | null {
  if (directory === null) return null;
  const parts = directory.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? (parts[parts.length - 1] ?? directory) : directory;
}

/** The stored drawer values, shape-checked: storage is another surface's data. */
function isStoredConfig(value: unknown): value is PanelConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.provider === 'string' &&
    typeof record.model === 'string' &&
    (record.voice === null || typeof record.voice === 'string')
  );
}

function readMinutes(args: Record<string, unknown>): number | undefined {
  const raw = args['minutes'];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const whole = Math.trunc(raw);
  if (whole < 1 || whole > 180) return undefined;
  return whole;
}

/** The frame's `AudioContext`, cast to the slice the capture graph uses. */
function defaultCaptureContext(): CaptureContextLike {
  return new AudioContext() as unknown as CaptureContextLike;
}
