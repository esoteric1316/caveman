import { describe, expect, it } from 'vitest';
import { apiKeyEnvVar, chooseStartupProvider, PROVIDER_PRESETS } from './providers';

const none = { id: '', baseUrl: '', model: '' };

describe('startup provider', () => {
  it('uses DeepSeek when its key is present', () => {
    expect(chooseStartupProvider(none, (id) => id === 'deepseek')).toEqual({
      id: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
    });
  });

  it('prefers Gemini when both keys are present', () => {
    expect(chooseStartupProvider(none, () => true)).toMatchObject({
      id: 'gemini',
      model: 'gemini-2.5-flash',
    });
  });

  it('falls back to the mock without a key', () => {
    expect(chooseStartupProvider(none, () => false).id).toBe('mock');
  });

  it('honors a forced provider and env overrides', () => {
    const p = chooseStartupProvider(
      { id: 'deepseek', baseUrl: '', model: 'deepseek-reasoner' },
      () => false,
    );
    expect(p).toMatchObject({ id: 'deepseek', model: 'deepseek-reasoner' });
    expect(p.baseUrl).toBe(PROVIDER_PRESETS.deepseek.baseUrl);
  });

  it('names the key variable after the provider', () => {
    expect(apiKeyEnvVar('deepseek')).toBe('DEEPSEEK_API_KEY');
    expect(apiKeyEnvVar('open-router')).toBe('OPEN_ROUTER_API_KEY');
  });
});
