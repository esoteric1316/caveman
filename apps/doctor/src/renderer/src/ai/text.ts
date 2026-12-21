import type { WordTiming } from './types';

/**
 * Collects streamed text and releases complete sentences, so speech can start
 * before the whole reply has arrived.
 */
export class SentenceBuffer {
  private buffer = '';

  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    // Lazily take text (allowing "3.14"-style inner dots) up to a terminator followed by whitespace.
    const re = /(?:[^.!?…\n]|[.!?…]+(?=[^\s.!?…"'”’)\]]))*?(?:[.!?…]+["'”’)\]]*(?=\s)|\n+)/y;
    let consumed = 0;
    for (;;) {
      re.lastIndex = consumed;
      const m = re.exec(this.buffer);
      if (!m || m[0].length === 0) break;
      consumed = re.lastIndex;
      const sentence = m[0].trim();
      if (sentence) out.push(sentence);
    }
    this.buffer = this.buffer.slice(consumed);
    return out;
  }

  /** Remaining text at the end of the stream. */
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = '';
    return rest || null;
  }
}

const EMPHASIS = new Set([
  'never',
  'always',
  'very',
  'really',
  'exactly',
  'must',
  'nothing',
  'everything',
  'important',
  'careful',
  'now',
  'no',
  'yes',
  'only',
  'truly',
]);

export function isStressed(word: string): boolean {
  const bare = word.replace(/[^\p{L}\p{N}]/gu, '');
  if (!bare) return false;
  if (/!$/.test(word) || /^\*.+\*$/.test(word)) return true;
  if (bare.length > 1 && bare === bare.toUpperCase() && /\p{L}/u.test(bare)) return true;
  return EMPHASIS.has(bare.toLowerCase()) || bare.length >= 9;
}

/** Estimated word timings for text without provider timings (~165 wpm with pauses). */
export function estimateWordTimings(text: string, wpm = 165): WordTiming[] {
  const words = text.split(/\s+/).filter(Boolean);
  const base = 60000 / wpm;
  const timings: WordTiming[] = [];
  let t = 0;
  for (const word of words) {
    const letters = word.replace(/[^\p{L}\p{N}]/gu, '').length;
    const dur = base * (0.55 + 0.45 * Math.min(letters / 5, 2));
    timings.push({
      word,
      startMs: Math.round(t),
      endMs: Math.round(t + dur),
      stress: isStressed(word),
    });
    t += dur;
    if (/[,;:—–]$/.test(word)) t += 180;
    else if (/[.!?…]["'”’)]*$/.test(word)) t += 320;
  }
  return timings;
}

export const timingsDuration = (words: readonly WordTiming[]): number =>
  words.length ? words[words.length - 1]!.endMs : 0;
