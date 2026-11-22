/**
 * The ids the panel offers as suggestions, never as a supported-model list.
 *
 * The service validates only the shape of a model or voice id; the vendor is
 * the authority on which ids exist, and a person may type any value the service
 * accepts. These lists exist so the field can help without guessing, and each
 * id is traceable to something the repo already names:
 *
 * - Gemini models: the three ids `service/cost.ts` prices. They are repeated
 *   here rather than imported because the panel bundle may only depend on
 *   `panel/` and `shared/` (see `test/cached-panel-compatibility.test.js`),
 *   and `service/cost.ts` is billing data, not a panel dependency.
 * - Gemini voices: the five the retired settings label named
 *   (`.agents/run/oc-v2-revamp/explore/provider-settings-contract.md`).
 * - `Puck` and `marin`: each adapter's own default voice
 *   (`service/providers/gemini.ts`, `service/providers/openai.ts`).
 * - `gpt-realtime`: the model the repo's OpenAI tests configure. The OpenAI
 *   adapter has no default model of its own; it sends whatever was saved.
 *
 * The panel marks the id matching `DEFAULT_GEMINI_MODEL` as the default hint, so
 * a changed default moves the hint without a second literal. Nothing else is
 * labelled a default: a suggestion is not a promise that a vendor serves it.
 */

import type { PanelProviderId } from './protocol.js';

export const MODEL_SUGGESTIONS: Record<PanelProviderId, readonly string[]> = {
  'gemini-live': [
    'gemini-3.8-live',
    'gemini-3.8-live-extended-thinking',
    'gemini-3.1-flash-live-preview',
  ],
  'openai-realtime': ['gpt-realtime'],
};

export const VOICE_SUGGESTIONS: Record<PanelProviderId, readonly string[]> = {
  'gemini-live': ['Puck', 'Charon', 'Aoede', 'Fenrir', 'Kore'],
  'openai-realtime': ['marin'],
};
