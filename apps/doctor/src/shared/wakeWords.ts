/**
 * The wake words, as the on-device keyword spotter (first stage) and the
 * on-device transcriber (second stage) hear them. The second stage is forgiving
 * about spelling because it only confirms what the first stage already matched.
 */
export const WAKE_WORDS = ['doctor', 'harley'] as const;
export type WakeWord = (typeof WAKE_WORDS)[number];

/** Sub-word tokens of the keyword model. */
export const WAKE_KEYWORDS = ['▁DO C T OR @doctor', '▁HA R LE Y @harley'].join('\n');

const HEARD: Record<WakeWord, RegExp> = {
  doctor: /\b(doc?k?t[aeo]r+s?|do[ck]ed or|dr|fac?tct[eo]r)\b/i,
  harley: /\b(h[aeou]+r+l+(e?y|ie?|e+)|[hp]?arle+y|h[ae]ll?(e?y|ie)|har+(y|ie?))\b/i,
};

export const confirmsWakeWord = (word: string, transcript: string): boolean =>
  Object.hasOwn(HEARD, word) && HEARD[word as WakeWord].test(transcript);

/** What was said after the wake word; all of it when the wake word is not in there. */
export function afterWakeWord(word: string, transcript: string): string {
  const match = Object.hasOwn(HEARD, word) ? HEARD[word as WakeWord].exec(transcript) : null;
  const rest = match ? transcript.slice(match.index + match[0].length) : transcript;
  return rest.replace(/^[\s,.!?:;-]+/, '').trim();
}
