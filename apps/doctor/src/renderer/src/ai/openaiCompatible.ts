import type { Emotion } from '@shared/types';
import { inferEmotion } from './emotion';
import { EmotionTagParser, readSSE, type TagPiece } from './helpers';
import { estimateWordTimings, timingsDuration } from './text';
import {
  ProviderError,
  isAbortError,
  type AIProvider,
  type ChatMessage,
  type ProviderContext,
  type SecureResponse,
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
  systemPrompt: () => string;
  /** Path of the chat endpoint relative to the base URL. Default "/chat/completions". */
  chatPath?: string;
  temperature?: number;
  maxTokens?: number;
  /** How many recent messages are sent. Default 40. */
  maxHistory?: number;
  /** Milliseconds to wait for the response to start. Default 45 s. */
  connectTimeoutMs?: number;
  extraHeaders?: Record<string, string>;
}

interface ApiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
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

async function errorFor(res: SecureResponse, label: string): Promise<ProviderError> {
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { message?: string } | string; message?: string };
    detail =
      (typeof body.error === 'string' ? body.error : body.error?.message) ?? body.message ?? '';
  } catch {
    /* no JSON body */
  }
  const suffix = detail ? `: ${detail}` : '.';
  switch (res.status) {
    case 401:
    case 403:
      return new ProviderError(`${label} rejected the API key (${res.status})${suffix}`, 'auth');
    case 402:
      return new ProviderError(`${label} says the account has no balance left${suffix}`, 'auth');
    case 429:
      return new ProviderError(`${label} is rate limiting requests. Try again soon.`, 'rate_limit');
    default:
      return new ProviderError(
        `${label} answered ${res.status}${suffix}`,
        res.status >= 500 ? 'server' : 'unknown',
      );
  }
}

/** Emits an inferred emotion once enough untagged text has arrived to judge it. */
const JUDGE_AFTER = /[.!?…]\s|\n/;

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

  return {
    id: options.id,
    requiresNetwork: true,
    capabilities: { transcribe: false, vision: false },

    async *sendMessage(history, { signal }): AsyncIterable<StreamEvent> {
      const url = endpoint();
      const model = ctx.settings.model.trim();
      if (!model) throw new ProviderError(`Set the ${label} model in Settings.`, 'config');

      // Abort when the caller does, or when the API does not start answering in time.
      const local = new AbortController();
      const onAbort = (): void => local.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        local.abort();
      }, options.connectTimeoutMs ?? 45_000);

      try {
        let res: SecureResponse;
        try {
          res = await ctx.fetch(
            {
              url,
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                Authorization: 'Bearer {{API_KEY}}',
                ...options.extraHeaders,
              },
              body: JSON.stringify({
                model,
                stream: true,
                temperature: options.temperature ?? 0.9,
                ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
                messages: toApiMessages(history, options.systemPrompt(), options.maxHistory),
              }),
            },
            local.signal,
          );
        } catch (error) {
          if (timedOut) throw new ProviderError(`${label} did not answer in time.`, 'network');
          throw error;
        }
        clearTimeout(timer);
        if (!res.ok) throw await errorFor(res, label);

        const parser = new EmotionTagParser();
        let text = '';
        let emotion: Emotion | null = null;
        let intensity = 0.5;
        let tagged = false;
        let judged = false;

        const handle = function* (pieces: TagPiece[]): Generator<StreamEvent> {
          for (const piece of pieces) {
            if (piece.type === 'emotion') {
              tagged = true;
              emotion = piece.emotion;
              intensity = piece.intensity;
              yield { type: 'emotion', emotion, intensity };
              continue;
            }
            const delta = text ? piece.text : piece.text.trimStart();
            if (!delta) continue;
            text += delta;
            yield { type: 'text', delta };
            if (!tagged && !judged && (JUDGE_AFTER.test(text) || text.length > 140)) {
              judged = true;
              ({ emotion, intensity } = inferEmotion(text));
              yield { type: 'emotion', emotion, intensity };
            }
          }
        };

        for await (const data of readSSE(res.body)) {
          let json: {
            error?: { message?: string };
            choices?: Array<{ delta?: { content?: string | null } }>;
          };
          try {
            json = JSON.parse(data) as typeof json;
          } catch {
            continue;
          }
          if (json.error) {
            throw new ProviderError(`${label}: ${json.error.message ?? 'stream error'}`, 'server');
          }
          const delta = json.choices?.[0]?.delta?.content;
          if (delta) yield* handle(parser.push(delta));
        }
        yield* handle(parser.flush());

        if (!text.trim()) throw new ProviderError(`${label} sent an empty reply.`, 'server');
        if (!tagged) ({ emotion, intensity } = inferEmotion(text));
        yield {
          type: 'done',
          text: text.trimEnd(),
          emotion: emotion ?? 'calm',
          intensity,
        };
      } catch (error) {
        if (isAbortError(error) && timedOut) {
          throw new ProviderError(`${label} stopped answering.`, 'network');
        }
        throw error;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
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
