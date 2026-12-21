import { describe, expect, it } from 'vitest';
import { EMOTIONS } from '@shared/types';
import { MockProvider } from './MockProvider';
import { ProviderError, type ChatMessage, type StreamEvent } from './types';

const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'u',
  role: 'user',
  content,
  createdAt: 0,
  origin: 'user',
  ...extra,
});

async function collect(p: MockProvider, msg: ChatMessage, signal = new AbortController().signal) {
  const events: StreamEvent[] = [];
  for await (const e of p.sendMessage([msg], { signal })) events.push(e);
  return events;
}

describe('MockProvider', () => {
  it('streams text and ends with done carrying emotion and intensity', async () => {
    const p = new MockProvider({ delayScale: 0 });
    const events = await collect(p, user('hello'));
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    if (done?.type !== 'done') return;
    const streamed = events
      .filter((e) => e.type === 'text')
      .map((e) => (e.type === 'text' ? e.delta : ''))
      .join('');
    expect(streamed).toBe(done.text);
    expect(EMOTIONS).toContain(done.emotion);
    expect(done.intensity).toBeGreaterThanOrEqual(0);
    expect(done.intensity).toBeLessThanOrEqual(1);
    expect(events[0]?.type).toBe('emotion');
  });

  it('picks emotions from the message', async () => {
    const p = new MockProvider({ delayScale: 0 });
    const last = async (text: string) => {
      const e = (await collect(p, user(text))).at(-1);
      return e?.type === 'done' ? e.emotion : null;
    };
    expect(await last('why is the sky dark?')).toBe('curious');
    expect(await last('I am so tired')).toBe('tired');
    expect(await last('is this a secret?')).toBe('suspicious');
    expect(await last('wow!!')).toBe('surprised');
  });

  it('changes emotion mid-stream for multi-part replies', async () => {
    const p = new MockProvider({ delayScale: 0 });
    const emotions = (await collect(p, user('I do not trust him'))).filter(
      (e) => e.type === 'emotion',
    );
    expect(emotions.length).toBeGreaterThan(1);
  });

  it('acknowledges attachments', async () => {
    const p = new MockProvider({ delayScale: 0 });
    const events = await collect(
      p,
      user('', {
        attachments: [
          { id: 'a', kind: 'text', name: 'notes.txt', mime: 'text/plain', data: 'a\nb', size: 3 },
        ],
      }),
    );
    const done = events.at(-1);
    expect(done?.type === 'done' && done.text).toContain('notes.txt');
  });

  it('throws typed errors for the error commands', async () => {
    const p = new MockProvider({ delayScale: 0 });
    await expect(collect(p, user('/fail'))).rejects.toMatchObject({ kind: 'server' });
    await expect(collect(p, user('/offline'))).rejects.toMatchObject({ kind: 'network' });
  });

  it('aborts promptly', async () => {
    const p = new MockProvider({ delayScale: 1 });
    const ac = new AbortController();
    const pending = collect(p, user('hello'), ac.signal);
    ac.abort();
    await expect(pending).rejects.toBeInstanceOf(ProviderError);
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('speaks with word timings and no audio', async () => {
    const p = new MockProvider({ delayScale: 0 });
    const s = await p.speak('One two three.');
    expect(s.audio).toBeNull();
    expect(s.words.map((w) => w.word)).toEqual(['One', 'two', 'three.']);
    expect(s.durationMs).toBe(s.words.at(-1)!.endMs);
  });

  it('transcribes and analyzes images', async () => {
    const p = new MockProvider({ delayScale: 0 });
    expect(await p.transcribe(new Blob(['x']))).toMatch(/\w/);
    expect(await p.transcribe(new Blob([]))).toBe('');
    expect(await p.analyzeImage(new Blob([new Uint8Array(2048)]))).toMatch(/2 kilobytes/);
  });

  it('pushes unprompted messages to subscribers until unsubscribed or disposed', () => {
    const p = new MockProvider({ delayScale: 0 });
    const got: string[] = [];
    const off = p.onPush((m) => got.push(m.text));
    p.simulatePush();
    off();
    p.simulatePush();
    expect(got).toHaveLength(1);
    p.onPush((m) => got.push(m.text));
    p.dispose();
    p.simulatePush();
    expect(got).toHaveLength(1);
  });
});
