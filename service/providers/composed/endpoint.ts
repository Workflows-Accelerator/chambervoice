/**
 * Endpoint rules for the composed sub-providers.
 *
 * `asr.baseUrl` and `llm.baseUrl` are user settings and every request to them
 * carries a bearer key, so a mistyped or hostile value is a key handed to
 * another host. This module is the one place that decides which URLs are
 * acceptable, and how their text may appear in an error:
 *
 *   - the value must parse as an absolute URL;
 *   - it must not embed a username or password (the key is the credential);
 *   - it must not carry a credential in its query string or its path, which is
 *     where a copied `?api_key=…` or `/sk-…` lands and would be sent, logged and
 *     quoted back by anything that prints the URL;
 *   - it must be `https:`/`wss:` unless the host is loopback, which is how a
 *     local proxy — or a proof harness — is reached;
 *   - a refusal never echoes the URL, because when someone pasted a key into
 *     the URL the URL itself is the secret.
 *
 * A refusal is `INVALID_CONFIG` and is raised before any socket or request is
 * opened, so a bad setting fails the call once, visibly, instead of quietly
 * sending the key somewhere else.
 */
import { CallProviderError } from '../types.js';

export type EndpointKind = 'http' | 'websocket';

export interface EndpointRules {
  /** What the setting is, for the error text. Never the value itself. */
  label: string;
  kind: EndpointKind;
}

const SECURE_SCHEME: Record<EndpointKind, string> = {
  http: 'https',
  websocket: 'wss',
};

const ALLOWED_SCHEMES: Record<EndpointKind, string[]> = {
  http: ['https:', 'http:'],
  websocket: ['wss:', 'ws:'],
};

/** Query-parameter names that mean "a credential lives here". */
const SECRET_PARAM =
  /(^|[-_])(api[-_]?key|key|token|access[-_]?token|auth|authorization|secret|password|passwd|signature|sig|credential)($|[-_])/i;

/** A path segment that looks like a minted key rather than a route name. */
const SECRET_PATH = /(^|[/_-])sk-[A-Za-z0-9_-]{4,}|[A-Za-z0-9_\-+/=]{32,}/;

/**
 * Returns the URL unchanged when it is acceptable, or throws
 * `INVALID_CONFIG`. The text of a refusal names the setting and the offending
 * scheme or host, never a credential.
 */
export function assertEndpoint(raw: string, rules: EndpointRules): string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid(`${rules.label} is not a valid URL.`);
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw invalid(
      `${rules.label} must not embed a username or password; the API key is the credential.`,
    );
  }
  for (const name of url.searchParams.keys()) {
    if (SECRET_PARAM.test(name)) {
      // A key copied into the query string is sent on every request, written
      // into every access log on the way, and quoted by any error that prints
      // the URL. Refusing it is the only way not to leak it.
      throw invalid(
        `${rules.label} must not carry a credential in its query string; the API key is the credential.`,
      );
    }
  }
  if (SECRET_PATH.test(url.pathname)) {
    throw invalid(`${rules.label} must not carry a credential in its path; the API key is the credential.`);
  }
  if (!ALLOWED_SCHEMES[rules.kind].includes(url.protocol)) {
    throw invalid(`${rules.label} must be an ${SECURE_SCHEME[rules.kind]} URL.`);
  }
  const insecure = url.protocol === `${SECURE_SCHEME[rules.kind]}:` ? null : url.protocol;
  if (insecure !== null && !isLoopback(url.hostname)) {
    // The scheme is the part that matters and the host is not a secret; the
    // path, which could carry a key, is not repeated.
    throw invalid(
      `${rules.label} may use ${url.protocol} only for a loopback host; ` +
        `${SECURE_SCHEME[rules.kind]} is required for ${url.hostname}.`,
    );
  }
  return url.toString();
}

/**
 * Removes a userinfo segment from any URL in a message, so an error that
 * quotes a URL cannot print a credential. Used on every message that quotes a
 * sub-provider's own error text.
 */
export function redactEndpoint(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1[redacted]@');
}

/**
 * Removes credential shapes from free text: a vendor body, a proxy page or a
 * `fetch` cause can echo the `Authorization` header it was sent, and that text
 * ends up in an `error` the panel renders and the service logs.
 *
 * The keyed form (`password: …`) used to redact whatever followed the colon,
 * which turned a refusal into an acceptance in the text a human reads:
 * `password: not set` came out as `password: [redacted] set`. The value is now
 * kept only when it is one of the handful of status words a refusal is built
 * from; anything else is treated as a value. Testing the value's *shape*
 * instead (`looksLikeCredential`) was worse in the other direction: a real key
 * written as a word — `password: hunter2`, `api_key: mysecretkey` — came
 * through untouched, and `Authorization: Basic …` lost its only guard.
 *
 * This is a filter applied at the boundary, not a guarantee about the body: the
 * only reliable answer to "could this text contain the key" is not to quote the
 * text at all, which is what the chat client does with an HTTP error body.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [redacted]')
    // `Authorization: Basic <base64>` is credentials too, and shorter than the
    // 32-character blob rule. Base64 of real credentials is mixed case or
    // padded; the shape test keeps `Basic authentication failed` readable.
    .replace(/\b(Basic)\s+([A-Za-z0-9+/=]{4,})/gi, (match, scheme: string, token: string) =>
      scheme.toLowerCase() === 'basic' && (/[A-Z0-9]/.test(token) || token.endsWith('='))
        ? `${scheme} [redacted]`
        : match,
    )
    .replace(/\bsk-[A-Za-z0-9_-]{4,}/g, 'sk-[redacted]')
    .replace(
      /\b(api[-_]?key|access[-_]?token|token|secret|password|passwd|signature|sig|authorization)(\s*[:=]\s*)(["']?)([^\s"'&,;}]+)/gi,
      (match, label: string, separator: string, quote: string, value: string) =>
        isStatusWord(value) ? match : `${label}${separator}${quote}[redacted]`,
    )
    .replace(/\b[A-Za-z0-9+/_-]{32,}\b/g, '[redacted]');
}

/**
 * The words a refusal is made of. Anything else after a key label is a value:
 * the cost of keeping `set` is that `password: unset` stays readable, and the
 * cost of guessing wrong the other way is a credential in the panel.
 */
const STATUS_WORDS = new Set([
  'not',
  'no',
  'none',
  'null',
  'nil',
  'true',
  'false',
  'set',
  'unset',
  'missing',
  'required',
  'unsupported',
  'valid',
  'invalid',
  'expired',
  'empty',
  'present',
  'absent',
  'unchanged',
  // The auxiliaries a sentence about a credential starts with, so
  // `password: does not match` does not come out as `password: [redacted] not
  // match`. Each of these only lets a word that cannot be a key through.
  'does',
  'did',
  'is',
  'was',
  'were',
  'should',
  'must',
  'can',
  'cannot',
  'failed',
  'wrong',
  'denied',
  'refused',
  'rejected',
  // Auth scheme names. `Authorization: Basic …` has already lost its token to
  // the scheme rule above; redacting the scheme too only hides which scheme the
  // upstream rejected.
  'bearer',
  'basic',
]);

function isStatusWord(raw: string): boolean {
  const word = raw.replace(/^["']|["']$/g, '').replace(/[.,;:!?]+$/, '').toLowerCase();
  return STATUS_WORDS.has(word);
}

/** Both redactions, in the order that keeps a URL's userinfo from hiding a key. */
export function redactMessage(text: string): string {
  return redactSecrets(redactEndpoint(text));
}

/** `localhost`, `127.0.0.0/8`, `::1`, and the `*.localhost` convention. */
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function invalid(message: string): CallProviderError {
  return new CallProviderError(message, { code: 'INVALID_CONFIG', provider: 'composed' });
}
