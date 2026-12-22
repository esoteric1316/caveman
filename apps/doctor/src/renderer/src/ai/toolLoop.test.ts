import { describe, expect, it, vi } from 'vitest';
import { AGENT_TOOLS } from '@shared/agentTools';
import type { SecureRequest } from '@shared/types';
import { pickFlashModel, provider as gemini, toContents } from './providers/gemini';
import { provider as deepseek } from './providers/deepseek';
import { findProvider } from './registry';
import type { AIProvider, AgentToolset, ChatMessage, SecureResponse, StreamEvent } from './types';

function reply(status: number, body: unknown): SecureResponse {
  const text = Array.isArray(body)
    ? body.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('')
    : JSON.stringify(body);
  const stream = new Response(text).body!;
  return {
    status,
    ok: status < 300,
    headers: {},
    body: stream,
    text: () => new Response(stream).text(),
    json: async <T>() => JSON.parse(await new Response(stream).text()) as T,
  };
}

function setup(which: typeof gemini, replies: SecureResponse[]) {
  const seen: Array<SecureRequest & { json: Record<string, unknown> }> = [];
  const notice = vi.fn();
  const provider: AIProvider = which.create({
    settings: { id: which.id, baseUrl: which.defaultBaseUrl!, model: which.defaultModel! },
    voice: 'default',
    fetch: async (req) => {
      seen.push({ ...req, json: JSON.parse(req.body ?? '{}') as Record<string, unknown> });
      const next = replies.shift();
      if (!next) throw new Error('Unexpected request');
      return next;
    },
    notice,
  });
  return { provider, seen, notice };
}

const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: content,
  role: 'user',
  origin: 'user',
  content,
  createdAt: 0,
  ...extra,
});
const signal = new AbortController().signal;
const collect = async (events: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
};
const toolset = (): AgentToolset & { run: ReturnType<typeof vi.fn> } => ({
  specs: AGENT_TOOLS,
  run: vi.fn(async () => ({ text: 'done', image: 'data:image/jpeg;base64,QUJD' })),
});
const say = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });

describe('Gemini', () => {
  it('streams a reply with the persona and never the key itself', async () => {
    const { provider, seen } = setup(gemini, [
      reply(200, [say('[emotion: amu'), say('sed 0.6] Hello'), say(' again.')]),
    ]);
    const events = await collect(provider.sendMessage([user('hi')], { signal }));
    expect(events.at(-1)).toEqual({
      type: 'done',
      text: 'Hello again.',
      emotion: 'amused',
      intensity: 0.6,
    });
    expect(seen[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
    );
    expect(seen[0]!.headers?.['x-goog-api-key']).toBe('{{API_KEY}}');
    expect(JSON.stringify(seen[0]!.json.systemInstruction)).toContain('DOCTOR');
    expect(seen[0]!.json.tools).toBeUndefined();
  });

  it('runs tools and returns results with the signature and the picture', async () => {
    const call = {
      functionCall: { name: 'take_screenshot', args: {} },
      thoughtSignature: 'sig',
    };
    const { provider, seen } = setup(gemini, [
      reply(200, [{ candidates: [{ content: { parts: [call] } }] }]),
      reply(200, [say('A desktop.')]),
    ]);
    const tools = toolset();
    const events = await collect(provider.sendMessage([user('look')], { signal, tools }));
    expect(tools.run).toHaveBeenCalledWith('take_screenshot', {});
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'A desktop.' });
    const contents = seen[1]!.json.contents as Array<{ role: string; parts: unknown[] }>;
    expect(contents[1]).toEqual({ role: 'model', parts: [call] });
    expect(contents[2]!.parts).toEqual([
      { functionResponse: { name: 'take_screenshot', response: { result: 'done' } } },
      { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } },
    ]);
  });

  it('switches to a current model when the configured one is retired, and says so', async () => {
    const { provider, seen, notice } = setup(gemini, [
      reply(404, { error: { message: 'models/gemini-2.5-flash is not found' } }),
      reply(200, {
        models: [
          { name: 'models/gemini-3.8-flash-lite' },
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.1-flash' },
        ],
      }),
      reply(200, [say('Still here.')]),
      reply(200, [say('Again.')]),
    ]);
    await collect(provider.sendMessage([user('hi')], { signal }));
    expect(seen[2]!.url).toContain('/gemini-3.8-flash:');
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('gemini-3.8-flash'));
    await collect(provider.sendMessage([user('hi')], { signal }));
    expect(seen[3]!.url).toContain('/gemini-3.8-flash:');
  });

  it('reports real errors with status and message', async () => {
    const cases = [
      [400, 'API key not valid. Please pass a valid API key.', 'auth'],
      [429, 'You exceeded your current quota', 'rate_limit'],
      [503, 'The model is overloaded.', 'server'],
    ] as const;
    for (const [status, message, kind] of cases) {
      const { provider } = setup(gemini, [reply(status, { error: { message } })]);
      await expect(collect(provider.sendMessage([user('hi')], { signal }))).rejects.toMatchObject({
        kind,
        status,
        message: expect.stringContaining(message),
      });
    }
    const { provider } = setup(gemini, [
      reply(200, [{ candidates: [{ finishReason: 'SAFETY' }] }]),
    ]);
    await expect(collect(provider.sendMessage([user('hi')], { signal }))).rejects.toThrow('safety');
  });

  it('builds alternating turns that start with the user and keeps only recent images', () => {
    const image = { id: 'i', kind: 'image' as const, name: 'x', mime: 'image/png', size: 1 };
    const contents = toContents([
      user('pushed', { role: 'assistant', origin: 'push' }),
      user('a'),
      user('b', { attachments: [{ ...image, data: 'data:image/png;base64,QQ==' }] }),
    ]);
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2]!.parts.some((p) => p.inlineData?.data === 'QQ==')).toBe(true);
    expect(pickFlashModel([{ name: 'models/gemini-3-pro' }])).toBeNull();
  });
});

describe('DeepSeek', () => {
  it('assembles streamed tool calls and feeds results back', async () => {
    const delta = (d: unknown) => ({ choices: [{ delta: d }] });
    const { provider, seen } = setup(deepseek, [
      reply(200, [
        delta({ reasoning_content: 'hm' }),
        delta({
          tool_calls: [{ index: 0, id: 'c1', function: { name: 'open_app', arguments: '' } }],
        }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '{"name":' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '"Steam"}' } }] }),
      ]),
      reply(200, [delta({ content: 'It is open.' })]),
    ]);
    const tools = toolset();
    const events = await collect(provider.sendMessage([user('open Steam')], { signal, tools }));
    expect(tools.run).toHaveBeenCalledWith('open_app', { name: 'Steam' });
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'It is open.' });
    const messages = seen[1]!.json.messages as Array<Record<string, unknown>>;
    expect(messages[2]).toMatchObject({ role: 'assistant', reasoning_content: 'hm' });
    expect(messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(messages[3]!.content).toContain('cannot see images');
  });

  it('replaces a retired model', async () => {
    const { provider, seen } = setup(deepseek, [
      reply(400, { error: { message: 'Model Not Exist' } }),
      reply(200, { data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-v4-flash' }] }),
      reply(200, [{ choices: [{ delta: { content: 'Yes.' } }] }]),
    ]);
    await collect(provider.sendMessage([user('hi')], { signal }));
    expect(seen[2]!.json.model).toBe('deepseek-v4-flash');
  });
});

describe('registry', () => {
  it('never falls back to mock replies for an unknown provider', async () => {
    const p = findProvider('gemni').create({} as never);
    await expect(collect(p.sendMessage([user('hi')], { signal }))).rejects.toThrow(
      'Unknown AI provider "gemni"',
    );
  });
});
