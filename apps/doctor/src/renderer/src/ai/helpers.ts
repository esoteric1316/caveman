import { EMOTIONS, type Emotion } from '@shared/types';

/**
 * Helpers for real providers. Most streaming chat APIs send Server-Sent Events;
 * most models can be asked to start each reply with an emotion tag such as
 * "[emotion: curious 0.7]".
 */

/** Yields the data payload of each SSE event in a streamed body. Stops at "[DONE]". */
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let sep: number;
      while ((sep = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep).replace(/^\r?\n\r?\n/, '');
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (!data) continue;
        if (data === '[DONE]') return;
        yield data;
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

const TAG = /^\s*\[emotion:\s*([a-z]+)\s*([01](?:\.\d+)?)?\s*\]\s*/i;

/** Splits a leading "[emotion: name 0.0-1.0]" tag off a reply. Unknown emotions fall back to neutral. */
export function extractEmotionTag(
  text: string,
): { emotion: Emotion; intensity: number; rest: string } | null {
  const m = TAG.exec(text);
  if (!m) return null;
  const name = (m[1] ?? '').toLowerCase();
  const emotion = (EMOTIONS as readonly string[]).includes(name) ? (name as Emotion) : 'neutral';
  const intensity = m[2] === undefined ? 0.5 : Math.min(1, Math.max(0, Number(m[2])));
  return { emotion, intensity, rest: text.slice(m[0].length) };
}

/** Instruction to append to a system prompt so replies carry an emotion tag. */
export const EMOTION_INSTRUCTION =
  `Begin every reply with a tag "[emotion: NAME INTENSITY]" where NAME is one of ` +
  `${EMOTIONS.join(', ')} and INTENSITY is between 0 and 1. Then reply normally.`;
