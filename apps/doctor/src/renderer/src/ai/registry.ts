import type { ProviderDescriptor } from './types';

/**
 * Every file in ./providers that exports `provider: ProviderDescriptor` is
 * registered automatically. Adding a real API is a single new file.
 */
const modules = import.meta.glob<{ provider?: ProviderDescriptor }>('./providers/*.ts', {
  eager: true,
});

export const PROVIDERS: readonly ProviderDescriptor[] = Object.values(modules)
  .map((m) => m.provider)
  .filter((p): p is ProviderDescriptor => Boolean(p && p.id && typeof p.create === 'function'))
  .sort((a, b) => (a.id === 'mock' ? -1 : b.id === 'mock' ? 1 : a.name.localeCompare(b.name)));

export function findProvider(id: string): ProviderDescriptor {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS.find((p) => p.id === 'mock')!;
}
