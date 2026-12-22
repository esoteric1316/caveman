import type { AssistantState, Emotion } from '@shared/types';

/**
 * How the eye expresses a state or an emotion: always one of a few discrete
 * poses, never a blend. The animator holds a pose, then cuts to the next.
 *
 * up, lo:   height of the upper edge above, and depth of the lower edge below, the
 *           line between the corners (half eye width = 1). up may be negative: the
 *           upper lid then sinks along the lower lid's arc.
 * pupil:    1 = normal size.
 * crescent: true = the glowing blue-white look.
 */
export interface Pose {
  up: number;
  lo: number;
  pupil: number;
  crescent: boolean;
}

const pose = (up: number, lo: number, pupil = 1, crescent = false): Pose => ({
  up,
  lo,
  pupil,
  crescent,
});

/** The named eye poses from the reference frames. Heights are up + lo. */
export const EYE_POSES = {
  wide: pose(0.56, 0.74, 1.08),
  normal: pose(0.37, 0.57),
  narrowed: pose(0.12, 0.53, 0.94),
  'half-lidded': pose(0.0, 0.42, 0.98),
  crescent: pose(-0.03, 0.6, 0.8, true),
  'thin-crescent': pose(-0.45, 0.57, 0.8, true),
} as const satisfies Record<string, Pose>;
export type EyePose = keyof typeof EYE_POSES;
export const EYE_POSE_NAMES = Object.keys(EYE_POSES) as EyePose[];

/** Poses that belong to a state and are not offered as moods. */
const STATE_POSES = {
  /** Resting is slightly narrowed: DOCTOR is always appraising. */
  rest: pose(0.23, 0.56),
  /** Nearly shut, for errors. */
  shut: pose(-0.24, 0.34, 0.85),
} as const satisfies Record<string, Pose>;

export const POSES: Record<PoseName, Pose> = { ...EYE_POSES, ...STATE_POSES };
export type PoseName = EyePose | keyof typeof STATE_POSES;

/** The vibration arcs belong to the wide eye only. */
export const hasArcs = (up: number): boolean => up >= 0.48;

/** What the eye holds, and what it briefly cuts to on stressed words. */
export interface PosePair {
  hold: PoseName;
  accent: PoseName;
  /** Multiplier for the 3-7 s blink interval (>1 = blinks less often). */
  blinkRate: number;
}

const pair = (hold: PoseName, accent: PoseName = hold, blinkRate = 1): PosePair => ({
  hold,
  accent,
  blinkRate,
});

const STATE_POSE: Record<Exclude<AssistantState, 'speaking'>, PosePair> = {
  idle: pair('rest'),
  listening: pair('normal', 'normal', 1.15),
  // The lids lower and blinking slows down.
  thinking: pair('narrowed', 'narrowed', 1.7),
  error: pair('shut', 'shut', 3),
};

/** Speaking: the emotion picks the pose, its intensity (0..1) how far it goes. */
const EMOTION_POSE: Record<Emotion, (t: number) => PosePair> = {
  neutral: () => pair('rest', 'normal'),
  calm: () => pair('normal', 'rest', 0.9),
  curious: (t) => (t >= 0.35 ? pair('wide', 'normal', 1.1) : pair('normal', 'wide', 1.1)),
  interested: (t) => (t >= 0.6 ? pair('wide', 'normal', 1.1) : pair('normal', 'wide', 1.1)),
  surprised: () => pair('wide', 'normal', 1.3),
  suspicious: (t) => pair('narrowed', t >= 0.6 ? 'half-lidded' : 'rest', 1.3),
  serious: () => pair('narrowed', 'rest', 1.1),
  focused: () => pair('narrowed', 'rest', 1.4),
  tired: () => pair('half-lidded', 'narrowed', 0.7),
  bored: () => pair('half-lidded', 'narrowed', 0.85),
  // Cold amusement curls the eye into the crescent; the faint kind is the thin one.
  amused: (t) =>
    t >= 0.5 ? pair('crescent', 'thin-crescent', 1.1) : pair('thin-crescent', 'crescent', 1.1),
  smug: (t) =>
    t >= 0.3 ? pair('crescent', 'thin-crescent', 1.2) : pair('thin-crescent', 'crescent', 1.2),
};

/** The poses for a state. Emotions show while speaking. */
export function posesFor(state: AssistantState, emotion: Emotion, intensity: number): PosePair {
  if (state !== 'speaking') return STATE_POSE[state];
  return EMOTION_POSE[emotion](clamp(Number.isFinite(intensity) ? intensity : 0, 0, 1));
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Pupil dilation from face size (fraction of frame width), in three steps. */
export function faceDilation(size: number | null): number {
  if (size === null || !Number.isFinite(size)) return 0;
  return size > 0.38 ? 0.14 : size < 0.16 ? -0.1 : 0;
}
