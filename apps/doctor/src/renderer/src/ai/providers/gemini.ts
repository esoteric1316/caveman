import { PROVIDER_PRESETS } from '@shared/providers';
import { buildSystemPrompt } from '../../personality/doctor';
import { ModelResolver, converse, errorFor, type Round, type ToolCall } from '../converse';
import { readSSE, toJsonSchema } from '../helpers';
import { estimateWordTimings, timingsDuration } from '../text';
import {
  ProviderError,
  type AIProvider,
  type AgentToolset,
  type ChatMessage,
  type ProviderContext,
  type ProviderDescriptor,
  type SecureResponse,
} from '../types';

const preset = PROVIDER_PRESETS.gemini;
const LABEL = preset.name;
/** Older images are replaced by a note, so long chats stay small. */
const IMAGE_MESSAGES = 3;

interface Part {
  text?: string;
  thought?: boolean;
  /** Opaque; must be sent back unchanged with the part it came on. */
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { id?: string; name: string; args?: unknown };
  functionResponse?: { id?: string; name: string; response: unknown };
}

interface Content {
  role: 'user' | 'model';
  parts: Part[];
}

interface StreamChunk {
  error?: { message?: string; code?: number };
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{ content?: { parts?: Part[] }; finishReason?: string }>;
}

function inlineImage(dataUrl: string): Part | null {
  const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(dataUrl);
  return m ? { inlineData: { mimeType: m[1]!, data: m[2]! } } : null;
}

/** Converts DOCTOR's history. Gemini wants alternating turns that start with the user. */
export function toContents(history: readonly ChatMessage[], maxHistory = 40): Content[] {
  const recent = history.slice(-maxHistory).filter((m) => m.role !== 'system' && !m.error);
  const withImages = recent.filter((m) => m.attachments?.some((a) => a.kind === 'image'));
  const keep = new Set(withImages.slice(-IMAGE_MESSAGES).map((m) => m.id));
  const out: Content[] = [];
  for (const m of recent) {
    const parts: Part[] = m.content.trim() ? [{ text: m.content }] : [];
    for (const a of m.attachments ?? []) {
      if (a.kind === 'text') {
        parts.push({ text: `[Attached file: ${a.name}]\n\`\`\`\n${a.data}\n\`\`\`` });
        continue;
      }
      const image = keep.has(m.id) ? inlineImage(a.data) : null;
      parts.push({ text: `[Attached image: ${a.name}${image ? '' : ', no longer shown'}]` });
      if (image) parts.push(image);
    }
    if (parts.length === 0) continue;
    const role = m.role === 'assistant' ? 'model' : 'user';
    const last = out[out.length - 1];
    if (last?.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  }
  if (out[0]?.role === 'model')
    out.unshift({ role: 'user', parts: [{ text: '(You spoke first.)' }] });
  return out;
}

/** The newest plain Flash model in a model list ("gemini-3.8-flash"), or null. */
export function pickFlashModel(
  models: ReadonlyArray<{ name?: string; supportedGenerationMethods?: string[] }>,
): string | null {
  const usable = models
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') ?? true)
    .map((m) => (m.name ?? '').replace(/^models\//, ''));
  const versioned = usable
    .map((name) => ({ name, m: /^gemini-(\d+)(?:\.(\d+))?-flash(?:-\d+)?$/.exec(name) }))
    .filter((x) => x.m)
    .map(({ name, m }) => ({ name, version: Number(m![1]) * 1000 + Number(m![2] ?? 0) }))
    .sort((a, b) => b.version - a.version || a.name.length - b.name.length);
  return versioned[0]?.name ?? usable.find((n) => n === 'gemini-flash-latest') ?? null;
}

const toolDeclarations = (tools: AgentToolset): unknown => [
  {
    functionDeclarations: tools.specs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      // Gemini refuses an object schema without properties.
      ...(Object.keys(spec.parameters.properties).length ? { parameters: toJsonSchema(spec) } : {}),
    })),
  },
];

function emptyReply(finish: string): ProviderError {
  const why: Record<string, string> = {
    MAX_TOKENS: 'It ran out of output tokens.',
    SAFETY: 'Its safety filter blocked the answer.',
    PROHIBITED_CONTENT: 'Its safety filter blocked the answer.',
    MALFORMED_FUNCTION_CALL: 'It produced a broken tool call. Try again.',
  };
  const reason = why[finish] ?? (finish ? `Finish reason: ${finish}.` : '');
  return new ProviderError(`${LABEL} sent an empty reply. ${reason}`.trim(), 'server');
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the data'));
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''));
    reader.readAsDataURL(blob);
  });
}

export function createGeminiProvider(ctx: ProviderContext): AIProvider {
  const base = (): string => {
    const url = ctx.settings.baseUrl.replace(/\/+$/, '');
    if (!url) throw new ProviderError(`Set the ${LABEL} base URL in Settings.`, 'config');
    return url;
  };
  const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': '{{API_KEY}}' };
  const models = new ModelResolver(
    LABEL,
    () => ctx.settings.model.replace(/^models\//, ''),
    async (signal) => {
      const res = await ctx.fetch(
        { url: `${base()}/models?pageSize=1000`, method: 'GET', headers },
        signal,
      );
      if (!res.ok) return null;
      return pickFlashModel((await res.json<{ models?: [] }>()).models ?? []);
    },
    ctx.notice,
  );

  const request = (method: string, body: unknown, signal: AbortSignal): Promise<SecureResponse> =>
    models.run(signal, async (model) => {
      const res = await ctx.fetch(
        {
          url: `${base()}/models/${encodeURIComponent(model)}:${method}`,
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
        signal,
      );
      if (!res.ok) throw await errorFor(res, LABEL);
      return res;
    });

  /** One question about one piece of media, without persona or history. */
  const ask = async (prompt: string, media: Blob, signal?: AbortSignal): Promise<string> => {
    const data = await blobToBase64(media);
    const mimeType = media.type.split(';')[0] || 'application/octet-stream';
    const limit = AbortSignal.timeout(60_000);
    const res = await request(
      'generateContent',
      {
        contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType, data } }] }],
      },
      signal ? AbortSignal.any([signal, limit]) : limit,
    );
    const json = await res.json<StreamChunk>();
    if (json.promptFeedback?.blockReason)
      throw new ProviderError(`${LABEL} blocked it: ${json.promptFeedback.blockReason}`, 'server');
    return (json.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('')
      .trim();
  };

  return {
    id: preset.id,
    requiresNetwork: true,
    capabilities: { transcribe: true, vision: true },

    async *sendMessage(history, { signal, tools }) {
      const contents = toContents(history);

      const round: Round = async function* ({ signal: local, alive, tools: offered }) {
        const res = await request(
          'streamGenerateContent?alt=sse',
          {
            systemInstruction: { parts: [{ text: buildSystemPrompt({ tools: Boolean(tools) }) }] },
            contents,
            generationConfig: { temperature: 1, maxOutputTokens: 8192 },
            ...(offered ? { tools: toolDeclarations(offered) } : {}),
          },
          local,
        );
        const parts: Part[] = [];
        const calls: ToolCall[] = [];
        let finish = '';
        let spoke = false;
        for await (const data of readSSE(res.body)) {
          alive();
          let json: StreamChunk;
          try {
            json = JSON.parse(data) as StreamChunk;
          } catch {
            continue;
          }
          if (json.error)
            throw new ProviderError(
              `${LABEL}: ${json.error.message ?? 'stream error'}`,
              'server',
              json.error.code,
            );
          if (json.promptFeedback?.blockReason)
            throw new ProviderError(
              `${LABEL} blocked the message: ${json.promptFeedback.blockReason}`,
              'server',
            );
          const candidate = json.candidates?.[0];
          if (candidate?.finishReason) finish = candidate.finishReason;
          for (const part of candidate?.content?.parts ?? []) {
            parts.push(part);
            if (part.functionCall) {
              calls.push({
                id: part.functionCall.id ?? '',
                name: part.functionCall.name,
                input: part.functionCall.args ?? {},
              });
            } else if (part.text && !part.thought) {
              spoke ||= part.text.trim() !== '';
              yield part.text;
            }
          }
        }
        if (!spoke && calls.length === 0) throw emptyReply(finish);
        // Sent back exactly as received, including the thought signatures.
        contents.push({ role: 'model', parts });
        return calls;
      };

      yield* converse({
        label: LABEL,
        signal,
        tools,
        round,
        addResults: (results) => {
          const parts: Part[] = results.map(({ call, reply }) => ({
            functionResponse: {
              ...(call.id ? { id: call.id } : {}),
              name: call.name,
              response: { result: reply.text },
            },
          }));
          for (const { reply } of results) {
            const image = reply.image ? inlineImage(reply.image) : null;
            if (image) parts.push(image);
          }
          contents.push({ role: 'user', parts });
        },
      });
    },

    async transcribe(audio, options) {
      const text = await ask(
        'Transcribe the speech in this recording word for word, in the language spoken. ' +
          'Reply with the transcript only. If nobody speaks, reply with [none].',
        audio,
        options?.signal,
      );
      return /^\W*none\W*$/i.test(text) ? '' : text;
    },

    async speak(text) {
      // No voice yet: silent speech with estimated timings drives the eye's rhythm.
      const words = estimateWordTimings(text);
      return { audio: null, words, durationMs: timingsDuration(words) };
    },

    analyzeImage: (image, prompt, options) =>
      ask(prompt ?? 'Describe this image briefly.', image, options?.signal),

    async listVoices() {
      return [{ id: 'default', name: 'Silent (voice comes later)' }];
    },

    dispose() {},
  };
}

/**
 * Google Gemini (Generative Language API). The key comes from GEMINI_API_KEY in
 * .env or from Settings (encrypted); the main process adds it to each request.
 */
export const provider: ProviderDescriptor = {
  id: preset.id,
  name: preset.name,
  description: `Streams replies from ${preset.model}. Sees images and transcribes speech.`,
  needsApiKey: true,
  needsBaseUrl: true,
  defaultBaseUrl: preset.baseUrl,
  defaultModel: preset.model,
  create: createGeminiProvider,
};
