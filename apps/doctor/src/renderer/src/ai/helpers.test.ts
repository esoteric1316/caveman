import { describe, expect, it } from 'vitest';
import { inferEmotion } from './emotion';
import { EmotionTagParser, extractEmotionTag, readSSE, type TagPiece } from './helpers';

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
  it('maps synonyms and falls back for unknown names and missing intensity', () => {
    expect(extractEmotionTag('[emotion: pleased 0.9] Hi')?.emotion).toBe('smug');
    expect(extractEmotionTag('[emotion: zorbly] Hi')).toEqual({
      emotion: 'neutral',
      intensity: 0.5,
      rest: 'Hi',
    });
  });
  it('returns null without a tag', () => {
    expect(extractEmotionTag('Hello')).toBeNull();
  });
});

const collect = (chunks: string[]): TagPiece[] => {
  const p = new EmotionTagParser();
  const out = chunks.flatMap((c) => p.push(c)).concat(p.flush());
  // Merge neighbouring text pieces so chunking does not matter to the assertions.
  return out.reduce<TagPiece[]>((acc, piece) => {
    const last = acc[acc.length - 1];
    if (piece.type === 'text' && last?.type === 'text') last.text += piece.text;
    else acc.push({ ...piece });
    return acc;
  }, []);
};

describe('EmotionTagParser', () => {
  it('pulls tags out of a stream even when split across chunks', () => {
    expect(
      collect(['[emo', 'tion: smug 0.8', '] Of course. ', '[emotion: curious 0.6]Why?']),
    ).toEqual([
      { type: 'emotion', emotion: 'smug', intensity: 0.8 },
      { type: 'text', text: 'Of course. ' },
      { type: 'emotion', emotion: 'curious', intensity: 0.6 },
      { type: 'text', text: 'Why?' },
    ]);
  });

  it('passes ordinary brackets and code through untouched', () => {
    expect(collect(['Use arr[0] and [link](x) ', '[e'])).toEqual([
      { type: 'text', text: 'Use arr[0] and [link](x) [e' },
    ]);
  });
});

describe('inferEmotion', () => {
  it('reads a mood from untagged text', () => {
    expect(inferEmotion('Of course it works. Naturally.').emotion).toBe('smug');
    expect(inferEmotion('Interesting. Why would you do that?').emotion).toBe('curious');
    expect(inferEmotion('Warning: this is dangerous.').emotion).toBe('serious');
    expect(inferEmotion('Done.')).toEqual({ emotion: 'calm', intensity: 0.4 });
  });
});
