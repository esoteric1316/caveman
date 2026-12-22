import { describe, expect, it } from 'vitest';
import type { SecureRequest } from '@shared/types';
import { PERSONA_ALIASES, buildSystemPrompt } from '../personality/doctor';
import { createOpenAICompatibleProvider, toApiMessages } from './openaiCompatible';
import { provider as deepseek } from './providers/deepseek';
import { PROVIDERS } from './registry';
import {
  ProviderError,
  type ChatMessage,
  type ProviderContext,
  type SecureResponse,
  type StreamEvent,
} from './types';

const sse = (deltas: string[]): string =>
  deltas
    .map((d) => `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`)
    .join('') + 'data: [DONE]\n\n';

function response(status: number, body: string): SecureResponse {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(body));
      c.close();
    },
  });
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {},
    body: stream,
    text: () => new Response(stream).text(),
    json: async <T>() => JSON.parse(await new Response(stream).text()) as T,
  };
}

function context(reply: SecureResponse, seen: SecureRequest[] = []): ProviderContext {
  return {
    settings: { id: 'deepseek', baseUrl: 'https://api.deepseek.com/', model: 'deepseek-chat' },
    voice: 'default',
    fetch: async (req) => {
      seen.push(req);
      return reply;
    },
  };
}

const user = (content: string): ChatMessage => ({
  id: 'u1',
  role: 'user',
  origin: 'user',
  content,
  createdAt: 0,
});

async function collect(events: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

const options = { id: 'deepseek', label: 'DeepSeek', systemPrompt: buildSystemPrompt };
const signal = new AbortController().signal;

describe('DeepSeek provider', () => {
  it('is registered automatically with its defaults', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(['gemini', 'deepseek', 'mock']);
    expect(deepseek).toMatchObject({
      needsApiKey: true,
      defaultBaseUrl: 'https://api.deepseek.com',
      defaultModel: 'deepseek-chat',
    });
  });

  it('streams a chat request with the persona and never the key itself', async () => {
    const seen: SecureRequest[] = [];
    const p = createOpenAICompatibleProvider(
      context(response(200, sse(['[emotion: smug 0.8] Of', ' course.'])), seen),
      options,
    );
    const events = await collect(p.sendMessage([user('Fix my code')], { signal }));
    expect(events).toEqual([
      { type: 'emotion', emotion: 'smug', intensity: 0.8 },
      { type: 'text', delta: 'Of' },
      { type: 'text', delta: ' course.' },
      { type: 'done', text: 'Of course.', emotion: 'smug', intensity: 0.8 },
    ]);
    const req = seen[0]!;
    expect(req.url).toBe('https://api.deepseek.com/chat/completions');
    expect(req.headers?.Authorization).toBe('Bearer {{API_KEY}}');
    const body = JSON.parse(req.body ?? '{}') as {
      model: string;
      stream: boolean;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body).toMatchObject({ model: 'deepseek-chat', stream: true });
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[0]?.content).toContain('DOCTOR');
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Fix my code' });
  });

  it('infers an emotion when the reply has no tag', async () => {
    const p = createOpenAICompatibleProvider(
      context(response(200, sse(['Interesting. Why', ' would you?']))),
      options,
    );
    const events = await collect(p.sendMessage([user('hi')], { signal }));
    expect(events.find((e) => e.type === 'emotion')).toMatchObject({ emotion: 'curious' });
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Interesting. Why would you?' });
  });

  it('turns a rejected key into an auth error', async () => {
    const p = createOpenAICompatibleProvider(
      context(response(401, JSON.stringify({ error: { message: 'bad key' } }))),
      options,
    );
    await expect(collect(p.sendMessage([user('hi')], { signal }))).rejects.toMatchObject({
      kind: 'auth',
      message: expect.stringContaining('bad key'),
    });
  });

  it('passes network failures through as offline errors', async () => {
    const ctx = context(response(200, ''));
    ctx.fetch = () => Promise.reject(new ProviderError('getaddrinfo ENOTFOUND', 'network'));
    const p = createOpenAICompatibleProvider(ctx, options);
    await expect(collect(p.sendMessage([user('hi')], { signal }))).rejects.toMatchObject({
      kind: 'network',
    });
  });

  it('inlines attachments and skips notices', () => {
    const msgs = toApiMessages(
      [
        {
          ...user('look'),
          attachments: [
            { id: 'a', kind: 'text', name: 'a.ts', mime: 'text/plain', data: 'x', size: 1 },
          ],
        },
        { id: 'n', role: 'system', origin: 'notice', content: 'Offline', createdAt: 0 },
      ],
      'sys',
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[1]?.content).toContain('[Attached file: a.ts]');
  });
});

describe('personality', () => {
  it('is DOCTOR, answers to Harley and asks for emotion tags', () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain('DOCTOR');
    expect(PERSONA_ALIASES).toContain('Harley');
    expect(prompt).toContain('Harley');
    expect(prompt).toContain('[emotion:');
    expect(prompt).toContain('smug');
  });
});
