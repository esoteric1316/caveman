import { describe, expect, it } from 'vitest';
import { extractEmotionTag, readSSE } from './helpers';

const stream = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });

describe('readSSE', () => {
  it('reassembles events split across chunks and stops at [DONE]', async () => {
    const out: string[] = [];
    for await (const d of readSSE(
      stream(['data: {"a":', '1}\n\ndata: x\r\n\r\n: comment\n\ndata: [DONE]\n\ndata: after\n\n']),
    )) {
      out.push(d);
    }
    expect(out).toEqual(['{"a":1}', 'x']);
  });
});

describe('extractEmotionTag', () => {
  it('parses name and intensity', () => {
    expect(extractEmotionTag('[emotion: Curious 0.8] Hello')).toEqual({
      emotion: 'curious',
      intensity: 0.8,
      rest: 'Hello',
    });
  });
  it('falls back for unknown names and missing intensity', () => {
    expect(extractEmotionTag('[emotion: angry] Hi')).toEqual({
      emotion: 'neutral',
      intensity: 0.5,
      rest: 'Hi',
    });
  });
  it('returns null without a tag', () => {
    expect(extractEmotionTag('Hello')).toBeNull();
  });
});
