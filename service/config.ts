/**
 * Service configuration: the two values the host supplies at boot.
 *
 * What this module deliberately does not do (contract §1.5, design D-01,
 * D-02, D-08):
 *
 *   - it does not read the host's Settings. The integration rows are gone, so
 *     there is no declared setting to read: the panel's setup sheet is the
 *     only configuration path, and it pushes provider, model, voice and key
 *     over `POST /control` with `action: 'config'`.
 *   - it does not read `guest-storage/*.json` or `guest-auth.json` off disk.
 *     The panel's storage is the panel's; a service that reads it is reaching
 *     sideways.
 *   - it does not hunt for an API key in four undocumented places
 *     (`resolveGeminiApiKey` is gone), and it never writes storage
 *     (`migrateLegacyGuestStorage` is gone).
 *   - it does not resolve a taskboard, a thinking budget, a phone page origin
 *     from storage, or a project directory from the host's own settings file.
 */
import fs from 'node:fs';

/**
 * Every value the service needs before it can listen. Only two of them come
 * from the host environment; everything else is discovered when a panel asks.
 */
export interface ServiceConfig {
  /** Port the host chose (`OPENCHAMBER_SERVICE_PORT`). 0 asks the OS for one. */
  port: number;
  /** Bearer the host injected (`OPENCHAMBER_SERVICE_TOKEN`). Never empty in production. */
  token: string;
  /** `package.json` version, for `/health`. */
  version: string;
}

/**
 * Builds the boot configuration. Reads no file but our own `package.json`
 * (for the version string), and never fails: a bad setting is `null`, a bad
 * port is the default.
 */
export function loadServiceConfig(
  env: Record<string, string | undefined> = process.env,
): ServiceConfig {
  const port = parseInt(env.OPENCHAMBER_SERVICE_PORT || '3333', 10);
  return {
    port: Number.isInteger(port) && port >= 0 && port < 65_536 ? port : 3333,
    token: env.OPENCHAMBER_SERVICE_TOKEN || '',
    version: readPackageVersion(),
  };
}

/** `package.json` version for `/health`, read from beside the running bundle. */
function readPackageVersion(): string {
  try {
    const url = new URL('../package.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(url, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}
