import type { SecureRequest } from '@shared/types';

/** Room for a few images as base64; Gemini itself stops at 20 MB. */
const MAX_BODY = 18 * 1024 * 1024;

/** Validates a request against the configured provider. Exported for tests. */
export function checkSecureRequest(
  req: unknown,
  baseUrl: string,
  allowed: { network: boolean; ai: boolean },
): { ok: true; request: SecureRequest; url: URL } | { ok: false; error: string } {
  if (!allowed.network) return { ok: false, error: 'Network access is off.' };
  if (!allowed.ai) return { ok: false, error: 'AI API access is off.' };
  if (!req || typeof req !== 'object') return { ok: false, error: 'Invalid request.' };
  const r = req as SecureRequest;
  if (typeof r.url !== 'string') return { ok: false, error: 'Invalid URL.' };
  let url: URL;
  let base: URL;
  try {
    url = new URL(r.url);
    base = new URL(baseUrl);
  } catch {
    return { ok: false, error: 'Set a valid provider base URL in Settings first.' };
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    return { ok: false, error: 'Only HTTPS requests are allowed (HTTP only for localhost).' };
  }
  if (url.origin !== base.origin) {
    return { ok: false, error: `Requests may only go to ${base.origin}.` };
  }
  const method = r.method ?? 'GET';
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return { ok: false, error: 'Invalid method.' };
  }
  if (r.body !== undefined && (typeof r.body !== 'string' || r.body.length > MAX_BODY)) {
    return { ok: false, error: 'Invalid or oversized body.' };
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) {
    if (typeof v === 'string' && /^[A-Za-z0-9-]+$/.test(k)) headers[k] = v;
  }
  return { ok: true, request: { url: url.toString(), method, headers, body: r.body }, url };
}
