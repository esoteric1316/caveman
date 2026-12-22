import type { ToolSpec } from '@shared/agentTools';
import type { Emotion, ProviderSettings, SecureRequest } from '@shared/types';

/**
 * The contract between DOCTOR's UI and any AI backend. A real provider is one
 * new file in ./providers that exports a ProviderDescriptor (see README).
 * UI components never call a provider; only the AssistantController does.
 */

export type Role = 'user' | 'assistant' | 'system';

export interface Attachment {
  id: string;
  kind: 'text' | 'image';
  name: string;
  mime: string;
  /** Text content (text files) or a data URL (images). */
  data: string;
  size: number;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  /** user: typed or spoken; reply: answer to the user; push: sent by the provider unprompted. */
  origin: 'user' | 'voice' | 'reply' | 'push' | 'notice';
  emotion?: Emotion;
  intensity?: number;
  attachments?: Attachment[];
  error?: boolean;
}

/** Events yielded by a streamed reply. Emotion may change mid-stream. */
export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'emotion'; emotion: Emotion; intensity: number }
  | { type: 'done'; text: string; emotion: Emotion; intensity: number };

/** What a tool gave back to the model. Failures are text too, so the model can react. */
export interface ToolReply {
  text: string;
  /** JPEG or PNG data URL. */
  image?: string;
}

/** Tools offered to the model for one turn. run() goes through the permission layer. */
export interface AgentToolset {
  specs: readonly ToolSpec[];
  run(name: string, input: unknown): Promise<ToolReply>;
}

export interface SendOptions {
  signal: AbortSignal;
  tools?: AgentToolset;
}

export interface WordTiming {
  word: string;
  startMs: number;
  endMs: number;
  /** Stressed words get a tiny lid movement. */
  stress?: boolean;
}

export interface SpeechResult {
  /** Encoded audio (any format AudioContext.decodeAudioData accepts), or null for silent playback. */
  audio: ArrayBuffer | null;
  words: WordTiming[];
  durationMs: number;
}

export interface Voice {
  id: string;
  name: string;
}

/** A message DOCTOR starts on its own (proactive mode). */
export interface PushMessage {
  text: string;
  emotion: Emotion;
  intensity: number;
}

export interface AIProvider {
  readonly id: string;
  /** Whether the provider needs the network (DOCTOR shows OFFLINE without it). */
  readonly requiresNetwork: boolean;
  /** What the provider can do beyond chat. Missing entries count as supported. */
  readonly capabilities?: { transcribe?: boolean; vision?: boolean };
  sendMessage(history: readonly ChatMessage[], options: SendOptions): AsyncIterable<StreamEvent>;
  transcribe(audio: Blob, options?: { signal?: AbortSignal }): Promise<string>;
  speak(text: string, options?: { voice?: string; signal?: AbortSignal }): Promise<SpeechResult>;
  analyzeImage(image: Blob, prompt?: string, options?: { signal?: AbortSignal }): Promise<string>;
  listVoices?(): Promise<Voice[]>;
  /** Subscribe to unprompted messages. Returns an unsubscribe function. */
  onPush?(listener: (message: PushMessage) => void): () => void;
  dispose(): void;
}

/** Streaming HTTP response from the secure bridge. */
export interface SecureResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface ProviderContext {
  settings: ProviderSettings;
  voice: string;
  /**
   * HTTP through the main process. Use the literal {{API_KEY}} in a header value
   * (e.g. { Authorization: 'Bearer {{API_KEY}}' }); the key is inserted in the main
   * process and never reaches the renderer. Only the configured base URL origin is allowed.
   */
  fetch(request: SecureRequest, signal?: AbortSignal): Promise<SecureResponse>;
  /** Tells the user about something the provider did on its own, e.g. switched models. */
  notice?(message: string): void;
}

export interface ProviderDescriptor {
  id: string;
  name: string;
  description: string;
  needsApiKey: boolean;
  needsBaseUrl: boolean;
  defaultBaseUrl?: string;
  defaultModel?: string;
  create(context: ProviderContext): AIProvider;
}

/**
 * network: unreachable (the eye shows offline). auth: missing or rejected key.
 * config: blocked by settings (permissions, base URL). The rest are API failures.
 */
export type ProviderErrorKind =
  'network' | 'auth' | 'config' | 'rate_limit' | 'server' | 'aborted' | 'unknown';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: ProviderErrorKind = 'unknown',
    /** HTTP status, when the provider answered. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export const isAbortError = (error: unknown): boolean =>
  (error instanceof ProviderError && error.kind === 'aborted') ||
  (error as { name?: string })?.name === 'AbortError';
