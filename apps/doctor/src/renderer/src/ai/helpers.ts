import type { ToolSpec } from '@shared/agentTools';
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

const TAG = /^\s*\[emotion:\s*([a-z-]+)\s*([01](?:\.\d+)?)?\s*\]\s*/i;

/** Words models use instead of DOCTOR's emotion names. */
const SYNONYMS: Record<string, Emotion> = {
  amusement: 'amused',
  playful: 'amused',
  wry: 'amused',
  pleased: 'smug',
  satisfied: 'smug',
  superior: 'smug',
  menacing: 'smug',
  confident: 'smug',
  intrigued: 'curious',
  fascinated: 'interested',
  shocked: 'surprised',
  astonished: 'surprised',
  excited: 'surprised',
  alert: 'surprised',
  wary: 'suspicious',
  doubtful: 'suspicious',
  skeptical: 'suspicious',
  cold: 'serious',
  stern: 'serious',
  annoyed: 'serious',
  irritated: 'serious',
  angry: 'serious',
  clinical: 'focused',
  analytical: 'focused',
  thoughtful: 'focused',
  relaxed: 'calm',
  composed: 'calm',
  sleepy: 'tired',
  weary: 'tired',
  uninterested: 'bored',
  indifferent: 'bored',
};

/** Maps a tag name to an emotion; unknown names fall back to neutral. */
export function toEmotion(name: string): Emotion {
  const n = name.toLowerCase();
  if ((EMOTIONS as readonly string[]).includes(n)) return n as Emotion;
  return SYNONYMS[n] ?? 'neutral';
}

/** Splits a leading "[emotion: name 0.0-1.0]" tag off a reply. Unknown emotions fall back to neutral. */
export function extractEmotionTag(
  text: string,
): { emotion: Emotion; intensity: number; rest: string } | null {
  const m = TAG.exec(text);
  if (!m) return null;
  const emotion = toEmotion(m[1] ?? '');
  const intensity = m[2] === undefined ? 0.5 : Math.min(1, Math.max(0, Number(m[2])));
  return { emotion, intensity, rest: text.slice(m[0].length) };
}

export type TagPiece =
  { type: 'text'; text: string } | { type: 'emotion'; emotion: Emotion; intensity: number };

const INLINE_TAG = /^\[\s*emotion\s*:\s*([a-z-]+)\s*([01](?:\.\d+)?)?\s*\][ \t]*(?:\r?\n)?/i;
/** Text that may still grow into a tag ("[", "[emo", "[emotion: cur"). */
const TAG_PREFIX = /^\[\s*(?:e(?:m(?:o(?:t(?:i(?:o(?:n(?:\s*(?::[\s\w.-]*)?)?)?)?)?)?)?)?)?$/i;
const MAX_TAG = 48;

/**
 * Pulls "[emotion: NAME 0.7]" tags out of streamed text wherever they occur,
 * even when a tag is split across chunks. Everything else passes through as text.
 */
export class EmotionTagParser {
  private pending = '';

  push(delta: string): TagPiece[] {
    let buf = this.pending + delta;
    this.pending = '';
    const out: TagPiece[] = [];
    const text = (t: string): void => {
      if (!t) return;
      const last = out[out.length - 1];
      if (last?.type === 'text') last.text += t;
      else out.push({ type: 'text', text: t });
    };
    for (;;) {
      const at = buf.indexOf('[');
      if (at < 0) {
        text(buf);
        break;
      }
      text(buf.slice(0, at));
      const rest = buf.slice(at);
      const m = INLINE_TAG.exec(rest);
      if (m) {
        const intensity = m[2] === undefined ? 0.5 : Math.min(1, Math.max(0, Number(m[2])));
        out.push({ type: 'emotion', emotion: toEmotion(m[1] ?? ''), intensity });
        buf = rest.slice(m[0].length);
        continue;
      }
      if (rest.length < MAX_TAG && TAG_PREFIX.test(rest)) {
        this.pending = rest;
        break;
      }
      text('[');
      buf = rest.slice(1);
    }
    return out;
  }

  /** Whatever is held back at the end of the stream is plain text. */
  flush(): TagPiece[] {
    const rest = this.pending;
    this.pending = '';
    return rest ? [{ type: 'text', text: rest }] : [];
  }
}

/** Instruction to append to a system prompt so replies carry emotion tags. */
export const EMOTION_INSTRUCTION =
  `Begin every reply with a tag "[emotion: NAME INTENSITY]" where NAME is one of ` +
  `${EMOTIONS.join(', ')} and INTENSITY is between 0 and 1. When your mood clearly shifts ` +
  `later in a reply, put a new tag right before that sentence. Tags are never shown to the ` +
  `user, so never mention them.`;

/** The plain JSON schema of a tool's arguments, as function-calling APIs expect it. */
export const toJsonSchema = (spec: ToolSpec): Record<string, unknown> => ({
  type: 'object',
  properties: Object.fromEntries(
    Object.entries(spec.parameters.properties).map(([key, p]) => [
      key,
      { type: p.type, description: p.description, ...(p.enum ? { enum: [...p.enum] } : {}) },
    ]),
  ),
  required: [...spec.parameters.required],
});
