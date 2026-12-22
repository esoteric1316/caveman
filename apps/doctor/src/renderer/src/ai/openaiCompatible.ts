import type { ToolSpec } from '@shared/agentTools';
import { ModelResolver, converse, errorFor, type Round } from './converse';
import { readSSE, toJsonSchema } from './helpers';
import { estimateWordTimings, timingsDuration } from './text';
import {
  ProviderError,
  type AIProvider,
  type ChatMessage,
  type ProviderContext,
  type StreamEvent,
} from './types';

/**
 * A chat provider for any OpenAI-compatible API (DeepSeek, OpenRouter, a local
 * server...). A provider file in ./providers only supplies its name and options.
 */
export interface OpenAICompatibleOptions {
  id: string;
  /** Shown in error messages, e.g. "DeepSeek". */
  label: string;
  /** The system message sent first with every request. */
  systemPrompt: (options: { tools: boolean }) => string;
  /** Path of the chat endpoint relative to the base URL. Default "/chat/completions". */
  chatPath?: string;
  temperature?: number;
  maxTokens?: number;
  /** How many recent messages are sent. Default 40. */
  maxHistory?: number;
  /** Milliseconds without any data before giving up. */
  idleTimeoutMs?: number;
  /** Chooses a replacement from the provider's model list when the configured one is retired. */
  pickModel?: (ids: string[]) => string | null;
  extraHeaders?: Record<string, string>;
}

interface ApiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ApiToolCall[];
  tool_call_id?: string;
  /** Thinking models want their reasoning back while a tool loop is running. */
  reasoning_content?: string;
}

interface StreamChunk {
  error?: { message?: string };
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

const toApiTool = (spec: ToolSpec): unknown => ({
  type: 'function',
  function: {
    name: spec.name,
    description: spec.description,
    parameters: toJsonSchema(spec),
  },
});

/** The model's arguments, or the raw text when they are not JSON (validation then refuses them). */
function parseArguments(text: string): unknown {
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function emptyReply(label: string, finish: string): ProviderError {
  const why =
    finish === 'length'
      ? ' It ran out of output tokens.'
      : finish === 'content_filter'
        ? ' Its content filter blocked the answer.'
        : finish
          ? ` (finish reason: ${finish})`
          : '';
  return new ProviderError(`${label} sent an empty reply.${why}`, 'server');
}

/** Converts DOCTOR's history into chat messages; files are inlined as text. */
export function toApiMessages(
  history: readonly ChatMessage[],
  systemPrompt: string,
  maxHistory = 40,
): ApiMessage[] {
  const out: ApiMessage[] = [{ role: 'system', content: systemPrompt }];
  for (const m of history.slice(-maxHistory)) {
    if (m.role === 'system' || m.error) continue;
    let content = m.content;
    for (const a of m.attachments ?? []) {
      content +=
        a.kind === 'text'
          ? `\n\n[Attached file: ${a.name}]\n\`\`\`\n${a.data}\n\`\`\``
          : `\n\n[Attached image: ${a.name}. You cannot see images with this model; say so if it matters.]`;
    }
    if (!content.trim()) continue;
    out.push({ role: m.role, content });
  }
  return out;
}

export function createOpenAICompatibleProvider(
  ctx: ProviderContext,
  options: OpenAICompatibleOptions,
): AIProvider {
  const label = options.label;
  const endpoint = (): string => {
    const base = ctx.settings.baseUrl.replace(/\/+$/, '');
    if (!base) throw new ProviderError(`Set the ${label} base URL in Settings.`, 'config');
    return `${base}${options.chatPath ?? '/chat/completions'}`;
  };

  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    Authorization: 'Bearer {{API_KEY}}',
    ...options.extraHeaders,
  });
  const models = new ModelResolver(
    label,
    () => ctx.settings.model,
    async (signal) => {
      const base = ctx.settings.baseUrl.replace(/\/+$/, '');
      const res = await ctx.fetch(
        { url: `${base}/models`, method: 'GET', headers: headers() },
        signal,
      );
      if (!res.ok) return null;
      const list = (await res.json<{ data?: Array<{ id?: string }> }>()).data ?? [];
      return options.pickModel?.(list.map((m) => m.id ?? '').filter(Boolean)) ?? null;
    },
    ctx.notice,
  );

  return {
    id: options.id,
    requiresNetwork: true,
    capabilities: { transcribe: false, vision: false },

    async *sendMessage(history, { signal, tools }): AsyncIterable<StreamEvent> {
      const url = endpoint();
      const messages = toApiMessages(
        history,
        options.systemPrompt({ tools: Boolean(tools) }),
        options.maxHistory,
      );

      const round: Round = async function* ({ signal: local, alive, tools: offered }) {
        const res = await models.run(local, async (model) => {
          const response = await ctx.fetch(
            {
              url,
              method: 'POST',
              headers: { ...headers(), Accept: 'text/event-stream' },
              body: JSON.stringify({
                model,
                stream: true,
                temperature: options.temperature ?? 0.9,
                ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
                messages,
                ...(offered ? { tools: offered.specs.map(toApiTool) } : {}),
              }),
            },
            local,
          );
          if (!response.ok) throw await errorFor(response, label);
          return response;
        });

        let content = '';
        let reasoning = '';
        let finish = '';
        const calls: ApiToolCall[] = [];
        for await (const data of readSSE(res.body)) {
          alive();
          let json: StreamChunk;
          try {
            json = JSON.parse(data) as StreamChunk;
          } catch {
            continue;
          }
          if (json.error)
            throw new ProviderError(`${label}: ${json.error.message ?? 'stream error'}`, 'server');
          const choice = json.choices?.[0];
          if (choice?.finish_reason) finish = choice.finish_reason;
          const delta = choice?.delta;
          if (delta?.reasoning_content) reasoning += delta.reasoning_content;
          for (const part of delta?.tool_calls ?? []) {
            const call = (calls[part.index ?? 0] ??= {
              id: '',
              type: 'function',
              function: { name: '', arguments: '' },
            });
            if (part.id) call.id = part.id;
            call.function.name += part.function?.name ?? '';
            call.function.arguments += part.function?.arguments ?? '';
          }
          if (delta?.content) {
            content += delta.content;
            yield delta.content;
          }
        }
        const wanted = calls.filter(Boolean);
        if (!content.trim() && wanted.length === 0) throw emptyReply(label, finish);
        wanted.forEach((c, i) => (c.id ||= `call_${messages.length}_${i}`));
        if (wanted.length)
          messages.push({
            role: 'assistant',
            content,
            tool_calls: wanted,
            ...(reasoning ? { reasoning_content: reasoning } : {}),
          });
        return wanted.map((c) => ({
          id: c.id,
          name: c.function.name,
          input: parseArguments(c.function.arguments),
        }));
      };

      yield* converse({
        label,
        signal,
        tools,
        round,
        idleTimeoutMs: options.idleTimeoutMs,
        addResults: (results) => {
          for (const { call, reply } of results)
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: reply.image
                ? `${reply.text}\n[An image was captured, but you cannot see images with this model. Say so.]`
                : reply.text,
            });
        },
      });
    },

    async transcribe() {
      throw new ProviderError(`${label} cannot transcribe speech.`, 'config');
    },

    async speak(text) {
      // No voice yet: silent speech with estimated timings drives the eye's rhythm.
      const words = estimateWordTimings(text);
      return { audio: null, words, durationMs: timingsDuration(words) };
    },

    async analyzeImage() {
      throw new ProviderError(`${label} cannot see images with this model.`, 'config');
    },

    async listVoices() {
      return [{ id: 'default', name: 'Silent (voice comes later)' }];
    },

    dispose() {},
  };
}
