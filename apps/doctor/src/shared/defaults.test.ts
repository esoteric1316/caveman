import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettings } from './defaults';

describe('settings validation', () => {
  it('returns defaults for garbage', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('nope')).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps numbers and ignores wrong types', () => {
    const s = sanitizeSettings({
      vhsIntensity: 7,
      faceTracking: 'yes',
      reducedMotion: 'sometimes',
    });
    expect(s.vhsIntensity).toBe(1);
    expect(s.faceTracking).toBe(DEFAULT_SETTINGS.faceTracking);
    expect(s.reducedMotion).toBe('system');
  });

  it('deep merges provider and permissions', () => {
    const s = mergeSettings(DEFAULT_SETTINGS, {
      permissions: { screen: true } as never,
      provider: { model: 'x' } as never,
    });
    expect(s.permissions.screen).toBe(true);
    expect(s.permissions.ai).toBe(DEFAULT_SETTINGS.permissions.ai);
    expect(s.provider).toEqual({ ...DEFAULT_SETTINGS.provider, model: 'x' });
  });
});
