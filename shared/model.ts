/**
 * Model identity, in one place.
 *
 * The default model id used to be written out by hand in the manifest, the
 * panel markup, the panel logic and three service modules - and the normalizer
 * existed twice, once in the panel and once in the service, as two copies that
 * could drift. Ten further copies sat inside user-facing status strings, so
 * pointing the extension at a different model left the UI still announcing the
 * old one.
 *
 * Everything that needs the default model, or needs to clean up a
 * user-supplied one, imports from here.
 */

/** The model used when nothing else is configured. */
export const DEFAULT_GEMINI_MODEL = 'models/gemini-3.8-live';

/**
 * Bring a user-supplied model id to its fully qualified form.
 *
 * Deliberately does NOT pattern-match version numbers. An earlier version
 * returned the default for any id containing "3.8", which silently hijacked
 * unrelated models such as `gemini-13.8-pro`. An unrecognised id is passed
 * through: the API is the authority on which models exist, and a clear error
 * from it beats a silent substitution here.
 */
export function normalizeGeminiModel(raw?: string | null): string {
  if (typeof raw !== 'string') return DEFAULT_GEMINI_MODEL;

  const trimmed = raw.trim();
  if (trimmed.length === 0) return DEFAULT_GEMINI_MODEL;

  return trimmed.startsWith('models/') ? trimmed : `models/${trimmed}`;
}

/**
 * The short form shown to a human, e.g. `gemini-3.8-live`.
 *
 * Callers must render status text through this rather than hardcoding a name,
 * so the UI always reports the model that is actually connected.
 */
export function modelDisplayName(model?: string | null): string {
  return normalizeGeminiModel(model).replace(/^models\//, '');
}
