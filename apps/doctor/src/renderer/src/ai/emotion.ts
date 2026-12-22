import type { Emotion } from '@shared/types';

/**
 * A rough emotion read from reply text, for providers that do not tag their
 * replies. Keyword cues only: good enough to make the eye react.
 */
const CUES: ReadonlyArray<{ emotion: Emotion; test: RegExp; weight?: number }> = [
  {
    emotion: 'smug',
    test: /\b(of course|naturally|obviously|as (i )?expected|predictabl[ey]|how quaint|precisely as planned|i knew)\b/gi,
  },
  {
    emotion: 'amused',
    test: /\b(ha(ha)+|amus(ing|ed)|delightful|charming|adorable|how (sweet|cute)|funny)\b/gi,
  },
  {
    emotion: 'surprised',
    test: /\b(remarkable|astonishing|unexpected|extraordinary|incredible|really\?|what\?!?)|!{2,}/gi,
  },
  {
    emotion: 'curious',
    test: /\b(interesting|curious|fascinat\w*|tell me|why|i wonder|intriguing)\b|\?/gi,
  },
  {
    emotion: 'suspicious',
    test: /\b(suspicious|doubt\w*|lie|lying|trust|really now|are you sure|hm+|careful)\b/gi,
  },
  {
    emotion: 'serious',
    test: /\b(warning|danger\w*|serious|critical|must not|never|failure|error|unacceptable)\b/gi,
  },
  {
    emotion: 'focused',
    test: /\b(step \d|first,|then,|precisely|exactly|let us|let's|here is how|consider)\b/gi,
  },
  { emotion: 'tired', test: /\b(tired|exhaust\w*|sleep\w*|weary|so late)\b/gi },
  { emotion: 'bored', test: /\b(bor(ing|ed)|tedious|again\?|dull|yawn)\b/gi },
];

export function inferEmotion(text: string): { emotion: Emotion; intensity: number } {
  let best: Emotion = 'calm';
  let bestScore = 0;
  for (const cue of CUES) {
    const score = (text.match(cue.test)?.length ?? 0) * (cue.weight ?? 1);
    if (score > bestScore) {
      best = cue.emotion;
      bestScore = score;
    }
  }
  if (bestScore === 0) return { emotion: 'calm', intensity: 0.4 };
  return { emotion: best, intensity: Math.min(0.95, 0.45 + 0.15 * bestScore) };
}
