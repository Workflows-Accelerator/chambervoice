/**
 * Every user-facing sentence that is part of the contract, in one place.
 *
 * `explore/panel-service-contract.md` §13.2 G15 is the authority here: the
 * §8.1/§8.2 copy columns in that document are historical, `panel/copy.ts` is
 * the authority for headlines, and the service's literals are the authority for
 * `message` fields. G8's rule still holds — the user never meets an internal
 * noun — so where the service already says a sentence for the same event, the
 * panel says the same sentence. `UNAUTHENTICATED`, `NOT_FOUND`, `INTERNAL`,
 * `TOOL_TIMEOUT` and `MIC_ERRORS.UNSUPPORTED` are therefore reworded from the
 * contract's rows, and the harness asserts the shipped text.
 *
 * The contract is silent about two things this file also has to answer, and
 * they are marked INVENTED below: the sentence for a `ServiceErrorCode` that is
 * not one of the fourteen provider codes, and the fallback when `openMicrophone`
 * rejects with a host code the SDK does not document.
 *
 * The provider labels `MISSING_KEY` needs are not invented here: they are
 * `PROVIDER_LABELS` in `shared/protocol.ts`, re-exported below, so the panel's
 * key field and the service's message name a provider identically.
 */

import { PROVIDER_LABELS } from '../shared/protocol.js';
import type { PanelConfig, ServiceErrorCode } from '../shared/protocol.js';
import type { CallUsage } from '../service/providers/types.js';

/** The service's full provider union, including the ones this panel does not list. */
type ProviderId = PanelConfig['provider'];

export { PROVIDER_LABELS };

export interface ErrorCopy {
  /** The headline the status badge and the `[Error]` bubble carry. */
  headline: string;
  /** Whether the panel offers a Retry button (§8.1's last column). */
  retry: boolean;
  /** Whether the failure is one the model's own sentence reports, not a banner. */
  silent: boolean;
  /**
   * §13.2 G7: a durable log line, never a banner and never a Retry. A screen
   * tool the service already abandoned cannot be re-issued by the panel.
   */
  logOnly?: boolean;
}

/**
 * §8.1, the fifteen provider rows (fourteen codes plus the `UNKNOWN` fallback),
 * plus the service-level codes of §3 the panel can also receive.
 *
 * `RATE_LIMITED` is the only row whose contract says "yes" to Retry *and* names
 * a backoff (2 s / 4 s / 8 s); the caller owns the schedule, this table only
 * says a retry is offered.
 */
export function providerErrorCopy(code: ServiceErrorCode, provider: ProviderId | null): ErrorCopy {
  switch (code) {
    // G8: "that action is not available here", not "this provider is not in
    // this build" — the user never sees a provider as a build artefact.
    case 'NOT_IMPLEMENTED':
      return { headline: 'That action is not available here.', retry: false, silent: false };
    case 'INVALID_CONFIG':
      return { headline: 'That setting is not valid.', retry: false, silent: false };
    case 'MISSING_KEY':
      return {
        headline: `No ${provider ? PROVIDER_LABELS[provider] : 'provider'} key is set.`,
        retry: false,
        silent: false,
      };
    case 'UNAUTHORIZED':
      return { headline: 'The provider rejected the key.', retry: false, silent: false };
    case 'PAYMENT_REQUIRED':
      return { headline: 'The provider account has no credit.', retry: false, silent: false };
    case 'RATE_LIMITED':
      return { headline: 'Rate limited. Try again in a few seconds.', retry: true, silent: false };
    case 'UPSTREAM_UNAVAILABLE':
      return { headline: 'The provider is unreachable.', retry: true, silent: false };
    case 'SESSION_LIMIT':
      return { headline: 'Too many calls are open on that account.', retry: false, silent: false };
    case 'SESSION_EXPIRED':
      return { headline: 'The call timed out.', retry: true, silent: false };
    case 'AUDIO_FORMAT':
      return { headline: 'Audio format rejected.', retry: false, silent: false };
    case 'FRAME_TOO_LARGE':
      return { headline: 'Audio chunk too large.', retry: false, silent: false };
    // §8.1: a per-tool line, never a banner. The model says the tool failed.
    case 'TOOL_FAILED':
      return { headline: 'A tool failed.', retry: false, silent: true };
    // §8.1: user-caused; nothing is shown.
    case 'ABORTED':
      return { headline: '', retry: false, silent: true };
    case 'UNKNOWN':
      return { headline: 'Something went wrong.', retry: true, silent: false };

    // §13.2 G7: a screen action the service already abandoned is a durable
    // line with no Retry — `retryable:true` means the user may ask again.
    case 'TOOL_TIMEOUT':
      // G8: the same durable line the service uses for the same abandoned action.
      return { headline: 'The window did not answer in time.', retry: false, silent: false, logOnly: true };
    // §13.2 G8: the pair is reachable with TOOL_TIMEOUT and must not produce a
    // second line for the same event.
    case 'TOOL_UNKNOWN_CALL':
      return { headline: '', retry: false, silent: true };
    case 'TOOL_OUTPUT_INVALID':
      return { headline: 'ChamberVoice could not send that request.', retry: false, silent: true };
    case 'CONFIG_FIELD_REFUSED':
      return { headline: 'That setting is not accepted.', retry: false, silent: false };
    case 'CONFIG_LOCKED':
      return { headline: 'This cannot change during a call.', retry: false, silent: false };
    case 'CALL_BUSY':
      return { headline: 'A call is already open.', retry: false, silent: false };
    case 'NO_CALL':
      return { headline: 'There is no call to change.', retry: false, silent: false };
    case 'SUPERSEDED':
      return { headline: 'Another ChamberVoice window took over.', retry: false, silent: false };
    case 'BAD_REQUEST':
      return { headline: 'ChamberVoice could not send that request.', retry: false, silent: false };
    case 'NOT_FOUND':
      return { headline: 'ChamberVoice does not handle that request.', retry: false, silent: false };
    case 'INTERNAL':
      return { headline: 'ChamberVoice could not answer that request. Try again.', retry: true, silent: false };
    case 'PANEL_UPDATE_REQUIRED':
      // The service's own sentence for this refusal. A reload is the action;
      // the panel cannot fetch newer bytes for a frame the host already served.
      return {
        headline: 'This ChamberVoice window is out of date. Reload it before making a call.',
        retry: false,
        silent: false,
      };
    case 'UNAUTHENTICATED':
      return { headline: 'ChamberVoice could not confirm this request. Reload the window and try again.', retry: false, silent: false };
    case 'SERVICE_UNAVAILABLE':
      return { headline: 'ChamberVoice is not running.', retry: true, silent: false };
    default:
      return { headline: 'Something went wrong.', retry: false, silent: false };
  }
}

/** §13 R1: a Supersede is fatal, and it has one sentence of its own. */
export const SUPERSEDED_SENTENCE = providerErrorCopy('SUPERSEDED', null).headline;

/**
 * The one sentence for a window the service refused as out of date. The panel
 * cannot fetch newer bytes, so a reload is the only action; every surface that
 * has to explain the refusal reads it from here.
 */
export const PANEL_UPDATE_REQUIRED_SENTENCE = providerErrorCopy('PANEL_UPDATE_REQUIRED', null).headline;

/**
 * The one sentence for the opposite mismatch: this window is current, and the
 * service it reached is too old to enforce the scope the window states.
 *
 * Reloading the window cannot repair it. It is not a missing credential either,
 * so it must not open setup or blame the provider. The service bundle is the
 * half that has to change; the panel has no action to offer beyond saying so.
 */
export const SERVICE_UPDATE_REQUIRED_SENTENCE =
  'This ChamberVoice service is out of date. Update it before making a call.';

export interface MicErrorCopy {
  /** §8.2's "Panel shows" column, word for word. */
  sentence: string;
  /** §8.2's "Retry" column. */
  retry: boolean;
}

/** The seven rejections `openMicrophone()` is documented to produce (§8.2). */
export const MIC_ERRORS: Record<string, MicErrorCopy> = {
  UNSUPPORTED: {
    sentence: 'This OpenChamber build cannot give ChamberVoice the microphone.',
    retry: false,
  },
  DENIED: {
    sentence:
      'Microphone access was refused. Allow it in system settings, then press Connect again.',
    retry: true,
  },
  NOT_GRANTED: {
    sentence:
      "ChamberVoice is not allowed to use the microphone. Approve it in the extension's permissions.",
    retry: false,
  },
  NOT_FOUND: {
    sentence: 'No microphone found. Connect one, then press Connect again.',
    retry: true,
  },
  HOST_REJECTED: {
    sentence:
      'The microphone is already in use by another ChamberVoice surface. Close it and retry.',
    retry: true,
  },
  HOST_TIMEOUT: {
    sentence: 'OpenChamber did not answer. The call was not started.',
    retry: true,
  },
  DISCONNECTED: {
    sentence: 'Lost the connection to OpenChamber.',
    retry: true,
  },
  // INVENTED: not one of §8.2's seven. The host microphone opened and the
  // capture graph did not start, which is a connected-and-silent call; it is
  // reported here rather than left as a microphone that never posts.
  NOT_RUNNING: {
    sentence: 'The microphone could not start. Check your audio settings, then press Connect again.',
    retry: true,
  },
};

/** The codes above, so a caller can tell a documented rejection from an unknown one. */
export const MIC_ERROR_CODES = Object.keys(MIC_ERRORS);

/**
 * INVENTED: §8.2 lists seven documented rejections. The SDK's own code union is
 * wider (`HOST_UNAVAILABLE`, `DISABLED`, `SERVICE_FAILED`, ...), and an
 * undocumented one must still say something true and offer the retry.
 */
export const MIC_UNKNOWN: MicErrorCopy = {
  sentence: 'The microphone could not be opened.',
  retry: true,
};

/** Resolve a rejection code to its sentence; unknown codes get the fallback. */
export function micErrorCopy(code: string | null | undefined): MicErrorCopy {
  if (code && MIC_ERRORS[code]) return MIC_ERRORS[code];
  return MIC_UNKNOWN;
}

/**
 * §R2: the one cost string the panel renders, given the usage it was handed.
 *
 * Three facts the old `$${costUsd.toFixed(4)}` hid:
 *
 *  - no usage at all is `—`, not `$0.0000`;
 *  - a provider that bills nothing known (OpenAI reports `costUsd: 0` while
 *    tokens and duration are clearly non-zero) is "Not priced", not free;
 *  - a `composed` figure covers the speech legs only, and the screen says so
 *    next to the number. A tooltip is not a disclosure: it is hidden until
 *    someone hovers.
 */
export function formatUsageCost(usage: CallUsage | null): string {
  if (!usage) return '—';
  const hasUsage =
    usage.totalTokens > 0 ||
    usage.inputTextTokens > 0 ||
    usage.inputAudioTokens > 0 ||
    usage.outputTextTokens > 0 ||
    usage.outputAudioTokens > 0 ||
    usage.durationMs > 0;
  // §R2 M3: a provider can emit an all-zero usage object at call start. It is
  // not a price, so it gets the same em dash "no usage" does, not `$0.0000`.
  if (!hasUsage) return '—';
  if (usage.costUsd === 0) return 'Not priced';
  const amount = `$${usage.costUsd.toFixed(4)}`;
  return usage.breakdown !== undefined ? `${amount} voice only` : amount;
}

/**
 * The panel's own lines. The contract fixes none of these; they are short,
 * true statements of panel state, and they carry no promise.
 */
export const PANEL_COPY = {
  idle: 'Microphone is off.',
  listening: 'Listening.',
  /**
   * The service created this call muted because another live call had its
   * microphone open. The host gives a frame no device identity, so the panel
   * cannot know whether the two windows share one input or use two; the line
   * states what is true in both cases and makes Unmute the explicit choice.
   */
  microphoneShared: 'Another call has its microphone on. Unmute to use this input too; a shared input reaches both calls.',
  muted: 'Microphone muted.',
  standby: 'Standing by.',
  connected: 'Connected.',
  connecting: 'Connecting…',
  speaking: 'Assistant speaking.',
  disconnecting: 'Ending call…',
  callEnded: 'The call ended. Press Call to start again.',
  connectionLost: 'Connection lost.',
  connectionUnknown: 'Could not confirm the call state. Hang up if the call is silent.',
  degraded: 'Connection degraded. Audio may be interrupted.',
  degradedStatus: 'Connection degraded.',
  call: 'Call',
  hangUp: 'Hang up',
  chooseProvider: 'Choose a provider in Settings before connecting.',
  chooseModel: 'Set a model in Settings before connecting.',
  restoreFailed: 'The saved setup could not be restored. Open Settings and save it again.',
  networkSlow: 'Network slow: microphone audio is delayed.',
  /**
   * No capture frame reached the panel while the call was open. The panel has
   * already tried to resume the context; the sentence names what is known and
   * offers the only action the person has.
   */
  micStalled: 'The microphone stopped sending audio. Check the input device and reconnect if it stays silent.',
  /**
   * Frames arrived, but every sample was exactly zero. This is not "muted" and
   * not "the device is broken": neither is knowable here.
   */
  micSilent: 'The microphone is not picking up sound. Check the input device is connected and not covered.',
  /** Accepted by the service but not handed to the provider (a degraded call). */
  micNotForwarded: 'Microphone audio is not reaching the model.',
  /** Drop-oldest past the six-second ceiling: the count and duration are measured. */
  uplinkDropped: (count: number, ms: number) =>
    `Microphone audio dropped: ${count} chunk${count === 1 ? '' : 's'} (${(ms / 1000).toFixed(1)} s) could not be sent.`,
  reconnecting: 'Reconnecting…',
  /** Reply audio the service had to drop before this window read it. */
  audioGap: (n: number) => `Reply audio gap: ${n} chunk${n === 1 ? '' : 's'} lost.`,
  /**
   * Reply audio that cannot be replayed and cannot be counted: a deliberate
   * teardown left a tail unread, the backlog outgrew the service's memory, or
   * the service restarted under this window. Saying "some" is the honest form;
   * a number here would be invented.
   */
  audioGapUnknown: 'Reply audio gap: some reply speech could not be replayed.',
  unsupportedTool: 'That action is not available on this screen.',
  toolMoved: (title: string) => `Moved to "${title}".`,
  /**
   * The authorized move ran, but the window or the call changed while the host
   * was opening. The open is reportable; the title is not repeated, because
   * the reach that made it visible may be gone. It does not claim a scope
   * change it cannot observe.
   */
  toolOpened: 'The requested session was opened.',
  /**
   * A `show` whose position or reach this window cannot confirm: the record
   * arrived without one, or named one it has not adopted. Saying "the window
   * moved" would assert a move that has not been proved, so it does not.
   */
  toolUnconfirmed: 'I could not confirm this request still matches your window. Your screen did not move.',
  toolMoveFailed: 'I could not confirm that your screen moved.',
  standbyOn: (minutes: number) => `Standing by for ${minutes} minutes.`,
  standbyOff: 'Back on.',
  standbyFailed: 'I could not change the standby state.',
  stopNoCall: 'There is no call to stop.',
  /**
   * The per-call boundary (see `shared/protocol.ts` `CallScope`). These label
   * the control and the target it names; the service enforces, the panel shows.
   */
  scopeEverything: 'every project',
  scopeNoSession: 'no session open',
  scopeNoProject: 'no project open',
  /** The target when the service cannot enforce any boundary: not a scope claim. */
  scopeUnavailable: 'scope unavailable',
  scopeProjectUnavailable: 'This window has no project open, so the call cannot be scoped to a project.',
  scopeRefused: 'The call kept its previous scope: the window did not accept the change.',
  scopeChanged: 'The call changed what it can reach before your screen could move.',
  /**
   * A move decided before the person moved this window. It is not a reach
   * change: in project scope the call may read exactly what it read before,
   * so `scopeChanged` would be false. It names no session.
   */
  windowMoved: 'The window moved and this request no longer matches it. Your screen did not move.',
  /** INVENTED: the visible sentence under the control, before any call exists. */
  scopeHint: 'What this call can read and act on.',
  /** While a choice is on its way: the control shows it, the target still names what holds. */
  scopePending: 'Changing what this call can reach…',
  /** A selection that keeps the boundary already confirmed, sent to overrule an older write. */
  scopeHolding: 'Confirming the current boundary with the service…',
  /** The target's tag when a write may have applied and no answer says which boundary holds. */
  scopeUnconfirmedTag: 'not confirmed',
  /** The notice when neither the write's reply nor an authoritative read arrived. */
  scopeUnconfirmed:
    'I could not confirm the change. The scope shown is the last one the service confirmed, and the real boundary may already be different.',
  /** The bar's own explanation of the same state. */
  scopeUnconfirmedHint:
    'The last confirmed boundary, not a guarantee: a change may still be on its way or may have failed.',
} as const;
