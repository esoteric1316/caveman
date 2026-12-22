/**
 * Defaults for the real providers DOCTOR knows about, shared by the main process
 * (which picks the startup provider and finds its key) and the renderer (whose
 * provider files in ai/providers/ use them). Adding a provider such as
 * OpenRouter is one entry here plus one file in ai/providers/.
 */
export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}

export const PROVIDER_PRESETS = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
  },
} as const satisfies Record<string, ProviderPreset>;

/** Real providers in the order DOCTOR picks them on its own when their key is available. */
export const PROVIDER_PREFERENCE: readonly ProviderPreset[] = [
  PROVIDER_PRESETS.gemini,
  PROVIDER_PRESETS.deepseek,
];

export interface ProviderChoice {
  id: string;
  baseUrl: string;
  model: string;
}

/**
 * The provider used until the user picks one in Settings: a forced id
 * (DOCTOR_DEFAULT_PROVIDER) when given, otherwise Gemini or DeepSeek, whichever
 * has a key (Gemini first), otherwise the offline mock. Env base URL and model win over presets.
 */
export function chooseStartupProvider(
  overrides: { id: string; baseUrl: string; model: string },
  hasKey: (providerId: string) => boolean,
): ProviderChoice {
  const id = overrides.id || PROVIDER_PREFERENCE.find((p) => hasKey(p.id))?.id || 'mock';
  const preset = presetFor(id);
  return {
    id,
    baseUrl: overrides.baseUrl || preset?.baseUrl || '',
    model: overrides.model || preset?.model || '',
  };
}

export function presetFor(id: string): ProviderPreset | undefined {
  return (PROVIDER_PRESETS as Record<string, ProviderPreset>)[id];
}

/** Environment variable holding a provider's key: "deepseek" reads DEEPSEEK_API_KEY. */
export function apiKeyEnvVar(providerId: string): string {
  const name = providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${name || 'DOCTOR'}_API_KEY`;
}
