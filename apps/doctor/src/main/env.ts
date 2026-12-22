import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiKeyEnvVar } from '@shared/providers';

/**
 * Parses .env text. Tolerates a BOM (Windows Notepad), "export ", quotes and
 * trailing "# comments", so a key pasted by hand is not silently ignored.
 */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match?.[1]) continue;
    const raw = match[2] ?? '';
    const quoted = /^(['"])(.*?)\1\s*(?:#.*)?$/.exec(raw);
    out[match[1]] = quoted ? (quoted[2] ?? '') : raw.replace(/(^|\s+)#.*$/, '').trim();
  }
  return out;
}

/**
 * Minimal .env loader for development runs. Packaged builds read only the real
 * process environment. Variables that already have a value are never overwritten.
 */
export function loadDotEnv(appRoot: string): void {
  let text: string;
  try {
    text = readFileSync(join(appRoot, '.env'), 'utf8');
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parseDotEnv(text))) {
    if (!process.env[key]) process.env[key] = value;
  }
}

export const env = {
  /** Provider forced by DOCTOR_DEFAULT_PROVIDER, or '' to choose automatically. */
  get defaultProvider(): string {
    return process.env.DOCTOR_DEFAULT_PROVIDER?.trim() ?? '';
  },
  get baseUrl(): string {
    return process.env.DOCTOR_PROVIDER_BASE_URL?.trim() ?? '';
  },
  get model(): string {
    return process.env.DOCTOR_PROVIDER_MODEL?.trim() ?? '';
  },
  /** A provider's own key (<ID>_API_KEY), without the shared DOCTOR_API_KEY fallback. */
  ownApiKey(providerId: string): string {
    return process.env[apiKeyEnvVar(providerId)]?.trim() ?? '';
  },
  /** A provider's key from the environment: <ID>_API_KEY first, then DOCTOR_API_KEY. */
  apiKey(providerId: string): string {
    return (
      process.env[apiKeyEnvVar(providerId)]?.trim() || process.env.DOCTOR_API_KEY?.trim() || ''
    );
  },
  get devtools(): boolean {
    return process.env.DOCTOR_DEVTOOLS === '1';
  },
};
