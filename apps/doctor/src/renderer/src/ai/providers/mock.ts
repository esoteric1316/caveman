import { MockProvider } from '../MockProvider';
import type { ProviderDescriptor } from '../types';

export const provider: ProviderDescriptor = {
  id: 'mock',
  name: 'Mock (offline)',
  description: 'Canned replies with emotions and word timings. No network, no key.',
  needsApiKey: false,
  needsBaseUrl: false,
  create: () => new MockProvider(),
};
