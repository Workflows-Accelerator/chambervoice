import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface ServiceConfig {
  port: number;
  token: string;
  geminiApiKey: string | null;
  model: string;
  voice: string;
  systemPromptContext: string;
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

  // Look in guest-storage/gemini-live.json
  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    if (fs.existsSync(guestStoragePath)) {
      const raw = fs.readFileSync(guestStoragePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.gemini_api_key && typeof parsed.gemini_api_key === 'string') {
        return parsed.gemini_api_key.trim();
      }
    }
  } catch {
    // Ignore read errors
  }

  // Look in guest-auth.json
  try {
    const dataDir = resolveDataDir();
    const guestAuthPath = path.join(dataDir, 'guest-auth.json');
    if (fs.existsSync(guestAuthPath)) {
      const raw = fs.readFileSync(guestAuthPath, 'utf8');
      const parsed = JSON.parse(raw);
      const guestEntry = parsed.guests?.['gemini-live'];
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

export function normalizeGeminiModel(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') {
    return 'models/gemini-3.8-live';
  }
  const trimmed = raw.trim();
  if (trimmed.includes('3.8')) {
    return 'models/gemini-3.8-live';
  }
  if (!trimmed.startsWith('models/')) {
    return `models/${trimmed}`;
  }
  return trimmed;
}

export function loadInitialConfig(): ServiceConfig {
  const port = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || '3333', 10);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || '';
  let model = normalizeGeminiModel(process.env.GEMINI_MODEL || 'models/gemini-3.8-live');
  let voice = process.env.GEMINI_VOICE || 'Puck';

  try {
    const dataDir = resolveDataDir();
    const guestStoragePath = path.join(dataDir, 'guest-storage', 'gemini-live.json');
    if (fs.existsSync(guestStoragePath)) {
      const parsed = JSON.parse(fs.readFileSync(guestStoragePath, 'utf8'));
      if (parsed.gemini_model && typeof parsed.gemini_model === 'string' && parsed.gemini_model.trim()) {
        model = normalizeGeminiModel(parsed.gemini_model);
      }
      if (parsed.gemini_voice && typeof parsed.gemini_voice === 'string' && parsed.gemini_voice.trim()) {
        voice = parsed.gemini_voice.trim();
      }
    }
  } catch {}

  return {
    port,
    token,
    geminiApiKey: resolveGeminiApiKey(),
    model,
    voice,
    systemPromptContext: '',
  };
}
