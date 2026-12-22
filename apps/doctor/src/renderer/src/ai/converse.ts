import type { Emotion } from '@shared/types';
import { inferEmotion } from './emotion';
import { EmotionTagParser, type TagPiece } from './helpers';
import {
  ProviderError,
  isAbortError,
  type AgentToolset,
  type SecureResponse,
  type StreamEvent,
  type ToolReply,
} from './types';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** One request to the model: yields text and returns the tools it wants to call. */
export type Round = (options: {
  signal: AbortSignal;
  /** Call on every sign of life, so a stalled answer is noticed. */
  alive: () => void;
  tools: AgentToolset | undefined;
}) => AsyncGenerator<string, ToolCall[]>;

export interface ConverseOptions {
  label: string;
  signal: AbortSignal;
  tools?: AgentToolset;
  round: Round;
  /** Adds tool results to the conversation before the next round. */
  addResults(results: Array<{ call: ToolCall; reply: ToolReply }>): void;
  /** Milliseconds without any data before giving up. Default 60 s. */
  idleTimeoutMs?: number;
}

const MAX_ROUNDS = 10;
/** Emits an inferred emotion once enough untagged text has arrived to judge it. */
const JUDGE_AFTER = /[.!?…]\s|\n/;

/**
 * The agent loop every real provider shares: stream text, run the tools the
 * model asks for, feed the results back, repeat until it answers. Emotion tags
 * are taken out of the text; without a tag the emotion is inferred.
 */
export async function* converse(options: ConverseOptions): AsyncGenerator<StreamEvent> {
  const { label, signal } = options;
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

  for (let n = 0; ; n++) {
    const local = new AbortController();
    const onAbort = (): void => local.abort();
    if (signal.aborted) local.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const alive = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        local.abort();
      }, options.idleTimeoutMs ?? 60_000);
    };
    alive();
    let calls: ToolCall[];
    const before = text.length;
    try {
      const round = options.round({
        signal: local.signal,
        alive,
        // The last round gets no tools, so the model has to answer.
        tools: n < MAX_ROUNDS ? options.tools : undefined,
      });
      for (;;) {
        const step = await round.next();
        if (step.done) {
          calls = step.value;
          break;
        }
        yield* handle(parser.push(step.value));
      }
      yield* handle(parser.flush());
    } catch (error) {
      if (timedOut && isAbortError(error))
        throw new ProviderError(`${label} did not answer in time.`, 'network');
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }

    if (calls.length === 0 || !options.tools) break;
    // Keep words from before and after the tool use apart.
    if (text.length > before && !/\s$/.test(text)) yield* handle([{ type: 'text', text: '\n\n' }]);
    const results: Array<{ call: ToolCall; reply: ToolReply }> = [];
    for (const call of calls) {
      if (signal.aborted) throw new ProviderError('Aborted', 'aborted');
      results.push({ call, reply: await options.tools.run(call.name, call.input) });
    }
    if (signal.aborted) throw new ProviderError('Aborted', 'aborted');
    options.addResults(results);
  }

  if (!text.trim()) throw new ProviderError(`${label} sent an empty reply.`, 'server');
  if (!tagged) ({ emotion, intensity } = inferEmotion(text));
  yield { type: 'done', text: text.trimEnd(), emotion: emotion ?? 'calm', intensity };
}

/** Turns an HTTP failure into an error that carries the real status and message. */
export async function errorFor(res: SecureResponse, label: string): Promise<ProviderError> {
  let detail = '';
  try {
    const raw = await res.text();
    try {
      const parsed = JSON.parse(raw) as unknown;
      const body = (Array.isArray(parsed) ? parsed[0] : parsed) as {
        error?: { message?: string } | string;
        message?: string;
      };
      detail =
        (typeof body.error === 'string' ? body.error : body.error?.message) ?? body.message ?? '';
    } catch {
      detail = /<html|<!doctype/i.test(raw) ? '' : raw;
    }
  } catch {
    /* no body */
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 500);
  const { status } = res;
  const suffix = detail ? `: ${detail}` : '.';
  const badKey =
    status === 401 || status === 403 || (status === 400 && /api[ _-]?key/i.test(detail));
  const make = (message: string, kind: ProviderError['kind']): ProviderError =>
    new ProviderError(message, kind, status);
  if (badKey) return make(`${label} rejected the API key (${status})${suffix}`, 'auth');
  if (status === 402)
    return make(`${label} says the account has no balance left (402)${suffix}`, 'auth');
  if (status === 429)
    return make(`${label} says the rate limit or quota is used up (429)${suffix}`, 'rate_limit');
  return make(`${label} answered ${status}${suffix}`, status >= 500 ? 'server' : 'unknown');
}

/** Whether a failure means the configured model does not exist (any more). */
export const isModelGone = (error: unknown): boolean =>
  error instanceof ProviderError &&
  (error.status === 404 ||
    (error.status === 400 &&
      /model/i.test(error.message) &&
      /not (exist|found|supported|available)|no longer|deprecated|retired|shut ?down|unknown|invalid model/i.test(
        error.message,
      )));

/**
 * Providers retire models. When the configured one is gone, asks the provider
 * which models it has, continues with the closest one and says so openly.
 */
export class ModelResolver {
  private replacement: { from: string; to: string } | null = null;

  constructor(
    private readonly label: string,
    private readonly configured: () => string,
    private readonly find: (signal: AbortSignal) => Promise<string | null>,
    private readonly notice: ((message: string) => void) | undefined,
  ) {}

  get model(): string {
    const model = this.configured().trim();
    if (!model) throw new ProviderError(`Set the ${this.label} model in Settings.`, 'config');
    return this.replacement?.from === model ? this.replacement.to : model;
  }

  async run<T>(signal: AbortSignal, request: (model: string) => Promise<T>): Promise<T> {
    const model = this.model;
    try {
      return await request(model);
    } catch (error) {
      if (!isModelGone(error)) throw error;
      let to: string | null = null;
      try {
        to = await this.find(signal);
      } catch (lookup) {
        if (isAbortError(lookup)) throw lookup;
      }
      if (!to || to === model) throw error;
      const result = await request(to);
      this.replacement = { from: this.configured().trim(), to };
      this.notice?.(
        `${this.label} no longer offers "${model}", so DOCTOR now uses "${to}". ` +
          `Set the model in Settings to choose another. (${(error as Error).message})`,
      );
      return result;
    }
  }
}
