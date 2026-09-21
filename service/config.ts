import { getLogger } from './logger.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isTaskboardInstalled } from './taskboard.js';
import { DEFAULT_GEMINI_MODEL, normalizeGeminiModel } from '../shared/model.js';

export interface ServiceConfig {
  port: number;
  token: string;
  geminiApiKey: string | null;
  model: string;
  voice: string;
  systemPromptContext: string;
  /** Fixed port for the public voice window listener. */
  livePort: number;
  /** Public origin the reverse proxy maps to livePort, e.g. https://live.example.com */
  livePublicOrigin: string | null;
  /** Whether the GitHub Task Board integration is active. */
  taskboardEnabled: boolean;
  /** Whether extended thinking is enabled for Gemini Live. */
  thinkingEnabled?: boolean;
  /** Token budget for extended thinking (default 1024). */
  thinkingBudget?: number;
  /** Duration in ms to wait for an idle session to settle before checking completion (default 3000ms). */
  idleSettlingMs?: number;
  /**
   * Project directory the supervisor watches when no panel is attached.
   *
   * A phone-only call has no panel to tell the service which project is open,
   * so without this the supervisor would have nowhere to look.
   */
  projectDirectory?: string | null;
}

/**
 * Directory the voice supervisor should watch by default.
 *
 * Read from the extension storage file first, then the host's own record of
 * the last project opened, so a fresh phone call lands on the project the user
 * was actually working in rather than nothing at all.
 */
export function resolveProjectDirectory(): string | null {
  const fromStorage = readLiveSetting('project_directory');
  if (fromStorage) return fromStorage;

  const fromEnv = process.env.CHAMBERVOICE_PROJECT_DIR;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();

  try {
    const settingsPath = path.join(resolveDataDir(), 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const activeId = parsed?.activeProjectId;
      if (typeof activeId === 'string' && Array.isArray(parsed?.projects)) {
        const match = parsed.projects.find((project: any) => project?.id === activeId);
        if (typeof match?.path === 'string' && match.path.trim()) return match.path.trim();
      }
      if (typeof parsed?.lastDirectory === 'string' && parsed.lastDirectory.trim()) {
        return parsed.lastDirectory.trim();
      }
    }
  } catch {
    // A missing or malformed settings file simply means no default.
  }

  return null;
}

export const DEFAULT_LIVE_PORT = 3009;

/**
 * Read a value from the extension's own storage file.
 *
 * The host starts guest services with a small allowlist of environment
 * variables (PATH, HOME, locale, and its own service port/token). Anything set
 * in the container environment, including a deployment's own configuration, is
 * deliberately stripped before the service is spawned. Configuration therefore
 * has to come from this file; the environment is only honoured for standalone
 * runs outside the host.
 */
function readLiveSetting(key: string): string | null {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(storagePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
        const value = parsed?.[key];
        if (typeof value === 'string' && value.trim().length > 0) {
          return value.trim();
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
    return null;
  } catch (err) {
    return null;
  }
}

/**
 * The voice window must be reached on a routable origin, because a page with an
 * opaque origin is refused the microphone by the browser. The origin is read
 * from configuration rather than guessed: the service cannot know how the
 * reverse proxy maps it.
 */
export function resolveLivePublicOrigin(): string | null {
  const fromStorage = readLiveSetting('live_origin');
  if (fromStorage) {
    return fromStorage.replace(/\/+$/, '');
  }

  const fromEnv = process.env.CHAMBERVOICE_LIVE_ORIGIN || process.env.OPENCHAMBER_LIVE_ORIGIN;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim().replace(/\/+$/, '');
  }

  return null;
}

export function resolveLivePort(): number {
  const candidates = [readLiveSetting('live_port'), process.env.CHAMBERVOICE_LIVE_PORT];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseInt(candidate, 10);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      return parsed;
    }
  }

  return DEFAULT_LIVE_PORT;
}

export function resolveDataDir(): string {
  if (process.env.OPENCHAMBER_DATA_DIR) {
    return process.env.OPENCHAMBER_DATA_DIR;
  }
  const workspaceData = path.join(process.cwd(), '.openchamber-data');
  if (fs.existsSync(workspaceData)) {
    return workspaceData;
  }
  const parentWorkspaceData = '/workspace/.openchamber-data';
  if (fs.existsSync(parentWorkspaceData)) {
    return parentWorkspaceData;
  }
  return path.join(os.homedir(), '.openchamber');
}

export function resolveGeminiApiKey(inMemoryOverride?: string | null): string | null {
  if (inMemoryOverride && inMemoryOverride.trim().length > 0) {
    return inMemoryOverride.trim();
  }

  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0) {
    return process.env.GEMINI_API_KEY.trim();
  }

  // Look in guest-storage/chambervoice.json, then fallback to gemini-live.json
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const storagePath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(storagePath)) continue;
      try {
        const raw = fs.readFileSync(storagePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed.gemini_api_key && typeof parsed.gemini_api_key === 'string' && parsed.gemini_api_key.trim().length > 0) {
          return parsed.gemini_api_key.trim();
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
    // Ignore read errors
  }

  // Look in guest-auth.json
  try {
    const dataDir = resolveDataDir();
    const guestAuthPath = path.join(dataDir, 'guest-auth.json');
    if (fs.existsSync(guestAuthPath)) {
      const raw = fs.readFileSync(guestAuthPath, 'utf8');
      const parsed = JSON.parse(raw);
      const guestEntry = parsed.guests?.['chambervoice'] || parsed.guests?.['gemini-live'];
      if (guestEntry?.accessToken) {
        return guestEntry.accessToken.trim();
      }
      // Check if setting 'api-key' was entered in settings map
      if (guestEntry?.settings?.['api-key']) {
        return guestEntry.settings['api-key'].trim();
      }
    }
  } catch {
    // Ignore read errors
  }

  // Look in ~/.gemini/api_key or ~/.config/gemini/api_key
  try {
    const geminiHomePath = path.join(os.homedir(), '.gemini', 'api_key');
    if (fs.existsSync(geminiHomePath)) {
      return fs.readFileSync(geminiHomePath, 'utf8').trim();
    }
    const geminiConfigPath = path.join(os.homedir(), '.config', 'gemini', 'api_key');
    if (fs.existsSync(geminiConfigPath)) {
      return fs.readFileSync(geminiConfigPath, 'utf8').trim();
    }
  } catch {
    // Ignore read errors
  }

  return null;
}

export { DEFAULT_GEMINI_MODEL, normalizeGeminiModel, modelDisplayName } from '../shared/model.js';

export function resolveThinkingConfig(): { thinkingEnabled: boolean; thinkingBudget: number } {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const targetPath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(targetPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        if (parsed.gemini_thinking_enabled !== undefined) {
          const thinkingEnabled = parsed.gemini_thinking_enabled === true || parsed.gemini_thinking_enabled === 'true';
          const budgetParsed = parseInt(parsed.gemini_thinking_budget, 10);
          const thinkingBudget = Number.isInteger(budgetParsed) && budgetParsed > 0 ? budgetParsed : 1024;
          return { thinkingEnabled, thinkingBudget };
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
    // Fallback is the design; the log is why the settings did not apply.
    getLogger().warn('settings.read_failed', { file: 'thinking', message: (err as Error)?.message });
  }
  return { thinkingEnabled: false, thinkingBudget: 1024 };
}

/**
 * Migrate legacy gemini-live settings to chambervoice storage if missing.
 *
 * OpenChamber stores guest settings per extension ID in guest-storage/<id>.json.
 * When the extension was renamed from gemini-live to chambervoice, any settings
 * previously saved in gemini-live.json (including the Gemini API key, host password,
 * and live origin) would be lost if chambervoice.json was created with only default
 * UI settings. This function copies any missing keys from gemini-live.json into
 * chambervoice.json so both the backend and frontend find them.
 */
export function migrateLegacyGuestStorage(): void {
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    if (!fs.existsSync(fallbackPath)) return;

    let fallbackData: Record<string, unknown> = {};
    try {
      fallbackData = JSON.parse(fs.readFileSync(fallbackPath, 'utf8'));
    } catch {
      return;
    }

    if (!fs.existsSync(primaryPath)) {
      fs.writeFileSync(primaryPath, JSON.stringify(fallbackData, null, 2), 'utf8');
      return;
    }

    let primaryData: Record<string, unknown> = {};
    try {
      primaryData = JSON.parse(fs.readFileSync(primaryPath, 'utf8'));
    } catch {
      primaryData = {};
    }

    let changed = false;
    for (const [key, value] of Object.entries(fallbackData)) {
      if (primaryData[key] === undefined && value !== undefined) {
        primaryData[key] = value;
        changed = true;
      }
    }

    if (changed) {
      fs.writeFileSync(primaryPath, JSON.stringify(primaryData, null, 2), 'utf8');
      getLogger().info('storage.migrated_legacy_settings', {
        keys: Object.keys(primaryData),
      });
    }
  } catch (err) {
    getLogger().warn('storage.migration_failed', { message: (err as Error)?.message });
  }
}

export function loadInitialConfig(): ServiceConfig {
  migrateLegacyGuestStorage();

  const port = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || '3333', 10);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || '';
  let model = normalizeGeminiModel(process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
  let voice = process.env.GEMINI_VOICE || 'Puck';

  let modelSet = false;
  let voiceSet = false;
  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const targetPath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(targetPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        if (!modelSet && parsed.gemini_model && typeof parsed.gemini_model === 'string' && parsed.gemini_model.trim()) {
          model = normalizeGeminiModel(parsed.gemini_model);
          modelSet = true;
        }
        if (!voiceSet && parsed.gemini_voice && typeof parsed.gemini_voice === 'string' && parsed.gemini_voice.trim()) {
          voice = parsed.gemini_voice.trim();
          voiceSet = true;
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
    getLogger().warn('settings.read_failed', { file: 'initial-config', message: (err as Error)?.message });
  }

  const { thinkingEnabled, thinkingBudget } = resolveThinkingConfig();

  return {
    port,
    token,
    geminiApiKey: resolveGeminiApiKey(),
    model,
    voice,
    systemPromptContext: '',
    livePort: resolveLivePort(),
    livePublicOrigin: resolveLivePublicOrigin(),
    taskboardEnabled: resolveTaskboardEnabled(),
    projectDirectory: resolveProjectDirectory(),
    thinkingEnabled,
    thinkingBudget,
  };
}

export function resolveTaskboardEnabled(): boolean {
  const installed = isTaskboardInstalled();
  if (!installed) return false;

  try {
    const dataDir = resolveDataDir();
    const primaryPath = path.join(dataDir, 'guest-storage', 'chambervoice.json');
    const fallbackPath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    for (const guestStoragePath of [primaryPath, fallbackPath]) {
      if (!fs.existsSync(guestStoragePath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(guestStoragePath, 'utf8'));
        if (parsed.taskboard_enabled !== undefined) {
          return parsed.taskboard_enabled === true || parsed.taskboard_enabled === 'true';
        }
      } catch (err) {
        // Ignore single-file parse error and continue to fallback
      }
    }
  } catch (err) {
    getLogger().warn('settings.read_failed', { file: 'taskboard', message: (err as Error)?.message });
  }
  return true;
}
