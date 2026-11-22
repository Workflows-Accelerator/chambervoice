import { ChamberVoiceServiceServer as Base } from './334d9e3.mjs';

var PROTOCOL_VERSION = 2;
var SCOPE_CONFIRMATION_CAPABILITY = "scope-confirmation.v1";

export class ChamberVoiceServiceServer extends Base {
  health() {
    const phases = [...this.calls.values()].map((ctx) => ctx.call.phase);
    const phase = phases.includes("ready") || phases.includes("degraded") ? "ready" : phases.includes("connecting") ? "connecting" : "idle";
    return {
      ok: true,
      v: PROTOCOL_VERSION,
      service: "chambervoice",
      version: this.config.version,
      phase,
      provider: this.panelConfig.provider,
      uptimeMs: Math.max(0, this.now() - this.startedAt),
      // The panel's read-only proof before attach. A service without this
      // literal is too old to enforce the scope the panel would state.
      scopeConfirmation: SCOPE_CONFIRMATION_CAPABILITY
    };
  }
}
