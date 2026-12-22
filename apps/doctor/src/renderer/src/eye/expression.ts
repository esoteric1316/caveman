import type { AssistantState, Emotion } from '@shared/types';

/**
 * How the eye expresses a state or an emotion. Everything DOCTOR "feels" is
 * shown only through the lids, the pupil, blink rate and gaze.
 *
 * open:      1 = relaxed; <1 narrows (upper lid lowers); >1 widens (vibration arcs past ~1.06).
 * pupil:     1 = normal size.
 * blinkRate: multiplier for the 3-7 s blink interval (>1 = blinks less often).
 * crescent:  0..1, how far the eye has curled into the glowing crescent.
 * cut:       crescent thickness: where the upper edge sits as a fraction of the lower lid's
 *            depth (0.4 = full crescent, 0.85 = thin crescent, 1 = closed).
 */
export interface Expression {
  open: number;
  pupil: number;
  blinkRate: number;
  crescent: number;
  cut: number;
}

const FULL_CUT = 0.42;
const THIN_CUT = 0.85;

const ex = (open: number, pupil = 1, blinkRate = 1, crescent = 0, cut = FULL_CUT): Expression => ({
  open,
  pupil,
  blinkRate,
  crescent,
  cut,
});

/** The named eye poses from the reference frames (used by the dev menu and idle drift). */
export const EYE_POSES = {
  wide: ex(1.32, 1.12),
  normal: ex(1.0),
  narrowed: ex(0.7, 0.94),
  'half-lidded': ex(0.45, 0.98),
  crescent: ex(1.0, 0.8, 1, 1, FULL_CUT),
  'thin-crescent': ex(1.0, 0.8, 1, 1, THIN_CUT),
} as const satisfies Record<string, Expression>;
export type EyePose = keyof typeof EYE_POSES;
export const EYE_POSE_NAMES = Object.keys(EYE_POSES) as EyePose[];

export const STATE_EXPRESSION: Record<AssistantState, Expression> = {
  // Resting is slightly narrowed: DOCTOR is always appraising.
  idle: ex(0.86),
  listening: ex(1.08, 1.05, 1.15),
  // Lids lower about 28%, blinking slows down.
  thinking: ex(0.72, 0.96, 1.7),
  speaking: ex(0.95),
  error: ex(0.1, 0.85, 3.0),
};

export const EMOTION_EXPRESSION: Record<Emotion, Expression> = {
  neutral: ex(0.92),
  calm: ex(1.0, 1.0, 0.9),
  curious: ex(1.2, 1.1, 1.1),
  interested: ex(1.12, 1.12, 1.1),
  surprised: ex(1.32, 1.18, 1.3),
  suspicious: ex(0.68, 0.9, 1.3),
  serious: ex(0.72, 0.95, 1.1),
  focused: ex(0.74, 0.92, 1.4),
  tired: ex(0.45, 1.0, 0.7),
  bored: ex(0.45, 0.97, 0.85),
  // Cold amusement curls the eye into a crescent; more intensity, thicker crescent.
  amused: ex(1.0, 0.85, 1.1, 1, 0.62),
  smug: ex(1.0, 0.8, 1.2, 1, FULL_CUT),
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
  if (e.crescent > 0) {
    // A crescent is a shape, not a degree of openness: any real intensity curls the eye,
    // and intensity sets the thickness (faint amusement is the thin crescent).
    const k = clamp(t / 0.25, 0, 1);
    return {
      open: e.open,
      pupil: lerp(base.pupil, e.pupil, k),
      blinkRate: lerp(base.blinkRate, e.blinkRate, k),
      crescent: k * k * (3 - 2 * k),
      cut: lerp(THIN_CUT, e.cut, t),
    };
  }
  return {
    open: lerp(base.open, e.open, t),
    pupil: lerp(base.pupil, e.pupil, t),
    blinkRate: lerp(base.blinkRate, e.blinkRate, t),
    crescent: 0,
    cut: FULL_CUT,
  };
}

/** Pupil dilation from face size (fraction of frame width): closer face, larger pupil. */
export function faceDilation(size: number | null): number {
  if (size === null || !Number.isFinite(size)) return 0;
  return clamp((size - 0.25) * 0.9, -0.12, 0.16);
}
