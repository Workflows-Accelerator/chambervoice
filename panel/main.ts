/**
 * The panel: markup binding only.
 *
 * Every rule that decides what happens on a call lives in `session.ts`, which
 * has no DOM and is proven against a stubbed host. This file owns the page:
 * elements, classes, the transcript's bubbles, the settings drawer, and the
 * clicks that start or stop a call.
 *
 * The microphone is opened from exactly one place — the Connect click, via
 * `CallSession.connect()`. Nothing here touches `openMicrophone`, a storage key,
 * or a provider key, and nothing here opens a URL: §9 G9 leaves the external
 * voice page with no path, so the panel has no URL-opening call at all.
 */

import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { createOrb, hostAccent } from './orb.js';
import type { OrbHandle, OrbStatus } from './orb.js';
import { mountCombobox } from './combobox.js';
import type { ComboboxOption } from './combobox.js';
import { formatTranscriptForClipboard } from '../shared/transcript-export.js';
import type { FormattedTranscriptMessage } from '../shared/transcript-export.js';
import { formatDurationHuman } from '../shared/duration.js';
import { DEFAULT_GEMINI_MODEL, modelDisplayName } from '../shared/model.js';
import { MODEL_SUGGESTIONS, VOICE_SUGGESTIONS } from '../shared/selector-options.js';
import {
  PANEL_COPY,
  PANEL_UPDATE_REQUIRED_SENTENCE,
  PROVIDER_LABELS,
  SERVICE_UPDATE_REQUIRED_SENTENCE,
  formatUsageCost,
} from './copy.js';
import { PanelApi } from './protocol.js';
import { CallSession } from './session.js';
import type { SessionView, StatusTone } from './session.js';
import { PROVIDER_IDS, SCOPE_MODES } from '../shared/protocol.js';
import type {
  CallScope,
  CallScopeMode,
  JsonValue,
  MicGate,
  PanelConfig,
  PanelError,
  PanelProviderId,
  PanelRole,
} from '../shared/protocol.js';
import type { CallCapabilities, CallUsage } from '../service/providers/types.js';

const host = connectHost();

// ==========================================
// DOM
// ==========================================

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`panel markup is missing #${id}`);
  return found as unknown as T;
}

/**
 * The native `select` contract the rest of this file still speaks: `.value` is
 * the chosen id and `.disabled` is the locked state. `panel/combobox.ts` keeps
 * both on the trigger it replaced the select with.
 */
type ChoiceElement = HTMLElement & { value: string; disabled: boolean };

const elStatusBadge = el<HTMLDivElement>('statusBadge');
const elStatusText = el<HTMLSpanElement>('statusText');
const elCostBadge = el<HTMLSpanElement>('costBadge');
const elCostBadgeValue = el<HTMLSpanElement>('costBadgeValue');
const elHudCostTotal = el<HTMLSpanElement>('hudCostTotal');
const elHudAudioTokens = el<HTMLSpanElement>('hudAudioTokens');
const elHudTextTokens = el<HTMLSpanElement>('hudTextTokens');
const elHudTotalTokens = el<HTMLSpanElement>('hudTotalTokens');
const elHudDuration = el<HTMLSpanElement>('hudDuration');
const elVoiceStatusText = el<HTMLDivElement>('voiceStatusText');
const elLiveStatus = el<HTMLParagraphElement>('liveStatus');
const elVoiceActivityLabel = el<HTMLDivElement>('voiceActivityLabel');
const elNoticeLine = el<HTMLParagraphElement>('noticeLine');
const elTopbar = el<HTMLElement>('pageTopbar');
const elStage = el<HTMLElement>('pageStage');
const elBtnStopAudio = el<HTMLButtonElement>('btnStopAudio');
const elBtnMute = el<HTMLButtonElement>('btnMute');
const elMuteLabel = el<HTMLSpanElement>('muteLabel');
const elBtnConnect = el<HTMLButtonElement>('btnConnect');
const elConnectLabel = el<HTMLSpanElement>('connectLabel');
const elBtnRetry = el<HTMLButtonElement>('btnRetry');
const elBtnSettings = el<HTMLButtonElement>('btnSettings');
const elBtnTranscript = el<HTMLButtonElement>('btnTranscript');
const elInputCommand = el<HTMLInputElement>('inputCommand');
const elBtnSendCommand = el<HTMLButtonElement>('btnSendCommand');
const elTranscriptSheet = el<HTMLElement>('transcriptSheet');
const elBtnCloseTranscript = el<HTMLButtonElement>('btnCloseTranscript');
const elSettingsDrawer = el<HTMLElement>('settingsDrawer');
const elBtnCloseSettings = el<HTMLButtonElement>('btnCloseSettings');
const elSettingProvider = el<ChoiceElement>('settingProvider');
const elSettingKey = el<HTMLInputElement>('settingKey');
const elSettingKeyLabel = el<HTMLElement>('settingKeyLabel');
const elSettingModel = el<HTMLInputElement>('settingModel');
const elSettingModelToggle = el<HTMLButtonElement>('settingModelToggle');
const elSettingVoice = el<HTMLInputElement>('settingVoice');
const elSettingVoiceToggle = el<HTMLButtonElement>('settingVoiceToggle');
const elSettingsHint = el<HTMLSpanElement>('settingsHint');
const elBtnSaveSettings = el<HTMLButtonElement>('btnSaveSettings');
const elScopeSelect = el<ChoiceElement>('scopeSelect');
const elScopeTarget = el<HTMLSpanElement>('scopeTarget');
const elScopeBar = el<HTMLDivElement>('scopeBar');
const elSessionList = el<HTMLDivElement>('sessionList');
const elSessionCountBadge = el<HTMLSpanElement>('sessionCountBadge');
const elTranscriptBox = el<HTMLDivElement>('transcriptBox');
const elBtnCopyTranscript = el<HTMLButtonElement>('btnCopyTranscript');
const elBtnClearTranscript = el<HTMLButtonElement>('btnClearTranscript');
const elUsageStrip = el<HTMLDivElement>('usageStrip');
const elOrbCanvas = el<HTMLCanvasElement>('orbCanvas');

// ==========================================
// Selectors
// ==========================================

/**
 * Suggestions only. The field still accepts any id the service's own patterns
 * allow; `shared/selector-options.ts` lists the ids the repo already names and
 * where each one comes from. A row's `default` hint follows the adapter's own
 * default, so it does not become a second statement to keep in step.
 */
function suggestionOptions(ids: readonly string[], defaultId: string): ComboboxOption[] {
  return [...ids]
    .sort((a, b) => (a === defaultId ? -1 : b === defaultId ? 1 : 0))
    .map((id) => (id === defaultId ? { id, label: id, hint: 'default' } : { id, label: id }));
}

const MODEL_OPTIONS: Record<PanelProviderId, ComboboxOption[]> = {
  'gemini-live': suggestionOptions(
    MODEL_SUGGESTIONS['gemini-live'],
    modelDisplayName(DEFAULT_GEMINI_MODEL),
  ),
  'openai-realtime': suggestionOptions(MODEL_SUGGESTIONS['openai-realtime'], 'gpt-realtime'),
};

const VOICE_OPTIONS: Record<PanelProviderId, ComboboxOption[]> = {
  'gemini-live': suggestionOptions(VOICE_SUGGESTIONS['gemini-live'], 'Puck'),
  'openai-realtime': suggestionOptions(VOICE_SUGGESTIONS['openai-realtime'], 'marin'),
};

const SCOPE_LABELS: Record<CallScopeMode, string> = {
  session: 'This session',
  project: 'Project',
  workspace: 'Workspace',
};

/** The native select's `onchange` body, reachable from a row and from a test. */
function commitScope(mode: string): void {
  if (!(SCOPE_MODES as readonly string[]).includes(mode)) return;
  void session.setScopeMode(mode as CallScopeMode);
}

/** A provider choice is local until Save; it only relabels and clears the key. */
function commitProvider(provider: string): void {
  setSettingsProvider(provider as PanelProviderId);
}

mountCombobox({
  control: elScopeSelect,
  kind: 'choice',
  labelId: 'scopeCaption',
  options: SCOPE_MODES.map((mode) => ({ id: mode, label: SCOPE_LABELS[mode] })),
  value: 'session',
  placeholder: 'Scope',
  onSelect: commitScope,
  // A letter is a step toward a wider boundary, not the boundary itself: the
  // call may only change on an explicit Enter or press. See `commitScope`.
  typeAhead: 'highlight',
});

const providerControl = mountCombobox({
  control: elSettingProvider,
  kind: 'choice',
  labelId: 'settingProviderLabel',
  options: PROVIDER_IDS.map((id) => ({ id, label: `${PROVIDER_LABELS[id]} (${id})` })),
  value: PROVIDER_IDS[0],
  placeholder: 'Provider',
  onSelect: commitProvider,
});

const modelControl = mountCombobox({
  control: elSettingModel,
  kind: 'editable',
  labelId: 'settingModelLabel',
  options: MODEL_OPTIONS['gemini-live'],
  value: '',
  placeholder: 'model id',
  toggle: elSettingModelToggle,
});

const voiceControl = mountCombobox({
  control: elSettingVoice,
  kind: 'editable',
  labelId: 'settingVoiceLabel',
  options: VOICE_OPTIONS['gemini-live'],
  value: '',
  placeholder: 'voice (optional)',
  toggle: elSettingVoiceToggle,
});

// ==========================================
// State the view owns
// ==========================================

let orb: OrbHandle | null = null;
let capabilities: CallCapabilities | null = null;
let config: PanelConfig | null = null;
let micGate: MicGate = 'open';
let connected = false;
let playing = false;
let currentTone: StatusTone = 'idle';
/** Latest microphone RMS, so the orb's green follows the signal, not the gate. */
let inputLevel = 0;
/** Latest assistant-output RMS. Never mixed into the microphone level. */
let playbackLevel = 0;
/** RMS above which the input counts as speech. Below it the orb stays neutral. */
const INPUT_ACTIVITY_LEVEL = 0.02;
let settingsLocked = false;
let connectEnabled = true;
let openSheetName: 'transcript' | 'settings' | null = null;
/** The control that had focus before a sheet opened, so Escape can restore it. */
let sheetReturnFocus: HTMLElement | null = null;

/** Open streaming turns, keyed by turn id: fragments extend one bubble. */
const openTurnBubbles = new Map<string, HTMLDivElement>();

function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

function clockNow(): string {
  const now = new Date();
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function isNearBottom(): boolean {
  return elTranscriptBox.scrollHeight - elTranscriptBox.scrollTop - elTranscriptBox.clientHeight < 100;
}

function scrollToBottom(): void {
  if (isNearBottom()) elTranscriptBox.scrollTop = elTranscriptBox.scrollHeight;
}

function formatCompactNumber(num?: number | null): string {
  if (!num || num <= 0 || !Number.isFinite(num)) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return num.toLocaleString();
}

// ==========================================
// Transcript
// ==========================================

/** `user` and `assistant` are bubbles; `tool` is a log line. */
function appendTranscript(
  role: PanelRole,
  text: string,
  turnId?: string,
  isFinal = true,
  dim = false,
): void {
  if (!text && !turnId) return;

  if (turnId) {
    const existing = openTurnBubbles.get(turnId);
    if (existing) {
      if (text) existing.textContent = (existing.textContent || '') + text;
      if (isFinal) {
        existing.classList.remove('streaming');
        openTurnBubbles.delete(turnId);
      }
      scrollToBottom();
      return;
    }
    if (!text) return;
  }

  if (!text) return;

  const emptyState = elTranscriptBox.querySelector('.empty-state');
  if (emptyState) emptyState.remove();

  const row = document.createElement('div');
  row.className = `message-row ${role}`;

  const bubble = document.createElement('div');
  bubble.className = `message-bubble ${role === 'tool' ? 'log' : role}`;
  if (dim) bubble.classList.add('dim');

  let copyBtn: HTMLButtonElement | null = null;
  if (text.startsWith('[Error]')) {
    bubble.classList.add('error');
    bubble.classList.add('log');
    copyBtn = document.createElement('button');
    copyBtn.className = 'error-copy-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    copyBtn.title = 'Copy error text to clipboard';
    copyBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const raw = text.replace(/^\[Error\]\s*/, '');
      const copied = () => {
        if (copyBtn) copyBtn.textContent = 'Copied!';
        setTimeout(() => {
          if (copyBtn) copyBtn.textContent = 'Copy';
        }, 2000);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(raw).then(copied).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      function fallbackCopy(): void {
        try {
          const ta = document.createElement('textarea');
          ta.value = raw;
          ta.setAttribute('readonly', '');
          ta.style.position = 'absolute';
          ta.style.left = '-9999px';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          copied();
        } catch (err) {
          console.warn('copy fallback failed:', (err as Error)?.message);
        }
      }
    });
  } else if (text.startsWith('[Notice]') || text.startsWith('[Tool]')) {
    bubble.classList.add('notice');
  } else if (text.startsWith('[Success]')) {
    bubble.classList.add('success');
  }

  bubble.appendChild(document.createTextNode(text));
  if (copyBtn) bubble.appendChild(copyBtn);

  const time = document.createElement('span');
  time.className = 'message-time';
  time.textContent = clockNow();

  row.appendChild(bubble);
  row.appendChild(time);
  elTranscriptBox.appendChild(row);

  if (turnId && !isFinal) {
    bubble.classList.add('streaming');
    openTurnBubbles.set(turnId, bubble);
  }

  scrollToBottom();
}

// ==========================================
// Sheets and the orb
// ==========================================

function focusableIn(sheet: HTMLElement): HTMLElement[] {
  const selector =
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(sheet.querySelectorAll<HTMLElement>(selector)).filter(
    (element) => !element.hidden,
  );
}

/**
 * Make the page behind a modal genuinely unavailable, not just painted over:
 * `inert` removes it from focus and from the accessibility tree, and
 * `aria-hidden` states the same intent for hosts that do not implement inert.
 */
function applyModalIsolation(open: boolean): void {
  for (const element of [elTopbar, elStage]) {
    const inert = element as HTMLElement & { inert?: boolean };
    if (open) {
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
      inert.inert = true;
    } else {
      element.removeAttribute('inert');
      element.removeAttribute('aria-hidden');
      inert.inert = false;
    }
  }
  for (const sheet of [elTranscriptSheet, elSettingsDrawer]) {
    if (open && sheet === activeSheet()) {
      sheet.removeAttribute('aria-hidden');
    } else if (!open) {
      sheet.removeAttribute('aria-hidden');
    } else {
      sheet.setAttribute('aria-hidden', 'true');
    }
  }
}

function activeSheet(): HTMLElement | null {
  if (openSheetName === 'transcript') return elTranscriptSheet;
  if (openSheetName === 'settings') return elSettingsDrawer;
  return null;
}

/** The one control inside a sheet that always exists, even when all fields are locked. */
function firstFocusTarget(name: 'transcript' | 'settings'): HTMLElement {
  if (name === 'transcript') {
    return elInputCommand.disabled ? elBtnCloseTranscript : elInputCommand;
  }
  // While a call is live the provider/model/voice fields are disabled; focusing
  // a disabled control silently leaves focus on the trigger outside the dialog,
  // so the always-enabled close action is the entry point then.
  return settingsLocked ? elBtnCloseSettings : elSettingProvider;
}

function setSheet(name: 'transcript' | 'settings' | null): void {
  const previous = openSheetName;
  if (name !== null && previous === null) {
    const active = document.activeElement as HTMLElement | null;
    sheetReturnFocus = active && active !== document.body ? active : null;
  }

  openSheetName = name;

  if (name !== 'settings') {
    // A popup belongs to the Settings sheet that owns its control. Whatever
    // closed or replaced that sheet must not leave a fixed list floating over
    // an inert page (or over the transcript sheet).
    providerControl.close();
    modelControl.close();
    voiceControl.close();
  }

  elTranscriptSheet.hidden = name !== 'transcript';
  elSettingsDrawer.hidden = name !== 'settings';
  elBtnTranscript.setAttribute('aria-expanded', String(name === 'transcript'));
  elBtnSettings.setAttribute('aria-expanded', String(name === 'settings'));

  applyModalIsolation(name !== null);

  // The sheet owns its form only while it is open. Sync it once on the way in
  // and once on the way out; status polls in between must not rewrite a
  // provider the user picked or clear a key mid-paste.
  if (name === 'settings' && previous !== 'settings') syncSettingsForm(config);
  else if (previous === 'settings' && name !== 'settings') syncSettingsForm(config);

  if (name !== null) {
    const target = firstFocusTarget(name);
    if (typeof target.focus === 'function') target.focus();
  } else if (previous !== null) {
    const target =
      sheetReturnFocus ??
      (previous === 'transcript' ? elBtnTranscript : elBtnSettings);
    sheetReturnFocus = null;
    if (typeof target.focus === 'function') target.focus();
  }
}

function toggleSheet(name: 'transcript' | 'settings'): void {
  setSheet(openSheetName === name ? null : name);
}

/**
 * The orb has two axes: the call state decides the colour family, and the
 * speaker decides the hue. Activity only comes from real level callbacks.
 */
function syncOrb(): void {
  if (!orb) return;
  const status: OrbStatus =
    currentTone === 'connecting'
      ? 'connecting'
      : currentTone === 'error' || (connected && micGate !== 'open')
        ? 'paused'
        : 'idle';
  orb.setStatus(status);
  // The two signals stay separate all the way to the orb: a loud assistant
  // never looks like the user speaking, and a silent speaker never inherits the
  // microphone's level.
  const clientSpeaking =
    connected && !playing && micGate === 'open' && inputLevel > INPUT_ACTIVITY_LEVEL;
  orb.setSpeaker(!connected ? 'none' : playing ? 'model' : clientSpeaking ? 'client' : 'none');
  orb.setVolume(playing ? playbackLevel : connected ? inputLevel : 0);
}

function hideNoticeLine(): void {
  elNoticeLine.hidden = true;
  elNoticeLine.textContent = '';
  elNoticeLine.classList.remove('warn');
}

// ==========================================
// The view
// ==========================================

const view: SessionView = {
  setPhase(tone: StatusTone, text: string): void {
    currentTone = tone;
    elStatusBadge.className = 'status-badge';
    if (tone === 'live') elStatusBadge.classList.add('live');
    else if (tone === 'speaking') elStatusBadge.classList.add('speaking');
    else if (tone === 'error') elStatusBadge.classList.add('error');
    elStatusText.textContent = text;
    // The notice is a condition, not a repaint: only the session clears it, at
    // a defined recovery or end.
    syncOrb();
  },

  setActivity(text: string): void {
    elVoiceActivityLabel.textContent = text;
  },

  setStatusLine(text: string): void {
    elVoiceStatusText.textContent = text;
    // The visible line is painted decoration for sighted users; this is the one
    // live region, and it sits outside the inert page so a sheet cannot silence
    // it. Skip an identical write so assistive technology is not re-pinged by a
    // snapshot that changed nothing.
    if (elLiveStatus.textContent !== text) elLiveStatus.textContent = text;
  },

  transcript(entry): void {
    appendTranscript(entry.role, entry.text, entry.turnId, entry.final, entry.dim === true);
  },

  closeTurn(turnId: string): void {
    const bubble = openTurnBubbles.get(turnId);
    if (!bubble) return;
    bubble.classList.remove('streaming');
    openTurnBubbles.delete(turnId);
  },

  setMicGate(gate: MicGate): void {
    micGate = gate;
    const muted = gate !== 'open';
    elMuteLabel.textContent = muted ? 'Unmute' : 'Mute';
    // The visible label is the action; the accessible name is the same action.
    // No `aria-pressed`: a changing action name and a pressed state together
    // say "Unmute, pressed", which contradicts itself.
    elBtnMute.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
    elBtnMute.title = muted ? 'Unmute microphone' : 'Mute microphone';
    elBtnMute.classList.toggle('is-muted', muted);
    elBtnMute.disabled = !connected;
    syncOrb();
  },

  setUsage(usage: CallUsage | null, displayedDurationMs: number): void {
    // §R2: the number carries its own disclosure. "Not priced" is a fact about
    // the provider, not a zero; "voice only" is a fact about a composed figure.
    const cost = formatUsageCost(usage);
    elHudCostTotal.textContent = cost;
    elCostBadgeValue.textContent = cost.replace(/^\$/, '');
    elCostBadge.title = '';

    if (!usage) {
      elHudAudioTokens.textContent = '0 / 0';
      elHudTextTokens.textContent = '0';
      elHudTotalTokens.textContent = '0';
      elHudDuration.textContent = '0:00';
      elUsageStrip.hidden = true;
      elCostBadge.hidden = true;
      return;
    }

    elUsageStrip.hidden = !connected;
    elCostBadge.hidden = !connected;
    elHudAudioTokens.textContent = `${formatCompactNumber(usage.inputAudioTokens)} / ${formatCompactNumber(usage.outputAudioTokens)}`;
    elHudTextTokens.textContent = `${formatCompactNumber(usage.inputTextTokens + usage.outputTextTokens)}`;
    elHudTotalTokens.textContent = formatCompactNumber(usage.totalTokens);
    elHudDuration.textContent = formatDurationHuman(displayedDurationMs);
  },

  setConfig(next: PanelConfig): void {
    config = next;
    // While Settings is open, the form belongs to the user. A programmatic
    // `value` write fires no `change`, so a 15 s status poll that reset the
    // select would leave a key typed for the visible provider in a field the
    // next Save submits under the poll's provider. Sync on open and close only.
    if (openSheetName !== 'settings') syncSettingsForm(next);
    refreshConnectAvailability();
  },

  setCapabilities(next: CallCapabilities | null): void {
    capabilities = next;
    // §3.1: `proactivePrompt` is what gates the text box.
    const canType = next ? next.proactivePrompt : false;
    elInputCommand.disabled = !canType;
    elBtnSendCommand.disabled = !canType;
    elInputCommand.placeholder = canType
      ? 'Type a line for the model…'
      : 'This provider takes no typed lines.';
    refreshConnectAvailability();
  },

  setConnect(label: string, enabled: boolean, danger: boolean, connectedNow: boolean): void {
    elConnectLabel.textContent = label;
    elBtnConnect.className = danger ? 'pill-btn danger' : 'pill-btn primary';
    connectEnabled = enabled;
    elBtnConnect.disabled = !enabled;
    elBtnConnect.setAttribute(
      'aria-label',
      connectedNow ? 'Hang up' : 'Start a voice call',
    );
    elBtnConnect.title = connectedNow ? 'End the call' : 'Start a spoken conversation';
    // §R2 L2: the controller states whether a call is live. Inferring it from the
    // label made any copy change silently disable the mute button.
    connected = connectedNow;
    elBtnMute.hidden = !connectedNow;
    elBtnMute.disabled = !connectedNow;
    if (!connectedNow) {
      playing = false;
      elBtnStopAudio.hidden = true;
    }
    document.body.classList.toggle('in-call', connectedNow);
    syncOrb();
  },

  setSettingsLocked(locked: boolean): void {
    settingsLocked = locked;
    elSettingProvider.disabled = locked;
    elSettingKey.disabled = locked;
    modelControl.setDisabled(locked);
    voiceControl.setDisabled(locked);
    elBtnSaveSettings.disabled = locked;
    elSettingsHint.textContent = locked
      ? 'Provider, key, model and voice cannot change during a call.'
      : "The key is stored for this OpenChamber instance and sent only to ChamberVoice's local service, which the host proxies.";
    // Locking while Settings is open disables whatever had focus. A disabled
    // control keeps DOM focus nowhere useful, and leaving it on the trigger
    // behind the modal is the reproduction this repairs.
    if (locked && openSheetName === 'settings' && !focusableIn(elSettingsDrawer).includes(document.activeElement as HTMLElement)) {
      elBtnCloseSettings.focus();
    }
  },

  showError(error: PanelError, headline: string, retry: (() => void) | null): void {
    appendTranscript('tool', `[Error] ${headline}`);
    if (retry) {
      elBtnRetry.hidden = false;
      // One press is one attempt: the handler hides itself so a second click
      // cannot schedule a second connect.
      elBtnRetry.onclick = () => {
        elBtnRetry.hidden = true;
        elBtnRetry.onclick = null;
        retry();
      };
    } else {
      elBtnRetry.hidden = true;
      elBtnRetry.onclick = null;
    }
    elStatusBadge.classList.add('error');
    elStatusText.textContent = headline;
    if (error.message && error.message !== headline) {
      console.debug(`[panel] ${error.code}: ${error.message}`);
    }
  },

  showMicError(sentence: string, retry: boolean, onRetry: (() => void) | null): void {
    appendTranscript('tool', `[Error] ${sentence}`);
    elBtnRetry.hidden = !retry;
    elBtnRetry.onclick = retry && onRetry ? () => onRetry() : null;
    elStatusBadge.className = 'status-badge error';
    elStatusText.textContent = 'Microphone unavailable';
  },

  notice(text: string, level: 'info' | 'warn'): void {
    // The transcript keeps the history. The visible line is what makes a
    // degraded or reconnecting condition actionable without bringing back the
    // old dashboard; the status line is the one announced state, so this stays
    // deliberately visual-only.
    appendTranscript('tool', `[Notice] ${text}`);
    elNoticeLine.textContent = text;
    elNoticeLine.classList.toggle('warn', level === 'warn');
    elNoticeLine.hidden = false;
  },

  clearNotice(): void {
    hideNoticeLine();
  },

  superseded(): void {
    connectEnabled = false;
    elBtnConnect.disabled = true;
    elBtnMute.disabled = true;
    elInputCommand.disabled = true;
    elBtnSendCommand.disabled = true;
    elBtnConnect.title = 'Another ChamberVoice window took over.';
    appendTranscript('tool', '[Notice] Another ChamberVoice window took over.');
  },

  showProviderPicker(): void {
    setSheet('settings');
  },

  setLevel(level: number): void {
    inputLevel = level;
    syncOrb();
  },

  setPlaybackLevel(level: number): void {
    playbackLevel = level;
    syncOrb();
  },

  setPlayback(playingNow: boolean): void {
    playing = playingNow;
    elBtnStopAudio.hidden = !(connected && playingNow);
    // The sentence is the session's to decide: "not playing" is not "ready",
    // and a reply ending must not overwrite degraded or reconnecting status.
    syncOrb();
  },

  /**
   * The per-call boundary. The select is the person's control; the target is
   * the name under it, because "session" alone does not say which session.
   */
  setScope(
    scope: CallScope,
    target: string,
    pendingMode?: CallScopeMode,
    unconfirmed?: boolean,
  ): void {
    // The select is the person's control, so it may show the choice while the
    // service has not answered. The target under it always names the boundary
    // the service last confirmed, and the bar marks the gap: a request is never
    // painted as the access already in force. When the outcome is unknown the
    // select falls back to the confirmed mode and the target says so, because a
    // control showing an unconfirmed value would read as the access in force.
    const unknown = unconfirmed === true;
    const shown = pendingMode !== undefined && !unknown ? pendingMode : scope.mode;
    if (elScopeSelect.value !== shown) elScopeSelect.value = shown;
    if (!elScopeBar.classList.contains('wide') && scope.mode === 'workspace') {
      elScopeBar.classList.add('wide');
    } else if (scope.mode !== 'workspace') {
      elScopeBar.classList.remove('wide');
    }
    elScopeTarget.textContent = unknown ? `${target} · ${PANEL_COPY.scopeUnconfirmedTag}` : target;
    elScopeBar.classList.toggle('pending', pendingMode !== undefined && !unknown);
    elScopeBar.classList.toggle('unconfirmed', unknown);
    elScopeBar.title = unknown
      ? PANEL_COPY.scopeUnconfirmedHint
      : pendingMode === undefined
        ? PANEL_COPY.scopeHint
        : pendingMode === scope.mode
          ? PANEL_COPY.scopeHolding
          : PANEL_COPY.scopePending;
  },

  /**
   * No confirmed boundary exists: the service cannot enforce one. The target
   * says so instead of naming a scope, the select cannot offer one, and the
   * bar's own tooltip is the sentence Call carries.
   */
  setScopeUnenforceable(reason: string): void {
    elScopeSelect.disabled = true;
    elScopeTarget.textContent = PANEL_COPY.scopeUnavailable;
    elScopeBar.classList.remove('pending');
    elScopeBar.classList.add('unconfirmed');
    elScopeBar.title = reason;
  },
};

// ==========================================
// Session
// ==========================================

const api = new PanelApi((call) => host.serviceRequest(call));

const session = new CallSession({
  api,
  openMicrophone: () => host.openMicrophone(),
  storage: {
    get: (key) => host.storage.get(key, { scope: 'instance' }),
    set: (key, value) =>
      host.storage.set(key, value as JsonValue, { scope: 'instance' }),
  },
  openSession: (sessionId) => host.openSession(sessionId),
  view,
  // §R2: when the controller releases the frame, the host must stop capturing.
  onDispose: () => host.dispose(),
});

/**
 * One key field, labelled by the provider it belongs to. The label is the only
 * place the field's vendor appears; switching providers clears the field so a
 * Gemini key can never be submitted as an OpenAI key.
 */
function syncKeyFieldLabel(provider: PanelConfig['provider']): void {
  const label = `${PROVIDER_LABELS[provider]} API key`;
  elSettingKeyLabel.textContent = label;
  elSettingKey.placeholder = `Paste the ${PROVIDER_LABELS[provider]} key`;
}

/**
 * The one writer of the provider control, which is also the one place a key is
 * dropped. A programmatic sync and a user `change` both pass through here, so
 * there is no path that changes the provider while keeping the previous
 * vendor's key in the field.
 */
function setSettingsProvider(provider: PanelConfig['provider']): void {
  const listed: PanelProviderId = (PROVIDER_IDS as readonly string[]).includes(provider)
    ? (provider as PanelProviderId)
    : PROVIDER_IDS[0];
  elSettingProvider.value = listed;
  // The suggestion list follows the provider. The typed value does not: this
  // patch does not add per-provider model/voice storage, and pretending it did
  // would hide today's shared-field behaviour instead of preserving it.
  modelControl.setOptions(MODEL_OPTIONS[listed]);
  voiceControl.setOptions(VOICE_OPTIONS[listed]);
  elSettingKey.value = '';
  syncKeyFieldLabel(listed);
}

/** Write the service's config into the sheet, once per open/close. */
function syncSettingsForm(next: PanelConfig | null): void {
  const provider =
    next && (PROVIDER_IDS as readonly string[]).includes(next.provider)
      ? next.provider
      : PROVIDER_IDS[0];
  setSettingsProvider(provider);
  modelControl.setValue(next?.model ?? '');
  voiceControl.setValue(next?.voice ?? '');
}

/** Connect is offered only when a provider and a model are both known (§13 R5). */
function refreshConnectAvailability(): void {
  if (settingsLocked) return;
  // The service is too old to enforce a scope. A current window cannot repair
  // it by reloading, and it is not a setup problem: Call names the service and
  // stays disabled. Checked before the reload branch because a disabled control
  // must carry the reason that actually applies.
  if (session.needsServiceUpdate) {
    elBtnConnect.disabled = true;
    elConnectLabel.textContent = PANEL_COPY.call;
    elBtnConnect.setAttribute(
      'aria-label',
      `${PANEL_COPY.call}. ${SERVICE_UPDATE_REQUIRED_SENTENCE}`,
    );
    elBtnConnect.title = SERVICE_UPDATE_REQUIRED_SENTENCE;
    return;
  }
  // A refused window has no capability matrix, but that is not a provider that
  // needs choosing. Call's own tooltip must not send the person to Settings
  // when the service already said the action is a reload.
  if (session.needsReload) {
    elBtnConnect.disabled = true;
    elConnectLabel.textContent = PANEL_COPY.call;
    // The visible label opens the accessible name, and the reason rides with it
    // so the disabled control explains itself. `setStatusLine` already announces
    // the same sentence through the one live region; this adds no second
    // announcement.
    elBtnConnect.setAttribute(
      'aria-label',
      `${PANEL_COPY.call}. ${PANEL_UPDATE_REQUIRED_SENTENCE}`,
    );
    elBtnConnect.title = PANEL_UPDATE_REQUIRED_SENTENCE;
    return;
  }
  if (!capabilities) {
    elBtnConnect.disabled = true;
    elConnectLabel.textContent = PANEL_COPY.call;
    elBtnConnect.title = PANEL_COPY.chooseProvider;
    return;
  }
  if (!config || config.model.trim() === '') {
    elBtnConnect.disabled = true;
    elConnectLabel.textContent = PANEL_COPY.call;
    elBtnConnect.title = PANEL_COPY.chooseModel;
    return;
  }
  elBtnConnect.title = 'Start a spoken conversation';
  if (connectEnabled) elBtnConnect.disabled = false;
}

// ==========================================
// Actions
// ==========================================

elBtnConnect.onclick = () => {
  if (connected) {
    connected = false;
    void session.disconnect();
    return;
  }
  elBtnConnect.disabled = true;
  void session.connect().then(() => {
    connected = session.isConnected;
    refreshConnectAvailability();
  });
};

elBtnMute.onclick = () => {
  if (!connected) return;
  const next = micGate === 'open';
  void session.setMuted(next);
};

elBtnStopAudio.onclick = () => {
  // §6.1: operator stop is a local silence first, then the provider, so the
  // room goes quiet before the round trip completes.
  session.bargeIn('operator');
};

elSettingProvider.addEventListener('change', () => {
  // `setSettingsProvider` is the only provider writer; it clears the key field
  // and relabels it, so a value typed for Gemini cannot be saved as OpenAI.
  commitProvider(elSettingProvider.value);
});

elBtnSettings.onclick = () => {
  toggleSheet('settings');
};

elBtnCloseSettings.onclick = () => {
  setSheet(null);
};

elBtnTranscript.onclick = () => {
  toggleSheet('transcript');
};

elBtnCloseTranscript.onclick = () => {
  setSheet(null);
};

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && openSheetName) {
    event.preventDefault();
    setSheet(null);
    return;
  }
  if (event.key !== 'Tab' || !openSheetName) return;
  const sheet = activeSheet();
  if (!sheet) return;
  const focusable = focusableIn(sheet);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (!active || typeof sheet.contains !== 'function' || !sheet.contains(active)) {
    // Focus escaped (a locked field, a host quirk): pull it back rather than
    // letting the next Tab walk into the inert page.
    event.preventDefault();
    first.focus();
    return;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
});

elBtnSaveSettings.onclick = () => {
  // The sheet is the only writer of this control while it is open (`setConfig`
  // skips it), so this value is exactly what the user saw when they pressed
  // Save — never a provider written by the last status poll.
  const provider = elSettingProvider.value as PanelProviderId;
  if (!PROVIDER_IDS.includes(provider)) {
    view.notice('Choose one of the listed providers.', 'warn');
    return;
  }
  const model = elSettingModel.value.trim();
  const voice = elSettingVoice.value.trim();
  const apiKey = elSettingKey.value.trim();
  const next: PanelConfig = { provider, model, voice: voice === '' ? null : voice };
  // An empty field means 'leave the stored key alone', not 'erase it': the
  // service keeps the key per provider and the panel never echoes it back.
  void session.saveConfig(next, apiKey === '' ? undefined : apiKey).then((saved) => {
    if (saved) elSettingKey.value = '';
  });
};

elBtnClearTranscript.onclick = () => {
  openTurnBubbles.clear();
  elTranscriptBox.innerHTML =
    '<div class="empty-state">Transcript cleared. Voice and tool lines will appear here…</div>';
};

elBtnCopyTranscript.onclick = async () => {
  const rows = elTranscriptBox.querySelectorAll('.message-row');
  const messages: FormattedTranscriptMessage[] = [];
  rows.forEach((row) => {
    const bubble = row.querySelector('.message-bubble');
    if (!bubble) return;
    const text = bubble.textContent?.trim() || '';
    if (!text) return;
    const time = row.querySelector('.message-time')?.textContent?.trim();
    const role = row.classList.contains('user')
      ? 'user'
      : row.classList.contains('assistant')
        ? 'model'
        : 'tool';
    messages.push({ time, role, text });
  });
  const fullText = formatTranscriptForClipboard(messages);
  if (!fullText) return;

  let copied = false;
  try {
    await host.writeClipboard(fullText);
    copied = true;
  } catch {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(fullText);
        copied = true;
      }
    } catch (err) {
      console.debug('clipboard write failed:', (err as Error)?.message);
    }
  }
  if (copied) {
    elBtnCopyTranscript.textContent = 'Copied!';
    setTimeout(() => {
      elBtnCopyTranscript.textContent = 'Copy';
    }, 2000);
    void host.toast({ kind: 'success', message: 'Transcript copied to clipboard.' });
  }
};

async function sendTyped(text: string): Promise<void> {
  const line = text.trim();
  if (!line) return;
  appendTranscript('user', line);
  await session.sendText(line);
}

elBtnSendCommand.onclick = () => {
  const value = elInputCommand.value;
  elInputCommand.value = '';
  void sendTyped(value);
};

elInputCommand.onkeydown = (event) => {
  if (event.key !== 'Enter') return;
  const value = elInputCommand.value;
  elInputCommand.value = '';
  void sendTyped(value);
};

elBtnRetry.hidden = true;
elBtnRetry.onclick = null;

document.querySelectorAll('.quick-btn').forEach((button) => {
  const el = button as HTMLButtonElement;
  el.onclick = () => {
    const prompt = el.getAttribute('data-prompt');
    if (prompt) void sendTyped(prompt);
  };
});

try {
  host.onResolve?.(({ command, args }) => {
    if (command === 'voice' && args) void sendTyped(args);
    return Promise.resolve(null);
  });
} catch (err) {
  // Without the resolve hook the `voice` command dies silently at the host.
  console.error('resolve hook failed:', (err as Error)?.message);
}

// ==========================================
// Session roster (read-only; §11 C2 item 12)
// ==========================================

interface SessionSummary {
  id: string;
  title: string;
  activity: string;
  worktree?: string | null;
  directory?: string | null;
}

function renderSessions(sessions: SessionSummary[]): void {
  elSessionCountBadge.textContent = `${sessions.length} active`;
  if (sessions.length === 0) {
    elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
    return;
  }
  elSessionList.innerHTML = '';
  for (const item of sessions) {
    const row = document.createElement('div');
    row.className = 'session-item';
    if (item.activity === 'waiting-permission') row.classList.add('alert-permission');
    else if (item.activity === 'waiting-question') row.classList.add('alert-question');

    const meta = document.createElement('div');
    meta.className = 'session-meta';

    const title = document.createElement('span');
    title.className = 'session-title-text';
    title.textContent = item.title || item.id;

    const worktree = document.createElement('span');
    worktree.className = 'session-worktree-text';
    worktree.textContent = item.worktree ? `worktree: ${item.worktree}` : item.directory || 'root';

    meta.appendChild(title);
    meta.appendChild(worktree);

    const actions = document.createElement('div');
    actions.className = 'session-actions';

    const pill = document.createElement('span');
    pill.className = `activity-pill ${item.activity || 'idle'}`;
    pill.textContent = item.activity || 'idle';
    actions.appendChild(pill);

    const jump = document.createElement('button');
    jump.className = 'jump-btn';
    jump.type = 'button';
    jump.textContent = 'Jump';
    jump.onclick = () => {
      void host.openSession(item.id);
    };
    actions.appendChild(jump);

    row.appendChild(meta);
    row.appendChild(actions);
    elSessionList.appendChild(row);
  }
}

/**
 * The roster subscription, kept so disposal releases it instead of leaking it.
 * The panel reads one project's sessions — the one this window is in. Falling
 * back to `projects[0]` would list a different project's work in a window that
 * never opened it, so no match means an honest empty list.
 */
let stopSessionRoster: (() => void) | null = null;
/** The directory the live subscription belongs to; `undefined` before the first. */
let rosterDirectory: string | null | undefined;

function renderNoSessions(): void {
  elSessionCountBadge.textContent = '0 active';
  elSessionList.innerHTML = '<div class="empty-state">No active sessions running</div>';
}

async function trackSessions(directory: string | null): Promise<void> {
  if (rosterDirectory === directory) return;
  rosterDirectory = directory;
  stopSessionRoster?.();
  stopSessionRoster = null;
  if (directory === null) {
    renderNoSessions();
    return;
  }
  try {
    const projects = await host.listProjects();
    const project = projects.projects.find((candidate) => candidate.directory === directory);
    if (!project) {
      renderNoSessions();
      return;
    }
    const stop = await host.onSessions(project.id, (snapshot) => {
      const sessions = (snapshot.sessions ?? []).map((entry) => ({
        id: entry.id,
        title: entry.title || entry.id,
        activity: entry.activity || 'unknown',
        worktree: entry.worktree?.name ?? null,
        directory: entry.directory ?? null,
      }));
      renderSessions(sessions);
    });
    // The window moved while the subscription was being made: this one belongs
    // to a project it just left.
    if (rosterDirectory !== directory) {
      stop();
      return;
    }
    stopSessionRoster = stop;
  } catch (err) {
    console.warn('[ChamberVoice] session roster unavailable:', err);
  }
}

// ==========================================
// Boot
// ==========================================

// The orb is created on the first `ready`, after `applyHostReady` has painted
// `--primary` onto the root: resolving the accent before that reads a fallback
// colour instead of the host's.

setSheet(null);
elUsageStrip.hidden = true;
elCostBadge.hidden = true;
elBtnMute.hidden = true;
elBtnStopAudio.hidden = true;
elBtnRetry.hidden = true;

// The one provider writer also labels the field and clears it: at boot the
// field is empty, and every later change follows the same path.
setSettingsProvider(PROVIDER_IDS[0]);
elSettingModel.placeholder = 'model id';
elSettingVoice.placeholder = 'voice (optional)';
view.setPhase('idle', 'Disconnected');
view.setStatusLine(PANEL_COPY.idle);
view.setActivity(PANEL_COPY.idle);
view.setSettingsLocked(false);
view.setMicGate('open');
// Connect is not offered until the first attach has produced a capability
// matrix: a click before that has no provider to check against.
refreshConnectAvailability();

let bootstrapped = false;

/**
 * The host's per-window context, as the last message said. The panel keeps it
 * whole rather than recomputing from partial messages, so a `session` message
 * never erases the directory and vice versa.
 */
interface HostContext {
  directory: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
}

let hostContext: HostContext = { directory: null, sessionId: null, sessionTitle: null };

/** Read the SDK's ready shape without inventing fields it does not carry. */
function readHostContext(ctx: {
  directory?: string | null;
  session?: { id?: string; title?: string } | null;
}): HostContext {
  const id = ctx.session?.id;
  return {
    directory: typeof ctx.directory === 'string' ? ctx.directory : null,
    sessionId: typeof id === 'string' && id.length > 0 ? id : null,
    sessionTitle: typeof ctx.session?.title === 'string' ? ctx.session.title : null,
  };
}

/** Session navigation and workspace changes, after the first attach. */
function followHostContext(next: HostContext): void {
  hostContext = next;
  if (!bootstrapped) return;
  void session.applyHostContext(next);
}

elScopeSelect.onchange = () => {
  commitScope(elScopeSelect.value);
};

host.onReady((ctx) => {
  // The host sends `ready` again when the theme or workspace changes. Every one
  // must repaint the host tokens; only the first may attach. A second attach
  // would mint a new panel id, supersede the poll loop it replaced, and double
  // the roster subscription - three ways for one window to become two.
  //
  // A later ready is also the host's report of *this window's* directory and
  // open session. It is adopted as context, never as a reason to attach again.
  applyHostReady(ctx, document.documentElement);
  if (!orb) {
    orb = createOrb(elOrbCanvas);
    syncOrb();
  }
  // Every ready is a repaint: the accent may have changed with the theme, and
  // the orb must derive its palette from the tokens this ready just painted.
  orb.setAccent(hostAccent());
  hostContext = readHostContext(ctx);
  if (bootstrapped) {
    void session.applyHostContext(hostContext);
    void trackSessions(hostContext.directory);
    return;
  }
  bootstrapped = true;
  void session.start(hostContext).then(() => {
    connected = session.isConnected;
    refreshConnectAvailability();
  });
  void trackSessions(hostContext.directory);
});

// The SDK fires these on a `session` or `directory` host message, i.e. when the
// person navigates in this window. Subscribed after `onReady` so the first ready
// has already established the whole context, and a partial event only refines it.
try {
  host.onSession((snapshot) => {
    const id = snapshot?.id;
    followHostContext({
      ...hostContext,
      sessionId: typeof id === 'string' && id.length > 0 ? id : null,
      sessionTitle: typeof snapshot?.title === 'string' ? snapshot.title : null,
    });
  });
  host.onDirectory((directory) => {
    const next = typeof directory === 'string' ? directory : null;
    followHostContext({ ...hostContext, directory: next });
    if (bootstrapped) void trackSessions(next);
  });
} catch (err) {
  // Without these the panel keeps the context it booted with and says so in
  // the console; it never guesses a newer session.
  console.warn('[ChamberVoice] session navigation unavailable:', err);
}

// ==========================================
// Lifecycle: only a frame that is going away ends a call
// ==========================================

let disposed = false;

/**
 * §R2 B4 (owner ruling): a hidden tab is not a hang-up. Nothing here runs on
 * `visibilitychange`: alt-tabbing must leave the call running, with the 15 s
 * `/status` read still arbitrating the lease. The device is released only when
 * the frame is actually going away, which is what posts `microphone-close`.
 */
function disposePanel(): void {
  if (disposed) return;
  disposed = true;
  stopSessionRoster?.();
  stopSessionRoster = null;
  session.dispose();
  host.dispose();
  elBtnConnect.disabled = true;
  elBtnMute.disabled = true;
  elInputCommand.disabled = true;
  elBtnSendCommand.disabled = true;
  elBtnRetry.hidden = true;
  elBtnRetry.onclick = null;
  orb?.stop();
}

window.addEventListener('pagehide', () => {
  // The frame is gone for good; release the device on every path.
  disposePanel();
});

// The event loop keeps the badge honest about the model the service reports.
setInterval(() => {
  if (disposed) return;
  const current = session.state;
  if (current?.model && current.phase === 'ready') {
    elVoiceActivityLabel.textContent = `${modelDisplayName(current.model)} | ${micGate === 'open' ? 'listening' : micGate}`;
  }
}, 5_000);
