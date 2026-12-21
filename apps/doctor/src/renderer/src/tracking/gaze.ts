import type { GazeMode } from '../eye/animator';

export interface GazeFace {
  x: number;
  y: number;
  size: number;
}

export interface GazeInput {
  /** True while the camera is on and face detection is running. */
  trackingActive: boolean;
  /** The latest fresh face, or null when no face is visible. */
  face: GazeFace | null;
  /** Pointer position relative to the eye, -1..1, or null if unknown. */
  pointer: { x: number; y: number } | null;
}

export interface GazeOutput {
  x: number;
  y: number;
  mode: GazeMode;
  faceSize: number | null;
  /** True once when a face returns after being lost: blink and lock back on. */
  blink: boolean;
}

export const SEARCH_DELAY_MS = 2000;
const RETURN_BLINK_AFTER_MS = 600;

/**
 * Decides where the eye looks: at the face, at the pointer when the camera is
 * off, or slowly around the room when the face has been gone for ~2 s.
 */
export class GazeController {
  private lastFace: GazeFace | null = null;
  private lostSince: number | null = null;
  private searchTarget = { x: 0, y: 0 };
  private nextSearchAt = 0;

  constructor(private readonly random: () => number = Math.random) {}

  update(nowMs: number, input: GazeInput): GazeOutput {
    if (!input.trackingActive) {
      this.lostSince = null;
      this.lastFace = null;
      if (input.pointer) {
        return {
          x: input.pointer.x,
          y: input.pointer.y,
          mode: 'mouse',
          faceSize: null,
          blink: false,
        };
      }
      return { x: 0, y: 0, mode: 'center', faceSize: null, blink: false };
    }

    if (input.face) {
      const returning = this.lostSince !== null && nowMs - this.lostSince >= RETURN_BLINK_AFTER_MS;
      this.lostSince = null;
      this.lastFace = input.face;
      return {
        x: input.face.x,
        y: input.face.y,
        mode: 'face',
        faceSize: input.face.size,
        blink: returning,
      };
    }

    if (this.lostSince === null) this.lostSince = nowMs;
    const lostFor = nowMs - this.lostSince;
    if (lostFor < SEARCH_DELAY_MS) {
      const hold = this.lastFace ?? { x: 0, y: 0, size: 0 };
      return { x: hold.x, y: hold.y, mode: 'face', faceSize: null, blink: false };
    }

    if (nowMs >= this.nextSearchAt) {
      this.searchTarget = { x: (this.random() * 2 - 1) * 0.75, y: (this.random() * 2 - 1) * 0.4 };
      this.nextSearchAt = nowMs + 1400 + this.random() * 1200;
    }
    return { ...this.searchTarget, mode: 'search', faceSize: null, blink: false };
  }
}
