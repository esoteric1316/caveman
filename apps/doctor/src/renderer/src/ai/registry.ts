import { ProviderError, type AIProvider, type ProviderDescriptor } from './types';

/**
 * Every file in ./providers that exports `provider: ProviderDescriptor` is
 * registered automatically. Adding a real API is a single new file.
 */
const modules = import.meta.glob<{ provider?: ProviderDescriptor }>('./providers/*.ts', {
  eager: true,
});

const ORDER = ['gemini', 'deepseek'];
const rank = (p: ProviderDescriptor): number =>
  p.id === 'mock' ? 99 : ORDER.includes(p.id) ? ORDER.indexOf(p.id) : 50;

export const PROVIDERS: readonly ProviderDescriptor[] = Object.values(modules)
  .map((m) => m.provider)
  .filter((p): p is ProviderDescriptor => Boolean(p && p.id && typeof p.create === 'function'))
  .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

/**
 * A stand-in that fails every request with the real reason. DOCTOR never
 * answers with mock text when another provider was asked for.
 */
export function unavailableProvider(id: string, reason: string): AIProvider {
  const fail = async (): Promise<never> => {
    throw new ProviderError(reason, 'config');
  };
  return {
    id,
    requiresNetwork: false,
    capabilities: { transcribe: false, vision: false },
    // eslint-disable-next-line require-yield
    async *sendMessage() {
      throw new ProviderError(reason, 'config');
    },
    transcribe: fail,
    speak: fail,
    analyzeImage: fail,
    dispose() {},
  };
}

export function findProvider(id: string): ProviderDescriptor {
  const known = PROVIDERS.find((p) => p.id === id);
  if (known) return known;
  const reason = `Unknown AI provider "${id}". Pick one of ${PROVIDERS.map((p) => p.id).join(', ')} in Settings.`;
  return {
    id,
    name: id || 'Unknown provider',
    description: reason,
    needsApiKey: false,
    needsBaseUrl: false,
    create: () => unavailableProvider(id, reason),
  };
}
