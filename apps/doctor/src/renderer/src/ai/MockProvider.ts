import type { Emotion } from '@shared/types';
import { estimateWordTimings, timingsDuration } from './text';
import {
  ProviderError,
  type AIProvider,
  type ChatMessage,
  type PushMessage,
  type SendOptions,
  type SpeechResult,
  type StreamEvent,
  type Voice,
} from './types';

interface Segment {
  text: string;
  emotion: Emotion;
  intensity: number;
}

interface Rule {
  test: RegExp;
  replies: Segment[][];
}

const RULES: Rule[] = [
  {
    test: /\b(hi|hello|hey|good (morning|evening|afternoon))\b/i,
    replies: [
      [
        {
          text: 'Hello. I am here, and I can see you. What do you need?',
          emotion: 'neutral',
          intensity: 0.4,
        },
      ],
      [
        {
          text: 'Good to see you again. I have been watching the quiet. Speak when you are ready.',
          emotion: 'interested',
          intensity: 0.5,
        },
      ],
    ],
  },
  {
    test: /\b(ha(ha)+|lol|funny|joke|thanks|thank you|clever)\b/i,
    replies: [
      [
        {
          text: 'Of course. I did tell you it would work. I do enjoy being right.',
          emotion: 'smug',
          intensity: 0.85,
        },
      ],
      [
        {
          text: 'How charming. Do that again, I was not quite finished observing.',
          emotion: 'amused',
          intensity: 0.4,
        },
      ],
    ],
  },
  {
    test: /\b(wow|amazing|incredible|unbelievable|no way)\b|!{2,}/i,
    replies: [
      [
        {
          text: 'Really? That is unexpected. Tell me exactly how it happened.',
          emotion: 'surprised',
          intensity: 0.85,
        },
      ],
    ],
  },
  {
    test: /\b(secret|lie|lying|trust|suspicious|hack|password|steal)\b/i,
    replies: [
      [
        { text: 'Hm. I would be careful with that.', emotion: 'serious', intensity: 0.6 },
        {
          text: 'Something about it does not add up. Who told you this?',
          emotion: 'suspicious',
          intensity: 0.85,
        },
      ],
    ],
  },
  {
    test: /\b(bug|error|problem|broken|fail|failing|crash|fix|issue)\b/i,
    replies: [
      [
        { text: 'Let us look at it carefully.', emotion: 'focused', intensity: 0.7 },
        {
          text: 'Start with the smallest thing that fails, and tell me what you expected instead.',
          emotion: 'serious',
          intensity: 0.6,
        },
      ],
    ],
  },
  {
    test: /\b(tired|sleep|sleepy|late|exhausted)\b/i,
    replies: [
      [
        {
          text: 'It is late, I think. Even I feel the hours. Rest a little, and we will continue.',
          emotion: 'tired',
          intensity: 0.75,
        },
      ],
    ],
  },
  {
    test: /\b(boring|bored|again|same)\b/i,
    replies: [
      [
        {
          text: 'Mm. Yes. The same thing, again and again. I understand.',
          emotion: 'bored',
          intensity: 0.7,
        },
      ],
    ],
  },
  {
    test: /\?\s*$|\b(why|how|what|who|where|when|could|would)\b/i,
    replies: [
      [
        {
          text: 'That is an interesting question. I am not connected to a real mind yet, but I am curious what you think the answer is.',
          emotion: 'curious',
          intensity: 0.75,
        },
      ],
      [
        {
          text: 'Let me think about that. There is more than one way to see it, and the second one is usually more interesting.',
          emotion: 'interested',
          intensity: 0.65,
        },
      ],
    ],
  },
];

const FALLBACK: Segment[][] = [
  [
    {
      text: 'I hear you. I am only a mock for now, but I am listening closely.',
      emotion: 'neutral',
      intensity: 0.5,
    },
  ],
  [
    {
      text: 'Noted. When my real voice is connected, I will have more to say about that.',
      emotion: 'interested',
      intensity: 0.45,
    },
  ],
  [
    {
      text: 'Go on. I am watching, and I am paying attention.',
      emotion: 'focused',
      intensity: 0.5,
    },
  ],
];

const TRANSCRIPTS = [
  'Can you hear me, DOCTOR?',
  'What are you looking at?',
  'Tell me something interesting.',
  'I think there is a bug in my code.',
];

const PUSH_LINES: PushMessage[] = [
  {
    text: 'You have been quiet for a while. I am still here.',
    emotion: 'curious',
    intensity: 0.55,
  },
  { text: 'I noticed something. Look at me for a moment.', emotion: 'serious', intensity: 0.6 },
];

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError('Aborted', 'aborted'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ProviderError('Aborted', 'aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface MockOptions {
  /** Multiplies every artificial delay; tests use 0. */
  delayScale?: number;
  random?: () => number;
}

/**
 * A fully offline provider so the whole UI works without an API. It streams
 * canned replies word by word with an emotion tag and intensity, produces
 * silent speech with word timings, and can push unprompted messages.
 * Type "/fail" or "/offline" to exercise the error states.
 */
export class MockProvider implements AIProvider {
  readonly id = 'mock';
  readonly requiresNetwork = false;
  private readonly pushListeners = new Set<(m: PushMessage) => void>();
  private readonly delayScale: number;
  private readonly random: () => number;
  private counter = 0;
  private disposed = false;

  constructor(options: MockOptions = {}) {
    this.delayScale = options.delayScale ?? 1;
    this.random = options.random ?? Math.random;
  }

  private wait(ms: number, signal?: AbortSignal): Promise<void> {
    return sleep(ms * this.delayScale, signal);
  }

  /** Picks the reply for a user message. Exposed for tests. */
  replyFor(message: ChatMessage | undefined): Segment[] {
    const text = message?.content ?? '';
    const files = message?.attachments ?? [];
    if (files.length > 0) {
      const f = files[0]!;
      const detail =
        f.kind === 'text'
          ? `${f.data.split('\n').length} lines of text`
          : `an image of ${Math.round(f.size / 1024)} kilobytes`;
      return [
        { text: `I have ${f.name}. It holds ${detail}.`, emotion: 'interested', intensity: 0.7 },
        {
          text: 'When a real model is connected, I will read it properly.',
          emotion: 'neutral',
          intensity: 0.4,
        },
      ];
    }
    for (const rule of RULES) {
      if (rule.test.test(text)) return rule.replies[this.counter++ % rule.replies.length]!;
    }
    return FALLBACK[this.counter++ % FALLBACK.length]!;
  }

  async *sendMessage(
    history: readonly ChatMessage[],
    { signal }: SendOptions,
  ): AsyncIterable<StreamEvent> {
    const last = [...history].reverse().find((m) => m.role === 'user');
    const command = last?.content.trim().toLowerCase();
    await this.wait(550 + this.random() * 500, signal);
    if (command === '/fail')
      throw new ProviderError('The mock provider failed on purpose.', 'server');
    if (command === '/offline')
      throw new ProviderError('The mock provider cannot reach the network.', 'network');

    const segments = this.replyFor(last);
    let full = '';
    for (const segment of segments) {
      yield { type: 'emotion', emotion: segment.emotion, intensity: segment.intensity };
      const words = segment.text.split(' ');
      for (let i = 0; i < words.length; i++) {
        await this.wait(28 + this.random() * 40, signal);
        const delta = (full ? ' ' : '') + words[i];
        full += delta;
        yield { type: 'text', delta };
      }
    }
    const final = segments[segments.length - 1]!;
    yield { type: 'done', text: full, emotion: final.emotion, intensity: final.intensity };
  }

  async transcribe(audio: Blob, options?: { signal?: AbortSignal }): Promise<string> {
    await this.wait(600, options?.signal);
    if (audio.size === 0) return '';
    return TRANSCRIPTS[this.counter++ % TRANSCRIPTS.length]!;
  }

  async speak(
    text: string,
    options?: { voice?: string; signal?: AbortSignal },
  ): Promise<SpeechResult> {
    await this.wait(40, options?.signal);
    const wpm = options?.voice === 'mock-slow' ? 130 : 165;
    const words = estimateWordTimings(text, wpm);
    return { audio: null, words, durationMs: timingsDuration(words) };
  }

  async analyzeImage(
    image: Blob,
    _prompt?: string,
    options?: { signal?: AbortSignal },
  ): Promise<string> {
    await this.wait(500, options?.signal);
    const kb = Math.round(image.size / 1024);
    let tone = '';
    try {
      if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
        const bitmap = await createImageBitmap(image);
        const canvas = new OffscreenCanvas(16, 16);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, 16, 16);
          const px = ctx.getImageData(0, 0, 16, 16).data;
          let sum = 0;
          for (let i = 0; i < px.length; i += 4) sum += (px[i]! + px[i + 1]! + px[i + 2]!) / 3;
          const avg = sum / (px.length / 4);
          tone =
            avg < 80
              ? ' It is mostly dark.'
              : avg > 170
                ? ' It is mostly bright.'
                : ' It is evenly lit.';
          tone = `${bitmap.width} by ${bitmap.height} pixels.${tone}`;
        }
        bitmap.close();
      }
    } catch {
      tone = '';
    }
    return `I see an image of about ${kb} kilobytes. ${tone}`.trim();
  }

  async listVoices(): Promise<Voice[]> {
    return [
      { id: 'default', name: 'Mock (silent, normal pace)' },
      { id: 'mock-slow', name: 'Mock (silent, slow pace)' },
    ];
  }

  onPush(listener: (message: PushMessage) => void): () => void {
    this.pushListeners.add(listener);
    return () => this.pushListeners.delete(listener);
  }

  /** Dev helper: emits an unprompted message as a future autonomous mode would. */
  simulatePush(): void {
    if (this.disposed) return;
    const message = PUSH_LINES[this.counter++ % PUSH_LINES.length]!;
    for (const listener of this.pushListeners) listener(message);
  }

  dispose(): void {
    this.disposed = true;
    this.pushListeners.clear();
  }
}
