import { describe, expect, it } from 'vitest';
import { SentenceBuffer, estimateWordTimings, isStressed } from './text';

describe('SentenceBuffer', () => {
  it('releases sentences only when complete', () => {
    const b = new SentenceBuffer();
    expect(b.push('Hello the')).toEqual([]);
    expect(b.push('re. How are')).toEqual(['Hello there.']);
    expect(b.push(' you? Fine')).toEqual(['How are you?']);
    expect(b.flush()).toBe('Fine');
    expect(b.flush()).toBeNull();
  });

  it('does not split decimals', () => {
    const b = new SentenceBuffer();
    expect(b.push('Pi is 3.14 roughly. Next ')).toEqual(['Pi is 3.14 roughly.']);
  });

  it('splits on newlines and keeps closing quotes', () => {
    const b = new SentenceBuffer();
    expect(b.push('He said "stop." Then\nnew line ')).toEqual(['He said "stop."', 'Then']);
  });
});

describe('word timings', () => {
  it('produces ordered, non-overlapping timings with pauses', () => {
    const t = estimateWordTimings('Hello there, friend. Again.');
    expect(t.map((w) => w.word)).toEqual(['Hello', 'there,', 'friend.', 'Again.']);
    for (let i = 1; i < t.length; i++)
      expect(t[i]!.startMs).toBeGreaterThanOrEqual(t[i - 1]!.endMs);
    expect(t[2]!.startMs - t[1]!.endMs).toBeGreaterThanOrEqual(180);
  });

  it('flags stressed words', () => {
    expect(isStressed('NEVER')).toBe(true);
    expect(isStressed('stop!')).toBe(true);
    expect(isStressed('really')).toBe(true);
    expect(isStressed('the')).toBe(false);
    expect(estimateWordTimings('')).toEqual([]);
  });
});
