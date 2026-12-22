import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiKeyEnvVar } from '@shared/providers';

/**
 * Minimal .env loader for development runs. Packaged builds read only the real
 * process environment. Existing variables are never overwritten.
 */
export function loadDotEnv(appRoot: string): void {
  let text: string;
  try {
    text = readFileSync(join(appRoot, '.env'), 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (!key || process.env[key] !== undefined) continue;
    process.env[key] = (rawValue ?? '').replace(/^(['"])(.*)\1$/, '$2');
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
