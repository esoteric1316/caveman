import { PROVIDER_PRESETS } from '@shared/providers';
import { buildSystemPrompt } from '../../personality/doctor';
import { createOpenAICompatibleProvider } from '../openaiCompatible';
import type { ProviderDescriptor } from '../types';

const preset = PROVIDER_PRESETS.deepseek;

/**
 * DeepSeek (OpenAI-compatible chat API). The key comes from DEEPSEEK_API_KEY in
 * .env or from Settings (encrypted); the main process adds it to each request.
 */
export const provider: ProviderDescriptor = {
  id: preset.id,
  name: preset.name,
  description: `Streams replies from ${preset.model} at ${preset.baseUrl}. Text only.`,
  needsApiKey: true,
  needsBaseUrl: true,
  defaultBaseUrl: preset.baseUrl,
  defaultModel: preset.model,
  create: (ctx) =>
    createOpenAICompatibleProvider(ctx, {
      id: preset.id,
      label: preset.name,
      systemPrompt: buildSystemPrompt,
      temperature: 1.0,
      maxTokens: 4096,
      pickModel: (ids) =>
        [...ids]
          .sort()
          .reverse()
          .find((id) => /flash/i.test(id)) ??
        ids.find((id) => /chat/i.test(id)) ??
        null,
    }),
};
