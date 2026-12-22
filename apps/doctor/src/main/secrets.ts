import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import { apiKeyEnvVar } from '@shared/providers';
import type { KeyStatus, Result } from '@shared/types';
import { env } from './env';

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/**
 * API keys, one per provider. Keys are encrypted with the OS keychain through
 * Electron safeStorage and never written in plain text. When no secure backend
 * exists (for example Linux without a keyring, where Electron would fall back to
 * a hardcoded-key "basic_text" store) a key is refused instead of saved. Keys
 * from the environment (DEEPSEEK_API_KEY etc., read from .env in development)
 * are used when nothing is stored. Decrypted keys never leave the main process.
 */
export class SecretStore {
  private readonly path = join(app.getPath('userData'), 'secrets.json');
  private cache: Record<string, string> | null = null;

  encryptionAvailable(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === 'linux') {
      try {
        return safeStorage.getSelectedStorageBackend() !== 'basic_text';
      } catch {
        return false;
      }
    }
    return true;
  }

  status(providerId: string): KeyStatus {
    const stored = ID.test(providerId) ? this.readStored(providerId) : null;
    const fromEnv = ID.test(providerId) ? env.apiKey(providerId) : '';
    return {
      encryptionAvailable: this.encryptionAvailable(),
      hasKey: Boolean(stored || fromEnv),
      fromEnv: !stored && Boolean(fromEnv),
      envVar: apiKeyEnvVar(providerId),
    };
  }

  /** Whether this provider has a key of its own: used to pick the startup provider. */
  hasOwnKey(providerId: string): boolean {
    return ID.test(providerId) && Boolean(this.readStored(providerId) || env.ownApiKey(providerId));
  }

  setKey(providerId: string, key: string): Result<true> {
    if (!ID.test(providerId)) return { ok: false, error: 'Unknown provider.' };
    const trimmed = key.trim();
    if (!trimmed) return { ok: false, error: 'The key is empty.' };
    if (trimmed.length > 4096) return { ok: false, error: 'The key is too long.' };
    if (!this.encryptionAvailable()) {
      return {
        ok: false,
        error: `Secure storage is not available on this system, so the key was not saved. Put ${apiKeyEnvVar(providerId)} in .env instead.`,
      };
    }
    try {
      const file = this.readFile();
      file[providerId] = safeStorage.encryptString(trimmed).toString('base64');
      writeFileSync(this.path, JSON.stringify(file), { mode: 0o600 });
      this.decrypted()[providerId] = trimmed;
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: `Could not save the key: ${(error as Error).message}` };
    }
  }

  clearKey(providerId: string): Result<true> {
    if (!ID.test(providerId)) return { ok: false, error: 'Unknown provider.' };
    try {
      const file = this.readFile();
      delete file[providerId];
      if (Object.keys(file).length === 0) rmSync(this.path, { force: true });
      else writeFileSync(this.path, JSON.stringify(file), { mode: 0o600 });
      delete this.decrypted()[providerId];
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  /** The key for outgoing requests: stored key first, then the environment. */
  getKey(providerId: string): string {
    if (!ID.test(providerId)) return '';
    return this.readStored(providerId) ?? env.apiKey(providerId);
  }

  private readFile(): Record<string, string> {
    if (!existsSync(this.path)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object') return {};
      return Object.fromEntries(
        Object.entries(parsed).filter(
          (e): e is [string, string] => ID.test(e[0]) && typeof e[1] === 'string',
        ),
      );
    } catch {
      return {};
    }
  }

  private decrypted(): Record<string, string> {
    if (this.cache) return this.cache;
    this.cache = {};
    if (!this.encryptionAvailable()) return this.cache;
    for (const [id, data] of Object.entries(this.readFile())) {
      try {
        this.cache[id] = safeStorage.decryptString(Buffer.from(data, 'base64'));
      } catch (error) {
        console.error(`[doctor] stored key for ${id} could not be decrypted`, error);
      }
    }
    return this.cache;
  }

  private readStored(providerId: string): string | null {
    return this.decrypted()[providerId] ?? null;
  }
}
