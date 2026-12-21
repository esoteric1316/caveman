import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import type { Result } from '@shared/types';
import { env } from './env';

/**
 * API key storage. The key is encrypted with the OS keychain through Electron
 * safeStorage and never written in plain text. When no secure backend exists
 * (for example Linux without a keyring, where Electron would fall back to a
 * hardcoded-key "basic_text" store) the key is refused instead of saved.
 * The decrypted key never leaves the main process.
 */
export class SecretStore {
  private readonly path = join(app.getPath('userData'), 'secrets.bin');
  private cache: string | null | undefined;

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

  status(): { encryptionAvailable: boolean; hasKey: boolean; fromEnv: boolean } {
    const stored = this.readStored();
    return {
      encryptionAvailable: this.encryptionAvailable(),
      hasKey: Boolean(stored || env.apiKey),
      fromEnv: !stored && Boolean(env.apiKey),
    };
  }

  setKey(key: string): Result<true> {
    const trimmed = key.trim();
    if (!trimmed) return { ok: false, error: 'The key is empty.' };
    if (trimmed.length > 4096) return { ok: false, error: 'The key is too long.' };
    if (!this.encryptionAvailable()) {
      return {
        ok: false,
        error: 'Secure storage is not available on this system, so the key was not saved.',
      };
    }
    try {
      writeFileSync(this.path, safeStorage.encryptString(trimmed));
      this.cache = trimmed;
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: `Could not save the key: ${(error as Error).message}` };
    }
  }

  clearKey(): Result<true> {
    try {
      rmSync(this.path, { force: true });
      this.cache = null;
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  /** The key for outgoing requests: stored key first, then the development env var. */
  getKey(): string {
    return this.readStored() ?? env.apiKey;
  }

  private readStored(): string | null {
    if (this.cache !== undefined) return this.cache;
    this.cache = null;
    if (!existsSync(this.path) || !this.encryptionAvailable()) return null;
    try {
      this.cache = safeStorage.decryptString(readFileSync(this.path));
    } catch (error) {
      console.error('[doctor] stored key could not be decrypted', error);
    }
    return this.cache;
  }
}
