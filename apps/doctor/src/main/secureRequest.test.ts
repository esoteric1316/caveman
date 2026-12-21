import { describe, expect, it } from 'vitest';
import { checkSecureRequest } from './secureRequest';

const allowed = { network: true, ai: true };
const base = 'https://api.example.com/v1';

describe('checkSecureRequest', () => {
  it('accepts a request to the configured origin', () => {
    const r = checkSecureRequest(
      { url: 'https://api.example.com/v1/chat', method: 'POST', body: '{}' },
      base,
      allowed,
    );
    expect(r.ok).toBe(true);
  });

  it('rejects other origins so a key cannot be sent elsewhere', () => {
    const r = checkSecureRequest({ url: 'https://evil.example.net/steal' }, base, allowed);
    expect(r).toMatchObject({ ok: false });
  });

  it('rejects plain HTTP except for localhost', () => {
    expect(
      checkSecureRequest({ url: 'http://api.example.com/v1' }, 'http://api.example.com', allowed)
        .ok,
    ).toBe(false);
    expect(
      checkSecureRequest({ url: 'http://localhost:11434/api' }, 'http://localhost:11434', allowed)
        .ok,
    ).toBe(true);
  });

  it('respects the network and AI permissions', () => {
    expect(checkSecureRequest({ url: `${base}/x` }, base, { network: false, ai: true }).ok).toBe(
      false,
    );
    expect(checkSecureRequest({ url: `${base}/x` }, base, { network: true, ai: false }).ok).toBe(
      false,
    );
  });

  it('requires a valid base URL', () => {
    expect(checkSecureRequest({ url: `${base}/x` }, '', allowed).ok).toBe(false);
  });

  it('drops malformed header names and rejects odd methods', () => {
    const r = checkSecureRequest(
      {
        url: `${base}/x`,
        headers: { 'X-Ok': 'a', 'bad header': 'b', Authorization: 'Bearer {{API_KEY}}' },
      },
      base,
      allowed,
    );
    expect(r.ok && r.request.headers).toEqual({ 'X-Ok': 'a', Authorization: 'Bearer {{API_KEY}}' });
    expect(
      checkSecureRequest({ url: `${base}/x`, method: 'TRACE' as 'GET' }, base, allowed).ok,
    ).toBe(false);
  });
});
