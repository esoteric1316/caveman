import type { AssistantState, Emotion } from '@shared/types';

/**
 * How the eye expresses a state or an emotion. Everything DOCTOR "feels" is
 * shown only through lid openness, pupil size, blink rate and gaze.
 *
 * open:      1 = relaxed; <1 narrows (upper lid lowers); >1 widens.
 * pupil:     1 = normal size.
 * blinkRate: multiplier for the 3-7 s blink interval (>1 = blinks less often).
 */
export interface Expression {
  open: number;
  pupil: number;
  blinkRate: number;
}

export const STATE_EXPRESSION: Record<AssistantState, Expression> = {
  idle: { open: 1.0, pupil: 1.0, blinkRate: 1.0 },
  listening: { open: 1.1, pupil: 1.05, blinkRate: 1.15 },
  // Lids lower about 28%, blinking slows down.
  thinking: { open: 0.72, pupil: 0.96, blinkRate: 1.7 },
  speaking: { open: 1.0, pupil: 1.0, blinkRate: 1.0 },
  error: { open: 0.1, pupil: 0.85, blinkRate: 3.0 },
};

export const EMOTION_EXPRESSION: Record<Emotion, Expression> = {
  neutral: { open: 1.0, pupil: 1.0, blinkRate: 1.0 },
  curious: { open: 1.14, pupil: 1.1, blinkRate: 1.1 },
  interested: { open: 1.1, pupil: 1.12, blinkRate: 1.1 },
  surprised: { open: 1.24, pupil: 1.18, blinkRate: 1.3 },
  suspicious: { open: 0.66, pupil: 0.9, blinkRate: 1.3 },
  serious: { open: 0.82, pupil: 0.95, blinkRate: 1.1 },
  focused: { open: 0.8, pupil: 0.92, blinkRate: 1.4 },
  tired: { open: 0.5, pupil: 1.0, blinkRate: 0.7 },
  bored: { open: 0.56, pupil: 0.97, blinkRate: 0.85 },
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Target expression for a state. Emotions apply while speaking, scaled by intensity (0..1). */
export function targetExpression(
  state: AssistantState,
  emotion: Emotion,
  intensity: number,
): Expression {
  const base = STATE_EXPRESSION[state];
  if (state !== 'speaking') return base;
  const e = EMOTION_EXPRESSION[emotion];
  const t = clamp(Number.isFinite(intensity) ? intensity : 0, 0, 1);
  return {
    open: lerp(base.open, e.open, t),
    pupil: lerp(base.pupil, e.pupil, t),
    blinkRate: lerp(base.blinkRate, e.blinkRate, t),
  };
}

/** Pupil dilation from face size (fraction of frame width): closer face, larger pupil. */
export function faceDilation(size: number | null): number {
  if (size === null || !Number.isFinite(size)) return 0;
  return clamp((size - 0.25) * 0.9, -0.12, 0.16);
}
