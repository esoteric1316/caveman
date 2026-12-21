/** A detected face box in raw (unmirrored) camera frame coordinates, 0..1. */
export interface RawFace {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Multiple faces: follow the largest (closest) one. */
export function pickLargest(faces: readonly RawFace[]): RawFace | null {
  let best: RawFace | null = null;
  for (const f of faces) {
    if (!(f.w > 0 && f.h > 0)) continue;
    if (!best || f.w * f.h > best.w * best.h) best = f;
  }
  return best;
}

const GAIN = 1.6;
const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v));

/**
 * Maps a raw camera face box to a gaze target.
 *
 * The camera faces the user, so the raw image is a mirror of what the user
 * sees: when the user moves to their left they appear further right in the raw
 * frame. The eye must look toward the user's side, which on screen is the
 * user's left too. Hence x = 1 - 2 * centerX (raw right -> screen left).
 * A gain makes modest head movements produce a clearly visible gaze change.
 */
export function faceToGaze(face: RawFace): { x: number; y: number; size: number } {
  const cx = face.x + face.w / 2;
  // Aim at the eyes, which sit in the upper part of the face box.
  const cy = face.y + face.h * 0.4;
  return {
    x: clamp1((1 - 2 * cx) * GAIN),
    y: clamp1((2 * cy - 1) * GAIN),
    size: Math.max(0, Math.min(1, face.w)),
  };
}
